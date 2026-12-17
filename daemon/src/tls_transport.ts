import { lookup as dnsLookup } from "node:dns";
import { isIP } from "node:net";
import { privateAddress } from "./sitemap";

export type BrowserTlsProfile = "chrome" | "firefox";

export type BrowserTlsErrorCode =
  | "ssrf_blocked"
  | "invalid_protocol"
  | "size_exceeded"
  | "decompression_bomb"
  | "timeout"
  | "network"
  | "unavailable";

export class BrowserTlsError extends Error {
  readonly code: BrowserTlsErrorCode;
  readonly url: string;
  readonly fallbackRecommended: boolean;

  constructor(code: BrowserTlsErrorCode, url: string, message: string, fallbackRecommended = false) {
    super(message);
    this.name = "BrowserTlsError";
    this.code = code;
    this.url = url;
    this.fallbackRecommended = fallbackRecommended;
  }
}

export type ValidatedAddress = {
  address: string;
  family: 4 | 6;
};

export type BrowserTlsFetchOptions = {
  headers?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxBytes?: number;
  overflowPolicy?: "truncate" | "error";
  maxCompressionRatio?: number;
  /** Explicitly permit validated loopback/private targets (default: false — always blocked). */
  allowLoopback?: boolean;
  /** Alias for allowLoopback matching fast_http naming. */
  allowPrivate?: boolean;
  /** Optional custom User-Agent override; omit to preserve the emulated browser profile's User-Agent. */
  userAgent?: string;
};

export type BrowserTlsResponse = {
  url: string;
  status: number;
  headers: Record<string, string>;
  contentType: string;
  body: Buffer;
  bytesRead: number;
  rawBytesRead: number;
  truncated: boolean;
  browser: BrowserTlsProfile;
};

export type ImpitResponseLike = {
  status: number;
  headers: Headers;
  body: ReadableStream<Uint8Array> | null;
  abort?: () => void;
};

export type ImpitClientLike = {
  fetch(
    resource: string | URL,
    init?: {
      method?: "GET";
      headers?: Record<string, string>;
      timeout?: number | null;
      signal?: AbortSignal;
      redirect?: "manual";
    },
  ): Promise<ImpitResponseLike>;
};

export type ImpitModuleLike = {
  Impit: new (options?: {
    browser?: BrowserTlsProfile;
    http3?: boolean;
    followRedirects?: boolean;
    ignoreTlsErrors?: boolean;
  }) => ImpitClientLike;
};

export type BrowserTlsTransportOptions = {
  /** Browser TLS/HTTP2 fingerprint profile (default: "chrome"). */
  browser?: BrowserTlsProfile;
  /**
   * Ignore TLS certificate verification errors.
   * NEVER enable in production; reserved strictly for local self-signed test servers.
   */
  ignoreTlsErrors?: boolean;
  /** Optional module loader override for deterministic fallback tests. */
  loader?: () => Promise<ImpitModuleLike | null>;
};

export type BrowserTlsTransport = {
  readonly browser: BrowserTlsProfile;
  isAvailable(): Promise<boolean>;
  fetch(url: string | URL, opts?: BrowserTlsFetchOptions): Promise<BrowserTlsResponse>;
};

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_COMPRESSION_RATIO = 100;
const DEFAULT_TIMEOUT_MS = 10_000;
const REDIRECT_DRAIN_CAP_BYTES = 16_384;

const blockedMsg = (ip: string) => `skipped: private address ${ip} was blocked for safety`;

/** Returns true when browser-compatible TLS is explicitly disabled via HASAT_DISABLE_BROWSER_TLS=1. */
export function isBrowserTlsDisabled(): boolean {
  return process.env.HASAT_DISABLE_BROWSER_TLS === "1";
}

function stripHostBracketsAndZone(hostname: string): { bare: string; hasZoneId: boolean } {
  const unbracketed = hostname.replace(/^\[|\]$/g, "");
  const zoneIdx = unbracketed.indexOf("%");
  if (zoneIdx >= 0) {
    return { bare: unbracketed.slice(0, zoneIdx), hasZoneId: true };
  }
  return { bare: unbracketed, hasZoneId: false };
}

/**
 * Resolve `u.hostname` and validate EVERY returned IP against the SSRF BlockList BEFORE any
 * network connection is opened by impit. Blocks IPv4 private/loopback/link-local/metadata,
 * IPv6 loopback/link-local/ULA, IPv4-mapped IPv6 (`::ffff:127.0.0.1`), and scoped zone IDs
 * with zero packets sent.
 */
export function resolveValidatedAddress(u: URL, allowPrivate = false): Promise<ValidatedAddress[]> {
  const { bare, hasZoneId } = stripHostBracketsAndZone(u.hostname);

  // Scoped IPv6 zone IDs (e.g. fe80::1%en0) are always local-interface targets.
  if (hasZoneId && !allowPrivate) {
    return Promise.reject(new BrowserTlsError("ssrf_blocked", u.href, blockedMsg(u.hostname)));
  }

  const ipFamily = isIP(bare);
  if (ipFamily === 4 || ipFamily === 6) {
    // Plain http:// to an IPv6 literal is never allowed through impit unless explicitly permitted.
    if (u.protocol === "http:" && ipFamily === 6 && !allowPrivate) {
      return Promise.reject(new BrowserTlsError("ssrf_blocked", u.href, blockedMsg(bare)));
    }
    if (!allowPrivate && privateAddress(bare)) {
      return Promise.reject(new BrowserTlsError("ssrf_blocked", u.href, blockedMsg(bare)));
    }
    return Promise.resolve([{ address: bare, family: ipFamily }]);
  }

  return new Promise((resolve, reject) => {
    dnsLookup(bare, { all: true }, (err, addrs) => {
      if (err) {
        return reject(new BrowserTlsError("network", u.href, `${u.href}: ${err.message}`));
      }
      if (!addrs.length) {
        return reject(new BrowserTlsError("network", u.href, `${u.href}: DNS returned no addresses`));
      }
      if (!allowPrivate) {
        const priv = addrs.find((a) => privateAddress(a.address));
        if (priv) {
          return reject(new BrowserTlsError("ssrf_blocked", u.href, blockedMsg(priv.address)));
        }
      }
      resolve(addrs.map((a) => ({ address: a.address, family: a.family as 4 | 6 })));
    });
  });
}

let cachedImpitModulePromise: Promise<ImpitModuleLike | null> | null = null;
let defaultTransport: BrowserTlsTransport | null = null;

async function loadImpitModule(): Promise<ImpitModuleLike | null> {
  if (!cachedImpitModulePromise) {
    cachedImpitModulePromise = (async () => {
      try {
        // Keep specifier dynamic so downstream esbuild bundles never try to inline impit's native .node addon
        const impitPkg = ["imp", "it"].join("");
        const mod = (await import(/* @vite-ignore */ impitPkg)) as unknown as ImpitModuleLike & { default?: ImpitModuleLike };
        const ImpitCtor = mod?.Impit ?? mod?.default?.Impit;
        if (typeof ImpitCtor !== "function") return null;
        return { Impit: ImpitCtor };
      } catch {
        return null;
      }
    })();
  }
  return cachedImpitModulePromise;
}

/** Check whether `impit` is loadable and browser TLS is not disabled by env flag. */
export async function isBrowserTlsAvailable(): Promise<boolean> {
  if (isBrowserTlsDisabled()) return false;
  const mod = await loadImpitModule();
  return mod !== null;
}

/** Reset cached impit module & default client singleton (used on pool teardown or tests). */
export function resetBrowserTlsTransport(): void {
  cachedImpitModulePromise = null;
  defaultTransport = null;
}

function headersToRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    const k = key.toLowerCase();
    out[k] = k in out ? `${out[k]}, ${value}` : value;
  });
  return out;
}

function isRedirectStatus(status: number): boolean {
  return status >= 300 && status <= 399;
}

function isCompressedEncoding(encHeader: string): boolean {
  const enc = encHeader.split(",")[0].trim().toLowerCase();
  return enc === "gzip" || enc === "x-gzip" || enc === "deflate" || enc === "br" || enc === "zstd";
}

function classifyImpitError(err: unknown, url: string, callerSignal?: AbortSignal): BrowserTlsError {
  if (err instanceof BrowserTlsError) return err;
  const name = err instanceof Error ? err.name : "";
  const msg = err instanceof Error ? err.message : String(err);

  if (
    callerSignal?.aborted ||
    name === "TimeoutError" ||
    name === "AbortError" ||
    name === "ConnectTimeout" ||
    name === "ReadTimeout" ||
    name === "WriteTimeout" ||
    name === "PoolTimeout" ||
    /\btimed?\s*out\b/i.test(msg)
  ) {
    return new BrowserTlsError("timeout", url, `request timed out: ${url}`);
  }

  // Protocol / TLS / ALPN incompatibilities can safely fall back to Node fast_http.
  const fallbackRecommended =
    name === "ProtocolError" ||
    name === "LocalProtocolError" ||
    name === "RemoteProtocolError" ||
    name === "UnsupportedProtocol" ||
    /protocol|alpn|http2|h2/i.test(msg);

  return new BrowserTlsError("network", url, `${url}: ${msg}`, fallbackRecommended);
}

/**
 * Drain a small redirect body (<= 16 KiB) so HTTP/1.1 & HTTP/2 connections can be reused,
 * or abort immediately if larger.
 */
async function drainOrAbortRedirect(res: ImpitResponseLike, streamAbort: AbortController): Promise<void> {
  const clHeader = res.headers.get("content-length");
  const cl = clHeader !== null ? Number(clHeader) : -1;
  if (!res.body || cl > REDIRECT_DRAIN_CAP_BYTES) {
    streamAbort.abort();
    try {
      res.abort?.();
    } catch {
      // ignore
    }
    return;
  }

  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  try {
    reader = res.body.getReader();
    let drained = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      drained += value.byteLength;
      if (drained > REDIRECT_DRAIN_CAP_BYTES) {
        streamAbort.abort();
        try {
          res.abort?.();
        } catch {
          // ignore
        }
        await reader.cancel().catch(() => {});
        return;
      }
    }
  } catch {
    // Redirect bodies are non-essential; swallow drain errors.
  } finally {
    try {
      reader?.releaseLock();
    } catch {
      // ignore
    }
  }
}

/**
 * Stream-read an impit response body with strict chunk-by-chunk byte cap and
 * decompression-bomb guards (impit auto-decompresses gzip/deflate/br/zstd as it streams).
 */
async function readBoundedImpitBody(
  res: ImpitResponseLike,
  opts: {
    url: string;
    encoding: string;
    declaredCompressedBytes: number;
    maxBytes: number;
    overflowPolicy: "truncate" | "error";
    maxCompressionRatio: number;
    streamAbort: AbortController;
    callerSignal?: AbortSignal;
  },
): Promise<{ body: Buffer; bytesRead: number; rawBytesRead: number; truncated: boolean }> {
  const isCompressed = isCompressedEncoding(opts.encoding);
  if (!res.body) {
    return { body: Buffer.alloc(0), bytesRead: 0, rawBytesRead: 0, truncated: false };
  }

  const chunks: Buffer[] = [];
  let outBytes = 0;
  let truncated = false;
  const reader = res.body.getReader();

  const abortStream = async () => {
    opts.streamAbort.abort();
    try {
      res.abort?.();
    } catch {
      // ignore
    }
    await reader.cancel().catch(() => {});
  };

  try {
    while (true) {
      if (opts.callerSignal?.aborted) {
        await abortStream();
        throw new BrowserTlsError("timeout", opts.url, `request timed out: ${opts.url}`);
      }

      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);

      // Decompression-bomb ratio guard (engages once decompressed > 64 KiB, matching fast_http.ts)
      if (isCompressed && opts.declaredCompressedBytes > 0 && outBytes + chunk.length > 65_536) {
        const ratio = (outBytes + chunk.length) / Math.max(opts.declaredCompressedBytes, 1);
        if (ratio > opts.maxCompressionRatio) {
          await abortStream();
          throw new BrowserTlsError(
            "decompression_bomb",
            opts.url,
            `${opts.url}: decompression ratio exceeded ${opts.maxCompressionRatio}x (possible zip/gzip bomb)`,
          );
        }
      }

      if (outBytes + chunk.length > opts.maxBytes) {
        if (opts.overflowPolicy === "error") {
          await abortStream();
          throw new BrowserTlsError(
            "size_exceeded",
            opts.url,
            `${opts.url}: larger than ${(opts.maxBytes / 1024 / 1024).toFixed(2)} MB`,
          );
        }
        const keep = opts.maxBytes - outBytes;
        if (keep > 0) {
          chunks.push(chunk.subarray(0, keep));
          outBytes += keep;
        }
        truncated = true;
        await abortStream();
        break;
      }

      chunks.push(chunk);
      outBytes += chunk.length;
    }
  } catch (err) {
    if (truncated) {
      // Aborting the stream intentionally during truncate can surface an abort error — treat as clean cutoff.
    } else {
      throw classifyImpitError(err, opts.url, opts.callerSignal);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }

  const rawBytesRead = isCompressed && opts.declaredCompressedBytes > 0 ? opts.declaredCompressedBytes : outBytes;
  return {
    body: chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, outBytes),
    bytesRead: outBytes,
    rawBytesRead,
    truncated,
  };
}

/**
 * Create a reusable browser-impersonating TLS (JA3/JA4) + HTTP/2 transport backed by `impit`.
 *
 * Security invariants:
 * - `followRedirects: false` and `redirect: "manual"` are ALWAYS enforced so redirects
 *   return to `fast_http.ts`'s manual redirect loop for per-hop SSRF validation.
 * - `resolveValidatedAddress` ALWAYS executes BEFORE `impit.fetch(...)` so private, loopback,
 *   link-local, and cloud-metadata IPs are rejected with zero packets sent.
 * - Lazy dynamic `import("impit")` guarantees transparent fallback if native bindings are absent.
 */
export function createBrowserTlsTransport(transportOpts: BrowserTlsTransportOptions = {}): BrowserTlsTransport {
  const browser: BrowserTlsProfile = transportOpts.browser ?? "chrome";
  const ignoreTlsErrors = transportOpts.ignoreTlsErrors ?? false;
  const loader = transportOpts.loader ?? loadImpitModule;

  let clientPromise: Promise<ImpitClientLike | null> | null = null;

  const getClient = async (): Promise<ImpitClientLike | null> => {
    if (isBrowserTlsDisabled()) return null;
    if (!clientPromise) {
      clientPromise = (async () => {
        const mod = await loader();
        if (!mod) return null;
        try {
          return new mod.Impit({
            browser,
            http3: false,
            followRedirects: false,
            ignoreTlsErrors,
          });
        } catch {
          return null;
        }
      })();
    }
    return clientPromise;
  };

  return {
    browser,

    async isAvailable(): Promise<boolean> {
      return (await getClient()) !== null;
    },

    async fetch(urlInput: string | URL, opts: BrowserTlsFetchOptions = {}): Promise<BrowserTlsResponse> {
      let u: URL;
      try {
        u = urlInput instanceof URL ? urlInput : new URL(urlInput);
      } catch {
        throw new BrowserTlsError("invalid_protocol", String(urlInput), `${String(urlInput)}: invalid URL`);
      }

      if (u.protocol !== "https:" && u.protocol !== "http:") {
        throw new BrowserTlsError("invalid_protocol", u.href, `${u.href}: not http(s)`);
      }

      const allowPrivate = Boolean(opts.allowLoopback ?? opts.allowPrivate ?? false);

      // HARD SSRF INVARIANT: validate IP literals and ALL resolved DNS A/AAAA records BEFORE impit touches the network!
      await resolveValidatedAddress(u, allowPrivate);

      const client = await getClient();
      if (!client) {
        throw new BrowserTlsError(
          "unavailable",
          u.href,
          isBrowserTlsDisabled()
            ? "browser TLS transport disabled via HASAT_DISABLE_BROWSER_TLS=1"
            : "impit browser TLS transport is unavailable on this platform",
          true,
        );
      }

      const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
      const overflowPolicy = opts.overflowPolicy ?? "truncate";
      const maxCompressionRatio = opts.maxCompressionRatio ?? DEFAULT_MAX_COMPRESSION_RATIO;
      const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

      // Build headers without clobbering impit's coherent Chrome User-Agent / Accept-Encoding unless explicitly requested.
      const reqHeaders: Record<string, string> = {};
      let hasExplicitUa = false;
      if (opts.headers) {
        for (const [k, v] of Object.entries(opts.headers)) {
          if (v === undefined) continue;
          if (k.toLowerCase() === "user-agent") hasExplicitUa = true;
          reqHeaders[k] = v;
        }
      }
      if (opts.userAgent && !hasExplicitUa) {
        reqHeaders["user-agent"] = opts.userAgent;
      }

      const streamAbort = new AbortController();
      const callerSignal = opts.signal ?? (timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined);
      const combinedSignal = callerSignal ? AbortSignal.any([callerSignal, streamAbort.signal]) : streamAbort.signal;

      if (callerSignal?.aborted) {
        throw new BrowserTlsError("timeout", u.href, `request timed out: ${u.href}`);
      }

      let res: ImpitResponseLike;
      try {
        res = await client.fetch(u.href, {
          method: "GET",
          headers: reqHeaders,
          timeout: timeoutMs,
          signal: combinedSignal,
          redirect: "manual",
        });
      } catch (err) {
        throw classifyImpitError(err, u.href, callerSignal);
      }

      const headers = headersToRecord(res.headers);
      const contentType = headers["content-type"] ?? "";
      const encoding = headers["content-encoding"] ?? "";
      const status = res.status;

      // Redirect responses return immediately to fast_http's manual redirect loop for per-hop SSRF validation!
      if (isRedirectStatus(status) && headers["location"]) {
        await drainOrAbortRedirect(res, streamAbort);
        return {
          url: u.href,
          status,
          headers,
          contentType,
          body: Buffer.alloc(0),
          bytesRead: 0,
          rawBytesRead: 0,
          truncated: false,
          browser,
        };
      }

      const clRaw = headers["content-length"];
      const parsedCl = clRaw !== undefined ? Number(clRaw) : NaN;
      const declaredCompressedBytes = Number.isFinite(parsedCl) && parsedCl > 0 ? parsedCl : 0;

      const streamed = await readBoundedImpitBody(res, {
        url: u.href,
        encoding,
        declaredCompressedBytes,
        maxBytes,
        overflowPolicy,
        maxCompressionRatio,
        streamAbort,
        callerSignal,
      });

      return {
        url: u.href,
        status,
        headers,
        contentType,
        body: streamed.body,
        bytesRead: streamed.bytesRead,
        rawBytesRead: streamed.rawBytesRead,
        truncated: streamed.truncated,
        browser,
      };
    },
  };
}

/** Shared singleton Chrome TLS + HTTP/2 transport (reuses HTTP/2 connections & TLS sessions). */
export function getDefaultBrowserTlsTransport(): BrowserTlsTransport {
  if (!defaultTransport) {
    defaultTransport = createBrowserTlsTransport({ browser: "chrome" });
  }
  return defaultTransport;
}

/** Convenience single-hop SSRF-safe browser TLS fetch using the shared Chrome transport. */
export async function browserTlsFetch(url: string | URL, opts?: BrowserTlsFetchOptions): Promise<BrowserTlsResponse> {
  return getDefaultBrowserTlsTransport().fetch(url, opts);
}
