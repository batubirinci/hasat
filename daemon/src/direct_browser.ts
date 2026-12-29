import { lookup } from "node:dns/promises";
import { existsSync, readFileSync, statSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import type { Browser, BrowserContext, CDPSession, Page, Response } from "playwright";
import {
  CAPTURE_WINDOW_MS,
  DEFAULT_DELAYS,
  DEFAULT_TEXT,
  SOCIAL_PLATFORMS,
  cellText,
  classifyHttpResponse,
  flatten,
  getPath,
  isHtmlRobotsPayload,
  isObj,
  itemRow,
  leftBehind,
  pageBlocked,
  pageKind,
  pageRow,
  parseFilter,
  parseRobots,
  robotsDecision,
  structuredNote,
  type Candidate,
  type CaptureAction,
  type CaptureResult,
  type ContactsOptions,
  type CssField,
  type DetailsStep,
  type DetectReply,
  type Endpoint,
  type Field,
  type ImagesOptions,
  type PageFacts,
  type PageInfo,
  type PathField,
  type PreAction,
  type RareField,
  type RemoteJob,
  type RemotePagination,
  type Row,
  type RunEnd,
  type SelectorSet,
  type SessionCookie,
  type StopReason,
  type TextOptions,
} from "@hasat/shared";
import { env, type Config } from "./config";
import {
  BrowserUnavailableError,
  applyClientHints,
  launchDirectBrowser,
  toBrowserUnavailableError,
  toPlaywrightCookie,
  useMv3Headless,
  type DirectBrowserHandle,
} from "./headless";
import type { RunEvent } from "./hub";
import { fastHttpFetch, FastHttpError } from "./fast_http";
import { wrapUntrustedContent } from "./ipi_sanitize";
import {
  classifyAndScorePayload,
  parseStructuredPayloadBody,
  synthesizePayloadMarkdown,
  type ScoredPayload,
} from "./payload_markdown";
import { privateAddress, startAllowsPrivate } from "./sitemap";

// ---------------------------------------------------------------------------
// Ablation & feature flags
// ---------------------------------------------------------------------------

/** True when direct Playwright fast-path is disabled (ablation or explicit MV3 fallback). */
export const isDirectBrowserDisabled = (): boolean => useMv3Headless();

/** True when selective resource blocking is disabled (ablation flag HASAT_DISABLE_RESOURCE_BLOCK=1). */
export const isResourceBlockingDisabled = (): boolean => env("DISABLE_RESOURCE_BLOCK") === "1";

/** True when warm single-tenant anonymous BrowserContext pooling is disabled (ablation flag HASAT_DISABLE_CONTEXT_POOL=1). */
export const isContextPoolDisabled = (): boolean => env("DISABLE_CONTEXT_POOL") === "1";

/** Modes that direct_browser.ts executes natively on headless Chromium. */
const DIRECT_MODES = new Set<RemoteJob["mode"]>(["details", "list", "api", "contacts", "images"]);

/** Whether direct_browser.ts can handle this RemoteJob under current flags. */
export function canDirectHandle(job: RemoteJob): boolean {
  if (isDirectBrowserDisabled()) return false;
  if (!DIRECT_MODES.has(job.mode)) return false;
  // Maps place details (retry_failed_from a Maps run) stay on Chrome/MV3 where Maps heuristics live
  if (job.mode === "details" && job.steps?.some((s) => s.kind === "action" && s.action === "google_maps")) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Concurrency Semaphore
// ---------------------------------------------------------------------------

class Semaphore {
  private active = 0;
  private peak = 0;
  private readonly queue: { resolve: () => void; reject: (e: Error) => void; cleanup?: () => void }[] = [];

  constructor(private readonly max: number) {}

  get stats() {
    return { active: this.active, queued: this.queue.length, peakActive: this.peak, max: this.max };
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw new Error("aborted");
    if (this.active < this.max) {
      this.active++;
      if (this.active > this.peak) this.peak = this.active;
      return this.makeRelease();
    }
    await new Promise<void>((resolve, reject) => {
      const entry: { resolve: () => void; reject: (e: Error) => void; cleanup?: () => void } = { resolve, reject };
      if (signal) {
        const onAbort = () => {
          const i = this.queue.indexOf(entry);
          if (i >= 0) this.queue.splice(i, 1);
          reject(new Error("aborted"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        entry.cleanup = () => signal.removeEventListener("abort", onAbort);
      }
      this.queue.push(entry);
    });
    this.active++;
    if (this.active > this.peak) this.peak = this.active;
    return this.makeRelease();
  }

  private makeRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active = Math.max(0, this.active - 1);
      const next = this.queue.shift();
      if (next) {
        next.cleanup?.();
        next.resolve();
      }
    };
  }
}

// ---------------------------------------------------------------------------
// DNS-time SSRF & Protocol Guard
// ---------------------------------------------------------------------------

const METADATA_HOSTS = new Set(["metadata.google.internal", "metadata.goog", "169.254.169.254", "fd00:ec2::254"]);
const isMetadataIp = (ip: string): boolean => {
  const norm = ip.replace(/^::ffff:/i, "").toLowerCase();
  return (
    norm.startsWith("169.254.") ||
    norm.startsWith("a9fe:") ||
    norm.startsWith("fe80:") ||
    norm === "0.0.0.0" ||
    norm === "0:0" ||
    norm === "::" ||
    norm === "fd00:ec2::254"
  );
};

const isSameStartHost = (startBare: string, host: string): boolean =>
  host === startBare || (startBare === "localhost" && host === "127.0.0.1") || (startBare === "127.0.0.1" && host === "localhost");

const DNS_TTL_MS = 30_000;
const dnsCache = new Map<string, { ips: string[]; expiresAt: number }>();

async function resolveHostIps(host: string): Promise<string[]> {
  const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (isIP(bare)) return [bare];
  const now = Date.now();
  const cached = dnsCache.get(bare);
  if (cached && cached.expiresAt > now) return cached.ips;
  const addrs = await lookup(bare, { all: true });
  const ips = addrs.map((a) => a.address);
  dnsCache.set(bare, { ips, expiresAt: now + DNS_TTL_MS });
  if (dnsCache.size > 512) {
    const first = dnsCache.keys().next().value;
    if (first !== undefined) dnsCache.delete(first);
  }
  return ips;
}

export type SsrfCheckResult = { allowed: true } | { allowed: false; reason: string; code: "protocol_blocked" | "ssrf_blocked" };

/**
 * Validate a URL against protocol allow-list (http/https only for navigations; http/https/ws/wss + data/blob for subresources)
 * and DNS-time SSRF rules.
 * Cloud metadata / link-local IPs (169.254.0.0/16, fe80::/10, 0.0.0.0) are ALWAYS blocked, even from local start URLs.
 * Public start URLs cannot navigate or fetch any private/loopback/CGNAT/unique-local address.
 * Local/intranet start URLs (e.g. 127.0.0.1 in local dev) may reach their own host and public hosts, not other private hosts.
 */
export async function checkRequestTarget(rawUrl: string, startHost: string, isNavigation: boolean): Promise<SsrfCheckResult> {
  if (rawUrl === "about:blank") return { allowed: true };
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return { allowed: false, reason: `invalid URL: ${rawUrl}`, code: "protocol_blocked" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    if (!isNavigation && (u.protocol === "data:" || u.protocol === "blob:")) return { allowed: true };
    if (isNavigation || (u.protocol !== "ws:" && u.protocol !== "wss:")) {
      return { allowed: false, reason: `blocked non-http(s) protocol ${u.protocol}`, code: "protocol_blocked" };
    }
  }
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const startBare = startHost.replace(/^\[|\]$/g, "").toLowerCase();
  if (METADATA_HOSTS.has(host) || (isIP(host) && isMetadataIp(host))) {
    return { allowed: false, reason: `ssrf_blocked: metadata/link-local host ${host} is forbidden`, code: "ssrf_blocked" };
  }
  const startIsPrivate = startAllowsPrivate(startBare);
  const sameStartHost = isSameStartHost(startBare, host);
  let ips: string[];
  try {
    ips = await resolveHostIps(host);
  } catch {
    // Let Chromium report standard DNS resolution failure if host doesn't resolve
    return { allowed: true };
  }
  for (const ip of ips) {
    if (isMetadataIp(ip)) {
      return { allowed: false, reason: `ssrf_blocked: ${host} resolved to forbidden link-local/metadata IP ${ip}`, code: "ssrf_blocked" };
    }
    if (privateAddress(ip)) {
      if (!startIsPrivate || !sameStartHost) {
        return { allowed: false, reason: `ssrf_blocked: ${host} resolved to private address ${ip}`, code: "ssrf_blocked" };
      }
    }
  }
  return { allowed: true };
}

export function assertHttpUrl(url: string): URL {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`Invalid URL: ${url}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error(`Unsupported URL protocol ${u.protocol}: only http: and https: are allowed`);
  }
  return u;
}

// ---------------------------------------------------------------------------
// Selective Resource Blocking (Counterexample #1 of H_2 + Ablation Flag)
// ---------------------------------------------------------------------------

export type DirectMode = "text" | "details" | "list" | "detect_lists" | "api" | "capture_api" | "contacts" | "images";

const TRACKER_HOST = /(?:^|\.)(?:google-analytics\.com|googletagmanager\.com|doubleclick\.net|googlesyndication\.com|hotjar\.com|segment\.io|segment\.com|mixpanel\.com|amplitude\.com|fullstory\.com|intercom\.io|connect\.facebook\.net|clarity\.ms|sentry\.io|newrelic\.com|nr-data\.net|datadoghq\.com)$/i;

/**
 * Native Chromium `Network.setBlockedURLs` patterns (zero Node↔Chromium IPC overhead!).
 * Blocks heavy media, webfonts, and analytics/telemetry trackers without touching JS, CSS, XHR/fetch, or images.
 */
export const NATIVE_BLOCKED_URL_PATTERNS: readonly string[] = [
  "*.mp4",
  "*.webm",
  "*.avi",
  "*.mov",
  "*.mp3",
  "*.wav",
  "*.ogg",
  "*.woff",
  "*.woff2",
  "*.ttf",
  "*.otf",
  "*.eot",
  "*google-analytics.com*",
  "*googletagmanager.com*",
  "*doubleclick.net*",
  "*googlesyndication.com*",
  "*hotjar.com*",
  "*segment.io*",
  "*segment.com*",
  "*mixpanel.com*",
  "*amplitude.com*",
  "*fullstory.com*",
  "*intercom.io*",
  "*connect.facebook.net*",
  "*clarity.ms*",
  "*sentry.io*",
  "*newrelic.com*",
  "*nr-data.net*",
  "*datadoghq.com*",
];

/**
 * URL patterns to block natively inside Chromium via CDP `Network.setBlockedURLs` (zero IPC cost).
 * Returns empty array when `HASAT_DISABLE_RESOURCE_BLOCK=1` or `mode === "images"`.
 */
export function getBlockedUrlPatterns(mode: DirectMode): string[] {
  if (isResourceBlockingDisabled() || mode === "images") return [];
  return [...NATIVE_BLOCKED_URL_PATTERNS];
}

/**
 * Decide whether to block a subresource request for performance/RSS savings.
 * - NEVER blocks when `HASAT_DISABLE_RESOURCE_BLOCK=1` (ablation).
 * - NEVER blocks in `images` mode (images + CSS must load in full).
 * - NEVER blocks `stylesheet` in ANY mode (preserves CSS layout, IntersectionObserver pagination, and getComputedStyle IPI pruning!).
 * - Blocks heavy `media`, `font`, analytics trackers, and (outside `images` mode) `image` assets.
 */
export function shouldBlockResource(mode: DirectMode, resourceType: string, requestUrl: string): boolean {
  if (isResourceBlockingDisabled()) return false;
  if (mode === "images") return false;
  if (resourceType === "document" || resourceType === "script" || resourceType === "xhr" || resourceType === "fetch" || resourceType === "stylesheet") {
    if (resourceType === "script" || resourceType === "xhr" || resourceType === "fetch") {
      try {
        if (TRACKER_HOST.test(new URL(requestUrl).hostname)) return true;
      } catch {
        // ignore
      }
    }
    return false;
  }
  if (resourceType === "media" || resourceType === "font" || resourceType === "image") return true;
  if (resourceType === "ping" || resourceType === "beacon") return true;
  try {
    if (TRACKER_HOST.test(new URL(requestUrl).hostname)) return true;
  } catch {
    // ignore
  }
  return false;
}

// ---------------------------------------------------------------------------
// Built-in RFC 9309 Robots.txt Check + Cache (injectable override for Wave 2)
// ---------------------------------------------------------------------------

export type RobotsVerdict = { allowed: boolean; rule?: string; crawlDelayMs?: number; reason?: string };
export type RobotsChecker = (url: string, signal?: AbortSignal) => Promise<RobotsVerdict>;

const ROBOTS_CACHE_TTL_MS = 5 * 60_000;
const ROBOTS_ERROR_TTL_MS = 15_000;
const ROBOTS_FETCH_TIMEOUT_MS = 8_000;
type DefaultRobotsCacheEntry =
  | { status: "ok" | "missing"; rules: ReturnType<typeof parseRobots> | null; expiresAt: number }
  | { status: "unreachable"; error: string; expiresAt: number };

const robotsCache = new Map<string, DefaultRobotsCacheEntry>();

/** Clear standalone DirectBrowser robots.txt cache (useful for deterministic unit tests). */
export function clearDefaultRobotsCache(): void {
  robotsCache.clear();
}

/**
 * Standalone RFC 9309 robots.txt checker used when `createDirectBrowser()` is called without an injected `RobotsCache`.
 * Strictly fail-closed on HTTP 5xx, network/timeout errors, and SSRF violations, and uses `fastHttpFetch` so every
 * redirect hop undergoes manual DNS-time SSRF validation (never raw `fetch(..., { redirect: "follow" })`).
 */
export async function defaultRobotsCheck(url: string, signal?: AbortSignal): Promise<RobotsVerdict> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { allowed: false, reason: `robots.txt unreachable (invalid URL: ${url}) — every page counts as disallowed` };
  }
  if (signal?.aborted) {
    return { allowed: false, reason: "robots.txt unreachable (aborted) — every page counts as disallowed" };
  }
  const origin = u.origin;
  const now = Date.now();
  const cached = robotsCache.get(origin);
  if (cached && cached.expiresAt > now) {
    if (cached.status === "unreachable") {
      return { allowed: false, reason: cached.error };
    }
    if (cached.status === "missing" || !cached.rules) return { allowed: true };
    const d = robotsDecision(cached.rules, url);
    return d.allowed
      ? { allowed: true, crawlDelayMs: d.crawlDelayMs }
      : { allowed: false, rule: d.rule, reason: `robots.txt disallows ${u.pathname} (${d.rule}) — pass respect_robots: false (with robots_reason) only if the user takes responsibility` };
  }

  const robotsUrl = `${origin}/robots.txt`;
  const ssrf = await checkRequestTarget(robotsUrl, u.hostname, true);
  if (!ssrf.allowed) {
    return { allowed: false, reason: ssrf.reason };
  }

  try {
    const res = await fastHttpFetch(robotsUrl, {
      timeoutMs: ROBOTS_FETCH_TIMEOUT_MS,
      maxBytes: 512 * 1024,
      disableProtocolNative: true,
      userAgent: "hasat",
    });

    if (res.status >= 200 && res.status <= 299) {
      const text = (res.text ?? "").slice(0, 512 * 1024);
      const rules = isHtmlRobotsPayload(text) ? [] : parseRobots(text);
      robotsCache.set(origin, { status: "ok", rules, expiresAt: now + ROBOTS_CACHE_TTL_MS });
      const d = robotsDecision(rules, url);
      return d.allowed
        ? { allowed: true, crawlDelayMs: d.crawlDelayMs }
        : { allowed: false, rule: d.rule, reason: `robots.txt disallows ${u.pathname} (${d.rule}) — pass respect_robots: false (with robots_reason) only if the user takes responsibility` };
    }

    // Per RFC 9309 §2.3.1.3: 4xx (including 404/410) means unavailable -> allow all
    if (res.status >= 400 && res.status <= 499) {
      robotsCache.set(origin, { status: "missing", rules: null, expiresAt: now + ROBOTS_CACHE_TTL_MS });
      return { allowed: true };
    }

    // Per RFC 9309 §2.3.1.4: 5xx or unexpected non-2xx/4xx -> fail CLOSED (short negative TTL avoids poisoning slow origins)
    const reason = `robots.txt unreachable (HTTP ${res.status}) — every page counts as disallowed`;
    robotsCache.set(origin, { status: "unreachable", error: reason, expiresAt: now + ROBOTS_ERROR_TTL_MS });
    return { allowed: false, reason };
  } catch (err) {
    if (err instanceof FastHttpError && err.code === "ssrf_blocked") {
      return { allowed: false, reason: `ssrf_blocked: ${err.message}` };
    }
    const msg = err instanceof Error ? err.message : String(err);
    const reason = `robots.txt unreachable (${msg}) — every page counts as disallowed`;
    robotsCache.set(origin, { status: "unreachable", error: reason, expiresAt: now + ROBOTS_ERROR_TTL_MS });
    return { allowed: false, reason };
  }
}

// ---------------------------------------------------------------------------
// Content Bridge: Reuse Hasat's Proven extension/dist/content.js Core Extractors
// ---------------------------------------------------------------------------

const BRIDGE_SYMBOL_KEY = "hasat.direct.bridge";
const contentScriptCache = new Map<string, { mtimeMs: number; wrapped: string }>();

function loadWrappedContentScript(extensionDir: string): string {
  const file = join(extensionDir, "content.js");
  if (!existsSync(file)) {
    throw new Error(`extension content bundle not found at ${file} — run npm run build`);
  }
  const mtimeMs = statSync(file).mtimeMs;
  const cached = contentScriptCache.get(file);
  if (cached && cached.mtimeMs === mtimeMs) return cached.wrapped;
  const source = readFileSync(file, "utf8");
  // Wrap content.js in a lexical IIFE so it never pollutes window.chrome or window.setTimeout.
  // When skipWait is true (after our event-driven readiness has already settled), turn waitForContent's
  // 400ms fixed sleep into 0ms while keeping all other timeouts (e.g. images measure 3000ms) intact.
  const wrapped = `(() => {
    const KEY = Symbol.for(${JSON.stringify(BRIDGE_SYMBOL_KEY)});
    if (window[KEY]) return;
    let _listener = null;
    let _skipWait = false;
    const _origSetTimeout = window.setTimeout.bind(window);
    const chrome = {
      runtime: {
        sendMessage: () => Promise.resolve(),
        onMessage: { addListener: (fn) => { _listener = fn; } },
      },
    };
    const setTimeout = (cb, ms, ...rest) => _origSetTimeout(cb, _skipWait && ms === 400 ? 0 : ms, ...rest);
    ${source}
    window[KEY] = (msg, opts) => new Promise((resolve, reject) => {
      if (!_listener) return reject(new Error("hasat direct bridge listener not registered"));
      const prev = _skipWait;
      _skipWait = !!(opts && opts.skipWait);
      try {
        _listener(msg, {}, (res) => {
          _skipWait = prev;
          if (res && typeof res === "object" && "error" in res && typeof res.error === "string" && Object.keys(res).length === 1) {
            reject(new Error(res.error));
          } else {
            resolve(res);
          }
        });
      } catch (err) {
        _skipWait = prev;
        reject(err);
      }
    });
  })();`;
  contentScriptCache.set(file, { mtimeMs, wrapped });
  return wrapped;
}

async function ensureContentBridge(page: Page, extensionDir: string): Promise<void> {
  const already = await page.evaluate(
    `Boolean(window[Symbol.for(${JSON.stringify(BRIDGE_SYMBOL_KEY)})])`,
  );
  if (already) return;
  const wrapped = loadWrappedContentScript(extensionDir);
  // Evaluating as a string uses CDP Runtime.evaluate, which bypasses page Content-Security-Policy!
  await page.evaluate(wrapped);
}

async function callContent<T>(page: Page, extensionDir: string, msg: Record<string, unknown>, skipWait = true): Promise<T> {
  await ensureContentBridge(page, extensionDir);
  try {
    return (await page.evaluate(
      ([key, payload, fast]) => {
        const fn = (globalThis as Record<symbol, ((m: unknown, o?: { skipWait?: boolean }) => Promise<unknown>) | undefined>)[Symbol.for(key)];
        if (!fn) throw new Error("hasat direct bridge unavailable");
        return fn(payload, { skipWait: fast });
      },
      [BRIDGE_SYMBOL_KEY, msg, skipWait] as const,
    )) as T;
  } catch (e) {
    if (e instanceof Error && /^page\.evaluate:\s*/.test(e.message)) {
      const cleaned = e.message.replace(/^page\.evaluate:\s*(?:Error:\s*)?/, "").split("\n")[0].trim();
      throw new Error(cleaned);
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Event-Driven Readiness (Replaces 400-8000ms Blind Polling!)
// ---------------------------------------------------------------------------

type FlightTracker = {
  pending(): number;
  lastActivityAt(): number;
  dispose(): void;
};

function trackPageNetwork(page: Page): FlightTracker {
  const inFlight = new Set<unknown>();
  let lastAt = Date.now();
  const isDynamic = (t: string) => t === "xhr" || t === "fetch" || t === "script";
  const onReq = (req: { resourceType(): string }) => {
    if (isDynamic(req.resourceType())) {
      inFlight.add(req);
      lastAt = Date.now();
    }
  };
  const onDone = (req: unknown) => {
    if (inFlight.delete(req)) lastAt = Date.now();
  };
  page.on("request", onReq);
  page.on("requestfinished", onDone);
  page.on("requestfailed", onDone);
  return {
    pending: () => inFlight.size,
    lastActivityAt: () => lastAt,
    dispose() {
      page.off("request", onReq);
      page.off("requestfinished", onDone);
      page.off("requestfailed", onDone);
      inFlight.clear();
    },
  };
}

/**
 * Event-driven readiness:
 * - Exits in ~12ms (zero added latency) when DOM already has meaningful visible text (>= 35 words),
 *   no loading/spinner skeleton, and zero pending XHR/fetch/script requests.
 * - When DOM still looks like an empty SPA shell / loading skeleton (< 30 words, spinner/loading indicator,
 *   known SPA mount container without content, or active in-flight XHR/fetch/script), waits up to ~3.5s
 *   for `load` + in-flight XHR/fetch requests + DOM mutations to populate real content (e.g. Swagger UI, React CSR).
 */
async function waitForPageReady(
  page: Page,
  tracker: FlightTracker,
  opts: { maxWaitMs?: number; quietMs?: number; mode?: DirectMode; signal?: AbortSignal; hasAuthoritativePayload?: () => boolean } = {},
): Promise<void> {
  const maxWaitMs = opts.maxWaitMs ?? 3500;
  const quietMs = opts.quietMs ?? 55;
  const start = Date.now();
  const deadline = start + maxWaitMs;

  const PROBE_EXPR = `(() => {
    const body = document.body;
    const raw = (body && (body.innerText || body.textContent) || "").trim();
    const words = raw ? raw.split(/\\s+/).filter(Boolean).length : 0;
    const mainEl = document.querySelector("main, [role='main'], article");
    const hasMain = Boolean(mainEl);
    const mainRaw = mainEl ? ((mainEl.innerText || mainEl.textContent) || "").trim() : "";
    const mainWords = mainRaw ? mainRaw.split(/\\s+/).filter(Boolean).length : 0;
    const hasSpaMount = Boolean(document.querySelector("#root, #app, #__next, #__nuxt, [data-reactroot], [ng-app], [data-v-app], [id$='-ui'], [id$='-app'], [id$='-root']"));
    const spinnerSel = "[aria-busy='true'], .loading-container, .loading, .spinner, [class*='skeleton'], [data-testid='loading']";
    const hasSpinner = Boolean(document.querySelector(spinnerSel));
    const mainSpinner = Boolean(mainEl && mainEl.querySelector(spinnerSel));
    const loadingRe = /\\b(?:loading|please wait|initializing|fetching)\\b/i;
    const loadingText = words < 30 && loadingRe.test(raw);
    const mainLoadingText = hasMain && mainWords < 25 && loadingRe.test(mainRaw);
    const mainThin = hasMain && (mainWords < 25 || mainLoadingText || (mainWords < 40 && mainSpinner));
    const hasLoading = (words < 30 && hasSpinner) || loadingText || mainLoadingText || (mainWords < 40 && mainSpinner);
    const emptyShell = (words < 30 || mainThin) && (hasSpaMount || Boolean(document.querySelector("noscript")) || raw.length < 80 || (hasMain && mainRaw.length < 80));
    const mutAgoMs = typeof window.__hasatMutAt === "number" ? performance.now() - window.__hasatMutAt : 9999;
    const readyState = document.readyState;
    return { len: raw.length, words, hasMain, mainWords, mainThin, hasSpaMount, hasLoading, emptyShell, mutAgoMs, readyState };
  })()`;

  type ProbeSnap = {
    len: number;
    words: number;
    hasMain: boolean;
    mainWords: number;
    mainThin: boolean;
    hasSpaMount: boolean;
    hasLoading: boolean;
    emptyShell: boolean;
    mutAgoMs: number;
    readyState: string;
  };
  const fallbackSnap: ProbeSnap = {
    len: 0,
    words: 0,
    hasMain: false,
    mainWords: 0,
    mainThin: false,
    hasSpaMount: false,
    hasLoading: false,
    emptyShell: false,
    mutAgoMs: 9999,
    readyState: "complete",
  };

  // Fast exit: populated page (and populated primary content area if present) with no loading skeleton and zero in-flight scripts/XHR
  const initial = (await page.evaluate(PROBE_EXPR).catch(() => fallbackSnap)) as ProbeSnap;
  if (initial.words >= 35 && !initial.mainThin && !initial.hasLoading && !initial.emptyShell && tracker.pending() === 0 && opts.mode !== "capture_api") {
    await new Promise((r) => setTimeout(r, 12));
    if (tracker.pending() === 0) return;
  }

  // Install lightweight in-page MutationObserver to detect DOM hydration & stabilization
  await page
    .evaluate(`(() => {
      window.__hasatMutAt = performance.now();
      window.__hasatMutCount = 0;
      if (window.__hasatObserver && typeof window.__hasatObserver.disconnect === "function") {
        window.__hasatObserver.disconnect();
      }
      const target = document.body || document.documentElement;
      if (!target) return;
      const obs = new MutationObserver((muts) => {
        for (const m of muts) {
          if (m.addedNodes.length || m.type === "characterData") {
            window.__hasatMutAt = performance.now();
            window.__hasatMutCount = Number(window.__hasatMutCount || 0) + 1;
            break;
          }
        }
      });
      obs.observe(target, { childList: true, subtree: true, characterData: true });
      window.__hasatObserver = obs;
    })()`)
    .catch(() => {});

  try {
    const isPopulated = (s: ProbeSnap) => s.words >= 30 && !s.hasLoading && !s.mainThin;
    let sawContent = isPopulated(initial);
    let emptyQuietSince = !sawContent && tracker.pending() === 0 ? Date.now() : 0;
    let payloadReadySince = 0;

    while (Date.now() < deadline && !opts.signal?.aborted) {
      await new Promise((r) => setTimeout(r, 25));
      if (opts.signal?.aborted) break;
      const snap = (await page.evaluate(PROBE_EXPR).catch(() => fallbackSnap)) as ProbeSnap;

      const netPending = tracker.pending();
      const netQuietMs = Date.now() - tracker.lastActivityAt();

      if (isPopulated(snap)) sawContent = true;

      // H_11 structural early-exit: authoritative structured XHR/fetch payload already captured while DOM stays thin/loading.
      // Give fast DOM renderers a 120ms grace window; if DOM is still thin/loading (< 80 words or thin <main>), exit immediately and synthesize Markdown from payload!
      if ((snap.words < 80 || snap.hasLoading || snap.mainThin) && opts.hasAuthoritativePayload?.()) {
        if (!payloadReadySince) payloadReadySince = Date.now();
        if (Date.now() - payloadReadySince >= 120) return;
      } else {
        payloadReadySince = 0;
      }

      // Populated content settled and no active XHR/fetch/script
      if (sawContent && !snap.hasLoading && !snap.mainThin && netPending === 0 && snap.mutAgoMs >= quietMs && netQuietMs >= quietMs && snap.readyState !== "loading") {
        // If SPA mount is present and readyState hasn't reached "complete" yet (e.g. window.onload bootstraps async XHR), wait briefly for load
        const contentWords = snap.hasMain ? snap.mainWords : snap.words;
        if (!snap.hasSpaMount || snap.readyState === "complete" || contentWords >= 50) return;
      }

      // If page (or primary <main> container) stays thin/empty with no active network requests after document finished loading, avoid stalling the full budget
      if ((!sawContent || snap.mainThin) && netPending === 0 && snap.readyState === "complete") {
        if (!emptyQuietSince) emptyQuietSince = Date.now();
        // Give SPA shells / loading indicators longer to trigger post-onload XHR (1200ms); genuinely short static pages exit at 350ms
        const emptyCapMs = snap.hasSpaMount || snap.hasLoading ? 1200 : 350;
        if (Date.now() - emptyQuietSince >= emptyCapMs && snap.mutAgoMs >= 250) return;
      } else {
        emptyQuietSince = 0;
      }
    }
  } finally {
    await page
      .evaluate(`(() => {
        if (window.__hasatObserver && typeof window.__hasatObserver.disconnect === "function") {
          window.__hasatObserver.disconnect();
        }
        delete window.__hasatObserver;
      })()`)
      .catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// IPI-Safe, Zero-`new Set`, Stack-Safe Structural Markdown Extractor (In-Page)
// ---------------------------------------------------------------------------

export type ExtractedDomMarkdown = {
  title: string;
  text: string;
  word_count: number;
  pageWords: number;
  metadata: Record<string, string>;
};

const BIDI_AND_ZW = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u00AD]|\uDB40[\uDC00-\uDC7F]/g;

/** Strip Unicode BiDi overrides, zero-width steganography, soft-hyphen, and Plane-14 Tag characters. */
export const stripHiddenUnicode = (s: string): string => s.replace(BIDI_AND_ZW, "");

/**
 * Extract structured CommonMark directly from the live rendered Chromium DOM:
 * - Evaluates real `window.getComputedStyle` to prune hidden IPI channels (`display:none`, `visibility:hidden`,
 *   `opacity < 0.05`, offscreen `left/top/right/bottom <= -999`, `text-indent <= -999`, `clip: rect(0,0,0,0)`,
 *   `clip-path: inset(>=50% / sum >= 95%)`, `circle(0)`, `polygon(0 0,...)`, `rect(0...)`, `font-size < 1px`,
 *   `transform: scale(0)`, zero rendered area with `overflow:hidden` / `clip-path`, `sr-only`/`visually-hidden`,
 *   same fg/bg color via ancestor effective-background walk with RGB Euclidean distance < 15, `[hidden]`, `[aria-hidden="true"]`).
 * - Drops `<script>`, `<style>`, `<noscript>`, `<template>`, `<iframe>`, `<svg>` (namespace-case-insensitive via `.toLowerCase()`), `<canvas>`, `<form>`, `<button>`, `<select>`, and comments.
 * - Never emits untrusted `alt` or `aria-label` strings as prose (blocks img alt / aria-label IPI channels).
 * - Iterative (non-recursive) stack walker: safe on 600+ deep DOMs without RangeError.
 * - Preserves headings, fenced code blocks with language tags, GFM tables, lists, blockquotes, inline links.
 * - ZERO `new Set` line deduplication corruption!
 */
const IN_PAGE_MARKDOWN_EXTRACTOR = String.raw`((opts) => {
  const NOISE_TAGS = new Set(["script", "style", "noscript", "template", "iframe", "svg", "desc", "metadata", "canvas", "form", "button", "select", "textarea", "input", "object", "embed", "audio", "video", "source", "track", "map", "head", "meta", "link", "title"]);
  const NAV_TAGS = new Set(["nav", "header", "footer", "aside", "menu"]);
  const NAV_ROLES = new Set(["navigation", "banner", "contentinfo", "complementary"]);
  const AD_RE = /(?:^|[\s_-])(?:ads?|advert\w*|sponsor\w*|promo\w*|banner|cookie[-_]?(?:banner|consent|notice|bar|modal|popup|wall|overlay|dialog|policy|preferences|settings)|newsletter|popup|share|social)(?:$|[\s_-])/i;
  const SR_RE = /(?:^|\s)(?:sr-only|visually-hidden|screen-reader-text|offscreen|visuallyhidden)(?:\s|$)/i;

  function parseRgba(c) {
    if (!c || c === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
    const comma = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(c.trim());
    if (comma) {
      return { r: parseFloat(comma[1]), g: parseFloat(comma[2]), b: parseFloat(comma[3]), a: comma[4] !== undefined ? parseFloat(comma[4]) : 1 };
    }
    const space = /^rgba?\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/i.exec(c.trim());
    if (space) {
      let a = 1;
      if (space[4] !== undefined) a = space[4].endsWith("%") ? parseFloat(space[4]) / 100 : parseFloat(space[4]);
      return { r: parseFloat(space[1]), g: parseFloat(space[2]), b: parseFloat(space[3]), a };
    }
    return null;
  }

  function effectiveBgColor(el, cs) {
    if (cs.backgroundImage && cs.backgroundImage !== "none") return null;
    const own = parseRgba(cs.backgroundColor);
    if (own && own.a > 0.05) return own;
    let cur = el.parentElement;
    while (cur) {
      const pcs = window.getComputedStyle(cur);
      if (pcs) {
        if (pcs.backgroundImage && pcs.backgroundImage !== "none") return null;
        const bg = parseRgba(pcs.backgroundColor);
        if (bg && bg.a > 0.05) return bg;
      }
      cur = cur.parentElement;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  }

  function hasDirectTextOrLeaf(el) {
    if (el.children.length === 0) return true;
    const kids = el.childNodes;
    for (let i = 0; i < kids.length; i++) {
      if (kids[i].nodeType === 3 && (kids[i].textContent || "").trim().length > 0) return true;
    }
    return false;
  }

  function isHiddenClipPath(cp) {
    if (!cp || cp === "none") return false;
    const lower = cp.toLowerCase();
    const inset = /inset\(\s*([^)]+)\)/.exec(lower);
    if (inset) {
      const parts = inset[1].split(/\s*round\b/)[0].trim().split(/\s+/);
      const pcts = parts.map((tok) => (tok.endsWith("%") ? parseFloat(tok) : tok === "0" || tok === "0px" ? 0 : NaN));
      if (pcts.length >= 1) {
        const [t, r = t, b = t, l = r] = pcts;
        if ((!Number.isNaN(t) && !Number.isNaN(b) && t + b >= 95) || (!Number.isNaN(l) && !Number.isNaN(r) && l + r >= 95)) return true;
      }
    }
    if (/circle\(\s*0(?:px|%|em|rem)?(?:\s|$|\))/i.test(lower)) return true;
    if (/ellipse\(\s*0(?:px|%|em|rem)?\s/i.test(lower) || /ellipse\(\s*[^,)]+\s+0(?:px|%|em|rem)?(?:\s|$|\))/i.test(lower)) return true;
    if (/polygon\(\s*0(?:px|%)?\s+0(?:px|%)?(?:\s*,\s*0(?:px|%)?\s+0(?:px|%)?)*\s*\)/i.test(lower)) return true;
    if (/rect\(\s*0(?:px|%)?[\s,]+0(?:px|%)?[\s,]+0(?:px|%)?[\s,]+0(?:px|%)?/i.test(lower)) return true;
    return false;
  }

  function isZeroScaleTransform(tf) {
    if (!tf || tf === "none") return false;
    const m2 = /^matrix\(\s*([^,]+),\s*([^,]+),\s*([^,]+),\s*([^,]+),/i.exec(tf);
    if (m2) {
      const sx = Math.hypot(parseFloat(m2[1]), parseFloat(m2[2]));
      const sy = Math.hypot(parseFloat(m2[3]), parseFloat(m2[4]));
      if (sx < 0.01 || sy < 0.01) return true;
    }
    const m3 = /^matrix3d\(\s*([^)]+)\)/i.exec(tf);
    if (m3) {
      const v = m3[1].split(",").map((x) => parseFloat(x));
      if (v.length === 16) {
        const sx = Math.hypot(v[0], v[1], v[2]);
        const sy = Math.hypot(v[4], v[5], v[6]);
        if (sx < 0.01 || sy < 0.01) return true;
      }
    }
    return false;
  }

  function isHiddenElement(el) {
    if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") return true;
    const cls = el.getAttribute("class") || "";
    if (cls && SR_RE.test(cls)) return true;
    const s = window.getComputedStyle(el);
    if (!s) return false;
    if (s.display === "none" || s.visibility === "hidden" || s.visibility === "collapse") return true;
    const op = parseFloat(s.opacity);
    if (!Number.isNaN(op) && op < 0.05) return true;
    const fs = parseFloat(s.fontSize);
    if (!Number.isNaN(fs) && fs < 1) return true;
    if (s.position === "absolute" || s.position === "fixed") {
      const left = parseFloat(s.left);
      const top = parseFloat(s.top);
      const right = parseFloat(s.right);
      const bottom = parseFloat(s.bottom);
      if (
        (!Number.isNaN(left) && left <= -999) ||
        (!Number.isNaN(top) && top <= -999) ||
        (!Number.isNaN(right) && right <= -999) ||
        (!Number.isNaN(bottom) && bottom <= -999)
      ) {
        return true;
      }
    }
    const ti = parseFloat(s.textIndent);
    if (!Number.isNaN(ti) && ti <= -999) return true;
    if (isZeroScaleTransform(s.transform)) return true;
    if (s.clip && /^rect\(\s*0(?:px)?\s*,?\s*0(?:px)?\s*,?\s*0(?:px)?\s*,?\s*0(?:px)?\s*\)$/i.test(s.clip.trim())) return true;
    if (isHiddenClipPath(s.clipPath)) return true;
    const hasClip = Boolean(s.clipPath && s.clipPath !== "none");
    if ((s.overflow === "hidden" && s.display !== "inline") || hasClip) {
      const rect = el.getBoundingClientRect();
      if (rect && (rect.width <= 1 || rect.height <= 1)) return true;
    }
    if (hasDirectTextOrLeaf(el)) {
      const fg = parseRgba(s.color);
      if (fg) {
        if (fg.a < 0.05) return true;
        const bg = effectiveBgColor(el, s);
        if (bg) {
          const dist = Math.hypot(fg.r - bg.r, fg.g - bg.g, fg.b - bg.b);
          if (dist < 15) return true;
        }
      }
    }
    return false;
  }

  function isNoiseElement(el, totalLen) {
    const tagLower = el.tagName.toLowerCase();
    if (NOISE_TAGS.has(tagLower)) return true;
    if (isHiddenElement(el)) return true;
    if (opts.removeNavigation) {
      if (NAV_TAGS.has(tagLower)) return true;
      const role = (el.getAttribute("role") || "").toLowerCase();
      if (role && NAV_ROLES.has(role)) return true;
    }
    if (opts.removeAds) {
      const idCls = ((el.getAttribute("class") || "") + " " + (el.id || "")).trim();
      if (idCls && AD_RE.test(idCls) && !el.querySelector("article, main, [role='main']") && (el.textContent ? el.textContent.length : 0) <= totalLen / 2) {
        return true;
      }
    }
    return false;
  }

  function iterativeText(rootEl) {
    const parts = [];
    const stack = [rootEl];
    while (stack.length) {
      const node = stack.pop();
      if (node.nodeType === 3) {
        const t = node.textContent || "";
        if (t) parts.push(t);
      } else if (node.nodeType === 1) {
        if (NOISE_TAGS.has(node.tagName.toLowerCase()) || isHiddenElement(node)) continue;
        const kids = node.childNodes;
        for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
      }
    }
    return parts.join(" ").replace(/\s+/g, " ").trim();
  }

  const body = document.body || document.documentElement;
  if (!body) return { title: document.title.trim(), text: "", pageWords: 0, metadata: {} };

  const wholePageText = iterativeText(body);
  const totalLen = wholePageText.length;
  const pageWords = wholePageText ? wholePageText.split(/\s+/).filter(Boolean).length : 0;

  function pickMain(root) {
    const candidates = [...root.querySelectorAll("main, article, [role='main']")].filter((e) => !isNoiseElement(e, totalLen));
    const mainEl = candidates.find((e) => e.tagName.toLowerCase() === "main" || e.getAttribute("role") === "main");
    if (mainEl && iterativeText(mainEl).length >= 120) return mainEl;
    if (candidates.length === 1 && iterativeText(candidates[0]).length >= 120) return candidates[0];
    if (candidates.length > 1) {
      let bestParent = candidates[0].parentElement;
      while (bestParent && bestParent !== root && !candidates.every((c) => bestParent.contains(c))) {
        bestParent = bestParent.parentElement;
      }
      if (bestParent && bestParent !== root && iterativeText(bestParent).length >= 120) return bestParent;
    }
    const scores = new Map();
    for (const p of root.querySelectorAll("p, pre, blockquote, li, td")) {
      if (isHiddenElement(p)) continue;
      const n = (p.textContent || "").trim().length;
      if (n < 25 || !p.parentElement) continue;
      scores.set(p.parentElement, (scores.get(p.parentElement) || 0) + n);
      const gp = p.parentElement.parentElement;
      if (gp && gp !== root) scores.set(gp, (scores.get(gp) || 0) + n / 2);
    }
    let best = root;
    let top = 0;
    for (const [el, s] of scores) {
      if (s > top && !isNoiseElement(el, totalLen)) {
        best = el;
        top = s;
      }
    }
    // Avoid collapsing multi-section dashboards/API explorers (e.g. Swagger UI) to one tiny paragraph container
    if (best !== root && totalLen >= 200 && iterativeText(best).length < totalLen * 0.35) return root;
    return best;
  }

  const mainRoot = pickMain(body);

  function serializeTable(table) {
    const rows = [...table.querySelectorAll("tr")].filter((tr) => tr.closest("table") === table && !isHiddenElement(tr));
    if (!rows.length) return "";
    // Preserve syntax-highlighted code tables (1-row gutter + <pre> layout wrappers used by Rouge/Pygments/etc.)
    if (rows.length === 1) {
      const cells = [...rows[0].children].filter((c) => {
        const ct = c.tagName.toLowerCase();
        return (ct === "th" || ct === "td") && !isHiddenElement(c);
      });
      if (cells.length <= 2) {
        const codeCell = cells.find((c) => c.querySelector("pre"));
        const pre = codeCell && codeCell.querySelector("pre");
        if (pre && !isHiddenElement(pre)) return serializePre(pre);
      }
    }
    const matrix = rows
      .map((tr) =>
        [...tr.children]
          .filter((c) => {
            const ct = c.tagName.toLowerCase();
            return (ct === "th" || ct === "td") && !isHiddenElement(c);
          })
          .map((cell) => iterativeText(cell).replace(/\|/g, "\\|").replace(/\r?\n/g, " ")),
      )
      .filter((r) => r.length > 0);
    if (!matrix.length) return "";
    const cols = Math.max(...matrix.map((r) => r.length));
    if (!cols) return "";
    const pad = (r) => [...r, ...Array(cols - r.length).fill("")];
    const header = "| " + pad(matrix[0]).join(" | ") + " |";
    const sep = "| " + Array(cols).fill("---").join(" | ") + " |";
    const bodyRows = matrix.slice(1).map((r) => "| " + pad(r).join(" | ") + " |");
    return "\n\n" + [header, sep, ...bodyRows].join("\n") + "\n\n";
  }

  function iterativeRawText(rootEl, preserveLineBlocks) {
    const parts = [];
    const stack = [{ kind: "node", node: rootEl }];
    const LINE_TAGS = new Set(["div", "p", "li", "tr"]);
    while (stack.length) {
      const frame = stack.pop();
      if (frame.kind === "nl") {
        const last = parts.length ? parts[parts.length - 1] : "";
        if (last && !last.endsWith("\n")) parts.push("\n");
        continue;
      }
      const node = frame.node;
      if (node.nodeType === 3) {
        const t = node.textContent || "";
        if (t) parts.push(t);
      } else if (node.nodeType === 1) {
        const tl = node.tagName.toLowerCase();
        if (NOISE_TAGS.has(tl) || isHiddenElement(node)) continue;
        if (preserveLineBlocks && tl === "br") {
          parts.push("\n");
          continue;
        }
        if (preserveLineBlocks && node !== rootEl && LINE_TAGS.has(tl)) {
          stack.push({ kind: "nl" });
        }
        const kids = node.childNodes;
        for (let i = kids.length - 1; i >= 0; i--) stack.push({ kind: "node", node: kids[i] });
      }
    }
    return parts.join("");
  }

  function serializePre(pre) {
    const codes = [...pre.querySelectorAll("code")].filter((c) => !isHiddenElement(c));
    const singleCode = codes.length === 1 ? codes[0] : null;
    const parent = pre.parentElement;
    const dataLang =
      (singleCode && (singleCode.getAttribute("data-language") || singleCode.getAttribute("data-lang"))) ||
      pre.getAttribute("data-language") ||
      pre.getAttribute("data-lang") ||
      (parent && (parent.getAttribute("data-language") || parent.getAttribute("data-lang"))) ||
      "";
    const cls =
      ((singleCode && singleCode.getAttribute("class")) || "") +
      " " +
      (pre.getAttribute("class") || "") +
      " " +
      ((parent && parent.getAttribute("class")) || "");
    const langMatch = /(?:language-|lang-)([a-z0-9_+#.-]+)/i.exec(cls);
    const lang = (dataLang.trim() || (langMatch ? langMatch[1] : "")).replace(/[^a-z0-9_+#.-]/gi, "");
    const useCodeRoot = singleCode && iterativeRawText(singleCode, true).trim().length >= iterativeRawText(pre, true).trim().length * 0.9;
    const rawCode = iterativeRawText(useCodeRoot ? singleCode : pre, true);
    const cleaned = rawCode.replace(/^\n/, "").replace(/\n$/, "");
    if (!cleaned.trim()) return "";
    const bt = String.fromCharCode(96);
    const runs = cleaned.match(new RegExp(bt + "+", "g"));
    const fenceLen = Math.max(3, (runs ? Math.max(...runs.map((r) => r.length)) : 0) + 1);
    const fence = bt.repeat(fenceLen);
    return "\n\n" + fence + lang + "\n" + cleaned + "\n" + fence + "\n\n";
  }

  function safeMarkdownHref(aEl, label) {
    const rawHref = (aEl.getAttribute("href") || "").trim();
    if (!rawHref || rawHref === "#" || /^(?:javascript:|vbscript:|data:)/i.test(rawHref)) return "";
    if (rawHref.startsWith("#")) return rawHref;
    const resolved = rawHref.startsWith("//") ? (aEl.href || rawHref) : rawHref;
    const isSafe = !/^[a-z][a-z0-9+.-]*:/i.test(resolved) || /^https?:\/\//i.test(resolved);
    return isSafe && resolved !== label ? resolved : "";
  }

  const out = [];
  const listStack = [];
  const stack = [{ kind: "node", node: mainRoot }];

  while (stack.length) {
    const frame = stack.pop();
    if (frame.kind === "emit") {
      out.push(frame.text);
      continue;
    }
    if (frame.kind === "popList") {
      listStack.pop();
      continue;
    }
    const node = frame.node;
    if (node.nodeType === 8) continue;
    if (node.nodeType === 3) {
      const text = (node.textContent || "").replace(/\s+/g, " ");
      if (text) out.push(text);
      continue;
    }
    if (node.nodeType !== 1) continue;
    const el = node;
    if (el !== mainRoot && isNoiseElement(el, totalLen)) continue;
    const tag = el.tagName.toUpperCase();

    if (tag === "PRE") {
      out.push(serializePre(el));
      continue;
    }
    if (tag === "TABLE") {
      out.push(serializeTable(el));
      continue;
    }
    if (tag === "IMG") continue;
    if (tag === "BR") {
      out.push("\n");
      continue;
    }
    if (tag === "HR") {
      out.push("\n\n---\n\n");
      continue;
    }
    if (tag === "CODE") {
      const codeText = iterativeRawText(el).replace(/\s+/g, " ").trim();
      const bt = String.fromCharCode(96);
      if (codeText) {
        const inlineCode = bt + codeText.replace(new RegExp(bt, "g"), "\\" + bt) + bt;
        const onlyChild = el.children.length === 1 ? el.children[0] : null;
        if (onlyChild && onlyChild.tagName.toUpperCase() === "A" && iterativeRawText(onlyChild).replace(/\s+/g, " ").trim() === codeText) {
          const href = safeMarkdownHref(onlyChild, codeText);
          if (href) {
            out.push("[" + inlineCode.replace(/\[/g, "\\[").replace(/\]/g, "\\]") + "](" + href + ")");
            continue;
          }
        }
        out.push(inlineCode);
      }
      continue;
    }
    if (tag === "A") {
      const label = iterativeText(el);
      if (!label) continue;
      const href = safeMarkdownHref(el, label);
      if (href) {
        out.push("[" + label.replace(/\[/g, "\\[").replace(/\]/g, "\\]") + "](" + href + ")");
      } else {
        out.push(label);
      }
      continue;
    }
    if (/^H[1-6]$/.test(tag)) {
      const level = Number(tag[1]);
      const headingText = iterativeText(el);
      if (headingText) out.push("\n\n" + "#".repeat(level) + " " + headingText + "\n\n");
      continue;
    }
    if (tag === "UL" || tag === "OL") {
      listStack.push({ ordered: tag === "OL", index: 0 });
      out.push("\n");
      stack.push({ kind: "emit", text: "\n" });
      stack.push({ kind: "popList" });
      const kids = el.childNodes;
      for (let i = kids.length - 1; i >= 0; i--) stack.push({ kind: "node", node: kids[i] });
      continue;
    }
    if (tag === "LI") {
      if (!iterativeText(el)) continue;
      const top = listStack[listStack.length - 1];
      const indent = "  ".repeat(Math.max(0, listStack.length - 1));
      const marker = top && top.ordered ? (++top.index) + ". " : "- ";
      out.push("\n" + indent + marker);
      stack.push({ kind: "emit", text: "\n" });
      const kids = el.childNodes;
      for (let i = kids.length - 1; i >= 0; i--) stack.push({ kind: "node", node: kids[i] });
      continue;
    }
    if (tag === "BLOCKQUOTE") {
      const qText = iterativeText(el);
      if (qText) out.push("\n\n> " + qText + "\n\n");
      continue;
    }
    if (tag === "DT") {
      const t = iterativeText(el);
      if (t) out.push("\n\n**" + t + "**: ");
      continue;
    }
    if (tag === "DD") {
      const t = iterativeText(el);
      if (t) out.push(t + "\n");
      continue;
    }

    const isBlock = tag === "P" || tag === "DIV" || tag === "SECTION" || tag === "ARTICLE" || tag === "MAIN" || tag === "DL" || tag === "FIGCAPTION";
    if (isBlock) {
      out.push("\n\n");
      stack.push({ kind: "emit", text: "\n\n" });
    }
    const kids = el.childNodes;
    for (let i = kids.length - 1; i >= 0; i--) stack.push({ kind: "node", node: kids[i] });
  }

  const joined = out.join("");
  const lines = joined.split("\n");
  const normLines = [];
  let fenceLen = 0;
  let blankRun = 0;
  const fenceRe = new RegExp("^(" + String.fromCharCode(96) + "{3,})");
  for (const line of lines) {
    const fm = fenceRe.exec(line.trimStart());
    if (fm && (!fenceLen || (fm[1].length >= fenceLen && line.trim() === fm[1]))) {
      fenceLen = fenceLen ? 0 : fm[1].length;
      blankRun = 0;
      normLines.push(line.trimEnd());
      continue;
    }
    if (fenceLen) {
      normLines.push(line);
      continue;
    }
    const trimmed = line.replace(/[ \t]+$/g, "").replace(/^[ \t]+(?![-*] |\d+\. )/, "");
    if (!trimmed || /^(?:[-*]|\d+\.)\s*$/.test(trimmed)) {
      blankRun++;
      if (blankRun <= 1 && normLines.length > 0) normLines.push("");
    } else {
      blankRun = 0;
      normLines.push(trimmed);
    }
  }
  const text = normLines.join("\n").trim();

  const metadata = { title: document.title.trim() };
  if (opts.includeMetadata) {
    const meta = (sel) => {
      const el = document.querySelector(sel);
      return (el && el.getAttribute("content") || "").trim();
    };
    const desc = meta('meta[name="description"], meta[property="og:description"]');
    const author = meta('meta[name="author"]');
    const canonicalEl = document.querySelector('link[rel="canonical"]');
    const canonical = (canonicalEl && canonicalEl.getAttribute("href") || "").trim();
    if (desc) metadata.description = desc;
    if (author) metadata.author = author;
    if (canonical) metadata.canonical_url = canonical;
  }

  return { title: document.title.trim(), text, pageWords, metadata };
})`;

async function extractRenderedMarkdown(page: Page, options: TextOptions): Promise<ExtractedDomMarkdown> {
  const raw = (await page.evaluate(`(${IN_PAGE_MARKDOWN_EXTRACTOR})(${JSON.stringify(options)})`)) as {
    title: string;
    text: string;
    pageWords: number;
    metadata: Record<string, string>;
  };

  const cleanText = stripHiddenUnicode(raw.text);
  const wordCount = cleanText ? cleanText.split(/\s+/).filter(Boolean).length : 0;
  return {
    title: stripHiddenUnicode(raw.title),
    text: cleanText,
    word_count: wordCount,
    pageWords: raw.pageWords,
    metadata: raw.metadata,
  };
}

// ---------------------------------------------------------------------------
// Node-Side NetAPI Summarizer (100% parity with extension/src/core/netapi.ts)
// ---------------------------------------------------------------------------

const MAX_NET_BODY = 1_000_000;
const MAX_NET_RECORDS = 200;
const ID_SEG = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const DOC_PATH = /(^|[/.])(docs?|developers?|reference)([/.]|$)|\/api\/?$|\/llms(-full)?\.txt$/i;
const DOC_HOST = /(^|\.)(docs?|developers?|reference|api)\./i;
const SECRET_PARAM = /^(?:.*[_-])?(?:api_?key|key|token|access_token|secret|sig|signature|auth|authorization|session(?:_?id)?|sid|password|passwd|pwd|code|nonce|jwt|hash)$/i;
const JWT_VAL = /^eyJ[\w-]+\.[\w-]+\./;
const MASK = "<masked>";

export type NetRecord = {
  url: string;
  method: string;
  status: number;
  body: unknown;
  skipped?: "too_large" | "not_json";
  bytes?: number;
  content_type?: string;
  jsonLike?: boolean;
};

function pathTemplate(url: string): string {
  if (!/^https?:/i.test(url)) return url;
  try {
    const u = new URL(url);
    return u.origin + u.pathname.split("/").map((s) => (ID_SEG.test(s) ? ":id" : s)).join("/");
  } catch {
    return url;
  }
}

const urlMatches = (url: string, pattern: string) => pathTemplate(url) === pattern || url.includes(pattern);
const isElement = (v: unknown): boolean => Array.isArray(v) && v[0] === "$";
const graphNodes = (v: unknown[]): v is Record<string, unknown>[] =>
  v.length > 1 && v.every((x) => isObj(x) && x["@type"] !== undefined) && new Set(v.map((x) => JSON.stringify((x as Record<string, unknown>)["@type"]))).size > 1;
const nodeSeg = (v: Record<string, unknown>[], i: number) => {
  const t = v[i]["@type"];
  return typeof t === "string" && /^[\w:.-]+$/.test(t) && v.filter((x) => x["@type"] === t).length === 1 ? `[?(@['@type']=='${t}')]` : `[${i}]`;
};

function findItemsPath(body: unknown): string | null {
  const best = { path: null as string | null, n: 0 };
  const walk = (v: unknown, path: string, depth: number) => {
    if (Array.isArray(v)) {
      const n = v.filter(isObj).length;
      if (n > best.n && n >= v.length / 2) Object.assign(best, { path, n });
      else if (n < v.length / 2 && depth < 5 && (isElement(v) || v.every(isElement))) v.forEach((x, i) => (isObj(x) || Array.isArray(x)) && walk(x, `${path}[${i}]`, depth + 1));
      if (depth < 5 && path.endsWith(".@graph") && graphNodes(v)) v.forEach((x, i) => walk(x, path + nodeSeg(v, i), depth + 1));
    } else if (isObj(v) && depth < 5) for (const [k, x] of Object.entries(v)) if (!k.includes(".")) walk(x, `${path}.${k}`, depth + 1);
  };
  walk(body, "$", 0);
  return best.path;
}

function apiHints(links: string[], page: string): string[] {
  const labels = new URL(page).hostname.split(".");
  const site = labels.slice(labels.length > 2 && /^(com?|org?|net|gov|edu|ac)$/.test(labels[labels.length - 2]) ? -3 : -2).join(".");
  const out = new Set<string>();
  for (const l of links) {
    if (!URL.canParse(l)) continue;
    const u = new URL(l);
    if (!/^https?:$/.test(u.protocol) || !(u.hostname === site || u.hostname.endsWith(`.${site}`))) continue;
    if (!DOC_HOST.test(u.hostname.slice(0, -site.length)) && !DOC_PATH.test(u.pathname)) continue;
    u.hash = "";
    u.search = "";
    out.add(u.href);
    if (out.size === 5) break;
  }
  return [...out];
}

function apiRows(records: NetRecord[], api: { urlPattern: string; itemsPath: string; fields?: PathField[]; filter?: string }): Row[] {
  const keep = api.filter ? parseFilter(api.filter) : () => true;
  return records
    .filter((r) => urlMatches(r.url, api.urlPattern))
    .flatMap((r) => {
      const items = getPath(r.body, api.itemsPath);
      return Array.isArray(items) ? items.filter((x) => isObj(x) && keep(x)).map((x) => itemRow(x as Record<string, unknown>, api.fields)) : [];
    });
}

function apiEmptyReason(recs: NetRecord[], api: { urlPattern: string; itemsPath: string; filter?: string }): string {
  const json = recs.filter((r) => !r.skipped);
  const hit = json.filter((r) => urlMatches(r.url, api.urlPattern));
  if (!hit.length)
    return `no rows: no JSON response matched url_pattern ${api.urlPattern} — the page called ${[...new Set(json.map((r) => pathTemplate(r.url)))].slice(0, 8).join(", ") || "no JSON endpoint"}; capture_api lists them`;
  if (api.filter && hit.some((r) => Array.isArray(getPath(r.body, api.itemsPath)))) return `no rows: filter ${api.filter} kept none of the items at ${api.itemsPath}`;
  const lists = [...new Set(hit.map((r) => findItemsPath(r.body)).filter((p): p is string => !!p))];
  const n = `${hit.length} response${hit.length > 1 ? "s" : ""}`;
  return `no rows: url_pattern matched ${n} but items_path ${api.itemsPath} holds no list of objects — ${lists.length ? `try items_path ${lists.join(" or ")}` : 'they hold no list (mode json reads an object as one row: items_path "$")'}`;
}

function summarizeNetRecords(records: NetRecord[], page?: { url: string; text: string }): Endpoint[] {
  const groups = new Map<string, NetRecord[]>();
  for (const r of records.filter((x) => !x.skipped)) {
    const k = `${r.method} ${pathTemplate(r.url)}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const hidden = (k: string, v: string) => SECRET_PARAM.test(k) || JWT_VAL.test(v);
  const words = page ? [...new Set(page.text.toLowerCase().match(/\p{L}{5,}/gu) ?? [])].slice(0, 300) : [];
  const textOf = (body: unknown): string => {
    const out: string[] = [];
    const stack: unknown[] = [body];
    while (stack.length) {
      const x = stack.pop();
      if (typeof x === "string") out.push(x.toLowerCase());
      else if (Array.isArray(x)) for (let i = x.length - 1; i >= 0; i--) stack.push(x[i]);
      else if (isObj(x)) for (const v of Object.values(x)) stack.push(v);
    }
    return out.join("\n");
  };
  const decode = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  const queryOf = (url: string, urls: string[], pageUrl?: string) => {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return {};
    }
    const params = [...u.searchParams];
    if (!params.length) return {};
    const example = new URL(url);
    for (const [k, v] of params) if (hidden(k, v)) example.searchParams.set(k, MASK);
    const valuesOf = (k: string) => new Set(urls.map((x) => (URL.canParse(x) ? new URL(x).searchParams.get(k) : null)));
    const varying = params.filter(([k]) => valuesOf(k).size > 1).map(([k]) => k);
    const pg = pageUrl ? decode(pageUrl) : "";
    const onPage = params.filter(([k, v]) => !hidden(k, v) && v.length >= 3 && pg.includes(v)).map(([k]) => k);
    return {
      query_params: Object.fromEntries(params.map(([k, v]) => [k, hidden(k, v) ? MASK : v])),
      example_url: example.href,
      varying_params: varying.length ? varying : undefined,
      page_params: onPage.length ? onPage : undefined,
    };
  };
  type ListEntry = { e: Endpoint; rows: Row[] };
  const lists: ListEntry[] = [...groups.values()].map((rs) => {
    const { r, items_path, items } = rs
      .map((rec) => {
        const ip = findItemsPath(rec.body);
        return { r: rec, items_path: ip, items: ip ? (getPath(rec.body, ip) as unknown[]).filter(isObj) : [] };
      })
      .reduce((a, b) => (b.items.length > a.items.length ? b : a));
    const item_shape = Object.fromEntries(Object.entries(items[0] ?? {}).map(([k, v]) => [k, Array.isArray(v) ? "array" : v === null ? "null" : typeof v]));
    const rows = items.map(flatten);
    const bodyText = words.length ? textOf(r.body) : "";
    const e: Endpoint = {
      url_pattern: pathTemplate(r.url),
      method: r.method,
      count: rs.length,
      status: r.status,
      items_path,
      item_count: items.length,
      item_shape,
      sample: rows.slice(0, 2),
      ...queryOf(
        r.url,
        rs.map((x) => x.url),
        page?.url,
      ),
      page_text_match: words.length ? Math.round((words.filter((w) => bodyText.includes(w)).length / words.length) * 100) / 100 : undefined,
      ...(isObj(r.body) && Array.isArray(r.body["@graph"]) ? { graph_types: r.body["@graph"].map((n) => (isObj(n) ? String(n["@type"] ?? "") : typeof n)) } : {}),
    };
    return { e, rows };
  });
  const rank = (e: Endpoint) => (e.page_text_match ?? 0) + (e.item_count >= 3 ? 0.5 : 0) + Math.min(e.item_count, 1000) / 10_000;
  return lists
    .map(({ e }) => {
      for (const [k, v] of Object.entries(e.query_params ?? {})) {
        if (v.length < 3 || v === MASK || e.page_params?.includes(k)) continue;
        const found = lists
          .filter((l) => l.e !== e && l.e.items_path)
          .flatMap((l) => {
            const f = l.rows.map((r) => Object.keys(r).find((c) => cellText(r[c]) === v)).find(Boolean);
            return f ? [{ url_pattern: l.e.url_pattern, items_path: l.e.items_path!, path: `$.${f}`, distinct: new Set(l.rows.map((r) => cellText(r[f])).filter(Boolean)).size }] : [];
          })
          .filter((c) => c.distinct > 1)
          .sort((a, b) => b.distinct - a.distinct);
        if (found.length) return { ...e, values_from: { param: k, ...found[0], ...(found.length > 1 ? { alternatives: found.slice(1, 3) } : {}) } };
      }
      return e;
    })
    .sort((a, b) => rank(b) - rank(a));
}

// ---------------------------------------------------------------------------
// Node-Side Images & Contacts Helpers (100% parity with extension/src/core/)
// ---------------------------------------------------------------------------

type FoundImage = { url: string; width: number; height: number; alt: string; source: "img" | "background" | "meta"; declared?: number; hint?: string; bytes?: number };
type PageEmails = { emails: string[]; social: Record<string, string[]> };
type PageContacts = PageEmails & { links: string[] };

const SIZE_PARAM = /^(?:w|h|s|sz|size|width|height|wid|hei|resize|format|fm|fmt|auto|fit|crop|q|quality|qlt|dpr|scale|compress|cs|vertical|ar)$/i;
const SIZE_VALUE = /^(?:\d+(?:\.\d+)?(?:px|w|x)?|\d+x\d+(?:-\d+x\d+)?|\d+[,:]\d+|webp|avif|jpe?g|png|gif|auto)$/i;
const AVATAR_RE = /(?:^|[^a-z])(?:avatars?|profiles?)(?:[^a-z]|$)/i;
const USER_RE = /(?:^|[^a-z])users?(?:[^a-z]|$)/i;
const ICON_RE = /(?:^|[^a-z])(?:fav)?(?:icons?|logos?|sprites?)(?:[^a-z]|$)/i;
const CONTACTISH = /contact|about|impressum|imprint|team|kontakt|legal|iletisim/i;
const ASSET_PATH = /\.(?:pdf|zip|gz|tar|png|jpe?g|gif|webp|svg|ico|mp4|mp3|woff2?|ttf|eot|css|js)$/i;
const DESTRUCTIVE_PATH = /(?:logout|signout|sign-out|delete|remove|unsubscribe)/i;

const imgPathOf = (url: string) => {
  try {
    return decodeURIComponent(new URL(url).pathname);
  } catch {
    return url;
  }
};
const imgWidthOf = (i: FoundImage) => i.width || i.declared || 0;
function imgAssetKey(url: string): string {
  try {
    const u = new URL(url);
    const query = new URLSearchParams([...u.searchParams].filter(([k, v]) => !(SIZE_PARAM.test(k) && SIZE_VALUE.test(v))));
    query.sort();
    u.search = query.toString();
    u.pathname = u.pathname
      .split("/")
      .filter((seg) => !/^\d+x\d+$/i.test(seg))
      .join("/")
      .replace(/-\d+x\d+(?=\.\w+$)/, "")
      .replace(/\/\d+px-(?=[^/]+$)/, "/");
    u.hash = "";
    return u.href;
  } catch {
    return url;
  }
}
function isAvatar(i: FoundImage): boolean {
  const w = imgWidthOf(i);
  const m = Math.max(w, i.height);
  if (!m) return false;
  const text = `${i.hint ?? ""} ${i.alt} ${imgPathOf(i.url)}`;
  const square = !!w && !!i.height && Math.abs(w - i.height) <= 0.1 * m && m < 800;
  return (AVATAR_RE.test(text) && (m < 300 || square)) || (USER_RE.test(text) && m < 300);
}
function isIcon(i: FoundImage): boolean {
  const w = imgWidthOf(i);
  const path = imgPathOf(i.url);
  return (Math.max(w, i.height) > 0 && Math.max(w, i.height) <= 64) || (/\.(?:svg|ico)$/i.test(path) && !!i.bytes && i.bytes < 2048) || (w < 300 && ICON_RE.test(`${i.hint ?? ""} ${path}`));
}
function pickImages(images: FoundImage[], o: ImagesOptions = {}, seen = new Set<string>()): FoundImage[] {
  let out = images;
  if (o.largestOnly) {
    const by = new Map<string, FoundImage>();
    for (const i of images) {
      const cur = by.get(imgAssetKey(i.url));
      if (!cur) by.set(imgAssetKey(i.url), { ...i });
      else {
        if (imgWidthOf(i) > imgWidthOf(cur)) Object.assign(cur, { url: i.url, width: i.width, height: i.height, declared: i.declared, bytes: i.bytes });
        cur.alt ||= i.alt;
      }
    }
    out = [...by.values()];
  }
  const ex = new Set(o.exclude);
  const key = o.largestOnly ? imgAssetKey : (u: string) => u;
  return out
    .filter((i) => !(ex.has("avatar") && isAvatar(i)) && !(ex.has("icon") && isIcon(i)) && !(o.minWidth && imgWidthOf(i) < o.minWidth))
    .filter((i) => !seen.has(key(i.url)) && !!seen.add(key(i.url)))
    .map((i) => ((o.largestOnly || o.minWidth) && !i.width && i.declared ? { ...i, width: i.declared } : i));
}
function imageRow(i: FoundImage, page: string, reps: [number, number][]): Row {
  const m = Math.max(i.width, i.height);
  const size = !m ? "unknown" : m <= 64 ? "icon" : m < 300 ? "small" : m < 800 ? "medium" : "large";
  let group = "unknown";
  if (i.width && i.height) {
    const near = (a: number, b: number) => Math.abs(a - b) <= 0.15 * b;
    const g = reps.find(([gw, gh]) => near(i.width, gw) && near(i.height, gh)) ?? (reps.push([i.width, i.height]), [i.width, i.height]);
    group = `${g[0]}x${g[1]}`;
  }
  return { url: i.url, width: i.width ? String(i.width) : "", height: i.height ? String(i.height) : "", alt: i.alt, page, group, size, source: i.source };
}

function subPages(links: string[], start: string, o: ContactsOptions, seen: Set<string>): string[] {
  const site = new URL(start).hostname.replace(/^www\./, "");
  const fresh = new Set<string>();
  for (const l of links) {
    let u: URL;
    try {
      u = new URL(l);
    } catch {
      continue;
    }
    u.hash = "";
    if (!/^https?:$/.test(u.protocol) || seen.has(u.href) || ASSET_PATH.test(u.pathname) || DESTRUCTIVE_PATH.test(u.pathname + u.search)) continue;
    if (o.stayOnDomain && u.hostname.replace(/^www\./, "") !== site) continue;
    fresh.add(u.href);
  }
  const out = [...fresh].sort((a, b) => Number(CONTACTISH.test(b)) - Number(CONTACTISH.test(a))).slice(0, o.maxLinksPerPage);
  for (const u of out) seen.add(u);
  return out;
}

function contactsRow(url: string, pages: PageEmails[], o: ContactsOptions): Row {
  const row: Row = { _url: url };
  if (o.emails) row.emails = [...new Set(pages.flatMap((p) => p.emails))].join("; ");
  for (const name of [...(o.social ? (o.platforms ?? SOCIAL_PLATFORMS) : []), ...(o.customPatterns ?? []).map((c) => c.name)])
    row[name] = [...new Set(pages.flatMap((p) => p.social[name] ?? []))].join("; ");
  row.pages_scanned = String(pages.length);
  return row;
}

// ---------------------------------------------------------------------------
// List Helper Types & CSS Field Builders
// ---------------------------------------------------------------------------

type ConcreteList = {
  container: SelectorSet;
  item: string;
  deep?: boolean;
  fields: Field[];
  auto?: true;
  grown?: number;
  kinds?: Record<string, string[]>;
  declined?: string[];
  rareLater?: RareField[];
  token?: string;
  baseKinds?: Record<string, string[]>;
};

type DetectedList = { list: ConcreteList; count: number; sample: Row[]; rare: RareField[]; rareMore: number };
type ListRead = { rows: Row[]; fields?: Field[]; grown?: number; kinds?: Record<string, string[]>; declined?: string[]; rareLater?: RareField[] };

const firstCss = (s: SelectorSet) => s.candidates.find((c) => c.type === "css")?.value ?? "";
const cssSet = (css: string): SelectorSet => ({ candidates: [{ type: "css", value: css }] });

function cssFields(fields: CssField[]): Field[] {
  return fields.map((f) => ({
    name: f.name,
    selector: f.css === ":scope" ? null : cssSet(f.css),
    attr: f.attr ?? "text",
    type: f.attr === "href" ? "link" : f.attr === "src" ? "image" : "text",
  }));
}

function uniqueName(name: string, used: Set<string>): string {
  let out = name;
  for (let n = 2; used.has(out); n++) out = `${name}_${n}`;
  used.add(out);
  return out;
}

function applyJobColumns(job: Extract<RemoteJob, { mode: "list" }>, found: ConcreteList): ConcreteList {
  const { auto: _auto, grown: _grown, ...plain } = found;
  const base: ConcreteList = job.fields?.length ? { ...plain, fields: cssFields(job.fields) } : found;
  if (!job.fieldsAdd?.length) return base;
  const add = cssFields(job.fieldsAdd);
  const kept = base === found ? base.fields.filter((f) => !add.some((a) => a.name === f.name)) : base.fields;
  const used = new Set(kept.map((f) => f.name));
  return { ...plain, fields: [...kept, ...add.map((f) => ({ ...f, name: uniqueName(f.name, used) }))] };
}

function linkedRowCheck(fields: Field[]): (r: Row, rows?: Row[]) => boolean {
  const links = fields.filter((f) => f.attr === "href").map((f) => f.name);
  const real = (v: string) => v !== "" && !v.startsWith("#") && !v.endsWith("#") && !/^javascript:/i.test(v);
  return (r, rows = []) =>
    links.some((c) => {
      const v = cellText(r[c]);
      return real(v) && (rows.length < 2 || rows.some((x) => cellText(x[c]) !== v));
    });
}

// ---------------------------------------------------------------------------
// Direct Browser Engine
// ---------------------------------------------------------------------------

export type DirectBrowserOptions = {
  cfg: Pick<Config, "extensionDir" | "proxy">;
  /** Optional lease provider from createHeadless().acquireDirectLease(). When omitted, manages its own single Chromium lazily. */
  acquireLease?: () => Promise<{ handle: DirectBrowserHandle; release(): void }>;
  /** Max concurrent isolated BrowserContexts on the single Chromium process (default 8). */
  maxConcurrency?: number;
  /** Optional RFC 9309 robots.txt checker (Wave 2 can pass persistent robots_cache.ts). */
  robotsCheck?: RobotsChecker;
  /** Optional external HTML -> Markdown converter (Wave 2 hook for fast_extract.ts). */
  htmlToMarkdown?: (html: string, url: string) => { markdown: string; title?: string };
};

export type DirectPreActionReport = {
  executed: number;
  skipped: { index: number; kind: string; reason: string }[];
};

export type DirectTextResult = {
  row: Row;
  pageInfo: PageInfo;
  timingMs: number;
  preActions?: DirectPreActionReport;
};

export type DirectRunOptions = {
  cookies?: SessionCookie[];
  signal?: AbortSignal;
};

type SessionHandle = {
  context: BrowserContext;
  page: Page;
  tracker: FlightTracker;
  getSsrfError: () => string | undefined;
  resetSsrfError: () => void;
  setStartHost: (host: string) => void;
  close: () => Promise<void>;
};

export function createDirectBrowser(opts: DirectBrowserOptions) {
  const maxConcurrency = opts.maxConcurrency ?? (Number(env("DIRECT_CONCURRENCY")) || 8);
  const semaphore = new Semaphore(Math.max(1, maxConcurrency));
  const checkRobots = opts.robotsCheck ?? defaultRobotsCheck;

  // Per-instance short-TTL validated public host allow cache for subresource SSRF fast-path (RT-01).
  // NEVER caches Document navigations/redirects or private/blocked IPs; guarantees ~0.01ms in-memory
  // resolution for repeated subresources to the same validated public CDN host without redundant dns.lookup calls.
  const VALIDATED_HOST_TTL_MS = 30_000;
  const validatedPublicHostCache = new Map<string, { allowed: boolean; expiresAt: number }>();

  // Standalone single-browser fallback if acquireLease is not provided
  let owned: DirectBrowserHandle | null = null;
  let ownedStarting: Promise<DirectBrowserHandle> | null = null;

  // H_12: Warm single-tenant scrubbed anonymous BrowserContext pool.
  // - Authenticated/cookie runs ALWAYS use a strictly ephemeral BrowserContext (closed in finally).
  // - Anonymous runs acquire an EXCLUSIVE warm slot (never shared between concurrent runs),
  //   scrub ALL cookies + origin storage (cookies, local_storage, indexeddb, service_workers, cache_storage)
  //   before release, while retaining Chromium's HTTP/TLS/V8 cache.
  // - Disabled cleanly when HASAT_DISABLE_CONTEXT_POOL=1 (ablation).
  type PooledContextSlot = {
    browser: Browser;
    context: BrowserContext;
    lang: string;
    userAgent: string;
    inUse: boolean;
    lastUsedAt: number;
  };
  const maxPoolSize = Math.min(Math.max(1, maxConcurrency), 8);
  const contextPool: PooledContextSlot[] = [];

  async function drainDeadPoolSlots(activeBrowser: Browser, lang: string, userAgent: string): Promise<void> {
    for (let i = contextPool.length - 1; i >= 0; i--) {
      const slot = contextPool[i];
      if (!slot.inUse && (slot.browser !== activeBrowser || !slot.browser.isConnected() || slot.lang !== lang || slot.userAgent !== userAgent)) {
        contextPool.splice(i, 1);
        await slot.context.close().catch(() => {});
      }
    }
  }

  async function defaultAcquireLease(): Promise<{ handle: DirectBrowserHandle; release(): void }> {
    if (owned && owned.browser.isConnected()) {
      return { handle: owned, release: () => {} };
    }
    owned = null;
    ownedStarting ??= launchDirectBrowser(opts.cfg)
      .then((h) => {
        owned = h;
        h.browser.on("disconnected", () => {
          if (owned === h) owned = null;
          contextPool.length = 0;
        });
        return h;
      })
      .finally(() => {
        ownedStarting = null;
      });
    const handle = await ownedStarting;
    return { handle, release: () => {} };
  }

  const acquireLease = opts.acquireLease ?? defaultAcquireLease;

  /**
   * Open an exclusively-owned isolated BrowserContext + Page with:
   * - Coherent CDP Client Hints (no HeadlessChrome, intact high-entropy Sec-CH-UA / navigator.userAgentData)
   * - Strictly ephemeral context for use_session/cookie runs; single-tenant scrubbed warm pool for anonymous runs (H_12)
   * - DNS-time SSRF & protocol route guard (Document requests + 3xx redirects)
   * - Mode-aware selective resource blocking (respecting HASAT_DISABLE_RESOURCE_BLOCK=1)
   */
  async function withIsolatedPage<T>(
    mode: DirectMode,
    startUrl: string,
    runOpts: DirectRunOptions,
    fn: (s: SessionHandle) => Promise<T>,
  ): Promise<T> {
    const startParsed = assertHttpUrl(startUrl);
    // Pre-flight SSRF check before allocating a context or launching Chromium
    const preflight = await checkRequestTarget(startUrl, startParsed.hostname, true);
    if (!preflight.allowed) throw new Error(preflight.reason);

    const releasePermit = await semaphore.acquire(runOpts.signal);
    let lease: { handle: DirectBrowserHandle; release(): void } | undefined;
    let context: BrowserContext | undefined;
    let page: Page | undefined;
    let cdp: CDPSession | undefined;
    let tracker: FlightTracker | undefined;
    let pooledSlot: PooledContextSlot | undefined;
    let manualClosed = false;
    const visitedOrigins = new Set<string>([startParsed.origin]);
    const recordOrigin = (raw: string) => {
      try {
        const u = new URL(raw);
        if (u.protocol === "http:" || u.protocol === "https:") visitedOrigins.add(u.origin);
      } catch {
        // ignore non-URL strings (about:blank, data:, etc.)
      }
    };
    const onFrameNav = (frame: { url(): string }) => recordOrigin(frame.url());
    const onNavResponse = (res: Response) => {
      try {
        if (res.request().isNavigationRequest()) recordOrigin(res.url());
      } catch {
        // ignore
      }
    };

    try {
      try {
        lease = await acquireLease();
      } catch (e) {
        throw toBrowserUnavailableError(e);
      }

      const { browser, clientHints, lang } = lease.handle;
      const ua = clientHints?.userAgent ?? "";
      const wantPool = !runOpts.cookies?.length && !isContextPoolDisabled();

      if (wantPool) {
        await drainDeadPoolSlots(browser, lang, ua);
        const idle = contextPool.find((s) => !s.inUse && s.browser === browser && s.browser.isConnected() && s.lang === lang && s.userAgent === ua);
        if (idle) {
          idle.inUse = true;
          pooledSlot = idle;
          context = idle.context;
        } else {
          context = await browser.newContext({
            ...(clientHints ? { userAgent: clientHints.userAgent } : {}),
            locale: lang,
            viewport: { width: 1280, height: 800 },
            javaScriptEnabled: true,
          });
          if (contextPool.length < maxPoolSize) {
            pooledSlot = { browser, context, lang, userAgent: ua, inUse: true, lastUsedAt: Date.now() };
            contextPool.push(pooledSlot);
          }
        }
      } else {
        context = await browser.newContext({
          ...(clientHints ? { userAgent: clientHints.userAgent } : {}),
          locale: lang,
          viewport: { width: 1280, height: 800 },
          javaScriptEnabled: true,
        });
      }

      if (runOpts.cookies?.length) {
        await context.addCookies(runOpts.cookies.map(toPlaywrightCookie));
      }

      page = await context.newPage();
      page.on("framenavigated", onFrameNav);
      page.on("response", onNavResponse);

      let currentStartHost = startParsed.hostname;
      let ssrfError: string | undefined;

      // Single persistent CDP session per isolated page:
      // 1) Keeps Emulation.setUserAgentOverride (high-entropy Client Hints) active for the page lifetime (detaching reverts it).
      // 2) Uses Chromium's native zero-IPC Network.setBlockedURLs for media/font/analytics blocking (respects mode==="images" & ablation)
      //    so blocked assets are dropped natively before hitting Fetch.requestPaused.
      // 3) Intercepts ALL remaining requests (Document, XHR, Fetch, Image, Script, Stylesheet, WebSocket, Ping, Other) via
      //    Fetch.enable({ urlPattern: "*", requestStage: "Request" }) so BOTH top-level navigations/redirects AND untrusted
      //    subresources undergo the exact same SSRF gate, while literal IPs and cached validated public hosts resolve synchronously
      //    in <0.01ms in-memory without redundant dns.lookup syscalls (RT-01).
      cdp = await context.newCDPSession(page);
      if (clientHints) {
        await applyClientHints(cdp, clientHints).catch(() => {});
      }
      const blockedUrls = getBlockedUrlPatterns(mode);
      if (blockedUrls.length) {
        await cdp.send("Network.enable").catch(() => {});
        await cdp.send("Network.setBlockedURLs", { urls: blockedUrls }).catch(() => {});
      }
      const mainFrameId = await cdp
        .send("Page.getFrameTree")
        .then((r) => r.frameTree.frame.id)
        .catch(() => "");
      await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });
      const activeCdp = cdp;
      activeCdp.on("Fetch.requestPaused", (ev) => {
        const rUrl = ev.request.url;
        const isNav = ev.resourceType === "Document";
        const isMainDoc = isNav && (!mainFrameId || ev.frameId === mainFrameId);

        // Synchronous <0.01ms fast-path for non-Document subresources (literal IPs + validated public host cache)
        if (!isNav) {
          if (rUrl === "about:blank") {
            void activeCdp.send("Fetch.continueRequest", { requestId: ev.requestId }).catch(() => {});
            return;
          }
          let parsed: URL;
          try {
            parsed = new URL(rUrl);
          } catch {
            void activeCdp.send("Fetch.failRequest", { requestId: ev.requestId, errorReason: "BlockedByClient" }).catch(() => {});
            return;
          }
          const proto = parsed.protocol;
          if (proto === "data:" || proto === "blob:") {
            void activeCdp.send("Fetch.continueRequest", { requestId: ev.requestId }).catch(() => {});
            return;
          }
          if (proto !== "http:" && proto !== "https:" && proto !== "ws:" && proto !== "wss:") {
            void activeCdp.send("Fetch.failRequest", { requestId: ev.requestId, errorReason: "BlockedByClient" }).catch(() => {});
            return;
          }
          const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
          const startBare = currentStartHost.replace(/^\[|\]$/g, "").toLowerCase();
          if (METADATA_HOSTS.has(host) || (isIP(host) && isMetadataIp(host))) {
            void activeCdp.send("Fetch.failRequest", { requestId: ev.requestId, errorReason: "BlockedByClient" }).catch(() => {});
            return;
          }
          if (isIP(host)) {
            if (privateAddress(host) && (!startAllowsPrivate(startBare) || !isSameStartHost(startBare, host))) {
              void activeCdp.send("Fetch.failRequest", { requestId: ev.requestId, errorReason: "BlockedByClient" }).catch(() => {});
              return;
            }
            void activeCdp.send("Fetch.continueRequest", { requestId: ev.requestId }).catch(() => {});
            return;
          }
          const cachedHost = validatedPublicHostCache.get(host);
          if (cachedHost && cachedHost.allowed && cachedHost.expiresAt > Date.now()) {
            void activeCdp.send("Fetch.continueRequest", { requestId: ev.requestId }).catch(() => {});
            return;
          }
        }

        void (async () => {
          const verdict = await checkRequestTarget(rUrl, currentStartHost, isNav);
          if (!verdict.allowed) {
            if (isMainDoc) ssrfError = verdict.reason;
            await activeCdp.send("Fetch.failRequest", { requestId: ev.requestId, errorReason: "BlockedByClient" }).catch(() => {});
            return;
          }
          if (!isNav) {
            try {
              const host = new URL(rUrl).hostname.replace(/^\[|\]$/g, "").toLowerCase();
              if (host && !isIP(host) && !METADATA_HOSTS.has(host) && !startAllowsPrivate(host)) {
                const ips = dnsCache.get(host)?.ips;
                if (ips && ips.length > 0 && ips.every((ip) => !privateAddress(ip) && !isMetadataIp(ip))) {
                  validatedPublicHostCache.set(host, { allowed: true, expiresAt: Date.now() + VALIDATED_HOST_TTL_MS });
                  if (validatedPublicHostCache.size > 512) {
                    const first = validatedPublicHostCache.keys().next().value;
                    if (first !== undefined) validatedPublicHostCache.delete(first);
                  }
                }
              }
            } catch {
              // ignore cache update error
            }
          }
          await activeCdp.send("Fetch.continueRequest", { requestId: ev.requestId }).catch(() => {});
        })();
      });

      tracker = trackPageNetwork(page);

      const session: SessionHandle = {
        context,
        page,
        tracker,
        getSsrfError: () => ssrfError,
        resetSsrfError: () => {
          ssrfError = undefined;
        },
        setStartHost: (h: string) => {
          currentStartHost = h;
        },
        close: async () => {
          manualClosed = true;
          tracker?.dispose();
          await cdp?.detach().catch(() => {});
          await page?.close().catch(() => {});
          if (!pooledSlot) await context?.close().catch(() => {});
        },
      };

      return await fn(session);
    } finally {
      tracker?.dispose();
      if (page) {
        page.off("framenavigated", onFrameNav);
        page.off("response", onNavResponse);
      }
      if (pooledSlot) {
        // Scrub ALL cookies & per-origin storage (retaining HTTP/TLS/V8 cache) before returning slot to idle.
        // Navigate to about:blank first so no page unload/pagehide handler can write storage after scrubbing!
        let scrubOk = !manualClosed && pooledSlot.browser.isConnected();
        if (scrubOk && page && cdp) {
          try {
            await page.goto("about:blank", { waitUntil: "domcontentloaded", timeout: 2000 }).catch(() => {});
            for (const origin of visitedOrigins) {
              await cdp.send("Storage.clearDataForOrigin", {
                origin,
                storageTypes: "cookies,local_storage,indexeddb,service_workers,cache_storage",
              });
            }
            await cdp.detach().catch(() => {});
            await page.close().catch(() => {});
            await pooledSlot.context.clearCookies();
            await pooledSlot.context.clearPermissions().catch(() => {});
          } catch {
            scrubOk = false;
          }
        } else {
          scrubOk = false;
          await cdp?.detach().catch(() => {});
          await page?.close().catch(() => {});
        }
        if (scrubOk && pooledSlot.browser.isConnected()) {
          pooledSlot.inUse = false;
          pooledSlot.lastUsedAt = Date.now();
        } else {
          const idx = contextPool.indexOf(pooledSlot);
          if (idx >= 0) contextPool.splice(idx, 1);
          await pooledSlot.context.close().catch(() => {});
        }
      } else {
        await cdp?.detach().catch(() => {});
        await context?.close().catch(() => {});
      }
      lease?.release();
      releasePermit();
    }
  }

  async function navigateAndSettle(
    s: SessionHandle,
    url: string,
    mode: DirectMode,
    timeoutMs: number,
    signal?: AbortSignal,
    hasAuthoritativePayload?: () => boolean,
  ): Promise<{ response: Response | null; pageInfo: PageInfo }> {
    s.resetSsrfError();
    const parsed = assertHttpUrl(url);
    s.setStartHost(parsed.hostname);
    const pre = await checkRequestTarget(url, parsed.hostname, true);
    if (!pre.allowed) throw new Error(pre.reason);

    let response: Response | null = null;
    let latestNavResp: Response | null = null;
    const onNavResp = (r: Response) => {
      try {
        if (r.request().isNavigationRequest() && r.frame() === s.page.mainFrame()) latestNavResp = r;
      } catch {
        // ignore
      }
    };
    s.page.on("response", onNavResp);
    try {
      try {
        response = await s.page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
      } catch (e) {
        const ssrf = s.getSsrfError();
        if (ssrf) throw new Error(ssrf);
        throw e;
      }
      const ssrfAfter = s.getSsrfError();
      if (ssrfAfter) throw new Error(ssrfAfter);

      const isWafChallenge = (r: Response | null) =>
        Boolean(r && (r.status() === 202 || r.headers()["x-amzn-waf-action"]?.toLowerCase() === "challenge"));

      // Auto-clearing AWS WAF bot challenge (HTTP 202 + x-amzn-waf-action: challenge): wait up to 15 s for reload
      if (isWafChallenge(latestNavResp ?? response) && !signal?.aborted) {
        const deadline = Date.now() + Math.min(timeoutMs, 15_000);
        while (!signal?.aborted && Date.now() < deadline && isWafChallenge(latestNavResp ?? response)) {
          await new Promise((r) => setTimeout(r, 100));
        }
        if (latestNavResp && !isWafChallenge(latestNavResp)) {
          response = latestNavResp;
          await s.page.waitForLoadState("domcontentloaded", { timeout: Math.min(timeoutMs, 5000) }).catch(() => {});
        }
      }

      await waitForPageReady(s.page, s.tracker, {
        maxWaitMs: Math.min(timeoutMs, mode === "capture_api" ? 4000 : 3500),
        mode,
        signal,
        hasAuthoritativePayload,
      });
      if (latestNavResp) response = latestNavResp;
    } finally {
      s.page.off("response", onNavResp);
    }

    const httpStatus = response?.status() || undefined;
    const headerCt = response?.headers()["content-type"];
    const wafStillActive = httpStatus === 202 || response?.headers()["x-amzn-waf-action"]?.toLowerCase() === "challenge";

    const docInfo = await callContent<PageInfo>(s.page, opts.cfg.extensionDir, { cmd: "pageInfo" }, true).catch(async () => ({
      httpStatus,
      finalUrl: s.page.url(),
      title: await s.page.title().catch(() => ""),
      contentType: headerCt,
    }));

    const pageInfo: PageInfo = {
      ...docInfo,
      httpStatus: httpStatus ?? docInfo.httpStatus,
      finalUrl: docInfo.finalUrl || s.page.url(),
      contentType: headerCt ?? docInfo.contentType,
      ...(wafStillActive ? { challenge: "waf_challenge" as const } : {}),
    };
    return { response, pageInfo };
  }

  async function enforceRobots(url: string, respectRobots: boolean, signal?: AbortSignal): Promise<void> {
    if (!respectRobots) return;
    const verdict = await checkRobots(url, signal);
    if (!verdict.allowed) {
      throw new Error(verdict.reason ?? `robots.txt disallows ${url}`);
    }
  }

  /**
   * H_11: Passive structured payload listener attached during DirectBrowser.extractText.
   * Captures authoritative JSON/YAML/OpenAPI XHR/fetch payloads (filtering trackers/plumbing via netapi noise heuristics)
   * so heavy CSR SPAs can synthesize clean structural Markdown immediately instead of returning empty or stalling on JS rendering.
   */
  function attachStructuredPayloadCapture(page: Page, pageUrl: string) {
    const scored: ScoredPayload[] = [];
    const pending: Promise<void>[] = [];
    const onResponse = (res: Response) => {
      if (scored.length >= 24) return;
      const req = res.request();
      const rType = req.resourceType();
      if (rType !== "xhr" && rType !== "fetch") return;
      const status = res.status();
      if (status < 200 || status >= 300) return;
      const ct = res.headers()["content-type"] ?? "";
      const url = res.url();
      const cl = Number(res.headers()["content-length"] ?? 0);
      if (cl > MAX_NET_BODY) return;
      const looksStructured =
        /\b(?:json|yaml|yml)\b/i.test(ct) ||
        /\.(?:json|ya?ml)(?:$|\?)/i.test(url) ||
        ct === "" ||
        /^text\/plain\b/i.test(ct);
      if (!looksStructured) return;
      const p = (async () => {
        try {
          const buf = await res.body().catch(() => null);
          if (!buf || buf.length === 0 || buf.length > MAX_NET_BODY) return;
          const text = buf.toString("utf8");
          const body = parseStructuredPayloadBody(text, ct, url);
          if (!body) return;
          const hit = classifyAndScorePayload({ url, status, contentType: ct, body }, pageUrl);
          if (hit) scored.push(hit);
        } catch {
          // response closed/aborted
        }
      })();
      pending.push(p);
    };
    page.on("response", onResponse);
    return {
      hasAuthoritative: () => scored.some((s) => s.score >= 80),
      async best(): Promise<ScoredPayload | undefined> {
        await Promise.allSettled(pending.splice(0));
        if (!scored.length) return undefined;
        scored.sort((a, b) => b.score - a.score);
        return scored[0];
      },
      dispose() {
        page.off("response", onResponse);
      },
    };
  }

  const BROWSER_WAF_WIDGET_RE =
    /(?:id=["']px-captcha["']|_pxAppId|captcha\.px-cdn\.net|perimeterx\.net\/|challenges\.cloudflare\.com\/cdn-cgi\/challenge-platform|id=["']cf-wrapper["']|class=["'][^"']*\bcf-browser-verification\b|geo\.captcha-delivery\.com|awswaf\.com\/.*\/challenge\.js)/i;
  const BROWSER_CAPTCHA_WIDGET_RE =
    /(?:id=["']px-captcha["']|captcha\.px-cdn\.net|geo\.captcha-delivery\.com|class=["'][^"']*\b(?:g-recaptcha|h-captcha|cf-turnstile)\b|challenges\.cloudflare\.com\/turnstile)/i;
  const BROWSER_CHALLENGE_TITLE_RE =
    /^\s*(?:it\s+needs\s+a\s+human\s+touch|human\s+verification|verify\s+you\s+are\s+human|just\s+a\s+moment|access\s+to\s+this\s+page\s+has\s+been\s+denied|pardon\s+our\s+interruption)\s*[.!?…]*$/i;
  const BROWSER_CHALLENGE_BODY_CUE_RE =
    /\b(?:press\s*(?:&|and)\s*hold|confirm\s+you\s+are\s+(?:a\s+)?human|not\s+a\s+bot|reference\s+id|checking\s+your\s+browser|security\s+check|verify\s+you\s+are\s+human)\b/i;

  /**
   * Honest HTTP >= 400 and WAF/CAPTCHA soft-block classifier for DirectBrowser.
   * - Guarantees HTTP >= 400 NEVER returns `_status: "ok"`.
   * - Inspects response headers + bounded raw HTML + title + visible word count via `shared/src/verdict.ts`
   *   so PerimeterX/HUMAN, Cloudflare, DataDome, AWS WAF, CAPTCHA, and 429/503 Retry-After challenges
   *   are classified accurately without false positives on legitimate articles.
   */
  async function classifyBrowserBlock(
    page: Page,
    url: string,
    kind: "text" | "details",
    response: Response | null,
    pageInfo: PageInfo,
    optsBlock: { title?: string; text?: string; visibleWords?: number; pageWords?: number } = {},
  ): Promise<{ row: Row; pageInfo: PageInfo } | null> {
    const httpStatus = pageInfo.httpStatus ?? 0;
    const headers = response?.headers();
    const title = optsBlock.title || pageInfo.title || "";
    const text = optsBlock.text ?? "";
    const visibleWords = optsBlock.visibleWords;

    if (httpStatus >= 400) {
      const rawHtml = (await page.content().catch(() => "")).slice(0, 32_768);
      const verdict = classifyHttpResponse({
        status: httpStatus,
        headers,
        title,
        bodySample: rawHtml,
        visibleWords,
        contentType: pageInfo.contentType,
      });
      let status = verdict.status === "ok" ? "http_error" : verdict.status;
      let reason =
        verdict.reason ??
        (httpStatus === 429 ? "rate_limited" : httpStatus === 404 || httpStatus === 410 ? "not_found" : httpStatus === 401 ? "login_required" : "http_error");
      if (status === "http_error" && httpStatus === 403 && (visibleWords === undefined || visibleWords < 250)) {
        if (BROWSER_CAPTCHA_WIDGET_RE.test(rawHtml)) {
          status = "blocked";
          reason = "captcha";
        } else if (BROWSER_WAF_WIDGET_RE.test(rawHtml) || (BROWSER_CHALLENGE_TITLE_RE.test(title) && BROWSER_CHALLENGE_BODY_CUE_RE.test(rawHtml))) {
          status = "blocked";
          reason = "waf_challenge";
        }
      }
      const errMsg =
        status === "blocked"
          ? `blocked:${reason} — HTTP ${httpStatus}`
          : reason === "rate_limited" && verdict.retryAfterSeconds !== undefined
            ? `HTTP ${httpStatus}: retry after ${verdict.retryAfterSeconds}s`
            : `HTTP ${httpStatus}`;
      const fullInfo: PageInfo = { ...pageInfo, title: title || pageInfo.title, ...(optsBlock.pageWords !== undefined ? { pageWords: optsBlock.pageWords } : {}) };
      const row = pageRow({ _url: url, _error: errMsg }, kind, fullInfo, new Date().toISOString());
      row._status = status;
      row._reason = reason;
      return { row, pageInfo: fullInfo };
    }

    // Soft-block / active WAF challenge checks on 2xx/3xx responses (strictly gated to < 250 visible words to keep 0% FP on articles!)
    if (pageInfo.challenge || (visibleWords !== undefined && visibleWords < 250)) {
      const rawHtml = (await page.content().catch(() => "")).slice(0, 32_768);
      const bodySample = rawHtml ? `${rawHtml}\n${text}` : text;
      const softVerdict = classifyHttpResponse({
        status: httpStatus || 200,
        headers,
        title,
        bodySample,
        visibleWords,
        contentType: pageInfo.contentType,
      });
      if (softVerdict.blocked) {
        const fullInfo: PageInfo = { ...pageInfo, title: title || pageInfo.title, ...(optsBlock.pageWords !== undefined ? { pageWords: optsBlock.pageWords } : {}) };
        const reason = softVerdict.reason ?? "waf_challenge";
        const row = pageRow({ _url: url, _error: `blocked:${reason}` }, kind, fullInfo, new Date().toISOString());
        row._status = softVerdict.status === "ok" ? "blocked" : softVerdict.status;
        row._reason = reason;
        return { row, pageInfo: fullInfo };
      }
      if (visibleWords !== undefined && visibleWords < 250) {
        const hasCaptchaWidget = BROWSER_CAPTCHA_WIDGET_RE.test(rawHtml);
        const hasWafWidget = BROWSER_WAF_WIDGET_RE.test(rawHtml);
        const hasChallengeTitleAndCue = BROWSER_CHALLENGE_TITLE_RE.test(title) && BROWSER_CHALLENGE_BODY_CUE_RE.test(text || rawHtml);
        if (hasCaptchaWidget || hasWafWidget || hasChallengeTitleAndCue || pageInfo.challenge) {
          const reason = hasCaptchaWidget ? "captcha" : "waf_challenge";
          const fullInfo: PageInfo = { ...pageInfo, title: title || pageInfo.title, ...(optsBlock.pageWords !== undefined ? { pageWords: optsBlock.pageWords } : {}) };
          const row = pageRow({ _url: url, _error: `blocked:${reason}` }, kind, fullInfo, new Date().toISOString());
          row._status = "blocked";
          row._reason = reason;
          return { row, pageInfo: fullInfo };
        }
      }
    }

    return null;
  }

  // -------------------------------------------------------------------------
  // Public Operation 1: Direct Text Extraction (SPA/JS Rendering + H_11 Payload Synthesis)
  // -------------------------------------------------------------------------

  async function extractText(
    url: string,
    o: {
      textOptions?: Partial<TextOptions>;
      respectRobots?: boolean;
      timeoutMs?: number;
      cookies?: SessionCookie[];
      signal?: AbortSignal;
      wrapUntrusted?: boolean;
      preActions?: PreAction[];
    } = {},
  ): Promise<DirectTextResult> {
    const t0 = performance.now();
    const respect = o.respectRobots !== false;
    const timeoutMs = o.timeoutMs ?? 30_000;
    const textOpts: TextOptions = { ...DEFAULT_TEXT, ...o.textOptions };

    try {
      await enforceRobots(url, respect, o.signal);
      return await withIsolatedPage("text", url, { cookies: o.cookies, signal: o.signal }, async (s) => {
        const payloadCap = attachStructuredPayloadCapture(s.page, url);
        try {
          const { response, pageInfo } = await navigateAndSettle(s, url, "text", timeoutMs, o.signal, payloadCap.hasAuthoritative);
          if ((pageInfo.httpStatus ?? 0) >= 400) {
            const blocked = await classifyBrowserBlock(s.page, url, "text", response, pageInfo);
            if (blocked) return { ...blocked, timingMs: performance.now() - t0 };
            const row = pageRow({ _url: url, _error: `HTTP ${pageInfo.httpStatus}` }, "text", pageInfo, new Date().toISOString());
            if (row._status === "ok") row._status = "http_error";
            return { row, pageInfo, timingMs: performance.now() - t0 };
          }
          const structured = structuredNote(pageInfo.contentType, pageInfo.sniffed);
          if (structured) {
            const row = pageRow({ _url: url, _error: structured }, "text", pageInfo, new Date().toISOString());
            return { row, pageInfo, timingMs: performance.now() - t0 };
          }
          let preActionsReport: DirectPreActionReport | undefined;
          if (o.preActions?.length) {
            preActionsReport = await callContent<DirectPreActionReport>(
              s.page,
              opts.cfg.extensionDir,
              { cmd: "preActions", actions: o.preActions },
              false,
            );
            if (preActionsReport.executed > 0) {
              await s.page.waitForTimeout(150);
            }
          }
          const extracted = await extractRenderedMarkdown(s.page, textOpts);
          let finalText = extracted.text;
          let finalTitle = extracted.title;
          let finalWordCount = extracted.word_count;
          let finalPageWords = extracted.pageWords;

          // H_11: If rendered DOM is still thin/empty, stuck on a loading stub, or only rendered a small shell/header (< 80 words)
          // while an authoritative structured XHR/fetch payload arrived (OpenAPI, JSON doc, collection), synthesize lossless CommonMark!
          const looksThinOrLoading =
            extracted.word_count < 80 ||
            /\b(?:loading|please wait|initializing|fetching)\b/i.test(extracted.text);
          if (looksThinOrLoading) {
            const bestPayload = await payloadCap.best();
            if (bestPayload) {
              const synth = synthesizePayloadMarkdown(bestPayload);
              const threshold = extracted.word_count < 30 ? Math.max(extracted.word_count * 2, 15) : Math.max(extracted.word_count * 4, 80);
              if (synth.wordCount > threshold) {
                finalText = synth.markdown;
                finalTitle = synth.title || finalTitle;
                finalWordCount = synth.wordCount;
                finalPageWords = Math.max(finalPageWords, synth.wordCount);
              }
            }
          }

          const softBlocked = await classifyBrowserBlock(s.page, url, "text", response, pageInfo, {
            title: finalTitle,
            text: finalText,
            visibleWords: finalWordCount,
            pageWords: finalPageWords,
          });
          if (softBlocked) {
            return { ...softBlocked, timingMs: performance.now() - t0 };
          }

          const rowData: Row = {
            _url: url,
            ...(textOpts.includeMetadata ? { ...extracted.metadata, title: finalTitle } : { title: finalTitle }),
            text: finalText,
            word_count: finalWordCount,
          };
          const fullInfo: PageInfo = { ...pageInfo, pageWords: finalPageWords };
          const row = pageRow(rowData, "text", fullInfo, new Date().toISOString());
          if (o.wrapUntrusted && finalText) {
            row.text = wrapUntrustedContent(finalText, { url: pageInfo.finalUrl || url, contentType: pageInfo.contentType || "text/html" });
          }
          row._content_trust = "untrusted_web";
          return { row, pageInfo: fullInfo, timingMs: performance.now() - t0, ...(preActionsReport ? { preActions: preActionsReport } : {}) };
        } finally {
          payloadCap.dispose();
        }
      });
    } catch (e) {
      if (e instanceof BrowserUnavailableError) {
        const row: Row = {
          _url: url,
          _status: "error",
          _reason: "browser_unavailable",
          _error: e.message,
          _fetched_at: new Date().toISOString(),
        };
        return { row, pageInfo: {}, timingMs: performance.now() - t0 };
      }
      const msg = e instanceof Error ? e.message : String(e);
      const row = pageRow({ _url: url, _error: msg }, "text", {}, new Date().toISOString());
      if (msg.startsWith("ssrf_blocked:") || msg.includes("non-http(s)")) row._reason = "ssrf_blocked";
      return { row, pageInfo: {}, timingMs: performance.now() - t0 };
    }
  }

  // -------------------------------------------------------------------------
  // Public Operation 2: detect_lists (Exact DetectReply Contract)
  // -------------------------------------------------------------------------

  async function detectLists(
    url: string,
    o: { respectRobots?: boolean; timeoutMs?: number; cookies?: SessionCookie[]; signal?: AbortSignal } = {},
  ): Promise<DetectReply> {
    const respect = o.respectRobots !== false;
    const timeoutMs = o.timeoutMs ?? 30_000;
    await enforceRobots(url, respect, o.signal);

    return withIsolatedPage("detect_lists", url, { cookies: o.cookies, signal: o.signal }, async (s) => {
      const { pageInfo } = await navigateAndSettle(s, url, "detect_lists", timeoutMs, o.signal);
      const captcha = await s.page
        .evaluate<string | undefined>(
          `(() => {
            if (document.querySelector(".g-recaptcha, iframe[src*='recaptcha']")) return "recaptcha_v2";
            if (document.querySelector(".h-captcha, iframe[src*='hcaptcha']")) return "hcaptcha";
            if (document.querySelector(".cf-turnstile, iframe[src*='challenges.cloudflare.com']")) return "cloudflare_turnstile";
            return undefined;
          })()`,
        )
        .catch(() => undefined);
      const facts: PageFacts = {
        status: pageInfo.httpStatus,
        title: pageInfo.title,
        contentType: pageInfo.contentType,
        ...(pageInfo.sniffed ? { sniffed: pageInfo.sniffed } : {}),
        ...(pageInfo.challenge ? { challenge: pageInfo.challenge } : {}),
        ...(captcha ? { captcha } : {}),
      };
      if (structuredNote(pageInfo.contentType, pageInfo.sniffed) || pageInfo.challenge || captcha) {
        return { candidates: [], page: facts };
      }
      const { lists } = await callContent<{ lists: DetectedList[] }>(s.page, opts.cfg.extensionDir, { cmd: "detectLists" }, true);
      const candidates: Candidate[] = lists.map((l, index) => ({
        index,
        item: l.list.item,
        container: firstCss(l.list.container),
        count: l.count,
        fields: l.list.fields.map((f) => f.name),
        sample: l.sample,
        ...(l.rare.length ? { fields_rare: l.rare } : {}),
        ...(l.rareMore ? { fields_rare_more: l.rareMore } : {}),
      }));
      const note = (pageInfo.httpStatus ?? 0) >= 400 || (!candidates.length && pageBlocked(facts));
      if (note) return { candidates, page: facts };
      if (!candidates.length) {
        const wall = (await callContent<{ wall?: boolean }>(s.page, opts.cfg.extensionDir, { cmd: "signInWall" }, true).catch(() => ({ wall: false }))).wall;
        if (wall) return { candidates, page: { ...facts, wall: true } };
      }
      return candidates;
    });
  }

  // -------------------------------------------------------------------------
  // Public Operation 3: capture_api (Playwright page.on("response") + NetAPI)
  // -------------------------------------------------------------------------

  function attachJsonCapture(page: Page) {
    const records: NetRecord[] = [];
    const pendingReads: Promise<void>[] = [];

    const onResponse = (res: Response) => {
      if (records.length >= MAX_NET_RECORDS) return;
      const req = res.request();
      const rType = req.resourceType();
      if (rType !== "xhr" && rType !== "fetch" && rType !== "document") return;
      const url = res.url();
      const method = req.method();
      const status = res.status();
      const ct = res.headers()["content-type"] ?? "";
      const cl = Number(res.headers()["content-length"] ?? 0);

      // Skip HTML documents from document navigation unless they claim JSON
      if (rType === "document" && !/\bjson\b/i.test(ct)) return;

      const p = (async () => {
        try {
          if (cl > MAX_NET_BODY) {
            records.push({ url, method, status, body: undefined, skipped: "too_large", bytes: cl, content_type: ct, jsonLike: /\bjson\b/i.test(ct) });
            return;
          }
          const buf = await res.body().catch(() => null);
          if (!buf) return;
          if (buf.length > MAX_NET_BODY) {
            const head = buf.subarray(0, 64).toString("utf8").trimStart();
            records.push({ url, method, status, body: undefined, skipped: "too_large", bytes: buf.length, content_type: ct, jsonLike: head.startsWith("{") || head.startsWith("[") });
            return;
          }
          const text = buf.toString("utf8");
          const trimmed = text.replace(/^\uFEFF/, "").trimStart();
          if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
            try {
              const body = JSON.parse(trimmed);
              if (body && typeof body === "object") {
                records.push({ url, method, status, body });
                return;
              }
            } catch {
              // not valid JSON
            }
          }
          records.push({ url, method, status, body: undefined, skipped: "not_json", bytes: buf.length, content_type: ct });
        } catch {
          // response closed/aborted
        }
      })();
      pendingReads.push(p);
    };

    page.on("response", onResponse);
    return {
      async take(): Promise<NetRecord[]> {
        await Promise.allSettled(pendingReads.splice(0));
        return records.splice(0);
      },
      dispose() {
        page.off("response", onResponse);
      },
    };
  }

  async function captureApi(
    url: string,
    actions: CaptureAction[] = [],
    o: { respectRobots?: boolean; timeoutMs?: number; budgetMs?: number; cookies?: SessionCookie[]; signal?: AbortSignal } = {},
  ): Promise<CaptureResult> {
    const respect = o.respectRobots !== false;
    const timeoutMs = o.timeoutMs ?? 30_000;
    const budgetMs = o.budgetMs ?? CAPTURE_WINDOW_MS;
    const deadline = Date.now() + budgetMs;

    await enforceRobots(url, respect, o.signal);

    return withIsolatedPage("capture_api", url, { cookies: o.cookies, signal: o.signal }, async (s) => {
      const cap = attachJsonCapture(s.page);
      try {
        const { pageInfo } = await navigateAndSettle(s, url, "capture_api", timeoutMs, o.signal);

        // Execute user actions within budget
        let complete = true;
        for (const a of actions) {
          if (Date.now() >= deadline || o.signal?.aborted) {
            complete = false;
            break;
          }
          if (a.type === "wait") {
            await new Promise((r) => setTimeout(r, Math.min(a.ms, 10_000)));
          } else if (a.type === "scroll") {
            await s.page.evaluate(`(() => { window.scrollTo(0, document.documentElement.scrollHeight); window.dispatchEvent(new Event("scroll")); })()`);
            await waitForPageReady(s.page, s.tracker, { maxWaitMs: 1500, mode: "capture_api", signal: o.signal });
          } else if (a.type === "click") {
            await s.page.locator(a.css).first().click({ timeout: 5000 }).catch(() => {});
            await waitForPageReady(s.page, s.tracker, { maxWaitMs: 2000, mode: "capture_api", signal: o.signal });
          }
        }

        const pageSnap = (await s.page
          .evaluate(`(() => ({
            url: location.href,
            text: (document.body && document.body.innerText) || "",
            links: [...document.querySelectorAll("a[href]")].map((a) => a.href).filter((h) => /doc|api|developer|reference|llms/i.test(h)).slice(0, 200),
          }))()`)
          .catch(() => ({ url: s.page.url(), text: "", links: [] as string[] }))) as { url: string; text: string; links: string[] };

        const wall = !!(await callContent<{ wall?: boolean }>(s.page, opts.cfg.extensionDir, { cmd: "signInWall" }, true).catch(() => ({ wall: false }))).wall;
        const embedded = await callContent<NetRecord[]>(s.page, opts.cfg.extensionDir, { cmd: "embedded" }, true).catch(() => [] as NetRecord[]);
        const recs = await cap.take();
        const big = recs.filter((r) => r.skipped === "too_large" && leftBehind(r)).sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0));

        return {
          endpoints: summarizeNetRecords([...recs, ...(Array.isArray(embedded) ? embedded : [])], pageSnap),
          page_words: pageSnap.text.match(/\p{L}+/gu)?.length ?? 0,
          skipped: {
            too_large: big.length,
            not_json: recs.filter((r) => r.skipped === "not_json").length,
            largest: big[0]?.url,
          },
          public_api_hints: apiHints(pageSnap.links, pageSnap.url || url),
          ...(pageInfo.httpStatus ? { page_status: pageInfo.httpStatus } : {}),
          ...(pageInfo.title ? { page_title: pageInfo.title } : {}),
          ...(pageInfo.challenge ? { page_challenge: pageInfo.challenge } : {}),
          ...(wall ? { page_wall: true as const } : {}),
          ...(complete ? {} : { window_cut: true as const }),
        };
      } finally {
        cap.dispose();
      }
    });
  }

  // -------------------------------------------------------------------------
  // Public Operation 4: Full RemoteJob Execution (`RunEvent` stream for api.ts)
  // -------------------------------------------------------------------------

  async function runDetailsJob(
    job: Extract<RemoteJob, { mode: "details" }>,
    on: (e: RunEvent) => void,
    runOpts: DirectRunOptions,
  ): Promise<void> {
    const respect = job.respectRobots !== false;
    const steps: DetailsStep[] = [...(job.steps ?? [])];
    if (job.fields?.length) steps.push({ kind: "elements", fields: cssFields(job.fields) });
    for (const action of job.actions) steps.push({ kind: "action", action });
    const kind = pageKind(steps);
    const isTextMode = kind === "text";
    const timeoutMs = job.options.timeoutMs ?? 30_000;
    const concurrency = Math.max(1, Math.min(job.options.concurrency || 3, maxConcurrency));
    let done = 0;

    // Process URLs with bounded concurrency, each in its own isolated BrowserContext
    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, job.urls.length) }, async () => {
      while (cursor < job.urls.length && !runOpts.signal?.aborted) {
        const idx = cursor++;
        const url = job.urls[idx];
        let row: Row;
        let pageInfo: PageInfo = {};
        try {
          await enforceRobots(url, respect, runOpts.signal);
          const result = await withIsolatedPage(isTextMode ? "text" : "details", url, runOpts, async (s) => {
            const nav = await navigateAndSettle(s, url, isTextMode ? "text" : "details", timeoutMs, runOpts.signal);
            pageInfo = nav.pageInfo;
            if ((pageInfo.httpStatus ?? 0) >= 400) {
              const blocked = await classifyBrowserBlock(s.page, url, isTextMode ? "text" : "details", nav.response, pageInfo);
              if (blocked) return { ...blocked, preStamped: true as const };
              throw new Error(`HTTP ${pageInfo.httpStatus}`);
            }
            const structured = structuredNote(pageInfo.contentType, pageInfo.sniffed);
            if (structured) throw new Error(structured);

            if (job.preActions?.length) {
              const pre = await callContent<DirectPreActionReport>(s.page, opts.cfg.extensionDir, { cmd: "preActions", actions: job.preActions }, true);
              if (pre.executed > 0) await s.page.waitForTimeout(150);
            }

            const outRow: Row = { _url: url };
            let pageWords: number | undefined;

            // Execute text step with our IPI-safe structural Markdown serializer; other steps via content.js core!
            const nonTextSteps = steps.filter((st) => st.kind !== "text");
            const textStep = steps.find((st): st is Extract<DetailsStep, { kind: "text" }> => st.kind === "text");

            if (nonTextSteps.length) {
              const r = await callContent<{ row: Row; pageWords?: number }>(s.page, opts.cfg.extensionDir, { cmd: "extractPage", steps: nonTextSteps }, true);
              Object.assign(outRow, r.row);
              pageWords = r.pageWords;
            }
            if (textStep) {
              const md = await extractRenderedMarkdown(s.page, textStep.options);
              const softBlocked = await classifyBrowserBlock(s.page, url, "text", nav.response, pageInfo, {
                title: md.title,
                text: md.text,
                visibleWords: md.word_count,
                pageWords: md.pageWords,
              });
              if (softBlocked) return { ...softBlocked, preStamped: true as const };
              Object.assign(outRow, textStep.options.includeMetadata ? md.metadata : { title: md.title }, {
                text: md.text,
                word_count: md.word_count,
              });
              pageWords = md.pageWords;
            }
            return { row: outRow, pageInfo: { ...pageInfo, pageWords }, preStamped: false as const };
          });
          row = result.preStamped ? result.row : pageRow(result.row, kind, result.pageInfo, new Date().toISOString());
        } catch (e) {
          if (runOpts.signal?.aborted) return;
          if (e instanceof BrowserUnavailableError) {
            row = { _url: url, _status: "error", _reason: "browser_unavailable", _error: e.message, _fetched_at: new Date().toISOString() };
          } else {
            const msg = e instanceof Error ? e.message : String(e);
            row = pageRow({ _url: url, _error: msg }, kind, pageInfo, new Date().toISOString());
            if (msg.startsWith("ssrf_blocked:") || msg.includes("non-http(s)")) row._reason = "ssrf_blocked";
            else if (pageInfo.httpStatus === 429 && !row._reason) row._reason = "rate_limited";
          }
        }
        on({ type: "rows", startIdx: idx, rows: [row] });
        on({ type: "progress", done: ++done, total: job.urls.length, message: url });
        if (job.options.delayMs && cursor < job.urls.length && !runOpts.signal?.aborted) {
          await new Promise((r) => setTimeout(r, Math.min(job.options.delayMs, 10_000)));
        }
      }
    });
    await Promise.all(workers);
  }

  async function resolvePagination(page: Page, p: RemotePagination, containerCss?: string): Promise<{ method: "none" | "navigate" | "click_button" | "scroll"; next?: SelectorSet; maxPages: number }> {
    const maxPages = p.maxPages ?? (p.method === "scroll" ? 50 : 1000);
    if (p.method === "none") return { method: "none", maxPages };
    if (p.method === "scroll") return { method: "scroll", maxPages };
    if (p.method === "auto") {
      const { next } = await callContent<{ next: { selector: SelectorSet; kind: "navigate" | "click_button" } | null }>(
        page,
        opts.cfg.extensionDir,
        { cmd: "findNext", container: containerCss },
        true,
      ).catch(() => ({ next: null }));
      if (next) return { method: next.kind, next: next.selector, maxPages };
      return { method: "scroll", maxPages };
    }
    return { method: p.method, next: p.next ?? (p.nextCss ? cssSet(p.nextCss) : undefined), maxPages };
  }

  async function paginateDirect(
    s: SessionHandle,
    pag: { method: "none" | "navigate" | "click_button" | "scroll"; next?: SelectorSet; maxPages: number },
    maxItems: number,
    timeoutMs: number,
    respectRobots: boolean,
    read: () => Promise<Row[]>,
    emitRows: (rows: Row[], startIdx: number) => void,
    emitProgress: (done: number, msg: string) => void,
    identified: (r: Row, rows: Row[]) => boolean,
    rowKey: (r: Row) => string,
    signal?: AbortSignal,
  ): Promise<StopReason | undefined> {
    const seen = new Set<string>();
    const shown = new Map<string, number>();
    const seenPages = new Set<string>();
    let count = 0;
    let pageNum = 1;

    const take = (rows: Row[]): number => {
      const keys = rows.map(rowKey);
      if (pag.method !== "scroll") {
        const sig = keys.join("\n");
        if (seenPages.has(sig)) return 0;
        seenPages.add(sig);
      }
      const ids = rows.map((r) => identified(r, rows));
      const here = new Map<string, number>();
      for (const [i, k] of keys.entries()) if (!ids[i]) here.set(k, (here.get(k) ?? 0) + 1);
      if (pag.method !== "scroll" && rows.length && [...shown].some(([k, n]) => (here.get(k) ?? 0) < n)) shown.clear();
      const nth = new Map<string, number>();
      const fresh = rows
        .filter((_, i) => {
          const k = keys[i];
          if (ids[i]) {
            const dup = seen.has(k);
            seen.add(k);
            return !dup;
          }
          nth.set(k, (nth.get(k) ?? 0) + 1);
          return nth.get(k)! > (shown.get(k) ?? 0);
        })
        .slice(0, Math.max(0, maxItems - count));
      for (const [k, n] of here) shown.set(k, Math.max(n, shown.get(k) ?? 0));
      if (fresh.length) {
        emitRows(fresh, count);
        count += fresh.length;
      }
      emitProgress(count, pag.method === "none" ? "" : `${pag.method === "scroll" ? "Scroll" : "Page"} ${pageNum}`);
      return fresh.length;
    };

    take(await read());
    let misses = 0;
    let ranOut = false;

    while (pag.method !== "none" && pageNum < pag.maxPages && count < maxItems && !signal?.aborted) {
      pageNum++;
      if (pag.method === "scroll") {
        await s.page.evaluate(`(() => { window.scrollTo(0, document.documentElement.scrollHeight); window.dispatchEvent(new Event("scroll")); })()`);
        await new Promise((r) => setTimeout(r, 220));
        await waitForPageReady(s.page, s.tracker, { maxWaitMs: Math.min(timeoutMs, 2500), quietMs: 80, mode: "list", signal });
      } else {
        if (!pag.next) break;
        const beforeUrl = s.page.url();
        const clicked = await callContent<{ ok: boolean }>(s.page, opts.cfg.extensionDir, { cmd: "click", target: pag.next }, true).catch(() => ({ ok: true }));
        if (!clicked.ok) {
          ranOut = true;
          break;
        }
        if (pag.method === "navigate") {
          await s.page
            .waitForURL((u) => u.href !== beforeUrl, { timeout: Math.min(timeoutMs, 10_000), waitUntil: "domcontentloaded" })
            .catch(() => {});
          const nowUrl = s.page.url();
          if (respectRobots && nowUrl && nowUrl !== beforeUrl) {
            const v = await checkRobots(nowUrl, signal);
            if (!v.allowed) break;
          }
        } else {
          await new Promise((r) => setTimeout(r, 220));
        }
        await waitForPageReady(s.page, s.tracker, { maxWaitMs: Math.min(timeoutMs, 3000), quietMs: 60, mode: "list", signal });
      }
      const fresh = take(await read());
      misses = fresh > 0 ? 0 : misses + 1;
      if (misses >= (pag.method === "navigate" ? 1 : 2)) {
        ranOut = true;
        break;
      }
    }

    if (!ranOut || signal?.aborted) return undefined;
    const { wall } = await callContent<{ wall?: boolean }>(s.page, opts.cfg.extensionDir, { cmd: "signInWall" }, true).catch(() => ({ wall: false }));
    return wall ? "login_required" : undefined;
  }

  async function runListJob(
    job: Extract<RemoteJob, { mode: "list" }>,
    on: (e: RunEvent) => void,
    runOpts: DirectRunOptions,
  ): Promise<RunEnd | undefined> {
    const respect = job.respectRobots !== false;
    const timeoutMs = job.options.timeoutMs ?? 30_000;
    const maxItems = job.options.maxItems ?? Infinity;
    const urls = job.urls?.length ? job.urls : [job.url];
    const multiUrl = Boolean(job.urls?.length);

    let activeList: ConcreteList | undefined;
    let totalEmitted = 0;
    let stopReason: StopReason | undefined;

    for (let uIdx = 0; uIdx < urls.length && totalEmitted < maxItems && !runOpts.signal?.aborted; uIdx++) {
      const url = urls[uIdx];
      let lastInfo: PageInfo = {};
      try {
        await enforceRobots(url, respect, runOpts.signal);
        await withIsolatedPage("list", url, runOpts, async (s) => {
          const { pageInfo } = await navigateAndSettle(s, url, "list", timeoutMs, runOpts.signal);
          lastInfo = pageInfo;
          const structured = structuredNote(pageInfo.contentType, pageInfo.sniffed);
          if (structured) throw new Error(`${url}: ${structured}`);
          if ((pageInfo.httpStatus ?? 0) >= 400) throw new Error(`HTTP ${pageInfo.httpStatus}`);

          if (job.preActions?.length) {
            const pre = await callContent<DirectPreActionReport>(s.page, opts.cfg.extensionDir, { cmd: "preActions", actions: job.preActions }, true);
            if (pre.executed > 0) await s.page.waitForTimeout(150);
          }

          let found: ConcreteList;
          if (job.list) {
            const r = await callContent<{ list: ConcreteList | null }>(s.page, opts.cfg.extensionDir, { cmd: "resolveList", list: job.list }, true);
            if (!r.list) throw new Error(`the recipe's list was not found on ${url}`);
            found = r.list;
          } else {
            type ItemMatch = { invalid: true } | { index: number; exact: true } | { index: number; container: true } | { index: number };
            const det = await callContent<{ lists: DetectedList[]; match?: ItemMatch | null; hits?: number; direct?: ConcreteList }>(
              s.page,
              opts.cfg.extensionDir,
              { cmd: "detectLists", ...(job.item !== undefined ? { item: job.item } : {}) },
              true,
            );
            const byIndex = det.lists[job.candidate];
            const picked =
              job.item === undefined
                ? byIndex
                : byIndex?.list.item === job.item
                  ? byIndex
                  : (det.lists.find((l) => l.list.item === job.item) ?? (det.match && "exact" in det.match ? det.lists[det.match.index] : undefined));
            if (picked) found = picked.list;
            else if (job.item !== undefined && det.direct) found = det.direct;
            else
              throw new Error(
                job.item !== undefined
                  ? `list ${job.item} not found on page (found ${det.lists.length}). Call detect_lists to see the candidates.`
                  : `No list #${job.candidate} on ${url} (found ${det.lists.length}). Call detect_lists to see the candidates.`,
              );
          }

          let currentList: ConcreteList = activeList
            ? { ...activeList, container: found.container, item: found.item, deep: found.deep }
            : applyJobColumns(job, found);

          const startCols = new Set(currentList.fields.map((f) => f.name));
          const rowKey = currentList.auto
            ? (r: Row) => JSON.stringify(Object.keys(r).every((k) => startCols.has(k)) ? r : Object.fromEntries(Object.entries(r).filter(([k]) => startCols.has(k))))
            : (r: Row) => JSON.stringify(r);
          let grow = Boolean(activeList);

          const read = async () => {
            const res = await callContent<ListRead>(s.page, opts.cfg.extensionDir, { cmd: "extractList", list: currentList, grow }, true);
            grow = true;
            currentList = { ...currentList, ...(res.fields ? { fields: res.fields } : {}), ...(res.grown !== undefined ? { grown: res.grown } : {}), ...(res.kinds ? { kinds: res.kinds } : {}), ...(res.declined ? { declined: res.declined } : {}), ...(res.rareLater ? { rareLater: res.rareLater } : {}) };
            return res.rows;
          };

          const pag = await resolvePagination(s.page, job.pagination, firstCss(found.container));
          const pageStop = await paginateDirect(
            s,
            pag,
            maxItems - totalEmitted,
            timeoutMs,
            respect,
            read,
            (rows) => {
              const now = new Date().toISOString();
              const out = multiUrl ? rows.map((r) => ({ _source_url: url, ...r, _fetched_at: now })) : rows;
              on({ type: "rows", startIdx: totalEmitted, rows: out });
              totalEmitted += out.length;
            },
            (_done, msg) => on({ type: "progress", done: totalEmitted, message: multiUrl ? `URL ${uIdx + 1} of ${urls.length}${msg ? ` · ${msg}` : ""}` : msg }),
            linkedRowCheck(currentList.fields),
            rowKey,
            runOpts.signal,
          );
          if (pageStop) stopReason = pageStop;
          activeList = currentList;
        });
      } catch (e) {
        if (!multiUrl) throw e;
        if (runOpts.signal?.aborted) break;
        const msg = e instanceof Error ? e.message : String(e);
        const failRow = pageRow({ _source_url: url, _error: msg }, "details", lastInfo, new Date().toISOString());
        if (/^No list #\d+ on |not found on page|was not found on /i.test(msg)) failRow._status = "empty";
        on({ type: "rows", startIdx: totalEmitted++, rows: [failRow] });
      }
    }

    return {
      grown: activeList?.grown ? activeList.fields.slice(-activeList.grown).map((f) => f.name) : [],
      ...(activeList?.rareLater?.length ? { rareLater: activeList.rareLater } : {}),
      ...(stopReason ? { stopReason } : {}),
    };
  }

  async function runApiJob(
    job: Extract<RemoteJob, { mode: "api" }>,
    on: (e: RunEvent) => void,
    runOpts: DirectRunOptions,
  ): Promise<RunEnd | undefined> {
    const respect = job.respectRobots !== false;
    const timeoutMs = job.options.timeoutMs ?? 30_000;
    const maxItems = job.options.maxItems ?? Infinity;
    await enforceRobots(job.url, respect, runOpts.signal);

    return withIsolatedPage("api", job.url, runOpts, async (s) => {
      const cap = attachJsonCapture(s.page);
      try {
        await navigateAndSettle(s, job.url, "api", timeoutMs, runOpts.signal);
        const pag = await resolvePagination(s.page, job.pagination);
        const seenEmbedded = new Set<string>();
        const earlier = new Set<string>();
        const all: NetRecord[] = [];
        let emitted = 0;

        const read = async () => {
          const recs = await cap.take();
          all.push(...recs.slice(0, Math.max(0, MAX_NET_RECORDS - all.length)));
          if (job.api.urlPattern.startsWith("embedded:")) {
            const emb = await callContent<NetRecord[]>(s.page, opts.cfg.extensionDir, { cmd: "embedded" }, true).catch(() => [] as NetRecord[]);
            for (const r of Array.isArray(emb) ? emb : []) {
              const k = JSON.stringify(r.body);
              if (!seenEmbedded.has(k)) {
                seenEmbedded.add(k);
                recs.push(r);
              }
            }
          }
          return recs.flatMap((rec) => {
            const rows = apiRows([rec], job.api);
            const keys = rows.map((r) => JSON.stringify(r));
            const fresh = rows.filter((_, i) => !earlier.has(keys[i]));
            for (const k of keys) earlier.add(k);
            return fresh;
          });
        };

        const stop = await paginateDirect(
          s,
          pag,
          maxItems,
          timeoutMs,
          respect,
          read,
          (rows) => {
            on({ type: "rows", startIdx: emitted, rows });
            emitted += rows.length;
          },
          (done, msg) => on({ type: "progress", done, message: msg }),
          () => false,
          (r) => JSON.stringify(r),
          runOpts.signal,
        );
        if (!emitted && !runOpts.signal?.aborted) throw new Error(apiEmptyReason(all, job.api));
        return stop ? { stopReason: stop } : undefined;
      } finally {
        cap.dispose();
      }
    });
  }

  async function runContactsJob(
    job: Extract<RemoteJob, { mode: "contacts" }>,
    on: (e: RunEvent) => void,
    runOpts: DirectRunOptions,
  ): Promise<void> {
    const respect = job.respectRobots !== false;
    const timeoutMs = job.options.timeoutMs ?? 30_000;
    const c = job.contacts;
    let done = 0;

    for (let i = 0; i < job.urls.length && !runOpts.signal?.aborted; i++) {
      const start = job.urls[i];
      let row: Row;
      let startInfo: PageInfo = {};
      try {
        await enforceRobots(start, respect, runOpts.signal);
        const pages: PageEmails[] = [];
        await withIsolatedPage("contacts", start, runOpts, async (s) => {
          const visit = async (url: string, isStart = false): Promise<string[]> => {
            if (!isStart) await enforceRobots(url, respect, runOpts.signal);
            const nav = await navigateAndSettle(s, url, "contacts", timeoutMs, runOpts.signal);
            if (isStart) {
              startInfo = nav.pageInfo;
              if ((startInfo.httpStatus ?? 0) >= 400) throw new Error(`HTTP ${startInfo.httpStatus}`);
            }
            const res = await callContent<PageContacts>(s.page, opts.cfg.extensionDir, { cmd: "contacts", options: c }, true);
            pages.push({ emails: res.emails, social: res.social });
            return res.links;
          };
          const seen = new Set([new URL(start).href.replace(/#.*$/, "")]);
          let frontier = subPages(await visit(start, true), start, c, seen);
          for (let depth = 1; depth <= c.maxDepth && frontier.length && !runOpts.signal?.aborted; depth++) {
            const next: string[] = [];
            for (const sub of frontier) {
              if (runOpts.signal?.aborted || pages.length >= 100) break;
              const links = await visit(sub).catch(() => [] as string[]);
              if (depth < c.maxDepth) next.push(...subPages(links, start, c, seen));
            }
            frontier = next;
          }
        });
        row = pageRow(contactsRow(start, pages, c), "contacts", startInfo, new Date().toISOString());
      } catch (e) {
        if (runOpts.signal?.aborted) return;
        const msg = e instanceof Error ? e.message : String(e);
        row = pageRow({ _url: start, _error: msg }, "contacts", startInfo, new Date().toISOString());
        if (e instanceof BrowserUnavailableError) row._reason = "browser_unavailable";
      }
      on({ type: "rows", startIdx: i, rows: [row] });
      on({ type: "progress", done: ++done, total: job.urls.length, message: start });
    }
  }

  async function runImagesJob(
    job: Extract<RemoteJob, { mode: "images" }>,
    on: (e: RunEvent) => void,
    runOpts: DirectRunOptions,
  ): Promise<void> {
    const respect = job.respectRobots !== false;
    const timeoutMs = job.options.timeoutMs ?? 30_000;
    const maxItems = job.options.maxItems ?? Infinity;
    const reps: [number, number][] = [];
    const seen = new Set<string>();
    let count = 0;
    let done = 0;

    for (const url of job.urls) {
      if (runOpts.signal?.aborted || count >= maxItems) break;
      let rows: Row[];
      try {
        await enforceRobots(url, respect, runOpts.signal);
        rows = await withIsolatedPage("images", url, runOpts, async (s) => {
          const { pageInfo } = await navigateAndSettle(s, url, "images", timeoutMs, runOpts.signal);
          const note = structuredNote(pageInfo.contentType, pageInfo.sniffed);
          if (note) throw new Error(note);
          const { images } = await callContent<{ images: FoundImage[] }>(s.page, opts.cfg.extensionDir, { cmd: "images" }, true);
          return pickImages(images, job.images, seen).map((im) => imageRow(im, url, reps));
        });
      } catch (e) {
        if (runOpts.signal?.aborted) return;
        const msg = e instanceof Error ? e.message : String(e);
        rows = [{ _url: url, _error: msg, ...(e instanceof BrowserUnavailableError ? { _reason: "browser_unavailable" } : {}) }];
      }
      rows = rows.slice(0, Math.max(0, maxItems - count));
      if (rows.length) {
        on({ type: "rows", startIdx: count, rows });
        count += rows.length;
      }
      on({ type: "progress", done: ++done, total: job.urls.length, message: url });
    }
  }

  /**
   * Execute a RemoteJob directly on headless Chromium and emit RunEvents matching `hub.run` / `startRun`.
   * Always terminates with a single `done` event (never leaves a run hanging).
   */
  async function runJob(job: RemoteJob, on: (e: RunEvent) => void, runOpts: DirectRunOptions = {}): Promise<void> {
    try {
      let end: RunEnd | undefined;
      if (job.mode === "details") await runDetailsJob(job, on, runOpts);
      else if (job.mode === "list") end = await runListJob(job, on, runOpts);
      else if (job.mode === "api") end = await runApiJob(job, on, runOpts);
      else if (job.mode === "contacts") await runContactsJob(job, on, runOpts);
      else if (job.mode === "images") await runImagesJob(job, on, runOpts);
      else throw new Error(`direct_browser does not support mode "${job.mode}"`);

      if (runOpts.signal?.aborted) {
        on({ type: "done", status: "cancelled", ...end });
      } else {
        on({ type: "done", status: "completed", ...end });
      }
    } catch (e) {
      if (runOpts.signal?.aborted) {
        on({ type: "done", status: "cancelled" });
      } else {
        const msg = e instanceof Error ? e.message : String(e);
        on({ type: "done", status: "failed", error: msg });
      }
    }
  }

  async function close(): Promise<void> {
    const slots = contextPool.splice(0);
    await Promise.allSettled(slots.map((s) => s.context.close().catch(() => {})));
    const h = owned;
    owned = null;
    await h?.browser.close().catch(() => {});
  }

  return {
    isEnabled: () => !isDirectBrowserDisabled(),
    canHandle: canDirectHandle,
    extractText,
    detectLists,
    captureApi,
    runJob,
    stats: () => ({
      ...semaphore.stats,
      browserConnected: Boolean(owned?.browser.isConnected()),
      poolSize: contextPool.length,
      poolIdle: contextPool.filter((s) => !s.inUse).length,
    }),
    close,
  };
}

export type DirectBrowser = ReturnType<typeof createDirectBrowser>;
export { DEFAULT_DELAYS };
