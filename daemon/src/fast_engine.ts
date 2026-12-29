import {
  classifyHttpResponse,
  detectOfficeFormat,
  isOfficeContentType,
  isPdfBytes,
  isPdfContentType,
  nextStep,
  officeFormatFromUrl,
  structuredKind,
  XML_START,
  type OfficeFormat,
  type Reason,
  type RowStatus,
} from "@hasat/shared";
import { AdaptiveRouter, type ExecutionLane, type RouteMode } from "./adaptive_router";
import { extractFromHtml, extractStylesheetUrls, type ExtractedSection, type SsrPayloads } from "./fast_extract";
import { fastHttpFetch, FastHttpError, type FastHttpOptions } from "./fast_http";
import {
  createEmptyCssRuleSet,
  extractHiddenCssRules,
  sanitizeSvg,
  sanitizeTextPlane,
  wrapUntrustedContent,
  type HiddenCssRuleSet,
} from "./ipi_sanitize";
import { extractOfficeBuffer, type OfficeSheetMeta } from "./office_extract";
import { extractPdfBuffer } from "./pdf_extract";
import { detectOcrBackend, ocrPdfBuffer, type OcrBackend } from "./pdf_ocr";
import { RobotsCache, type RobotsCacheOptions } from "./robots_cache";

export type AblationFlags = {
  disableProtocolNative?: boolean;
  disableFastHttp?: boolean;
  disableIpiSanitize?: boolean;
  disableAdaptiveCache?: boolean;
};

export type FastEngineOptions = {
  robots?: RobotsCacheOptions;
  routerTtlMs?: number;
  ablations?: AblationFlags;
  /** Enable in-memory HTTP conditional validation cache (ETag / Last-Modified -> 304 Not Modified). Default: true. */
  conditionalCache?: boolean;
  /** Maximum entries in the conditional validation cache (default: 128). */
  conditionalCacheMaxEntries?: number;
};

export type FastReadOptions = {
  mode?: RouteMode;
  browser?: "headless" | "chrome";
  useSession?: boolean;
  noBrowser?: boolean;
  respectRobots?: boolean;
  robotsReason?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxBytes?: number;
  maxPdfPages?: number;
  pdfPageStart?: number;
  /** 1-based starting page cursor for multi-call PDF continuation (alias for pdfPageStart). */
  pageCursor?: number;
  /** Enable/disable automatic $0 local OCR on scanned/image-only PDFs (default: true). */
  ocr?: boolean;
  /** Maximum pages to OCR in a single call when OCR triggers (default: 25). */
  ocrMaxPages?: number;
  removeNavigation?: boolean;
  removeAds?: boolean;
  resolveRelativeUrls?: boolean;
  wrapUntrusted?: boolean;
  allowPrivate?: boolean;
  /** Enable/disable conditional HTTP cache (ETag / If-Modified-Since -> 304) for this call. Defaults to engine setting. */
  useCache?: boolean;
  ablations?: AblationFlags;
};

export type FastReadResult = {
  /** Whether the fast engine completely handled this URL without needing Chromium. */
  handled: boolean;
  /** True when the URL needs headless browser or Chrome session (e.g. zero-SSR CSR SPA, AWS WAF 202, use_session). */
  needsBrowser: boolean;
  lane: ExecutionLane;
  url: string;
  finalUrl: string;
  httpStatus?: number;
  /** True when served from in-memory conditional validation cache via HTTP 304 Not Modified (0-byte body transfer). */
  cacheHit?: boolean;
  contentType: string;
  status: RowStatus;
  reason?: Reason;
  next?: string;
  warning?: string;
  error?: string;
  title: string;
  description?: string;
  author?: string;
  language?: string;
  markdown: string;
  wordCount: number;
  pageWords?: number;
  sections?: ExtractedSection[];
  codeBlockCount?: number;
  codeLanguages?: string[];
  tableCount?: number;
  linkCount?: number;
  ssr?: SsrPayloads;
  spaSignals?: string[];
  retryAfterSeconds?: number;
  /** Structured payload kind when the URL returned JSON, CSV, XML, PDF, Office, SVG, or binary image. */
  mediaKind: "markdown" | "html" | "pdf" | "office" | "svg" | "image" | "json" | "csv" | "xml" | "text" | "error";
  protocolNativeMarkdown?: boolean;
  truncatedByByteCap?: boolean;
  /** For PDF responses */
  pdf?: {
    pages: number;
    totalPages: number;
    extractedPages: number;
    pageStart: number;
    pageRange: [number, number] | null;
    nextPageCursor: number | null;
    isScanned: boolean;
    truncated: boolean;
    truncatedByPageCap: boolean;
    ocrUsed: boolean;
    ocrBackend: OcrBackend;
    ocrConfidence?: number;
  };
  /** For Office (.docx / .pptx / .xlsx) responses */
  officeFormat?: OfficeFormat;
  office?: {
    format: OfficeFormat;
    sheetCount?: number;
    slideCount?: number;
    sheets?: OfficeSheetMeta[];
    truncated: boolean;
  };
  /** For SVG responses */
  svg?: { sanitized: string; strippedActiveContent: boolean };
  /** For structured JSON/CSV/XML responses */
  rawBody?: string;
  bytesRead: number;
  elapsedMs: number;
};

function resolveAblations(base?: AblationFlags, override?: AblationFlags): Required<AblationFlags> {
  return {
    disableProtocolNative: override?.disableProtocolNative ?? base?.disableProtocolNative ?? process.env.HASAT_DISABLE_PROTOCOL_NATIVE === "1",
    disableFastHttp: override?.disableFastHttp ?? base?.disableFastHttp ?? process.env.HASAT_DISABLE_FAST_HTTP === "1",
    disableIpiSanitize: override?.disableIpiSanitize ?? base?.disableIpiSanitize ?? process.env.HASAT_DISABLE_IPI_SANITIZE === "1",
    disableAdaptiveCache: override?.disableAdaptiveCache ?? base?.disableAdaptiveCache ?? process.env.HASAT_DISABLE_ADAPTIVE_CACHE === "1",
  };
}

function sniffImageType(buf: Buffer, contentType: string): string {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  if (buf.length >= 6 && buf.subarray(0, 4).toString("ascii") === "GIF8") return "image/gif";
  return contentType.split(";")[0].trim().toLowerCase() || "application/octet-stream";
}

/**
 * Sample raw HTML for WAF/CAPTCHA/soft-block classification so large inline `<style>`/`<script>`
 * blocks in `<head>` never push `<body>` challenge widgets or copy past the sample window.
 */
function sampleHtmlForClassification(text: string | undefined): string | undefined {
  if (!text) return undefined;
  if (text.length <= 65_536) return text;
  const headPart = text.slice(0, 32_768);
  const bodyIdx = text.search(/<body\b/i);
  if (bodyIdx >= 32_768) {
    return `${headPart}\n${text.slice(bodyIdx, bodyIdx + 32_768)}`;
  }
  return text.slice(0, 65_536);
}

/**
 * Unified local $0 Fast Engine facade (Wave 1 Track A -> consumed by Wave 2 api.ts & cli.ts).
 *
 * Orchestrates:
 * - Path-pattern-aware AdaptiveRouter (H_3)
 * - Persistent RFC 9309 RobotsCache (H_9)
 * - Streaming SSRF-safe & protocol-native FastHTTP (H_1, H_8)
 * - Iterative structural HTML->Markdown + SSR + Zero-SSR SPA detector (H_1, H_6)
 * - Local multi-column technical PDF extractor (H_6)
 * - Two-plane IPI & SVG XSS sanitizer (H_8)
 * - Multi-lingual honest S3/S7 verdict classifier (H_8)
 */
const MAX_CSS_SHEETS = 2;
const MAX_CSS_BYTES = 256 * 1024;
const CSS_CACHE_TTL_MS = 5 * 60_000;
const CSS_NEGATIVE_CACHE_TTL_MS = 5 * 60_000;
const MAX_CSS_CACHE_ENTRIES = 128;
const EMPTY_CSS_RULES: HiddenCssRuleSet = createEmptyCssRuleSet();

type ConditionalCacheEntry = {
  etag?: string;
  lastModified?: string;
  result: FastReadResult;
};

export class FastEngine {
  readonly robots: RobotsCache;
  readonly router: AdaptiveRouter;
  private readonly defaultAblations?: AblationFlags;
  private readonly conditionalCacheEnabled: boolean;
  private readonly conditionalCacheMax: number;
  private readonly httpCache = new Map<string, ConditionalCacheEntry>();
  private readonly cssRuleCache = new Map<string, { rules: HiddenCssRuleSet; expiresAt: number; ok: boolean }>();

  constructor(opts: FastEngineOptions = {}) {
    this.robots = new RobotsCache(opts.robots);
    this.router = new AdaptiveRouter({ ttlMs: opts.routerTtlMs });
    this.defaultAblations = opts.ablations;
    this.conditionalCacheEnabled = opts.conditionalCache ?? true;
    this.conditionalCacheMax = Math.max(1, opts.conditionalCacheMaxEntries ?? 128);
  }

  private cacheKeyFor(url: string, opts: FastReadOptions): string {
    return `${url}\0${opts.removeNavigation ?? true}\0${opts.removeAds ?? true}\0${opts.resolveRelativeUrls ?? true}\0${opts.wrapUntrusted ?? false}`;
  }

  private putHttpCache(key: string, entry: ConditionalCacheEntry): void {
    if (this.httpCache.has(key)) this.httpCache.delete(key);
    else if (this.httpCache.size >= this.conditionalCacheMax) {
      const oldest = this.httpCache.keys().next().value;
      if (oldest) this.httpCache.delete(oldest);
    }
    this.httpCache.set(key, entry);
  }

  clearCache(): void {
    this.httpCache.clear();
  }

  private putCssCache(sheetUrl: string, rules: HiddenCssRuleSet, ok: boolean): void {
    if (this.cssRuleCache.size >= MAX_CSS_CACHE_ENTRIES) {
      const oldest = this.cssRuleCache.keys().next().value;
      if (oldest) this.cssRuleCache.delete(oldest);
    }
    this.cssRuleCache.set(sheetUrl, {
      rules,
      ok,
      expiresAt: Date.now() + (ok ? CSS_CACHE_TTL_MS : CSS_NEGATIVE_CACHE_TTL_MS),
    });
  }

  /**
   * Fetch and parse up to 2 same-origin external `<link rel="stylesheet">` sheets in parallel via
   * SSRF-safe keep-alive `fastHttpFetch` (bounded to <= 256 KB per sheet, tight 2500ms timeout,
   * caching ALL outcomes — 2xx parsed rules AND non-2xx/error/empty results — so repeat reads pay 0 ms).
   */
  private async resolveExternalCssRules(
    html: string,
    finalUrl: string,
    opts: { timeoutMs?: number; allowPrivate?: boolean; headers?: Record<string, string> },
  ): Promise<HiddenCssRuleSet[]> {
    const urls = extractStylesheetUrls(html, finalUrl, MAX_CSS_SHEETS);
    if (!urls.length) return [];

    const now = Date.now();
    const results: HiddenCssRuleSet[] = [];
    const toFetch: string[] = [];

    for (const sheetUrl of urls) {
      const cached = this.cssRuleCache.get(sheetUrl);
      if (cached && cached.expiresAt > now) {
        if (cached.ok) results.push(cached.rules);
      } else {
        if (cached) this.cssRuleCache.delete(sheetUrl);
        toFetch.push(sheetUrl);
      }
    }

    if (toFetch.length > 0) {
      const sheetTimeout = Math.min(opts.timeoutMs ?? 10_000, 2_500);
      const fetched = await Promise.all(
        toFetch.map(async (sheetUrl): Promise<HiddenCssRuleSet | null> => {
          try {
            const r = await fastHttpFetch(sheetUrl, {
              timeoutMs: sheetTimeout,
              maxBytes: MAX_CSS_BYTES,
              overflowPolicy: "truncate",
              disableProtocolNative: true,
              allowPrivate: opts.allowPrivate,
              headers: {
                ...(opts.headers?.["user-agent"] ? { "user-agent": opts.headers["user-agent"] } : {}),
                accept: "text/css,*/*;q=0.1",
              },
            });
            if (r.status >= 200 && r.status < 300 && r.text) {
              const ct = r.contentType.split(";")[0].trim().toLowerCase();
              if (!ct || ct === "text/css" || ct === "text/plain") {
                const parsed = extractHiddenCssRules(r.text);
                this.putCssCache(sheetUrl, parsed, true);
                return parsed;
              }
            }
            // Negative-cache non-2xx, empty, or non-CSS responses so repeat reads pay 0 ms
            this.putCssCache(sheetUrl, EMPTY_CSS_RULES, false);
            return null;
          } catch {
            // Negative-cache failed/timed-out stylesheet fetches so repeat reads pay 0 ms
            this.putCssCache(sheetUrl, EMPTY_CSS_RULES, false);
            return null;
          }
        }),
      );
      for (const parsed of fetched) {
        if (parsed) results.push(parsed);
      }
    }

    return results;
  }

  async read(url: string, opts: FastReadOptions = {}): Promise<FastReadResult> {
    const t0 = performance.now();
    const ab = resolveAblations(this.defaultAblations, opts.ablations);
    const mode = opts.mode ?? "read";

    // 1. Adaptive routing check
    const route = this.router.decide({
      url,
      mode,
      browser: opts.browser,
      useSession: opts.useSession,
      noBrowser: opts.noBrowser,
      disableFastHttp: ab.disableFastHttp,
      disableProtocolNative: ab.disableProtocolNative,
      disableAdaptiveCache: ab.disableAdaptiveCache,
    });

    if (route.lane === "browser" || route.lane === "chrome_session") {
      return {
        handled: false,
        needsBrowser: true,
        lane: route.lane,
        url,
        finalUrl: url,
        contentType: "",
        status: "empty",
        title: "",
        markdown: "",
        wordCount: 0,
        mediaKind: "html",
        bytesRead: 0,
        elapsedMs: performance.now() - t0,
        warning: `routed to ${route.lane} (${route.reason})`,
      };
    }

    // 2. Strict RFC 9309 robots.txt check BEFORE fetching the target URL (always runs so json/shopify respect_robots:false overrides are audited)
    {
      let robotsCheck;
      try {
        robotsCheck = await this.robots.check(url, {
          respectRobots: opts.respectRobots,
          robotsReason: opts.robotsReason,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          handled: true,
          needsBrowser: false,
          lane: route.lane,
          url,
          finalUrl: url,
          contentType: "",
          status: "error",
          reason: "error",
          next: nextStep("error", { text: msg }),
          error: msg,
          title: "",
          markdown: "",
          wordCount: 0,
          mediaKind: "error",
          bytesRead: 0,
          elapsedMs: performance.now() - t0,
        };
      }
      if (!robotsCheck.allowed) {
        const reason = robotsCheck.reason ?? "robots_disallowed";
        return {
          handled: true,
          needsBrowser: false,
          lane: route.lane,
          url,
          finalUrl: url,
          contentType: "",
          status: reason === "site_unreachable" ? "error" : "robots_disallowed",
          reason,
          next: nextStep(reason, { mode, text: robotsCheck.error }),
          error: robotsCheck.error,
          title: "",
          markdown: "",
          wordCount: 0,
          mediaKind: "error",
          bytesRead: 0,
          elapsedMs: performance.now() - t0,
        };
      }
    }

    // 3. Streaming HTTP fetch with DNS-time SSRF guard, redirect-loop termination, and byte-cap
    const isPdfRoute = route.lane === "pdf_direct";
    const isOfficeUrl = Boolean(officeFormatFromUrl(url));
    const isBinaryDocRoute = isPdfRoute || isOfficeUrl;
    let pathnameLower = "";
    try {
      pathnameLower = new URL(url).pathname.toLowerCase();
    } catch {
      // ignore malformed URL here; fastHttpFetch validates protocol/URL
    }
    // Direct plain-text resources (*.txt, e.g. llms.txt, llms-full.txt) and binary documents (*.pdf/.docx/.pptx/.xlsx)
    // MUST NOT advertise `Accept: text/markdown`, because content-negotiation middleware on doc sites can rewrite
    // requests with `Accept: text/markdown` to a short HTML-to-Markdown landing page.
    const isExplicitTxtResource = pathnameLower.endsWith(".txt");
    const cacheEnabled = opts.useCache ?? this.conditionalCacheEnabled;
    const cacheKey = cacheEnabled ? this.cacheKeyFor(url, opts) : undefined;
    const cachedEntry = cacheKey ? this.httpCache.get(cacheKey) : undefined;
    const reqHeaders: Record<string, string> = { ...(opts.headers ?? {}) };
    if (cachedEntry) {
      const lowerKeys = new Set(Object.keys(reqHeaders).map((k) => k.toLowerCase()));
      if (cachedEntry.etag && !lowerKeys.has("if-none-match")) reqHeaders["if-none-match"] = cachedEntry.etag;
      if (cachedEntry.lastModified && !lowerKeys.has("if-modified-since")) reqHeaders["if-modified-since"] = cachedEntry.lastModified;
    }
    const fetchOpts: FastHttpOptions = {
      headers: Object.keys(reqHeaders).length ? reqHeaders : opts.headers,
      timeoutMs: opts.timeoutMs,
      maxBytes: opts.maxBytes ?? (isBinaryDocRoute ? 25 * 1024 * 1024 : 5 * 1024 * 1024),
      overflowPolicy: isBinaryDocRoute ? "error" : "truncate",
      disableProtocolNative: ab.disableProtocolNative || route.lane === "structured_direct" || isExplicitTxtResource || isBinaryDocRoute,
      allowPrivate: opts.allowPrivate,
    };

    let res;
    try {
      res = await fastHttpFetch(url, fetchOpts);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      let reason: Reason = "error";
      if (err instanceof FastHttpError) {
        if (err.code === "timeout") reason = "timeout";
        else if (err.code === "ssrf_blocked" || err.code === "redirect_loop" || err.code === "too_many_redirects" || err.code === "size_exceeded" || err.code === "decompression_bomb") {
          reason = "error";
        }
      }
      return {
        handled: true,
        needsBrowser: false,
        lane: route.lane,
        url,
        finalUrl: url,
        contentType: "",
        status: "error",
        reason,
        next: nextStep(reason, { mode, text: msg }),
        error: msg,
        title: "",
        markdown: "",
        wordCount: 0,
        mediaKind: "error",
        bytesRead: 0,
        elapsedMs: performance.now() - t0,
      };
    }

    // 3b. HTTP 304 Not Modified conditional cache hit — zero body transfer
    if (res.status === 304 && cachedEntry && cacheKey) {
      const refreshedEtag = res.headers["etag"] ?? cachedEntry.etag;
      const refreshedLastMod = res.headers["last-modified"] ?? cachedEntry.lastModified;
      this.putHttpCache(cacheKey, {
        etag: refreshedEtag,
        lastModified: refreshedLastMod,
        result: cachedEntry.result,
      });
      return {
        ...cachedEntry.result,
        httpStatus: 304,
        bytesRead: 0,
        cacheHit: true,
        elapsedMs: performance.now() - t0,
      };
    }

    const remember = (out: FastReadResult): FastReadResult => {
      if (cacheKey && res.status === 200 && out.handled && !out.needsBrowser && out.status === "ok") {
        const etag = res.headers["etag"];
        const lastModified = res.headers["last-modified"];
        if (etag || lastModified) {
          this.putHttpCache(cacheKey, { etag, lastModified, result: out });
        }
      }
      return out;
    };

    const ct = res.contentType;
    const ctBase = ct.split(";")[0].trim().toLowerCase();

    // 4. Honest S3/S7 HTTP verdict classification (multi-lingual WAF, CAPTCHA, 429, 401, 403 TLS, 404, 5xx)
    const htmlTitleMatch = res.text ? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(res.text)?.[1]?.replace(/\s+/g, " ").trim() : undefined;
    const htmlSample = sampleHtmlForClassification(res.text);
    const buildBlockedResult = (cls: ReturnType<typeof classifyHttpResponse>, titleText?: string): FastReadResult => {
      const reason = cls.reason ?? "http_error";
      const sample = res.text ?? "";
      const captchaKind =
        reason === "captcha"
          ? /class\s*=\s*["'][^"']*\bg-recaptcha\b|recaptcha\/api\.js/i.test(sample)
            ? "recaptcha_v2"
            : /class\s*=\s*["'][^"']*\bh-captcha\b|hcaptcha\.com\/1\/api/i.test(sample)
              ? "hcaptcha"
              : /class\s*=\s*["'][^"']*\bcf-turnstile\b/i.test(sample)
                ? "cloudflare_turnstile"
                : "custom_captcha"
          : undefined;
      const errText =
        reason === "rate_limited" && cls.retryAfterSeconds !== undefined
          ? `HTTP ${res.status}: ${new URL(res.finalUrl).host} asks to wait ${cls.retryAfterSeconds} s (Retry-After) — try again later`
          : reason === "waf_challenge"
            ? `blocked:waf_challenge — HTTP ${res.status}`
            : reason === "captcha"
              ? captchaKind === "custom_captcha"
                ? `blocked:custom_captcha — HTTP ${res.status}`
                : `blocked:${captchaKind}`
              : `HTTP ${res.status}`;

      // AWS WAF 202/206 or Cloudflare JS challenge: record escalation hint for browser-capable callers
      const escalate = !!cls.escalateToBrowser && !opts.noBrowser;
      if (escalate) {
        this.router.recordOutcome(url, "browser", `escalate:${cls.kind ?? reason}`, ab.disableAdaptiveCache);
      }

      return {
        handled: true,
        needsBrowser: escalate,
        lane: route.lane,
        url,
        finalUrl: res.finalUrl,
        httpStatus: res.status,
        contentType: ct,
        status: cls.status,
        reason,
        next: nextStep(reason, { mode, http: res.status, text: errText }),
        error: errText,
        retryAfterSeconds: cls.retryAfterSeconds,
        title: titleText ?? htmlTitleMatch ?? "",
        markdown: "",
        wordCount: 0,
        mediaKind: "error",
        bytesRead: res.bytesRead,
        elapsedMs: performance.now() - t0,
      };
    };

    const classification = classifyHttpResponse({
      status: res.status,
      headers: res.headers,
      title: htmlTitleMatch,
      bodySample: htmlSample,
      contentType: ct,
    });

    if (classification.blocked || res.status >= 400) {
      return buildBlockedResult(
        classification.blocked ? classification : { blocked: true, status: "http_error", reason: "http_error", kind: "http_error" },
      );
    }

    // 5a. PDF binary extraction (Content-Type or %PDF- magic bytes) with $0 local OCR + lossless page_cursor
    if (isPdfContentType(ct) || isPdfBytes(res.body)) {
      const pdfRes = await extractPdfBuffer(res.body, {
        pageStart: opts.pageCursor ?? opts.pdfPageStart,
        maxPages: opts.maxPdfPages,
        ocr: opts.ocr,
        ocrMaxPages: opts.ocrMaxPages,
        disableIpiSanitize: ab.disableIpiSanitize,
      });
      this.router.recordOutcome(url, "pdf_direct", "pdf_extracted", ab.disableAdaptiveCache);
      const md = opts.wrapUntrusted && pdfRes.markdown ? wrapUntrustedContent(pdfRes.markdown, { url: res.finalUrl, contentType: ct }) : pdfRes.markdown;
      const pdfWarning =
        pdfRes.warning ??
        (pdfRes.truncated
          ? `PDF truncated at page cap: extracted ${pdfRes.extractedPages} of ${pdfRes.totalPages} pages${pdfRes.nextPageCursor !== null ? ` (next_page_cursor=${pdfRes.nextPageCursor})` : ""}`
          : undefined);
      const pdfStatus: RowStatus = pdfRes.ok ? (pdfRes.truncated ? "partial" : "ok") : "empty";
      const pdfReason: Reason | undefined = pdfRes.ok ? undefined : pdfRes.reason ?? (pdfRes.isScanned ? "unsupported_format" : "empty");
      return {
        handled: true,
        needsBrowser: false,
        lane: "pdf_direct",
        url,
        finalUrl: res.finalUrl,
        httpStatus: res.status,
        contentType: ct || "application/pdf",
        status: pdfStatus,
        reason: pdfReason,
        next: pdfReason ? nextStep(pdfReason, { mode, text: pdfWarning ?? pdfRes.error }) : undefined,
        warning: pdfWarning,
        error: pdfRes.error,
        title: pdfRes.title,
        markdown: md,
        wordCount: pdfRes.wordCount,
        tableCount: pdfRes.tableCount,
        codeBlockCount: pdfRes.codeBlockCount,
        mediaKind: "pdf",
        pdf: {
          pages: pdfRes.pages,
          totalPages: pdfRes.totalPages,
          extractedPages: pdfRes.extractedPages,
          pageStart: pdfRes.pageStart,
          pageRange: pdfRes.pageRange,
          nextPageCursor: pdfRes.nextPageCursor,
          isScanned: pdfRes.isScanned,
          truncated: pdfRes.truncated,
          truncatedByPageCap: pdfRes.truncatedByPageCap,
          ocrUsed: pdfRes.ocrUsed,
          ocrBackend: pdfRes.ocrBackend,
          ...(pdfRes.ocrConfidence !== undefined ? { ocrConfidence: pdfRes.ocrConfidence } : {}),
        },
        bytesRead: res.bytesRead,
        elapsedMs: performance.now() - t0,
      };
    }

    // 5a-bis. Office OOXML binary extraction (.docx / .pptx / .xlsx) with zip-bomb hardening & IPI sanitization
    const detectedOffice = detectOfficeFormat({ contentType: ct, url: res.finalUrl || url, bytes: res.body });
    if (detectedOffice || isOfficeContentType(ct)) {
      const officeRes = extractOfficeBuffer(res.body, {
        format: detectedOffice,
        contentType: ct,
        url: res.finalUrl || url,
        disableIpiSanitize: ab.disableIpiSanitize,
      });
      this.router.recordOutcome(url, "fast_http", `office:${officeRes.format ?? "unknown"}`, ab.disableAdaptiveCache);
      const md = opts.wrapUntrusted && officeRes.markdown ? wrapUntrustedContent(officeRes.markdown, { url: res.finalUrl, contentType: ct }) : officeRes.markdown;
      const officeStatus: RowStatus = officeRes.ok
        ? officeRes.truncated
          ? "partial"
          : "ok"
        : officeRes.reason === "unsupported_format"
          ? "unsupported_format"
          : officeRes.reason === "empty"
            ? "empty"
            : "error";
      const officeReason: Reason | undefined = officeRes.ok ? undefined : (officeRes.reason ?? "unsupported_format");
      return {
        handled: true,
        needsBrowser: false,
        lane: "fast_http",
        url,
        finalUrl: res.finalUrl,
        httpStatus: res.status,
        contentType: ct || (officeRes.format === "docx"
          ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          : officeRes.format === "pptx"
            ? "application/vnd.openxmlformats-officedocument.presentationml.presentation"
            : officeRes.format === "xlsx"
              ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              : "application/octet-stream"),
        status: officeStatus,
        reason: officeReason,
        next: officeReason ? nextStep(officeReason, { mode, text: officeRes.error ?? officeRes.warning }) : undefined,
        warning: officeRes.warning,
        error: officeRes.error,
        title: officeRes.title,
        author: officeRes.author || undefined,
        markdown: md,
        wordCount: officeRes.wordCount,
        tableCount: officeRes.tableCount,
        linkCount: officeRes.linkCount,
        mediaKind: "office",
        ...(officeRes.format
          ? {
              officeFormat: officeRes.format,
              office: {
                format: officeRes.format,
                ...(officeRes.sheetCount !== undefined ? { sheetCount: officeRes.sheetCount } : {}),
                ...(officeRes.slideCount !== undefined ? { slideCount: officeRes.slideCount } : {}),
                ...(officeRes.sheets ? { sheets: officeRes.sheets } : {}),
                truncated: officeRes.truncated,
              },
            }
          : {}),
        bytesRead: res.bytesRead,
        elapsedMs: performance.now() - t0,
      };
    }

    // 5b. SVG sanitization (active XSS rejection + visible label extraction)
    if (ctBase === "image/svg+xml" || (res.text && /^\s*(?:<\?xml[^>]*>\s*)?<svg\b/i.test(res.text))) {
      const svgRes = sanitizeSvg(res.text ?? "");
      return {
        handled: true,
        needsBrowser: false,
        lane: route.lane,
        url,
        finalUrl: res.finalUrl,
        httpStatus: res.status,
        contentType: ct || "image/svg+xml",
        status: "ok",
        title: "",
        markdown: svgRes.visibleText,
        wordCount: (svgRes.visibleText.match(/\S+/g) ?? []).length,
        mediaKind: "svg",
        svg: { sanitized: svgRes.sanitized, strippedActiveContent: svgRes.strippedActiveContent },
        bytesRead: res.bytesRead,
        elapsedMs: performance.now() - t0,
      };
    }

    // 5c. Binary non-SVG images (PNG/JPEG/WebP/GIF)
    if (ctBase.startsWith("image/")) {
      const sniffed = sniffImageType(res.body, ct);
      return {
        handled: true,
        needsBrowser: false,
        lane: route.lane,
        url,
        finalUrl: res.finalUrl,
        httpStatus: res.status,
        contentType: sniffed,
        status: "ok",
        title: "",
        markdown: `[Binary image: ${sniffed}, ${res.bytesRead} bytes]`,
        wordCount: 5,
        mediaKind: "image",
        bytesRead: res.bytesRead,
        elapsedMs: performance.now() - t0,
      };
    }

    // 5d. Structured machine-readable feeds (JSON, CSV/TSV, XML/RSS/Atom) — zero Chromium!
    const sk = structuredKind(ct) ?? (res.text && XML_START.test(res.text) ? "XML" : undefined);
    if (sk) {
      this.router.recordOutcome(url, "structured_direct", `structured:${sk.toLowerCase()}`, ab.disableAdaptiveCache);
      const raw = ab.disableIpiSanitize ? (res.text ?? "") : sanitizeTextPlane(res.text ?? "");
      return remember({
        handled: true,
        needsBrowser: false,
        lane: "structured_direct",
        url,
        finalUrl: res.finalUrl,
        httpStatus: res.status,
        contentType: ct,
        status: res.truncatedByByteCap ? "partial" : "ok",
        warning: res.truncatedByByteCap ? `response truncated at streaming byte cap (${res.bytesRead} bytes)` : undefined,
        title: "",
        markdown: raw,
        rawBody: raw,
        wordCount: (raw.match(/\S+/g) ?? []).length,
        mediaKind: sk.toLowerCase() as "json" | "csv" | "xml",
        truncatedByByteCap: res.truncatedByByteCap,
        bytesRead: res.bytesRead,
        elapsedMs: performance.now() - t0,
      });
    }

    // 5e. Protocol-native Markdown or plain text (llms.txt, .md, Accept: text/markdown)
    if (res.protocolNativeMarkdown || ctBase === "text/plain" || ctBase === "text/x-markdown" || ctBase === "application/markdown") {
      const isLlmsTxt = /(?:^|\/)llms(?:-full)?\.txt$/i.test(pathnameLower);
      const laneUsed: ExecutionLane = res.protocolNativeMarkdown || (!ab.disableProtocolNative && isLlmsTxt) ? "protocol_native" : "fast_http";
      this.router.recordOutcome(url, laneUsed, res.protocolNativeMarkdown ? "protocol_native_md" : "plain_text", ab.disableAdaptiveCache);
      const raw = ab.disableIpiSanitize ? (res.text ?? "") : sanitizeTextPlane(res.text ?? "");
      const headingMatch = /^#\s+(.+)$/m.exec(raw);
      const md = opts.wrapUntrusted ? wrapUntrustedContent(raw, { url: res.finalUrl, contentType: ct }) : raw;
      return remember({
        handled: true,
        needsBrowser: false,
        lane: laneUsed,
        url,
        finalUrl: res.finalUrl,
        httpStatus: res.status,
        contentType: ct,
        status: res.truncatedByByteCap ? "partial" : raw.trim() ? "ok" : "empty",
        warning: res.truncatedByByteCap ? `response truncated at streaming byte cap (${res.bytesRead} bytes)` : undefined,
        title: headingMatch?.[1]?.trim() ?? "",
        markdown: md,
        wordCount: (raw.match(/\S+/g) ?? []).length,
        mediaKind: res.protocolNativeMarkdown ? "markdown" : "text",
        protocolNativeMarkdown: res.protocolNativeMarkdown,
        truncatedByByteCap: res.truncatedByByteCap,
        bytesRead: res.bytesRead,
        elapsedMs: performance.now() - t0,
      });
    }

    // 5f. HTML semantic extraction + CSS-cascade IPI defense + zero-SSR SPA shell detection
    const html = res.text ?? "";
    const externalCssRules = ab.disableIpiSanitize
      ? undefined
      : await this.resolveExternalCssRules(html, res.finalUrl, {
          timeoutMs: opts.timeoutMs,
          allowPrivate: opts.allowPrivate,
          headers: opts.headers,
        });
    const extracted = extractFromHtml(html, {
      url: res.finalUrl,
      removeNavigation: opts.removeNavigation,
      removeAds: opts.removeAds,
      resolveRelativeUrls: opts.resolveRelativeUrls,
      disableIpiSanitize: ab.disableIpiSanitize,
      externalCssRules,
    });

    // Post-extraction soft-block check using exact visible word count (catches heavy-head/short-body WAF interstitials)
    if (extracted.pageWords <= 350) {
      const postClass = classifyHttpResponse({
        status: res.status,
        headers: res.headers,
        title: extracted.title || htmlTitleMatch,
        bodySample: htmlSample ? `${htmlSample}\n${extracted.markdown.slice(0, 8_192)}` : extracted.markdown.slice(0, 8_192),
        visibleWords: extracted.pageWords,
        contentType: ct,
      });
      if (postClass.blocked) {
        return buildBlockedResult(postClass, extracted.title || htmlTitleMatch);
      }
    }

    if (extracted.needsBrowser) {
      // NEVER fake_ok on a zero-SSR pure CSR SPA shell! Cache path pattern as browser_required.
      this.router.recordOutcome(url, "browser", `spa:${extracted.spaSignals.join(",")}`, ab.disableAdaptiveCache);
      return {
        handled: false,
        needsBrowser: true,
        lane: "fast_http",
        url,
        finalUrl: res.finalUrl,
        httpStatus: res.status,
        contentType: ct,
        status: "empty",
        reason: "empty",
        next: nextStep("empty", { mode }),
        warning: `zero-SSR client-rendered SPA shell detected (${extracted.spaSignals.join(", ")}) — browser rendering required`,
        title: extracted.title,
        markdown: "",
        wordCount: 0,
        pageWords: extracted.pageWords,
        ssr: extracted.ssr,
        spaSignals: extracted.spaSignals,
        mediaKind: "html",
        bytesRead: res.bytesRead,
        elapsedMs: performance.now() - t0,
      };
    }

    this.router.recordOutcome(url, "fast_http", "html_extracted", ab.disableAdaptiveCache);
    const md = opts.wrapUntrusted ? wrapUntrustedContent(extracted.markdown, { url: res.finalUrl, contentType: ct }) : extracted.markdown;
    const status: RowStatus = res.truncatedByByteCap ? "partial" : extracted.wordCount > 0 ? "ok" : "empty";

    return remember({
      handled: true,
      needsBrowser: false,
      lane: "fast_http",
      url,
      finalUrl: res.finalUrl,
      httpStatus: res.status,
      contentType: ct,
      status,
      reason: status === "empty" ? "empty" : undefined,
      next: status === "empty" ? nextStep("empty", { mode }) : undefined,
      warning: res.truncatedByByteCap ? `response truncated at streaming byte cap (${res.bytesRead} bytes)` : undefined,
      title: extracted.title,
      description: extracted.description || undefined,
      author: extracted.author || undefined,
      language: extracted.language || undefined,
      markdown: md,
      wordCount: extracted.wordCount,
      pageWords: extracted.pageWords,
      sections: extracted.sections,
      codeBlockCount: extracted.codeBlockCount,
      codeLanguages: extracted.codeLanguages,
      tableCount: extracted.tableCount,
      linkCount: extracted.linkCount,
      ssr: extracted.ssr,
      mediaKind: "html",
      truncatedByByteCap: res.truncatedByByteCap,
      bytesRead: res.bytesRead,
      elapsedMs: performance.now() - t0,
    });
  }

  close(): void {
    this.httpCache.clear();
    this.robots.close();
  }
}

export { AdaptiveRouter, derivePathPattern } from "./adaptive_router";
export { extractFromHtml, extractStylesheetUrls } from "./fast_extract";
export { closeFastHttpPool, discoverLlmsTxt, discoverMarkdownTwin, fastHttpFetch, FastHttpError, fastHttpPoolSize } from "./fast_http";
export {
  evaluateElementCssVisibility,
  extractHiddenCssRules,
  hasSvgActiveContent,
  isHiddenHtmlElement,
  isHiddenInlineStyle,
  mergeHiddenCssRuleSets,
  sanitizeSvg,
  sanitizeTextPlane,
  wrapUntrustedContent,
} from "./ipi_sanitize";
export { extractOfficeBuffer } from "./office_extract";
export { extractPdfBuffer } from "./pdf_extract";
export { detectOcrBackend, ocrPdfBuffer } from "./pdf_ocr";
export { RobotsCache } from "./robots_cache";
