// @vitest-environment node
// node, not jsdom: runShopify needs AbortSignal.any, which jsdom lacks (Chrome has it since 116)
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clean, DEFAULT_OPTIONS, DEFAULT_SHOPIFY, type Row } from "@hasat/shared";
import { productRows, SHOPIFY_COLUMNS, shopifyInfo } from "../src/core/shopify";
import { runShopify } from "../src/sw/shopify";

const S = "https://shop.test";
const product = (id: number, extra: object = {}) => ({
  id,
  handle: `shoe-${id}`,
  title: `Shoe ${id}`,
  body_html: "<p>Nice</p>",
  vendor: "Acme",
  product_type: "Shoes",
  tags: ["red", "sale"],
  published_at: "2026-01-01T00:00:00Z",
  options: [{ name: "Size", values: ["40", "41"] }],
  variants: [
    { id: id * 10 + 1, option1: "40", option2: null, option3: null, sku: `S${id}-40`, grams: 500, price: "59.00", compare_at_price: null, requires_shipping: true, taxable: true, available: true, featured_image: null },
    { id: id * 10 + 2, option1: "41", option2: null, option3: null, sku: `S${id}-41`, grams: 500, price: "59.00", compare_at_price: "79.00", requires_shipping: true, taxable: true, available: false, featured_image: { src: "//cdn.test/41.jpg" } },
  ],
  images: [{ src: "https://cdn.test/a.jpg" }, { src: "https://cdn.test/b.jpg" }, { src: "https://cdn.test/c.jpg", alt: "side" }],
  ...extra,
});

describe("productRows", () => {
  it("Shopify import rows: a row per variant, each naming its product, then extra image rows", () => {
    const rows = productRows(product(1), null, false);
    expect(rows).toHaveLength(3);
    expect(Object.keys(rows[0])).toEqual([...SHOPIFY_COLUMNS]);
    expect(rows[0]).toMatchObject({ Handle: "shoe-1", Title: "Shoe 1", Vendor: "Acme", Type: "Shoes", Tags: "red, sale", Published: "TRUE", "Option1 Name": "Size", "Option1 Value": "40", "Variant SKU": "S1-40", "Variant Price": "59.00", "Variant Requires Shipping": "TRUE", "Image Src": "https://cdn.test/a.jpg", "Image Position": "1", Status: "active" });
    expect(rows[1]).toMatchObject({ Handle: "shoe-1", Title: "Shoe 1", Vendor: "Acme", Type: "Shoes", Tags: "red, sale", "Option1 Name": "Size", "Option1 Value": "41", "Variant Compare At Price": "79.00", "Variant Image": "https://cdn.test/41.jpg", "Image Position": "2" });
    expect(rows[2]).toMatchObject({ Handle: "shoe-1", Title: "", Vendor: "", "Variant SKU": "", "Image Src": "https://cdn.test/c.jpg", "Image Position": "3", "Image Alt Text": "side" });
  });

  it("Body (HTML), Published, Gift Card and Status go on the first row only, and an image-only row is Handle and the image, as Shopify exports them", () => {
    const rows = productRows(product(1), null, false);
    expect(rows.filter((r) => r.Title === "Shoe 1").map((r) => r["Variant SKU"])).toEqual(["S1-40", "S1-41"]); // the variants, not the image row
    expect(rows.map((r) => [r["Body (HTML)"], r.Published, r["Gift Card"], r.Status])).toEqual([["<p>Nice</p>", "TRUE", "FALSE", "active"], ["", "", "", ""], ["", "", "", ""]]);
    expect(clean(rows).columns).toContain("Variant Requires Shipping"); // with Published on every variant, clean: true dropped it as Published's duplicate
    expect(Object.entries(rows[2]).filter(([, v]) => v)).toEqual([["Handle", "shoe-1"], ["Image Src", "https://cdn.test/c.jpg"], ["Image Position", "3"], ["Image Alt Text", "side"]]);
  });

  it("the first row left gets them: a sold-out first variant does not take them along; without body_html Body (HTML) is the detail's description", () => {
    const [v40, v41] = product(1).variants;
    const p = product(1, { variants: [v41, v40, { ...v40, id: 13, option1: "42", sku: "S1-42" }] }); // S1-41 is sold out
    expect(productRows(p, null, true).map((r) => [r["Variant SKU"], r["Body (HTML)"], r.Published, r["Gift Card"], r.Status])).toEqual([["S1-40", "<p>Nice</p>", "TRUE", "FALSE", "active"], ["S1-42", "", "", "", ""], ["", "", "", "", ""]]);
    expect(productRows(product(1, { body_html: undefined }), { description: "<p>From .js</p>" }, false).map((r) => r["Body (HTML)"])).toEqual(["<p>From .js</p>", "", ""]);
  });

  it("every variant row names all its options", () => {
    const [v40, v41] = product(1).variants;
    const p = product(1, { options: [{ name: "Size" }, { name: "Color" }, { name: "Fit" }], variants: [{ ...v40, option2: "Red", option3: "Slim" }, { ...v41, option2: "Blue", option3: "Wide" }] });
    expect(productRows(p, null, false).slice(0, 2).map((r) => [r["Option1 Name"], r["Option2 Name"], r["Option3 Name"], r["Option2 Value"]])).toEqual([["Size", "Color", "Fit", "Red"], ["Size", "Color", "Fit", "Blue"]]);
  });

  it("detail pass adds barcodes and inventory; inStockOnly drops unavailable variants", () => {
    const detail = { variants: [{ id: 11, barcode: "400123", inventory_quantity: 7, inventory_management: "shopify", available: true }] };
    const rows = productRows(product(1), detail, true);
    expect(rows.filter((r) => r["Variant SKU"])).toEqual([expect.objectContaining({ "Variant SKU": "S1-40", "Variant Barcode": "400123", "Variant Inventory Qty": "7", "Variant Inventory Tracker": "shopify" })]);
    expect(productRows(product(2, { variants: [{ id: 1, available: false }] }), null, true)).toEqual([]);
  });
});

describe("shopify fetches", () => {
  const requests: string[] = [];
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  const all = Array.from({ length: 251 }, (_, k) => product(k + 1));
  let limited = ""; // a path answered with HTTP 429
  let samePage = false; // a store that ignores ?page=
  beforeEach(() => {
    requests.length = 0;
    limited = "";
    samePage = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string) => {
        requests.push(u.replace(S, ""));
        const url = new URL(u);
        if (url.pathname === limited) return new Response("slow down", { status: 429 });
        if (url.host !== "shop.test") return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
        if (url.pathname === "/meta.json") return json({ name: "Shoe Shop", myshopify_domain: "shoes.myshopify.com", published_products_count: 251, published_collections_count: 2, currency: "EUR", city: "Berlin", country: "DE" });
        if (url.pathname === "/products.json") {
          const page = samePage ? 1 : Number(url.searchParams.get("page"));
          return json({ products: all.slice((page - 1) * 250, page * 250) });
        }
        if (url.pathname === "/collections/sale/products.json") return json({ products: url.searchParams.get("page") === "1" ? [all[0], all[1]] : [] });
        if (url.pathname === "/collections/new/products.json") return json({ products: url.searchParams.get("page") === "1" ? [all[1]] : [] });
        if (url.pathname.endsWith(".js")) return json({ variants: [{ id: 11, barcode: "B11" }] });
        return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
      }),
    );
  });
  const run = async (shopify = DEFAULT_SHOPIFY, maxItems?: number) => {
    const rows: Row[] = [];
    await runShopify({ mode: "shopify", url: `${S}/collections/all`, shopify, options: { ...DEFAULT_OPTIONS, delayMs: 0, maxItems } }, { rows: async (r) => void rows.push(...r), progress: () => {} }, new AbortController().signal);
    return rows;
  };

  it("shopifyInfo reads /meta.json; null for another site", async () => {
    expect(await shopifyInfo(S)).toEqual({ name: "Shoe Shop", domain: "shoes.myshopify.com", products: 251, collections: 2, currency: "EUR", location: "Berlin, DE" });
    expect(await shopifyInfo("https://other.test")).toBeNull();
  });

  it("pages products.json by 250 until a short page", async () => {
    const rows = await run();
    expect(new Set(rows.map((r) => r.Handle)).size).toBe(251);
    expect(requests).toEqual(["/meta.json", "/products.json?limit=250&page=1", "/products.json?limit=250&page=2"]);
  });

  it("collections (a product in two is listed once), detail pass, maxItems", async () => {
    const rows = await run({ detailPass: true, inStockOnly: false, collections: ["sale", "new"] });
    expect(rows.map((r) => r.Handle)).toEqual(["shoe-1", "shoe-1", "shoe-1", "shoe-2", "shoe-2", "shoe-2"]);
    expect(rows[0]["Variant Barcode"]).toBe("B11");
    expect(requests).toEqual(["/meta.json", "/collections/sale/products.json?limit=250&page=1", "/products/shoe-1.js", "/products/shoe-2.js", "/collections/new/products.json?limit=250&page=1"]);
  });

  it("maxItems counts products, and a product's variant and image rows stay together", async () => {
    const rows = await run(DEFAULT_SHOPIFY, 2);
    expect(rows.map((r) => r.Handle)).toEqual(["shoe-1", "shoe-1", "shoe-1", "shoe-2", "shoe-2", "shoe-2"]);
  });

  it("HTTP 429 fails the run (detail pass and store detection) instead of passing as no detail / not a store", async () => {
    limited = "/products/shoe-2.js";
    await expect(run({ detailPass: true, inStockOnly: false, collections: ["sale"] })).rejects.toThrow(/HTTP 429/);
    limited = "/meta.json";
    await expect(shopifyInfo(S)).rejects.toThrow(/HTTP 429/);
  });

  it("a page that adds no new product ends the source (a store ignoring ?page=)", async () => {
    samePage = true;
    expect(await run()).toHaveLength(750);
    expect(requests).toEqual(["/meta.json", "/products.json?limit=250&page=1", "/products.json?limit=250&page=2"]);
  });

  it("cancel aborts an in-flight request", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string, init: RequestInit) => {
        if (u.endsWith("/meta.json")) return json({ myshopify_domain: "x" });
        return new Promise((_, fail) => init.signal!.addEventListener("abort", () => fail(new Error("aborted"))));
      }),
    );
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);
    const t = Date.now();
    await expect(runShopify({ mode: "shopify", url: S, shopify: DEFAULT_SHOPIFY, options: { ...DEFAULT_OPTIONS, delayMs: 0 } }, { rows: async () => {}, progress: () => {} }, ac.signal)).rejects.toThrow();
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it("cancelled during the polite delay: the next request is never sent, no more rows", async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);
    const rows: Row[] = [];
    const shopify = { detailPass: true, inStockOnly: false, collections: ["sale"] };
    await runShopify({ mode: "shopify", url: S, shopify, options: { ...DEFAULT_OPTIONS, delayMs: 100, jitterPct: 0 } }, { rows: async (r) => void rows.push(...r), progress: () => {} }, ac.signal);
    expect(requests).toEqual(["/meta.json", "/collections/sale/products.json?limit=250&page=1"]);
    expect(rows).toEqual([]);
  });

  describe("not a Shopify store: the error says what each probe answered", () => {
    const refuse = (url = "https://other.test") => runShopify({ mode: "shopify", url, shopify: DEFAULT_SHOPIFY, options: DEFAULT_OPTIONS }, { rows: async () => {}, progress: () => {} }, new AbortController().signal);
    const answering = (f: (path: string) => Response) => vi.stubGlobal("fetch", vi.fn(async (u: string) => f(new URL(u).pathname)));
    const page = () => new Response("<html></html>", { headers: { "content-type": "text/html" } });

    it("a store that blocks both (gymshark.com): both answers, and the way out — a collection page with detect_lists, or capture_api", async () => {
      answering(() => new Response("denied", { status: 403, headers: { "content-type": "text/html" } }));
      const e = await refuse("https://gym.test").catch((x: Error) => x.message);
      expect(e).toContain("https://gym.test is not a Shopify store");
      expect(e).toContain("/meta.json HTTP 403, /products.json HTTP 403 — the store may block it, or it is not Shopify");
      expect(e).toContain("detect_lists");
      expect(e).toContain("scrape mode list on a collection page");
      expect(e).toContain("capture_api");
    });

    it("401 counts as a refusal too; a 404 (not Shopify) gets no way out; a page that is not JSON, and a network error, are named", async () => {
      answering((p) => (p === "/meta.json" ? page() : new Response("login", { status: 401 })));
      const e = await refuse().catch((x: Error) => x.message);
      expect(e).toContain("/meta.json HTTP 200 but not JSON, /products.json HTTP 401");
      expect(e).toContain("capture_api");
      answering(() => new Response("gone", { status: 404 }));
      const nf = await refuse().catch((x: Error) => x.message);
      expect(nf).toContain("/meta.json HTTP 404, /products.json HTTP 404 — the store may block it, or it is not Shopify");
      expect(nf).not.toContain("capture_api");
      vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
      expect(await refuse().catch((x: Error) => x.message)).toContain("/meta.json Failed to fetch, /products.json Failed to fetch");
    });

    it("a store that hides only /meta.json is still read: no error", async () => {
      answering((p) => (p === "/products.json" ? json({ products: [] }) : new Response("no", { status: 403 })));
      await expect(refuse(S)).resolves.toBeUndefined();
    });
  });

  it("refuses a site that is not a Shopify store", async () => {
    await expect(runShopify({ mode: "shopify", url: "https://other.test", shopify: DEFAULT_SHOPIFY, options: DEFAULT_OPTIONS }, { rows: async () => {}, progress: () => {} }, new AbortController().signal)).rejects.toThrow(/not a Shopify store/);
  });
});
