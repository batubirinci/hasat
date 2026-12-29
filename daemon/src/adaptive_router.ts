/**
 * H_3 Response-Signal-Driven Adaptive Router with Path-Pattern-Aware Capability Cache.
 *
 * Key invariant: capability cache keys are `(origin, pathPattern)` — NEVER origin-only!
 * On mixed origins (e.g. a site hosting static docs under `/docs/*`, a zero-SSR SPA under
 * `/app/*`, JSON APIs under `/api/*`, and PDFs under `/files/*.pdf`), each path pattern
 * independently learns its optimal execution lane without cross-contaminating sibling paths.
 */

export type ExecutionLane = "protocol_native" | "fast_http" | "pdf_direct" | "structured_direct" | "browser" | "chrome_session";

export type RouteMode = "read" | "fetch" | "text" | "details" | "list" | "api" | "json" | "shopify" | "contacts" | "images" | "maps";

export type RouteRequest = {
  url: string;
  mode?: RouteMode;
  browser?: "headless" | "chrome";
  useSession?: boolean;
  noBrowser?: boolean;
  disableFastHttp?: boolean;
  disableProtocolNative?: boolean;
  disableAdaptiveCache?: boolean;
};

export type RouteDecision = {
  lane: ExecutionLane;
  cacheKey: string;
  pathPattern: string;
  fromCache: boolean;
  reason: string;
};

export type CachedCapability = {
  lane: ExecutionLane;
  observedAt: number;
  expiresAt: number;
  signal: string;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_ID_RE = /^\d+$/;
const ITEM_ID_RE = /^(?:item|sku|id|doc|post|user|order|ticket|issue)[-_][a-z0-9]+$/i;
const LONG_HEX_RE = /^[0-9a-f]{12,}$/i;

/**
 * Derive a stable path pattern from a URL so sibling route families stay isolated
 * while parameterized entity IDs share one cache entry.
 *
 * Examples:
 * - `/s1/static-doc` -> `/s1/static-doc`
 * - `/s2/zero-ssr-spa` -> `/s2/zero-ssr-spa`
 * - `/s4/item/item-007` -> `/s4/item/:id`
 * - `/s5/api/packages.json` -> `/s5/api/*.json`
 * - `/s6/technical-report.pdf` -> `/s6/*.pdf`
 */
export function derivePathPattern(url: string): { origin: string; pathPattern: string; cacheKey: string } {
  const u = new URL(url);
  const origin = u.origin.toLowerCase();
  const segs = u.pathname.split("/").filter(Boolean);

  if (segs.length === 0) {
    return { origin, pathPattern: "/", cacheKey: `${origin}|/` };
  }

  const normalized = segs.map((seg, idx) => {
    const extMatch = /\.([a-z0-9]{1,8})$/i.exec(seg);
    if (extMatch && idx === segs.length - 1) {
      const ext = extMatch[1].toLowerCase();
      if (ext === "pdf" || ext === "json" || ext === "csv" || ext === "tsv" || ext === "xml" || ext === "gz" || ext === "md") {
        return `*.${ext}`;
      }
    }
    if (UUID_RE.test(seg) || NUMERIC_ID_RE.test(seg) || ITEM_ID_RE.test(seg) || LONG_HEX_RE.test(seg)) {
      return ":id";
    }
    // Preserve static route segments (up to depth 3; collapse deeper dynamic slugs)
    return idx < 3 ? seg.toLowerCase() : "*";
  });

  const pathPattern = `/${normalized.join("/")}`;
  return { origin, pathPattern, cacheKey: `${origin}|${pathPattern}` };
}

const DEFAULT_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes

export class AdaptiveRouter {
  private readonly cache = new Map<string, CachedCapability>();
  private readonly inflight = new Map<string, Promise<unknown>>();
  private readonly ttlMs: number;

  constructor(opts: { ttlMs?: number } = {}) {
    this.ttlMs = opts.ttlMs ?? DEFAULT_CACHE_TTL_MS;
  }

  /**
   * Coalesces concurrent cold-start probes for the same `(origin, pathPattern)` cacheKey
   * so N parallel requests share a single initial route discovery instead of escalating N times.
   */
  coalesceProbe<T>(url: string, probe: () => Promise<T>): Promise<T> {
    const { cacheKey } = derivePathPattern(url);
    const existing = this.inflight.get(cacheKey);
    if (existing) return existing as Promise<T>;
    const p = probe().finally(() => {
      if (this.inflight.get(cacheKey) === p) this.inflight.delete(cacheKey);
    });
    this.inflight.set(cacheKey, p);
    return p;
  }

  decide(req: RouteRequest): RouteDecision {
    const { pathPattern, cacheKey } = derivePathPattern(req.url);
    const disableFastHttp = req.disableFastHttp ?? process.env.HASAT_DISABLE_FAST_HTTP === "1";
    const disableProtocolNative = req.disableProtocolNative ?? process.env.HASAT_DISABLE_PROTOCOL_NATIVE === "1";
    const disableCache = req.disableAdaptiveCache ?? process.env.HASAT_DISABLE_ADAPTIVE_CACHE === "1";
    const mode = req.mode ?? "read";

    // 1. User-consent Chrome session / explicit browser:"chrome" ALWAYS delegates to Chrome
    if (req.browser === "chrome" || req.useSession) {
      return {
        lane: "chrome_session",
        cacheKey,
        pathPattern,
        fromCache: false,
        reason: req.useSession ? "use_session_consent" : "explicit_chrome_browser",
      };
    }

    // 2. S5 structured modes (json / shopify) NEVER need Chromium when no Chrome session is requested
    if (mode === "json" || mode === "shopify") {
      return {
        lane: "structured_direct",
        cacheKey,
        pathPattern,
        fromCache: false,
        reason: `zero_chromium_${mode}_mode`,
      };
    }

    // 3. Interactive browser-only modes (maps, api network capture)
    if (mode === "maps" || mode === "api") {
      return {
        lane: "browser",
        cacheKey,
        pathPattern,
        fromCache: false,
        reason: `mode_${mode}_requires_browser`,
      };
    }

    // 4. Ablation: fast HTTP disabled -> route directly to headless browser
    if (disableFastHttp && !req.noBrowser) {
      return {
        lane: "browser",
        cacheKey,
        pathPattern,
        fromCache: false,
        reason: "ablation_disable_fast_http",
      };
    }

    // 5. File-extension fast paths (PDF, Markdown-native, structured feeds)
    const pathname = new URL(req.url).pathname.toLowerCase();
    if (pathname.endsWith(".pdf")) {
      return { lane: "pdf_direct", cacheKey, pathPattern, fromCache: false, reason: "pdf_extension" };
    }
    if (!disableProtocolNative && (pathname.endsWith(".md") || pathname.endsWith("/llms.txt") || pathname === "/llms.txt")) {
      return { lane: "protocol_native", cacheKey, pathPattern, fromCache: false, reason: "markdown_native_extension" };
    }
    if (/\.(?:json|csv|tsv|rss|atom|xml|xml\.gz)$/i.test(pathname)) {
      return { lane: "structured_direct", cacheKey, pathPattern, fromCache: false, reason: "structured_feed_extension" };
    }

    // 6. Path-pattern capability cache lookup (NOT origin-only!)
    if (!disableCache) {
      const hit = this.cache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        if (hit.lane === "browser" && req.noBrowser) {
          return { lane: "fast_http", cacheKey, pathPattern, fromCache: false, reason: "no_browser_flag_overrides_cache" };
        }
        return { lane: hit.lane, cacheKey, pathPattern, fromCache: true, reason: `cached:${hit.signal}` };
      }
      if (hit) this.cache.delete(cacheKey);
    }

    // 7. Default for document/text/read/details: try fast HTTP (+ protocol-native negotiation) first
    if (mode === "read" || mode === "fetch" || mode === "text" || mode === "details" || mode === "contacts" || mode === "images") {
      return {
        lane: "fast_http",
        cacheKey,
        pathPattern,
        fromCache: false,
        reason: "default_fast_http_probe",
      };
    }

    // list mode: default browser (unless caller explicitly wants fast HTTP)
    return {
      lane: req.noBrowser ? "fast_http" : "browser",
      cacheKey,
      pathPattern,
      fromCache: false,
      reason: `mode_${mode}_default`,
    };
  }

  /** Record observed response signals for `(origin, pathPattern)` so subsequent calls route in 0 probes. */
  recordOutcome(url: string, lane: ExecutionLane, signal: string, disableCache?: boolean): void {
    const off = disableCache ?? process.env.HASAT_DISABLE_ADAPTIVE_CACHE === "1";
    if (off) return;
    const { cacheKey } = derivePathPattern(url);
    const now = Date.now();
    this.cache.set(cacheKey, {
      lane,
      signal,
      observedAt: now,
      expiresAt: now + this.ttlMs,
    });
  }

  inspect(url: string): CachedCapability | undefined {
    const { cacheKey } = derivePathPattern(url);
    const hit = this.cache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit;
    return undefined;
  }

  clear(): void {
    this.cache.clear();
  }

  get size(): number {
    return this.cache.size;
  }
}
