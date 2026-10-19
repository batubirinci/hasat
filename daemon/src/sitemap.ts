const MAX_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 50;

/** GET with a 10 s timeout and a 10 MB cap; http(s) only (fetch follows redirects to http(s) only). */
export async function fetchText(url: string): Promise<string> {
  if (!/^https?:\/\//i.test(url)) throw new Error(`${url}: not http(s)`);
  const r = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok || !r.body) throw new Error(`${url}: HTTP ${r.status}`);
  const reader = r.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new Error(`${url}: larger than 10 MB`);
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

const decode = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
// ponytail: a regex instead of an XML parser — sitemaps are flat <loc> lists
const locs = (xml: string) => [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*(.*?)\s*(?:\]\]>)?\s*<\/loc>/gis)].map((m) => decode(m[1]));
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** URLs from robots.txt Sitemap: lines and /sitemap.xml, following sitemap indexes (≤ 50 files; .gz is skipped). */
export async function sitemapUrls(start: string, max: number, pattern?: RegExp): Promise<{ urls: string[]; sitemaps: string[]; warnings: string[] }> {
  const origin = new URL(start).origin;
  const warnings: string[] = [];
  const queue: string[] = [];
  try {
    for (const m of (await fetchText(`${origin}/robots.txt`)).matchAll(/^\s*sitemap:\s*(\S+)/gim)) queue.push(m[1]);
  } catch (e) {
    warnings.push(message(e));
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
      xml = await fetchText(sm);
    } catch (e) {
      warnings.push(message(e));
      continue;
    }
    sitemaps.push(sm);
    if (/<sitemapindex[\s>]/i.test(xml)) queue.push(...locs(xml));
    else for (const u of locs(xml)) if (urls.size < max && /^https?:\/\//i.test(u) && (!pattern || pattern.test(u))) urls.add(u);
  }
  return { urls: [...urls], sitemaps, warnings };
}

/** URL counts by first path segment ("/product": 12). */
export function pathTree(urls: string[]): Record<string, number> {
  const tree: Record<string, number> = {};
  for (const u of urls) {
    const seg = `/${new URL(u).pathname.split("/")[1] ?? ""}`;
    tree[seg] = (tree[seg] ?? 0) + 1;
  }
  return tree;
}
