import type { RemoteJob, Row } from "@scraper61/shared";
import { jitter, sleep } from "../core/pool";
import { getJson, productRows, shopifyInfo } from "../core/shopify";
import type { Emit } from "../jobs";
import { assertHttp } from "./tabs";

const MAX_PAGES = 100; // 25,000 products per source

/**
 * mode "shopify": fetched by the service worker (host permissions, no cookies), never in a tab. products.json pages of
 * 250 (the store, or each collection), then (detailPass) /products/{handle}.js per product; a polite delay (delayMs ±
 * jitterPct) before every request after the first. Rows: Shopify import CSV, one per variant (core/shopify.ts).
 */
export async function runShopify(job: Extract<RemoteJob, { mode: "shopify" }>, emit: Emit, signal: AbortSignal): Promise<void> {
  assertHttp(job.url);
  const origin = new URL(job.url).origin;
  const o = job.options;
  const max = o.maxItems ?? Infinity;
  const timeout = () => AbortSignal.timeout(o.timeoutMs); // cancel is checked between requests
  let first = true;
  const get = async (url: string) => {
    if (!first) await sleep(jitter(Math.min(o.delayMs, 10000), o.jitterPct));
    first = false;
    return getJson(url, timeout());
  };
  if (!(await shopifyInfo(origin, timeout()))) throw new Error(`${origin} is not a Shopify store (no /meta.json or /products.json)`);
  const sources = job.shopify.collections?.length ? job.shopify.collections.map((h) => `${origin}/collections/${encodeURIComponent(h)}/products.json`) : [`${origin}/products.json`];
  const done = new Set<unknown>(); // a product in two collections is listed once
  let count = 0;
  for (const src of sources)
    for (let page = 1; page <= MAX_PAGES && count < max && !signal.aborted; page++) {
      const products = (await get(`${src}?limit=250&page=${page}`))?.products;
      if (!Array.isArray(products) || !products.length) break;
      for (const p of products) {
        if (signal.aborted || count >= max || done.has(p.id)) continue;
        done.add(p.id);
        const detail = job.shopify.detailPass ? await get(`${origin}/products/${encodeURIComponent(p.handle)}.js`).catch(() => null) : null;
        const rows: Row[] = productRows(p, detail, job.shopify.inStockOnly).slice(0, max - count);
        if (rows.length) await emit.rows(rows, count);
        count += rows.length;
        emit.progress(count, undefined, `${done.size} products`);
      }
      if (products.length < 250) break;
    }
}
