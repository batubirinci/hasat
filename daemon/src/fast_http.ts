import { recipeBudgetContext, BudgetCancelled, SiteBudgetError } from "./site_budget";
import { isMarkdownContentType } from "@hasat/shared";
import { lookup as dnsLookup } from "node:dns";
import { Agent as HttpAgent, get as httpGet, type IncomingMessage } from "node:http";
import { Agent as HttpsAgent, get as httpsGet } from "node:https";
import { isIP, type LookupFunction, type Socket } from "node:net";
import { Transform } from "node:stream";
import type { TLSSocket } from "node:tls";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { privateAddress, startAllowsPrivate } from "./sitemap";
import {
  BrowserTlsError,
  getDefaultBrowserTlsTransport,
  isBrowserTlsDisabled,
  resetBrowserTlsTransport,
  type BrowserTlsResponse,
  type BrowserTlsTransport,
} from "./tls_transport";

export const DEFAULT_MAX_BYTES = 5 * 1024 * 1024; // 5 MiB for HTML/Markdown/text
export const DEFAULT_MAX_DECOMPRESSED_RATIO = 100;
export const DEFAULT_MAX_REDIRECTS = 5;
export const DEFAULT_TIMEOUT_MS = 10_000;

export const PROTOCOL_NATIVE_ACCEPT = "text/markdown, text/html;q=0.9, application/xhtml+xml;q=0.8, application/pdf;q=0.8, */*;q=0.5";
export const HTML_FALLBACK_ACCEPT = "text/html, application/xhtml+xml, application/xml;q=0.9, application/pdf;q=0.8, */*;q=0.7";

export type FastHttpOptions = {
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  /** "truncate" stops cleanly at maxBytes without OOM; "error" throws past maxBytes. */
  overflowPolicy?: "truncate" | "error";
  /** Disable Accept: text/markdown protocol-native negotiation (ablation flag). */
  disableProtocolNative?: boolean;
  /** Explicit override for private-address access (default: auto-allowed ONLY for same-host local dev start URL). */
  allowPrivate?: boolean;
  /** Disable keep-alive socket pooling for this request (default: false — pinned-IP keep-alive enabled). */
  disableKeepAlive?: boolean;
  /** Max decompressed/compressed ratio before aborting a decompression bomb. */
  maxCompressionRatio?: number;
  /** Optional custom user-agent. */
  userAgent?: string;
  /** Optional per-hop URL validator (e.g. same-site check). */
  checkUrl?: (u: URL) => Promise<void> | void;
  /**
   * Browser-compatible TLS (JA3/JA4) + HTTP/2 mode:
   * - "auto" (default): use impit Chrome TLS + HTTP/2 on public https:// hops with graceful Node fast_http fallback.
   * - "force": use browser TLS on https:// hops (including validated allowPrivate targets).
   * - "off": always use Node pinned-IP keep-alive fast_http.
   */
  browserTls?: "auto" | "force" | "off";
  /** Convenience flag equivalent to browserTls: "off". */
  disableBrowserTls?: boolean;
  /** Optional injected BrowserTlsTransport instance (for custom profiles or deterministic tests). */
  browserTlsTransport?: BrowserTlsTransport;
};

export type FastHttpResponse = {
  url: string;
  finalUrl: string;
  status: number;
  headers: Record<string, string>;
  contentType: string;
  body: Buffer;
  /** Decoded text (undefined for binary payloads like PDF/PNG). */
  text?: string;
  bytesRead: number;
  rawBytesRead: number;
  truncatedByByteCap: boolean;
  protocolNativeMarkdown: boolean;
  mislabeledMarkdown: boolean;
  retriedFrom406: boolean;
  redirectChain: string[];
  elapsedMs: number;
  /** Whether this response reused an existing pinned-IP keep-alive socket. */
  reusedSocket?: boolean;
  /** Which transport served the final response ("browser_tls" for impit Chrome TLS/HTTP2, "node_http" for pinned-IP Node HTTP). */
  transport?: "browser_tls" | "node_http";
};

export class FastHttpError extends Error {
  readonly code: "ssrf_blocked" | "redirect_loop" | "too_many_redirects" | "invalid_protocol" | "size_exceeded" | "decompression_bomb" | "timeout" | "network";
  readonly url: string;
  constructor(code: FastHttpError["code"], url: string, message: string) {
    super(message);
    this.name = "FastHttpError";
    this.code = code;
    this.url = url;
  }
}

const blockedMsg = (ip: string) => `skipped: private address ${ip} was blocked for safety`;

/** DNS-time SSRF guard: resolves and validates every IP before Node connects (no DNS rebinding window). */
export const publicDnsLookup: LookupFunction = (host, opts, cb) => {
  dnsLookup(host, { ...opts, all: true }, (err, addrs) => {
    if (err) return cb(err, "");
    const priv = addrs.find((a) => privateAddress(a.address));
    if (priv) return cb(new FastHttpError("ssrf_blocked", host, blockedMsg(priv.address)), "");
    if (opts.all) cb(null, addrs);
    else cb(null, addrs[0].address, addrs[0].family);
  });
};

// ---------------------------------------------------------------------------
// SSRF-Safe Pinned-IP Keep-Alive Connection Pool (Wave 3b / NEG-004 fix)
// ---------------------------------------------------------------------------

type ValidatedAddr = { address: string; family: 4 | 6 };

type PooledAgentEntry = {
  agent: HttpAgent | HttpsAgent;
  lastUsed: number;
};

const MAX_POOLED_AGENTS = 64;
const AGENT_IDLE_EVICT_MS = 120_000;
const pinnedAgentPool = new Map<string, PooledAgentEntry>();

// ---------------------------------------------------------------------------
// SSRF-Safe TLS Session Ticket Resumption Cache (Dal-2b / NEG-010 fix)
// Keyed strictly by `(hostname, port, validatedIP)` with bounded LRU & 5-min TTL.
// Survives idle keep-alive disconnects so reconnects pay 1-RTT TLS resumption!
// ---------------------------------------------------------------------------

type TlsSessionEntry = {
  tickets: Buffer[];
  expiresAt: number;
};

const MAX_TLS_SESSIONS = 128;
const TLS_SESSION_TTL_MS = 5 * 60_000;
const tlsSessionCache = new Map<string, TlsSessionEntry>();
const tlsListenerAttached = new WeakSet<Socket>();
const idleCloseTimers = new WeakMap<Socket, ReturnType<typeof setTimeout>>();

function clearIdleCloseTimer(socket: Socket): void {
  const t = idleCloseTimers.get(socket);
  if (t) {
    clearTimeout(t);
    idleCloseTimers.delete(socket);
  }
}

function tlsSessionKeyFor(u: URL, ip: string): string {
  const port = u.port || "443";
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return `${host}|${port}|${ip}`;
}

export function storeTlsSession(key: string, session: Buffer, now = Date.now()): void {
  if (!session || !session.length) return;
  const existing = tlsSessionCache.get(key);
  if (existing && existing.expiresAt > now) {
    existing.tickets.push(session);
    if (existing.tickets.length > 2) existing.tickets.shift();
    existing.expiresAt = now + TLS_SESSION_TTL_MS;
    tlsSessionCache.delete(key);
    tlsSessionCache.set(key, existing);
    return;
  }
  // Evict expired or oldest LRU entries
  for (const [k, v] of tlsSessionCache) {
    if (v.expiresAt <= now) tlsSessionCache.delete(k);
  }
  while (tlsSessionCache.size >= MAX_TLS_SESSIONS) {
    const oldest = tlsSessionCache.keys().next().value;
    if (!oldest) break;
    tlsSessionCache.delete(oldest);
  }
  tlsSessionCache.set(key, { tickets: [session], expiresAt: now + TLS_SESSION_TTL_MS });
}

export function takeTlsSession(key: string, now = Date.now()): Buffer | undefined {
  const entry = tlsSessionCache.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= now || entry.tickets.length === 0) {
    tlsSessionCache.delete(key);
    return undefined;
  }
  // Refresh LRU; pop a fresh ticket if >1 available, otherwise reuse the last ticket
  tlsSessionCache.delete(key);
  tlsSessionCache.set(key, entry);
  return entry.tickets.length > 1 ? entry.tickets.shift() : entry.tickets[0];
}

function hasValidTlsSession(key: string, now = Date.now()): boolean {
  const entry = tlsSessionCache.get(key);
  if (!entry) return false;
  if (entry.expiresAt <= now || entry.tickets.length === 0) {
    tlsSessionCache.delete(key);
    return false;
  }
  return true;
}

export function fastHttpTlsSessionCount(): number {
  return tlsSessionCache.size;
}

function poolKeyFor(u: URL, ip: string): string {
  const port = u.port || (u.protocol === "https:" ? "443" : "80");
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return `${u.protocol}|${host}|${port}|${ip}`;
}

function hasFreeSocket(agent: HttpAgent | HttpsAgent): boolean {
  const free = agent.freeSockets;
  if (!free) return false;
  for (const list of Object.values(free)) {
    if (list && list.length > 0) return true;
  }
  return false;
}

/**
 * Order validated IPs with IP-affinity:
 * 1. Validated IPs that ALREADY have a warm pooled keep-alive agent with a free socket first (fixes CDN DNS round-robin misses!).
 * 2. Validated IPs that have a cached TLS session ticket (for fast 1-RTT TLS resumption after idle disconnect).
 * 3. Validated IPs that already have an existing pooled agent.
 * 4. Remaining validated IPs in DNS order.
 */
export function orderValidatedAddrs(u: URL, addrs: ValidatedAddr[]): ValidatedAddr[] {
  const freeWarm: ValidatedAddr[] = [];
  const tlsWarm: ValidatedAddr[] = [];
  const warm: ValidatedAddr[] = [];
  const cold: ValidatedAddr[] = [];
  const isHttps = u.protocol === "https:";
  const now = Date.now();
  for (const addr of addrs) {
    const entry = pinnedAgentPool.get(poolKeyFor(u, addr.address));
    if (entry && hasFreeSocket(entry.agent)) {
      freeWarm.push(addr);
    } else if (isHttps && hasValidTlsSession(tlsSessionKeyFor(u, addr.address), now)) {
      tlsWarm.push(addr);
    } else if (entry) {
      warm.push(addr);
    } else {
      cold.push(addr);
    }
  }
  return [...freeWarm, ...tlsWarm, ...warm, ...cold];
}

export function selectPreferredValidatedAddr(u: URL, addrs: ValidatedAddr[]): ValidatedAddr {
  return orderValidatedAddrs(u, addrs)[0];
}

/**
 * Resolve `hostname` and enforce DNS-time SSRF BlockList validation on EVERY returned IP.
 * No DNS result caching is done here (OS resolver answers in <0.5ms), preserving zero
 * DNS-rebinding window while preferring IPs with an already-warm keep-alive socket.
 */
function resolveValidatedAddresses(u: URL, allowPrivate: boolean): Promise<ValidatedAddr[]> {
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const ipFamily = isIP(host);
  if (ipFamily === 4 || ipFamily === 6) {
    if (!allowPrivate && privateAddress(host)) {
      return Promise.reject(new FastHttpError("ssrf_blocked", u.href, blockedMsg(host)));
    }
    return Promise.resolve([{ address: host, family: ipFamily }]);
  }
  return new Promise((resolve, reject) => {
    dnsLookup(host, { all: true }, (err, addrs) => {
      if (err) return reject(new FastHttpError("network", u.href, `${u.href}: ${err.message}`));
      if (!addrs.length) return reject(new FastHttpError("network", u.href, `${u.href}: DNS returned no addresses`));
      if (!allowPrivate) {
        const priv = addrs.find((a) => privateAddress(a.address));
        if (priv) return reject(new FastHttpError("ssrf_blocked", u.href, blockedMsg(priv.address)));
      }
      const validated: ValidatedAddr[] = addrs.map((a) => ({ address: a.address, family: a.family as 4 | 6 }));
      resolve(orderValidatedAddrs(u, validated));
    });
  });
}

function makePinnedLookup(addr: ValidatedAddr): LookupFunction {
  return (_host, opts, cb) => {
    if (opts && (opts as { all?: boolean }).all) {
      cb(null, [{ address: addr.address, family: addr.family }]);
    } else {
      cb(null, addr.address, addr.family);
    }
  };
}

function evictStaleAgents(now: number): void {
  for (const [key, entry] of pinnedAgentPool) {
    if (now - entry.lastUsed > AGENT_IDLE_EVICT_MS) {
      entry.agent.destroy();
      pinnedAgentPool.delete(key);
    }
  }
  while (pinnedAgentPool.size >= MAX_POOLED_AGENTS) {
    const oldestKey = pinnedAgentPool.keys().next().value;
    if (!oldestKey) break;
    pinnedAgentPool.get(oldestKey)?.agent.destroy();
    pinnedAgentPool.delete(oldestKey);
  }
}

/**
 * Retrieve or create a keep-alive Agent pinned to `(protocol, hostname, port, validatedIP)`.
 * Idle sockets are `.unref()`'d immediately so CLI one-shot processes exit with zero hang,
 * while long-lived daemons reuse warm TCP/TLS connections across requests.
 */
function getPinnedAgent(u: URL, addr: ValidatedAddr): HttpAgent | HttpsAgent {
  const key = poolKeyFor(u, addr.address);
  const now = Date.now();

  const existing = pinnedAgentPool.get(key);
  if (existing) {
    existing.lastUsed = now;
    // Refresh LRU order
    pinnedAgentPool.delete(key);
    pinnedAgentPool.set(key, existing);
    return existing.agent;
  }

  evictStaleAgents(now);

  const common = {
    keepAlive: true,
    keepAliveMsecs: 30_000,
    maxSockets: 8,
    maxFreeSockets: 8,
    scheduling: "lifo" as const,
    timeout: 60_000,
    lookup: makePinnedLookup(addr),
  };

  const agent = u.protocol === "https:" ? new HttpsAgent(common) : new HttpAgent(common);

  // Unref idle sockets placed back in the free pool so they never keep a short-lived CLI process alive
  agent.on("free", (socket: Socket) => {
    socket.unref();
  });

  pinnedAgentPool.set(key, { agent, lastUsed: now });
  return agent;
}

/** Destroy all pooled keep-alive agents & TLS session tickets cleanly (used on daemon shutdown or test cleanup). */
export function closeFastHttpPool(): void {
  for (const entry of pinnedAgentPool.values()) {
    entry.agent.destroy();
  }
  pinnedAgentPool.clear();
  tlsSessionCache.clear();
  resetBrowserTlsTransport();
}

/** Current count of pinned-IP keep-alive agents (diagnostic/test helper). */
export function fastHttpPoolSize(): number {
  return pinnedAgentPool.size;
}

function isLocalDevAllowedForHop(initialHost: string, hopHost: string, explicitAllowPrivate?: boolean): boolean {
  if (explicitAllowPrivate === false) return false;
  if (explicitAllowPrivate === true) return true;
  // Auto-allow local dev ONLY when the initial URL itself is a local/private host AND the hop stays on that exact same host.
  // This prevents SSRF pivots such as http://127.0.0.1:18821/s7/redirect-to-private -> http://169.254.169.254/...!
  const initNorm = initialHost.replace(/^\[|\]$/g, "").toLowerCase();
  const hopNorm = hopHost.replace(/^\[|\]$/g, "").toLowerCase();
  return startAllowsPrivate(initNorm) && initNorm === hopNorm;
}

function isStaleKeepAliveError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as NodeJS.ErrnoException).code;
  return code === "ECONNRESET" || code === "EPIPE" || /socket hang up/i.test(err.message);
}

function isConnectFallbackError(err: unknown): boolean {
  const code = (err as { causeCode?: string; code?: string })?.causeCode ?? (err as NodeJS.ErrnoException)?.code;
  return code === "ECONNREFUSED" || code === "ENETUNREACH" || code === "EHOSTUNREACH" || code === "EADDRNOTAVAIL";
}

async function requestOnce(
  u: URL,
  headers: Record<string, string>,
  allowPrivate: boolean,
  signal: AbortSignal,
  disableKeepAlive = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<{ res: IncomingMessage; reusedSocket: boolean }> {
  // Always resolve and validate ALL IPs against BlockList BEFORE touching any socket or agent pool!
  const addrs = await resolveValidatedAddresses(u, allowPrivate);
  const usePool = !disableKeepAlive;

  const isHttps = u.protocol === "https:";
  const execWithAddr = async (
    addr: ValidatedAddr,
    freshSocket: boolean,
    allowTlsSession = true,
  ): Promise<{ res: IncomingMessage; reusedSocket: boolean; usedTlsSession: boolean }> => {
    const meter=recipeBudgetContext();
    if(meter) {
      try{await meter.traffic.acquire(u,meter.runId,meter.signal);}
      catch(error){
        if(meter.signal.aborted)throw new BudgetCancelled("Budget wait cancelled");
        throw new SiteBudgetError(error instanceof Error?error.message:"Site budget unavailable; no request sent");
      }
    }
    // Wait happens before opening the socket. Network I/O still has its own deadline.
    const ioSignal=meter ? AbortSignal.any([meter.signal, AbortSignal.timeout(timeoutMs)]) : signal;
    ioSignal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const pinnedLookup = makePinnedLookup(addr);
      const agent = usePool && !freshSocket ? getPinnedAgent(u, addr) : false;
      const tlsKey = isHttps ? tlsSessionKeyFor(u, addr.address) : "";
      // Only attach cached TLS session ticket when we will open a new TLS connection (no idle free socket)
      const cachedSession =
        isHttps && allowTlsSession && (!agent || !hasFreeSocket(agent)) ? takeTlsSession(tlsKey) : undefined;
      let reusedSocket = false;
      const req = isHttps
        ? httpsGet(
            u,
            {
              agent,
              signal:ioSignal,
              lookup: pinnedLookup,
              headers,
              ...(cachedSession ? { session: cachedSession } : {}),
            },
            (res) => resolve({ res, reusedSocket, usedTlsSession: Boolean(cachedSession) }),
          )
        : httpGet(u, { agent, signal:ioSignal, lookup: pinnedLookup, headers }, (res) =>
            resolve({ res, reusedSocket, usedTlsSession: false }),
          );
      req.on("socket", (socket: Socket) => {
        reusedSocket = req.reusedSocket;
        clearIdleCloseTimer(socket);
        // Re-ref socket while request is actively in flight (idle sockets were unref'd on free)
        socket.ref();
        if (isHttps && !tlsListenerAttached.has(socket)) {
          tlsListenerAttached.add(socket);
          (socket as TLSSocket).on("session", (sess: Buffer) => {
            storeTlsSession(tlsKey, sess);
          });
        }
      });
      req.on("error", (err) => {
        if (err instanceof FastHttpError) return reject(err);
        if (ioSignal.aborted || (err as NodeJS.ErrnoException)?.name === "AbortError" || (err as NodeJS.ErrnoException)?.name === "TimeoutError") {
          return reject(new FastHttpError("timeout", u.href, `request timed out: ${u.href}`));
        }
        const wrapped = new FastHttpError("network", u.href, `${u.href}: ${err.message}`);
        (wrapped as FastHttpError & { reusedSocket?: boolean; causeCode?: string; usedTlsSession?: boolean }).reusedSocket = reusedSocket;
        (wrapped as FastHttpError & { causeCode?: string }).causeCode = (err as NodeJS.ErrnoException).code;
        (wrapped as FastHttpError & { usedTlsSession?: boolean }).usedTlsSession = Boolean(cachedSession);
        reject(wrapped);
      });
    });
  };

  let lastErr: unknown;
  for (let i = 0; i < addrs.length; i++) {
    const addr = addrs[i];
    try {
      const got = await execWithAddr(addr, false, true);
      // Respect server-advertised Keep-Alive timeout so idle sockets don't sit half-closed past server timeout
      const kaHeader = got.res.headers["keep-alive"];
      if (usePool && typeof kaHeader === "string") {
        const tm = /\btimeout\s*=\s*(\d+)/i.exec(kaHeader);
        if (tm) {
          const serverIdleMs = Math.max(500, Number(tm[1]) * 1000 - 400);
          const sock = got.res.socket;
          if (sock && serverIdleMs < 60_000) {
            got.res.once("end", () => {
              if (!sock.destroyed) {
                clearIdleCloseTimer(sock);
                const t = setTimeout(() => {
                  idleCloseTimers.delete(sock);
                  if (!sock.destroyed) sock.destroy();
                }, serverIdleMs);
                t.unref();
                idleCloseTimers.set(sock, t);
              }
            });
          }
        }
      }
      return { res: got.res, reusedSocket: got.reusedSocket };
    } catch (err) {
      lastErr = err;
      const meta = err as FastHttpError & { reusedSocket?: boolean; causeCode?: string; usedTlsSession?: boolean };
      // If a resumed TLS session ticket was rejected by the remote server, evict ticket and retry once cleanly without session
      if (isHttps && !signal.aborted && meta?.usedTlsSession && !meta.reusedSocket) {
        tlsSessionCache.delete(tlsSessionKeyFor(u, addr.address));
        const retried = await execWithAddr(addr, false, false);
        return { res: retried.res, reusedSocket: retried.reusedSocket };
      }
      // Transparent single retry on a fresh pooled socket if a remote server closed an idle keep-alive connection mid-write
      if (
        usePool &&
        !signal.aborted &&
        meta?.reusedSocket &&
        (meta.causeCode === "ECONNRESET" || meta.causeCode === "EPIPE" || isStaleKeepAliveError(err))
      ) {
        const key = poolKeyFor(u, addr.address);
        const stale = pinnedAgentPool.get(key);
        if (stale) {
          stale.agent.destroy();
          pinnedAgentPool.delete(key);
        }
        const retried = await execWithAddr(addr, false, true);
        return { res: retried.res, reusedSocket: retried.reusedSocket };
      }
      // Dual-stack / multi-IP fallback (e.g. localhost ::1 ECONNREFUSED -> 127.0.0.1) across already-validated IPs
      if (!signal.aborted && i + 1 < addrs.length && isConnectFallbackError(err)) {
        const key = poolKeyFor(u, addr.address);
        const failed = pinnedAgentPool.get(key);
        if (failed) {
          failed.agent.destroy();
          pinnedAgentPool.delete(key);
        }
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function normalizeHeaders(raw: IncomingMessage["headers"]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined) continue;
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
  }
  return out;
}

/**
 * Stream-read an HTTP response (or raw compressed stream) with strict byte-cap & decompression-bomb guards.
 * Never trusts Content-Length; enforces limits chunk-by-chunk as bytes arrive.
 */
export async function readBoundedStream(
  res: IncomingMessage,
  opts: {
    url: string;
    encoding: string;
    maxBytes: number;
    overflowPolicy: "truncate" | "error";
    maxCompressionRatio: number;
  },
): Promise<{ body: Buffer; bytesRead: number; rawBytesRead: number; truncated: boolean }> {
  const enc = opts.encoding.split(",")[0].trim().toLowerCase();
  const isCompressed = enc === "gzip" || enc === "x-gzip" || enc === "deflate" || enc === "br";

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let outBytes = 0;
    let rawBytes = 0;
    let settled = false;
    let truncated = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      resolve({ body: Buffer.concat(chunks), bytesRead: outBytes, rawBytesRead: rawBytes, truncated });
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      res.destroy();
      reject(err);
    };

    // Track raw wire bytes arriving from the socket
    const rawCounter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        rawBytes += chunk.length;
        if (!isCompressed && rawBytes > opts.maxBytes && opts.overflowPolicy === "error") {
          cb(new FastHttpError("size_exceeded", opts.url, `${opts.url}: larger than ${(opts.maxBytes / 1024 / 1024).toFixed(2)} MB`));
          return;
        }
        cb(null, chunk);
      },
    });

    const decompressor =
      enc === "gzip" || enc === "x-gzip"
        ? createGunzip()
        : enc === "deflate"
          ? createInflate()
          : enc === "br"
            ? createBrotliDecompress()
            : null;

    const sink: NodeJS.ReadableStream = decompressor ? res.pipe(rawCounter).pipe(decompressor) : res.pipe(rawCounter);

    const onError = (err: Error) => {
      if (settled) return;
      if (truncated) return finish();
      fail(err instanceof FastHttpError ? err : new FastHttpError("network", opts.url, `${opts.url}: ${err.message}`));
    };

    res.on("error", onError);
    rawCounter.on("error", onError);
    if (decompressor) decompressor.on("error", onError);

    sink.on("data", (chunk: Buffer) => {
      if (settled) return;
      // Decompression bomb ratio guard (only engage once decompressed > 64 KiB so small text isn't tripped)
      if (isCompressed && outBytes + chunk.length > 65_536) {
        const denom = Math.max(rawBytes, 1);
        if ((outBytes + chunk.length) / denom > opts.maxCompressionRatio) {
          if (decompressor) decompressor.destroy();
          rawCounter.destroy();
          fail(
            new FastHttpError(
              "decompression_bomb",
              opts.url,
              `${opts.url}: decompression ratio exceeded ${opts.maxCompressionRatio}x (possible zip/gzip bomb)`,
            ),
          );
          return;
        }
      }

      if (outBytes + chunk.length > opts.maxBytes) {
        if (opts.overflowPolicy === "error") {
          if (decompressor) decompressor.destroy();
          rawCounter.destroy();
          fail(
            new FastHttpError(
              "size_exceeded",
              opts.url,
              `${opts.url}: larger than ${(opts.maxBytes / 1024 / 1024).toFixed(2)} MB`,
            ),
          );
          return;
        }
        const keep = opts.maxBytes - outBytes;
        if (keep > 0) {
          chunks.push(chunk.subarray(0, keep));
          outBytes += keep;
        }
        truncated = true;
        if (decompressor) decompressor.destroy();
        rawCounter.destroy();
        res.destroy();
        finish();
        return;
      }

      chunks.push(chunk);
      outBytes += chunk.length;
    });

    sink.on("end", finish);
    sink.on("close", () => {
      if (!settled && truncated) finish();
    });
  });
}

function isBinaryContentType(ct: string): boolean {
  const base = ct.split(";")[0].trim().toLowerCase();
  if (!base) return false;
  if (base.startsWith("image/") && base !== "image/svg+xml") return true;
  if (base.startsWith("audio/") || base.startsWith("video/") || base.startsWith("font/")) return true;
  return base === "application/pdf" || base === "application/x-pdf" || base === "application/octet-stream" || base === "application/gzip" || base === "application/zip";
}

function extractHeaderCharset(ct: string): string | null {
  const m = /charset\s*=\s*["']?([a-z0-9._-]+)["']?/i.exec(ct);
  return m?.[1] ? m[1].toLowerCase() : null;
}

function sniffBomCharset(buf: Buffer): "utf-8" | "utf-16le" | "utf-16be" | null {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return "utf-8";
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return "utf-16le";
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return "utf-16be";
  return null;
}

function sniffMetaCharset(buf: Buffer): string | null {
  const head = buf.subarray(0, Math.min(buf.length, 2048)).toString("latin1");
  // <meta charset="windows-1252">
  const direct = /<meta\b[^>]*\bcharset\s*=\s*(?:"([^"'\s;>]+)"|'([^"'\s;>]+)'|([^\s"'/>;]+))/i.exec(head);
  if (direct) return (direct[1] ?? direct[2] ?? direct[3] ?? "").toLowerCase() || null;

  // <meta http-equiv="content-type" content="text/html; charset=windows-1252"> (either attribute order)
  const metaTags = head.matchAll(/<meta\b([^>]*)>/gi);
  for (const m of metaTags) {
    const attrs = m[1];
    if (!/\bhttp-equiv\s*=\s*["']?\s*content-type\b/i.test(attrs)) continue;
    const cm = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    const contentVal = cm?.[1] ?? cm?.[2] ?? "";
    const cs = /charset\s*=\s*["']?([a-z0-9._-]+)["']?/i.exec(contentVal);
    if (cs?.[1]) return cs[1].toLowerCase();
  }

  // XML declaration <?xml version="1.0" encoding="windows-1252"?>
  const xmlEnc = /^[\s]*<\?xml\b[^>]*\bencoding\s*=\s*["']([a-z0-9._-]+)["']/i.exec(head);
  if (xmlEnc?.[1]) return xmlEnc[1].toLowerCase();

  return null;
}

function normalizeCharsetLabel(raw: string): string {
  const s = raw.trim().toLowerCase();
  // WHATWG Encoding Standard maps iso-8859-1 / latin1 / ascii to windows-1252
  if (s === "latin1" || s === "latin-1" || s === "iso-8859-1" || s === "iso8859-1" || s === "iso_8859-1" || s === "us-ascii" || s === "ascii") {
    return "windows-1252";
  }
  if (s === "utf8") return "utf-8";
  if (s === "utf16le" || s === "utf-16") return "utf-16le";
  if (s === "utf16be") return "utf-16be";
  return s;
}

/**
 * Decode buffer to string with BOM sniffing (UTF-16 LE/BE, UTF-8), HTTP Content-Type charset,
 * HTML `<meta charset>` / `<meta http-equiv="content-type">` prescan (first 2 KB),
 * and non-fatal malformed UTF-8 recovery (never crashes on invalid bytes).
 */
export function decodeBufferSafe(buf: Buffer, contentType = ""): string {
  const bom = sniffBomCharset(buf);
  const headerCharset = extractHeaderCharset(contentType);
  const sniffed = bom ?? headerCharset ?? sniffMetaCharset(buf) ?? "utf-8";
  const charset = normalizeCharsetLabel(sniffed);
  try {
    return new TextDecoder(charset, { fatal: false }).decode(buf);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(buf);
  }
}

const LOOKS_LIKE_HTML_RE = /^\s*(?:<!doctype\s+html|<html\b|<head\b|<body\b|<main\b|<div\b)/i;

function toFastHttpError(err: BrowserTlsError): FastHttpError {
  const code: FastHttpError["code"] = err.code === "unavailable" ? "network" : err.code;
  return new FastHttpError(code, err.url, err.message);
}

function shouldUseBrowserTlsForHop(u: URL, allowPriv: boolean, opts: FastHttpOptions): boolean {
  if (u.protocol !== "https:") return false;
  const mode = opts.disableBrowserTls ? "off" : (opts.browserTls ?? "auto");
  if (mode === "off") return false;
  if (isBrowserTlsDisabled()) return false;
  if (mode === "force") return true;
  // In "auto" mode, route public https:// hops to Chrome TLS/HTTP2; keep Node pinned-IP fast_http for local/private dev targets.
  if (allowPriv) return false;
  const bare = u.hostname.replace(/^\[|\]$/g, "").split("%")[0];
  if (isIP(bare)) return !privateAddress(bare);
  return !startAllowsPrivate(bare);
}

function buildBrowserTlsHeaders(acceptHeader: string, opts: FastHttpOptions): Record<string, string> {
  const out: Record<string, string> = {};
  let hasExplicitAccept = false;
  if (opts.headers) {
    for (const [k, v] of Object.entries(opts.headers)) {
      if (v === undefined) continue;
      if (k.toLowerCase() === "accept") hasExplicitAccept = true;
      out[k] = v;
    }
  }
  if (!hasExplicitAccept) {
    out["accept"] = acceptHeader;
  }
  return out;
}

/**
 * Streaming HTTP/HTTPS fetch with:
 * - Browser-compatible TLS (JA3/JA4) + HTTP/2 on public https:// hops via local impit (with graceful Node fast_http fallback)
 * - DNS-time SSRF BlockList guard + SSRF-safe pinned-IP keep-alive connection pooling
 * - Redirect-loop detection + max redirect hop cap (per-hop SSRF validation on every redirect)
 * - Streaming byte-budget cutoff without relying on Content-Length
 * - Decompression-bomb-safe gzip/deflate/br handling
 * - Malformed UTF-8 recovery
 * - Protocol-native Accept: text/markdown negotiation with automatic 406 & mislabeled-HTML fallback
 */
export async function fastHttpFetch(url: string, opts: FastHttpOptions = {}): Promise<FastHttpResponse> {
  const t0 = performance.now();
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxRedirects = opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const overflowPolicy = opts.overflowPolicy ?? "truncate";
  const maxCompressionRatio = opts.maxCompressionRatio ?? DEFAULT_MAX_DECOMPRESSED_RATIO;
  const disableProtocolNative = opts.disableProtocolNative ?? process.env.HASAT_DISABLE_PROTOCOL_NATIVE === "1";

  type HopResult =
    | { kind: "node"; res: IncomingMessage; reusedSocket: boolean }
    | { kind: "browser_tls"; res: BrowserTlsResponse };

  const runAttempt = async (acceptHeader: string): Promise<Omit<FastHttpResponse, "retriedFrom406" | "elapsedMs">> => {
    const meter=recipeBudgetContext();
    const signal = meter?.signal ?? AbortSignal.timeout(timeoutMs);
    if (!/^https?:\/\//i.test(url)) {
      throw new FastHttpError("invalid_protocol", url, `${url}: not http(s)`);
    }
    const initialUrl = new URL(url);
    if(meter?.origins && !meter.origins.has(initialUrl.origin)) throw new SiteBudgetError("Budgeted recipe: unlisted origin; no request sent");
    const visited = new Set<string>();
    const redirectChain: string[] = [];
    let currentUrl = initialUrl;
    let lastHop: HopResult | undefined;

    for (let hop = 0; ; hop++) {
      const href = currentUrl.href;
      if (visited.has(href)) {
        throw new FastHttpError("redirect_loop", href, `${url}: redirect loop detected at ${href}`);
      }
      visited.add(href);
      if (opts.checkUrl) await opts.checkUrl(currentUrl);
      if(meter && !meter.checkingRules)await meter.checkRules?.(currentUrl);

      const allowPriv = isLocalDevAllowedForHop(initialUrl.hostname, currentUrl.hostname, opts.allowPrivate);
      let hopResult: HopResult | undefined;

      if (!meter && shouldUseBrowserTlsForHop(currentUrl, allowPriv, opts)) {
        const transport = opts.browserTlsTransport ?? getDefaultBrowserTlsTransport();
        const tlsHeaders = buildBrowserTlsHeaders(acceptHeader, opts);
        try {
          const tlsRes = await transport.fetch(currentUrl, {
            headers: tlsHeaders,
            userAgent: opts.userAgent,
            timeoutMs,
            signal,
            maxBytes,
            overflowPolicy,
            maxCompressionRatio,
            allowLoopback: allowPriv,
          });
          hopResult = { kind: "browser_tls", res: tlsRes };
        } catch (err) {
          if (err instanceof BrowserTlsError) {
            const canFallback =
              (opts.browserTls ?? "auto") !== "force" &&
              (err.code === "unavailable" || err.fallbackRecommended);
            if (!canFallback) {
              throw toFastHttpError(err);
            }
          } else {
            throw err;
          }
        }
      }

      if (!hopResult) {
        const reqHeaders: Record<string, string> = {
          "user-agent": opts.userAgent ?? "Hasat/2.0 (+https://github.com/hasat)",
          accept: acceptHeader,
          "accept-encoding": "gzip, deflate, br",
          ...(opts.headers ?? {}),
        };
        // Respect caller's explicit Accept header if provided (case-insensitive)
        if (opts.headers) {
          for (const k of Object.keys(opts.headers)) {
            if (k.toLowerCase() === "accept") {
              delete reqHeaders.accept;
              reqHeaders[k] = opts.headers[k];
            }
          }
        }

        const got = await requestOnce(currentUrl, reqHeaders, allowPriv, signal, opts.disableKeepAlive, timeoutMs);
        hopResult = { kind: "node", res: got.res, reusedSocket: got.reusedSocket };
      }

      lastHop = hopResult;
      const status = hopResult.kind === "browser_tls" ? hopResult.res.status : (hopResult.res.statusCode ?? 0);
      const location =
        hopResult.kind === "browser_tls" ? hopResult.res.headers["location"] : hopResult.res.headers.location;

      if (status >= 300 && status <= 399 && location) {
        if (hopResult.kind === "node") {
          // Drain small redirect bodies so the keep-alive socket can be cleanly reused on same-origin redirects
          const cl = Number(hopResult.res.headers["content-length"] ?? -1);
          if (cl >= 0 && cl <= 16_384) hopResult.res.resume();
          else hopResult.res.destroy();
        }
        if (hop >= maxRedirects) {
          throw new FastHttpError("too_many_redirects", href, `${url}: too many redirects (>${maxRedirects})`);
        }
        const nextUrl = new URL(location, currentUrl);
        if (!/^https?:$/i.test(nextUrl.protocol)) {
          throw new FastHttpError("invalid_protocol", nextUrl.href, `${nextUrl.href}: redirect to non-http(s)`);
        }
        if (meter && nextUrl.origin !== currentUrl.origin) throw new SiteBudgetError("Budgeted recipe: cross-origin redirect not followed");
        if (meter?.checkingRules) throw new SiteBudgetError("Budgeted recipe: redirected site rules cannot be verified");
        redirectChain.push(nextUrl.href);
        currentUrl = nextUrl;
        continue;
      }
      break;
    }

    const finalHop = lastHop!;
    let status: number;
    let headers: Record<string, string>;
    let contentType: string;
    let body: Buffer;
    let bytesRead: number;
    let rawBytesRead: number;
    let truncated: boolean;
    let reusedSocket: boolean;
    let transport: "browser_tls" | "node_http";

    if (finalHop.kind === "browser_tls") {
      status = finalHop.res.status;
      headers = finalHop.res.headers;
      contentType = finalHop.res.contentType;
      body = finalHop.res.body;
      bytesRead = finalHop.res.bytesRead;
      rawBytesRead = finalHop.res.rawBytesRead;
      truncated = finalHop.res.truncated;
      reusedSocket = false;
      transport = "browser_tls";
    } else {
      const finalRes = finalHop.res;
      status = finalRes.statusCode ?? 0;
      headers = normalizeHeaders(finalRes.headers);
      contentType = headers["content-type"] ?? "";
      const encoding = headers["content-encoding"] ?? "";
      const streamed = await readBoundedStream(finalRes, {
        url: currentUrl.href,
        encoding,
        maxBytes,
        overflowPolicy,
        maxCompressionRatio,
      });
      body = streamed.body;
      bytesRead = streamed.bytesRead;
      rawBytesRead = streamed.rawBytesRead;
      truncated = streamed.truncated;
      reusedSocket = finalHop.reusedSocket;
      transport = "node_http";
    }

    const binary = isBinaryContentType(contentType);
    const text = binary ? undefined : decodeBufferSafe(body, contentType);
    const claimedMd = isMarkdownContentType(contentType);
    const mislabeledMarkdown = claimedMd && !!text && LOOKS_LIKE_HTML_RE.test(text);
    const protocolNativeMarkdown = claimedMd && !mislabeledMarkdown;

    return {
      url,
      finalUrl: currentUrl.href,
      status,
      headers,
      contentType,
      body,
      text,
      bytesRead,
      rawBytesRead,
      truncatedByByteCap: truncated,
      protocolNativeMarkdown,
      mislabeledMarkdown,
      redirectChain,
      reusedSocket,
      transport,
    };
  };

  const hasExplicitAccept = !!opts.headers && Object.keys(opts.headers).some((k) => k.toLowerCase() === "accept");
  const primaryAccept = disableProtocolNative ? HTML_FALLBACK_ACCEPT : PROTOCOL_NATIVE_ACCEPT;
  const first = await runAttempt(primaryAccept);

  // Safe content-negotiation fallback when proactively sending `Accept: text/markdown`:
  // - Always retry once with standard browser HTML Accept on 406 / 415.
  // - Also retry once on 404 / 500 / 502 when the response shows negotiation rejection
  //   (Markdown error response, redirect to a missing `.md` twin, `Vary: Accept`, or 500 error on non-.md URL).
  if (!disableProtocolNative && !hasExplicitAccept) {
    const isDirectNegotiationReject = first.status === 406 || first.status === 415;
    const requestedMd = /\.md(?:$|[?#])/i.test(url);
    const redirectedToMd =
      !requestedMd &&
      (/\.md(?:$|[?#])/i.test(first.finalUrl) || first.redirectChain.some((hop) => /\.md(?:$|[?#])/i.test(hop)));
    const varyAccept = /\baccept\b/i.test(first.headers["vary"] ?? "");
    const isNegotiatedRouteError =
      !requestedMd &&
      (first.status === 404 || first.status === 500 || first.status === 502) &&
      (isMarkdownContentType(first.contentType) || redirectedToMd || varyAccept || first.status === 500);

    if (isDirectNegotiationReject || isNegotiatedRouteError) {
      const second = await runAttempt(HTML_FALLBACK_ACCEPT);
      if (isDirectNegotiationReject || second.status < 400) {
        return { ...second, retriedFrom406: true, elapsedMs: performance.now() - t0 };
      }
      return { ...second, retriedFrom406: false, elapsedMs: performance.now() - t0 };
    }
  }

  return { ...first, retriedFrom406: false, elapsedMs: performance.now() - t0 };
}

/**
 * Optional protocol-native discovery: probe `<url>.md` (or `/index.md`) when enabled.
 * Returns the Markdown response only if HTTP 200 and non-HTML Markdown/plain text.
 */
export async function discoverMarkdownTwin(url: string, opts: FastHttpOptions = {}): Promise<FastHttpResponse | null> {
  if (opts.disableProtocolNative || process.env.HASAT_DISABLE_PROTOCOL_NATIVE === "1") return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.pathname.endsWith(".md") || u.pathname.endsWith("llms.txt")) return null;
  const candidate = new URL(u.href);
  candidate.pathname = u.pathname.endsWith("/") ? `${u.pathname}index.md` : `${u.pathname}.md`;
  try {
    const res = await fastHttpFetch(candidate.href, { ...opts, timeoutMs: Math.min(opts.timeoutMs ?? 3000, 3000) });
    if (res.status === 200 && res.text && !LOOKS_LIKE_HTML_RE.test(res.text)) {
      const ct = res.contentType.split(";")[0].trim().toLowerCase();
      if (ct === "text/markdown" || ct === "text/x-markdown" || ct === "text/plain") {
        return { ...res, protocolNativeMarkdown: true };
      }
    }
  } catch {
    // discovery probe is best-effort
  }
  return null;
}

/** Optional discovery of `<origin>/llms.txt` index file. */
export async function discoverLlmsTxt(url: string, opts: FastHttpOptions = {}): Promise<{ url: string; content: string } | null> {
  if (opts.disableProtocolNative || process.env.HASAT_DISABLE_PROTOCOL_NATIVE === "1") return null;
  try {
    const origin = new URL(url).origin;
    const target = `${origin}/llms.txt`;
    const res = await fastHttpFetch(target, { ...opts, timeoutMs: Math.min(opts.timeoutMs ?? 3000, 3000) });
    if (res.status === 200 && res.text && !LOOKS_LIKE_HTML_RE.test(res.text)) {
      return { url: target, content: res.text };
    }
  } catch {
    // best-effort
  }
  return null;
}
