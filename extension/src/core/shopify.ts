import type { Row } from "@hasat/shared";

/** Shopify's product-import CSV columns, in its template's order. */
export const SHOPIFY_COLUMNS = [
  "Handle",
  "Title",
  "Body (HTML)",
  "Vendor",
  "Product Category",
  "Type",
  "Tags",
  "Published",
  "Option1 Name",
  "Option1 Value",
  "Option2 Name",
  "Option2 Value",
  "Option3 Name",
  "Option3 Value",
  "Variant SKU",
  "Variant Grams",
  "Variant Inventory Tracker",
  "Variant Inventory Qty",
  "Variant Inventory Policy",
  "Variant Fulfillment Service",
  "Variant Price",
  "Variant Compare At Price",
  "Variant Requires Shipping",
  "Variant Taxable",
  "Variant Barcode",
  "Image Src",
  "Image Position",
  "Image Alt Text",
  "Gift Card",
  "SEO Title",
  "SEO Description",
  "Variant Image",
  "Variant Weight Unit",
  "Variant Tax Code",
  "Cost per item",
  "Status",
] as const;

type Json = Record<string, any>; // products.json is untyped
export type ShopInfo = { name: string; domain: string; products: number | null; collections: number | null; currency: string; location: string };

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const bool = (v: unknown) => (v === undefined || v === null ? "" : v ? "TRUE" : "FALSE");
const https = (u: string) => (u.startsWith("//") ? `https:${u}` : u);

/** GET JSON (no cookies): the body, or null with what the URL answered ("HTTP 403", "HTTP 200 but not JSON") when it is not JSON / not 2xx. */
async function fetchJson(url: string, signal?: AbortSignal): Promise<{ json: Json | null; says: string; status: number }> {
  const r = await fetch(url, { credentials: "omit", signal });
  if (r.status === 429) throw new Error(`rate limited by ${new URL(url).host} (HTTP 429) — raise delayMs`);
  if (!r.ok || !/json|javascript/.test(r.headers.get("content-type") ?? "")) return { json: null, says: r.ok ? `HTTP ${r.status} but not JSON` : `HTTP ${r.status}`, status: r.status };
  return { json: await r.json().catch(() => null), says: "", status: r.status };
}

/** GET JSON (no cookies) or null when the URL is not JSON / not 2xx. */
export const getJson = async (url: string, signal?: AbortSignal): Promise<Json | null> => (await fetchJson(url, signal)).json;

/** .catch() for "no data": a network or parse error is null, but HTTP 429 still fails the run (raise delayMs). */
export function unless429(e: unknown): null {
  if (e instanceof Error && e.message.includes("HTTP 429")) throw e;
  return null;
}

/** What a probe of a store answered: its path and what it said ("HTTP 403", or the network error); status 0 = no answer. */
export type ProbeAnswer = { path: string; says: string; status: number };

/**
 * The store behind origin: /meta.json, or a products.json probe for stores that hide it. Null = not a Shopify store. said, when given,
 * collects what each probe answered (a store that blocks both looks like no store).
 */
export async function shopifyInfo(origin: string, signal?: AbortSignal, said?: ProbeAnswer[]): Promise<ShopInfo | null> {
  const ask = async (path: string): Promise<Json | null> => {
    const a = await fetchJson(`${origin}${path}`, signal).catch((e): { json: null; says: string; status: number } => {
      unless429(e);
      return { json: null, says: e instanceof Error ? e.message : String(e), status: 0 };
    });
    if (!a.json) said?.push({ path: path.split("?")[0], says: a.says || "no JSON", status: a.status });
    return a.json;
  };
  const meta = await ask("/meta.json");
  if (meta?.myshopify_domain)
    return {
      name: str(meta.name),
      domain: str(meta.myshopify_domain),
      products: typeof meta.published_products_count === "number" ? meta.published_products_count : null,
      collections: typeof meta.published_collections_count === "number" ? meta.published_collections_count : null,
      currency: str(meta.currency),
      location: [meta.city, meta.country].filter(Boolean).join(", "),
    };
  const probe = await ask("/products.json?limit=1");
  return Array.isArray(probe?.products) ? { name: new URL(origin).hostname, domain: "", products: null, collections: null, currency: "", location: "" } : null;
}

/**
 * One product as Shopify import rows: one row per variant, each naming its product (Title, Vendor, Type, Tags, option
 * names, so a filter on Title sees every variant) beside its options and variant fields; the rest of the product (Body
 * (HTML), Published, Gift Card, Status) on the first row only, as Shopify exports it; then image-only rows for images
 * beyond the variant count: Handle and the image, so they do not read as variants.
 * detail is the product's /products/{handle}.js (barcodes, inventory). inStockOnly drops unavailable variants; no variant left = no rows.
 */
export function productRows(p: Json, detail: Json | null, inStockOnly: boolean): Row[] {
  const extra = new Map<unknown, Json>((detail?.variants ?? []).map((v: Json) => [v.id, v]));
  const variants = ((p.variants ?? []) as Json[]).map((v) => ({ ...v, ...pick(extra.get(v.id)) })).filter((v) => !inStockOnly || v.available !== false);
  if (!variants.length) return [];
  const options = (p.options ?? []) as Json[];
  const images = ((p.images ?? []) as Json[]).map((i) => ({ src: https(str(i.src)), alt: str(i.alt) }));
  const empty = () => Object.fromEntries(SHOPIFY_COLUMNS.map((c) => [c, ""])) as Row;
  const productFields: Row = {
    Title: str(p.title),
    Vendor: str(p.vendor),
    Type: str(p.product_type),
    Tags: Array.isArray(p.tags) ? p.tags.join(", ") : str(p.tags),
  };
  [1, 2, 3].forEach((n) => (productFields[`Option${n} Name`] = str(options[n - 1]?.name)));
  const rows = variants.map((v, k) => {
    const r = empty();
    r.Handle = str(p.handle);
    Object.assign(r, productFields);
    // Body (HTML) is often KBs; the constant flags on every variant would match a variant column (Variant Requires Shipping) in clean's duplicate rule
    if (k === 0) Object.assign(r, { "Body (HTML)": str(p.body_html ?? detail?.description), Published: bool(!!p.published_at), "Gift Card": "FALSE", Status: "active" });
    [1, 2, 3].forEach((n) => {
      r[`Option${n} Value`] = str(v[`option${n}`]);
    });
    Object.assign(r, {
      "Variant SKU": str(v.sku),
      "Variant Grams": str(v.grams ?? v.weight),
      "Variant Inventory Tracker": v.inventory_management === "shopify" ? "shopify" : "",
      "Variant Inventory Qty": str(v.inventory_quantity),
      "Variant Inventory Policy": "deny",
      "Variant Fulfillment Service": "manual",
      "Variant Price": str(v.price),
      "Variant Compare At Price": str(v.compare_at_price),
      "Variant Requires Shipping": bool(v.requires_shipping),
      "Variant Taxable": bool(v.taxable),
      "Variant Barcode": str(v.barcode),
      "Variant Image": v.featured_image?.src ? https(str(v.featured_image.src)) : "",
    });
    if (images[k]) Object.assign(r, { "Image Src": images[k].src, "Image Position": String(k + 1), "Image Alt Text": images[k].alt });
    return r;
  });
  images.slice(variants.length).forEach((i, k) => rows.push({ ...empty(), Handle: str(p.handle), "Image Src": i.src, "Image Position": String(variants.length + k + 1), "Image Alt Text": i.alt }));
  return rows;
}

/** The /products/{handle}.js fields products.json lacks. */
const pick = (v: Json | undefined): Json =>
  v ? Object.fromEntries(Object.entries({ barcode: v.barcode, inventory_quantity: v.inventory_quantity, inventory_management: v.inventory_management, available: v.available }).filter(([, x]) => x !== undefined)) : {};
