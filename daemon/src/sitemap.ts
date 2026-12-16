import { parseRobots, robotsDecision, type RobotsRules } from "@hasat/shared";
import { lookup as dnsLookup } from "node:dns";
import { lookup } from "node:dns/promises";
import { get as httpGet, type IncomingMessage } from "node:http";
import { get as httpsGet } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { createGunzip } from "node:zlib";

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_GZIP_RATIO = 100;
const MAX_FILES = 50;
const MAX_REDIRECTS = 3;
const SLD = /^(co|com|net|org|gov|edu|ac|or|ne|go)$/;

/** ponytail: the registrable domain without the Public Suffix List — the last two labels, three after a co.uk-style suffix. */
export function registrableDomain(host: string): string {
  if (!host.includes(".") || /^[\d.]+$/.test(host)) return host;
  const parts = host.split(".");
  return parts.slice(parts.length > 2 && parts.at(-1)!.length === 2 && SLD.test(parts.at(-2)!) ? -3 : -2).join(".");
}

const PRIVATE = new BlockList(); // v4 rules also match ::ffff:-mapped v6 addresses
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16], ["198.18.0.0", 15]] as const) PRIVATE.addSubnet(net, bits, "ipv4"); // 198.18/15 is the benchmarking range (RFC 2544), the address a sinkhole DNS returns
for (const [net, bits] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10]] as const) PRIVATE.addSubnet(net, bits, "ipv6");

/** Loopback, private, link-local, CGNAT or unique-local (v4, v6 or v4-mapped v6). */
export const privateAddress = (ip: string) => PRIVATE.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");

/** Whether host is, or resolves to (any of its addresses), a private address. */
export async function privateHost(host: string): Promise<boolean> {
  const h = host.replace(/^\[|\]$/g, "");
  if (isIP(h)) return privateAddress(h);
  return (await lookup(h, { all: true })).some((a) => privateAddress(a.address));
}

const blocked = (ip: string) => `skipped: private address ${ip} was blocked for safety`;

/** dns.lookup refusing private addresses: the addresses checked are the ones connected to (no DNS rebinding window). */
const publicLookup: LookupFunction = (host, o, cb) =>
  dnsLookup(host, { ...o, all: true }, (err, addrs) => {
    if (err) return cb(err, "");
    const priv = addrs.find((a) => privateAddress(a.address));
    if (priv) return cb(new Error(blocked(priv.address)), "");
    if (o.all) cb(null, addrs);
    else cb(null, addrs[0].address, addrs[0].family);
  });

/** One GET on a fresh connection (a pooled socket could be one opened for a private address). */
function get(u: URL, allowPrivate: boolean, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const h = u.hostname.replace(/^\[|\]$/g, "");
    if (!allowPrivate && isIP(h) && privateAddress(h)) return reject(new Error(blocked(h))); // an IP literal is never looked up
    const lookup = allowPrivate ? undefined : publicLookup;
    (u.protocol === "https:" ? httpsGet : httpGet)(u, { agent: false, signal, lookup, headers: { "user-agent": "hasat" } }, resolve).on("error", reject);
  });
}

export type FetchOptions = { check?: (u: URL) => Promise<void>; allowPrivate?: boolean; maxBytes?: number; timeoutMs?: number };

/** GET as text: fetchBody with its 10 s / 10 MB limits. */
export const fetchText = async (url: string, o?: FetchOptions): Promise<string> => (await fetchBody(url, o)).body.toString("utf8");

/**
 * GET with a timeout (whole request) and a size cap; http(s) only. Redirects (≤ 3) are followed by hand, each hop passing
 * check first. Private addresses are refused where the connection is made unless allowPrivate. type = the response's content-type.
 */
export async function fetchBody(url: string, { check = async () => {}, allowPrivate = false, maxBytes = MAX_BYTES, timeoutMs = 10_000 }: FetchOptions = {}): Promise<{ body: Buffer; type: string; encoding: string }> {
  const signal = AbortSignal.timeout(timeoutMs);
  let r: IncomingMessage;
  for (let hops = 0; ; hops++) {
    if (!/^https?:\/\//i.test(url)) throw new Error(`${url}: not http(s)`);
    const u = new URL(url);
    await check(u);
    r = await get(u, allowPrivate, signal);
    const status = r.statusCode ?? 0;
    if (status < 300 || status > 399 || !r.headers.location) break;
    r.destroy();
    if (hops === MAX_REDIRECTS) throw new Error(`${url}: too many redirects`);
    url = new URL(r.headers.location, url).href;
  }
  if (!r.statusCode || r.statusCode < 200 || r.statusCode > 299) {
    r.destroy();
    throw new Error(`${url}: HTTP ${r.statusCode}`);
  }
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of r as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxBytes) {
      r.destroy();
      throw new Error(`${url}: larger than ${maxBytes / 1024 / 1024} MB`);
    }
    parts.push(chunk);
  }
  return { body: Buffer.concat(parts), type: r.headers["content-type"] ?? "", encoding: String(r.headers["content-encoding"] ?? "") };
}

const decode = (s: string) =>
  s
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
const LOC_OPEN_RE = /<(?:[a-z0-9_.-]+:)?loc(?:\s[^>]*)?>/i;
const LOC_CLOSE_RE = /<\/(?:[a-z0-9_.-]+:)?loc\s*>/i;
const SITEMAP_INDEX_RE = /<(?:[a-z0-9_.-]+:)?sitemapindex(?:\s|>|\/)/i;
// ponytail: split instead of an XML parser — sitemaps are flat <loc> lists (including namespaced <sm:loc> and CDATA); linear even on unclosed <loc>s
const locs = (xml: string) =>
  xml
    .split(LOC_OPEN_RE)
    .slice(1)
    .flatMap((c) => {
      const end = c.search(LOC_CLOSE_RE);
      if (end < 0) return [];
      const raw = c.slice(0, end).trim();
      const cdata = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(raw);
      const val = cdata ? cdata[1].trim() : decode(raw).trim();
      return val ? [val] : [];
    });
const SKIPPED = /^skipped: /;
/**
 * The fetch's own error when it is a private-address block (with the IP), an HTTP status, DNS or TLS. Anything else — refused, reset,
 * an answer that is not HTTP — is "fetch failed", and so is a TLS failure where private addresses are reached (local: a start on
 * this machine or its network): no per-port state that would turn discover_urls into a network probe.
 */
const warning = (url: string, e: unknown, local: boolean) => {
  const msg = e instanceof Error ? e.message : String(e);
  const tls = /certificate|\bTLS\b|\bSSL\b|EPROTO/i.test(msg);
  const said = SKIPPED.test(msg) || /(?:^|: )HTTP \d{3}\b/.test(msg) || /ENOTFOUND|EAI_AGAIN|getaddrinfo/.test(msg) ? msg : tls && !local ? (/certificate/i.test(msg) ? msg.split("\n")[0].trim() : "TLS handshake failed") : "fetch failed";
  return said.startsWith(url) ? said : `${url}: ${said}`;
};

/** Local development: the start host is itself a private address, localhost — not a public name that merely resolves to one. */
export const startAllowsPrivate = (hostname: string) => {
  const h = hostname.replace(/^\[|\]$/g, "");
  if (isIP(h)) return privateAddress(h);
  return /^(?:localhost|.*\.localhost)$/i.test(h);
};

const isGzipMagic = (b: Buffer) => b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b;

/**
 * Streaming gzip decompression with strict decompressed byte cap and expansion-ratio bomb guard.
 * Destroys the zlib stream immediately if either limit is exceeded (never buffers an unbounded bomb).
 */
export function gunzipBounded(compressed: Buffer, maxBytes = MAX_BYTES, maxRatio = MAX_GZIP_RATIO): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const gunzip = createGunzip();
    const parts: Buffer[] = [];
    let outBytes = 0;
    let settled = false;
    const rawLen = Math.max(compressed.length, 1);

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      gunzip.destroy();
      reject(err);
    };

    gunzip.on("data", (chunk: Buffer) => {
      if (settled) return;
      outBytes += chunk.length;
      if (outBytes > maxBytes) {
        fail(new Error(`gzip sitemap larger than ${maxBytes / 1024 / 1024} MB after decompression`));
        return;
      }
      if (outBytes > 65_536 && outBytes / rawLen > maxRatio) {
        fail(new Error(`gzip decompression bomb rejected (ratio exceeded ${maxRatio}x)`));
        return;
      }
      parts.push(chunk);
    });

    gunzip.on("error", (err) => fail(new Error(`invalid gzip stream: ${err.message}`)));
    gunzip.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(parts));
    });

    // Feed in 16 KiB slices so a huge expansion aborts on the very first slice
    const SLICE = 16 * 1024;
    let offset = 0;
    const pump = () => {
      while (!settled && offset < compressed.length) {
        const end = Math.min(offset + SLICE, compressed.length);
        const ok = gunzip.write(compressed.subarray(offset, end));
        offset = end;
        if (!ok) {
          gunzip.once("drain", pump);
          return;
        }
      }
      if (!settled) gunzip.end();
    };
    pump();
  });
}

/**
 * URLs from robots.txt Sitemap: lines, direct .xml/.xml.gz start URL, and /sitemap.xml, following sitemap indexes
 * (≤ 50 files; supports streaming gzip-bomb-protected .xml.gz). Every fetch (redirects included) stays on the
 * start URL's site and off private addresses, unless the start itself is private (local dev).
 */
export async function sitemapUrls(start: string, max: number, pattern?: RegExp, respectRobots = true): Promise<{ urls: string[]; sitemaps: string[]; warnings: string[]; disallowed: number }> {
  const startUrl = new URL(start);
  const { origin, hostname } = startUrl;
  const site = registrableDomain(hostname);
  const local = startAllowsPrivate(hostname);
  const o = {
    allowPrivate: local,
    check: async (u: URL) => {
      if (registrableDomain(u.hostname) !== site) throw new Error("skipped: not same site");
    },
  };
  const warnings: string[] = [];
  const queue: string[] = [];
  if (/\.xml(?:\.gz)?$/i.test(startUrl.pathname)) queue.push(startUrl.href);
  let rules: RobotsRules | undefined; // the URLs it disallows are left out (none when robots.txt is missing)
  try {
    const text = await fetchText(`${origin}/robots.txt`, o);
    for (const m of text.matchAll(/^\s*sitemap:\s*(\S+)/gim)) queue.push(m[1]);
    if (respectRobots && !/^\s*<(?:!doctype|html)/i.test(text)) rules = parseRobots(text);
  } catch (e) {
    warnings.push(warning(`${origin}/robots.txt`, e, local));
  }
  queue.push(`${origin}/sitemap.xml`);
  const seen = new Set<string>();
  const sitemaps: string[] = [];
  const urls = new Set<string>();
  const disallowed = new Set<string>();
  while (queue.length && seen.size < MAX_FILES && urls.size < max) {
    const sm = queue.shift()!;
    if (seen.has(sm)) continue;
    seen.add(sm);
    let xml: string;
    try {
      const { body, type, encoding } = await fetchBody(sm, o);
      const isGz = /\.gz($|\?)/i.test(sm) || /\bgzip\b/i.test(type) || /\bgzip\b/i.test(encoding) || isGzipMagic(body);
      let raw = isGz ? await gunzipBounded(body, MAX_BYTES, MAX_GZIP_RATIO) : body;
      if (isGz && isGzipMagic(raw)) {
        raw = await gunzipBounded(raw, MAX_BYTES, MAX_GZIP_RATIO);
      }
      xml = new TextDecoder("utf-8", { fatal: false }).decode(raw);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/gzip|decompression bomb|invalid gzip/i.test(msg)) warnings.push(`${sm}: ${msg}`);
      else warnings.push(warning(sm, e, local));
      continue;
    }
    sitemaps.push(sm);
    if (SITEMAP_INDEX_RE.test(xml)) queue.push(...locs(xml));
    else
      for (const u of locs(xml)) {
        if (urls.size >= max || !/^https?:\/\//i.test(u) || !URL.canParse(u) || (pattern && !pattern.test(u))) continue;
        if (rules && !robotsDecision(rules, u).allowed) disallowed.add(u);
        else urls.add(u);
      }
  }
  return { urls: [...urls], sitemaps, warnings, disallowed: disallowed.size };
}

/** URL counts by first path segment ("/product": 12). */
export function pathTree(urls: string[]): Record<string, number> {
  const tree: Record<string, number> = {};
  for (const u of urls) {
    if (!URL.canParse(u)) continue;
    const seg = `/${new URL(u).pathname.split("/")[1] ?? ""}`;
    tree[seg] = (tree[seg] ?? 0) + 1;
  }
  return tree;
}
