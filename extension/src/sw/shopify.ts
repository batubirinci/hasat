import type { RemoteJob, Row } from "@hasat/shared";
import { jitter, sleep } from "../core/pool";
import { getJson, productRows, shopifyInfo, unless429, type ProbeAnswer } from "../core/shopify";
import type { Emit } from "../jobs";
import { assertHttp } from "./tabs";

const MAX_PAGES = 100; // 25,000 products per source

/** Why a site reads as no store: what each probe answered, and — for a refusal — the way around it (the catalogue is on its pages). */
function notShopify(origin: string, said: ProbeAnswer[]): string {
  const why = said.map((a) => `${a.path} ${a.says}`).join(", ");
  const refused = said.some((a) => [401, 403].includes(a.status));
  return `${origin} is not a Shopify store as far as Hasat can tell: ${why} — the store may block it, or it is not Shopify${refused ? ". If it is a store that blocks these files: detect_lists, then scrape mode list on a collection page (the products the page shows), or capture_api on it" : ""}`;
}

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
  const abort = () => AbortSignal.any([signal, AbortSignal.timeout(o.timeoutMs)]); // cancel also aborts a request in flight
  let first = true;
  const get = async (url: string) => {
    if (!first) await sleep(jitter(Math.min(o.delayMs, 10000), o.jitterPct));
    first = false;
    return signal.aborted ? null : getJson(url, abort()); // cancelled during the delay: no request
  };
  const said: ProbeAnswer[] = [];
  if (!(await shopifyInfo(origin, abort(), said))) throw new Error(notShopify(origin, said));
  const sources = job.shopify.collections?.length ? job.shopify.collections.map((h) => `${origin}/collections/${encodeURIComponent(h)}/products.json`) : [`${origin}/products.json`];
  const done = new Set<unknown>(); // a product in two collections is listed once
  let taken = 0; // maxItems counts products, not the variant and image rows of each
  let at = 0; // the next row's place
  for (const src of sources) {
    const listed = new Set<unknown>(); // this source's products: a page adding none = a store ignoring ?page=
    for (let page = 1; page <= MAX_PAGES && taken < max && !signal.aborted; page++) {
      const products = (await get(`${src}?limit=250&page=${page}`))?.products;
      if (!Array.isArray(products) || !products.length) break;
      const size = listed.size;
      for (const p of products) listed.add(p.id);
      if (listed.size === size) break;
      for (const p of products) {
        if (signal.aborted || taken >= max || done.has(p.id)) continue;
        done.add(p.id);
        const detail = job.shopify.detailPass ? await get(`${origin}/products/${encodeURIComponent(p.handle)}.js`).catch(unless429) : null;
        if (signal.aborted) return;
        // whole products only (variant and image rows): maxItems is reached at a product boundary, the import stays valid
        const rows: Row[] = productRows(p, detail, job.shopify.inStockOnly);
        if (rows.length) {
          await emit.rows(rows, at);
          at += rows.length;
          taken += 1;
        }
        emit.progress(taken, undefined, `${done.size} products`);
      }
      if (products.length < 250) break;
    }
  }
}
