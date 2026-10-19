import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

const MAX_BYTES = 10 * 1024 * 1024;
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
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16]] as const) PRIVATE.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10]] as const) PRIVATE.addSubnet(net, bits, "ipv6");

/** Loopback, private, link-local, CGNAT or unique-local (v4, v6 or v4-mapped v6). */
export const privateAddress = (ip: string) => PRIVATE.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");

/** Whether host is, or resolves to (any of its addresses), a private address. */
export async function privateHost(host: string): Promise<boolean> {
  const h = host.replace(/^\[|\]$/g, "");
  if (isIP(h)) return privateAddress(h);
  return (await lookup(h, { all: true })).some((a) => privateAddress(a.address));
}

/** GET as text: fetchBody with its 10 s / 10 MB limits. */
export const fetchText = async (url: string, check?: (u: URL) => Promise<void>): Promise<string> => (await fetchBody(url, check)).body.toString("utf8");

/**
 * GET with a timeout (whole request) and a size cap; http(s) only. Redirects (≤ 3) are followed by hand, each hop passing
 * check first. type = the response's content-type.
 */
export async function fetchBody(url: string, check: (u: URL) => Promise<void> = async () => {}, maxBytes = MAX_BYTES, timeoutMs = 10_000): Promise<{ body: Buffer; type: string }> {
  const signal = AbortSignal.timeout(timeoutMs);
  let r: Response;
  for (let hops = 0; ; hops++) {
    if (!/^https?:\/\//i.test(url)) throw new Error(`${url}: not http(s)`);
    await check(new URL(url));
    r = await fetch(url, { redirect: "manual", signal });
    const location = r.headers.get("location");
    if (r.status < 300 || r.status > 399 || !location) break;
    await r.body?.cancel();
    if (hops === MAX_REDIRECTS) throw new Error(`${url}: too many redirects`);
    url = new URL(location, url).href;
  }
  if (!r.ok || !r.body) throw new Error(`${url}: HTTP ${r.status}`);
  const reader = r.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error(`${url}: larger than ${maxBytes / 1024 / 1024} MB`);
    }
    parts.push(value);
  }
  return { body: Buffer.concat(parts), type: r.headers.get("content-type") ?? "" };
}

const decode = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
// ponytail: split instead of an XML parser — sitemaps are flat <loc> lists; linear even on unclosed <loc>s
const locs = (xml: string) =>
  xml
    .split(/<loc>/i)
    .slice(1)
    .flatMap((c) => {
      const end = c.search(/<\/loc>/i);
      return end < 0 ? [] : [decode(c.slice(0, end).trim().replace(/^<!\[CDATA\[\s*([\s\S]*?)\s*\]\]>$/, "$1"))];
    });
const SKIPPED = /^skipped: /;
// generic on purpose: no per-host/port status that would turn discover_urls into a network probe
const warning = (url: string, e: unknown) => `${url}: ${e instanceof Error && SKIPPED.test(e.message) ? e.message : "fetch failed"}`;

/**
 * URLs from robots.txt Sitemap: lines and /sitemap.xml, following sitemap indexes (≤ 50 files; .gz is skipped). Every fetch
 * (redirects included) stays on the start URL's site and off private addresses, unless the start itself is private (local dev).
 * ponytail: the address is checked, then fetch resolves again (DNS rebinding window); pin the address if that matters.
 */
export async function sitemapUrls(start: string, max: number, pattern?: RegExp): Promise<{ urls: string[]; sitemaps: string[]; warnings: string[] }> {
  const { origin, hostname } = new URL(start);
  const site = registrableDomain(hostname);
  const local = await privateHost(hostname).catch(() => false);
  const check = async (u: URL) => {
    if (registrableDomain(u.hostname) !== site) throw new Error("skipped: not same site");
    if (!local && (await privateHost(u.hostname))) throw new Error("skipped: private address");
  };
  const warnings: string[] = [];
  const queue: string[] = [];
  try {
    for (const m of (await fetchText(`${origin}/robots.txt`, check)).matchAll(/^\s*sitemap:\s*(\S+)/gim)) queue.push(m[1]);
  } catch (e) {
    warnings.push(warning(`${origin}/robots.txt`, e));
  }
  queue.push(`${origin}/sitemap.xml`);
  const seen = new Set<string>();
  const sitemaps: string[] = [];
  const urls = new Set<string>();
  while (queue.length && seen.size < MAX_FILES && urls.size < max) {
    const sm = queue.shift()!;
    if (seen.has(sm)) continue;
    seen.add(sm);
    if (/\.gz($|\?)/i.test(sm)) {
      warnings.push(`${sm}: gzip sitemaps are not supported`);
      continue;
    }
    let xml: string;
    try {
      xml = await fetchText(sm, check);
    } catch (e) {
      warnings.push(warning(sm, e));
      continue;
    }
    sitemaps.push(sm);
    if (/<sitemapindex[\s>]/i.test(xml)) queue.push(...locs(xml));
    else for (const u of locs(xml)) if (urls.size < max && /^https?:\/\//i.test(u) && URL.canParse(u) && (!pattern || pattern.test(u))) urls.add(u);
  }
  return { urls: [...urls], sitemaps, warnings };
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
