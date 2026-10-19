import { describe, expect, it, vi } from "vitest";
import type { ShopInfo } from "../src/core/shopify";
import type { PageFacts } from "../src/messages";
import { suggest, type Probes } from "../src/ui/sidepanel/probe";

const shop: ShopInfo = { name: "Kahve Dükkanı", domain: "kahve.myshopify.com", products: 12, collections: 2, currency: "TRY", location: "" };
const facts = (f: Partial<PageFacts>): PageFacts => ({ shopify: false, list: null, words: 0, ...f });
const probes = (s: ShopInfo | null, p: PageFacts): Probes => ({ shopify: async () => s, page: async () => p });
const never = <T,>() => new Promise<T>(() => {});

describe("Bu sayfada suggestion", () => {
  it("chrome:// and other non-http pages are unsupported, without probing", async () => {
    const p = { shopify: vi.fn(), page: vi.fn() };
    for (const url of ["chrome://extensions/", "about:blank", "file:///tmp/a.html", undefined]) expect(await suggest(url, p)).toEqual({ kind: "unsupported" });
    expect(p.shopify).not.toHaveBeenCalled();
    expect(p.page).not.toHaveBeenCalled();
  });
  it("a Google Maps search is Maps, from the URL alone", async () => {
    const p = { shopify: vi.fn(), page: vi.fn() };
    expect(await suggest("https://www.google.com/maps/search/kahve", p)).toEqual({ kind: "maps" });
    expect(p.page).not.toHaveBeenCalled();
  });
  it("ranks Shopify over a list over text; the store is asked at the page's origin, only when the page has Shopify markers", async () => {
    const shopify = vi.fn(async () => shop);
    const rich = { list: { count: 24, next: true }, words: 900 };
    expect(await suggest("https://kahve.test/collections/all?page=2", { shopify, page: async () => facts({ shopify: true, ...rich }) })).toEqual({ kind: "shopify", name: "Kahve Dükkanı" });
    expect(shopify).toHaveBeenCalledWith("https://kahve.test", expect.any(AbortSignal));
    shopify.mockClear();
    expect(await suggest("https://shop.test/", { shopify, page: async () => facts(rich) })).toEqual({ kind: "list", count: 24, next: true });
    expect(shopify).not.toHaveBeenCalled();
    expect(await suggest("https://shop.test/", probes(null, facts({ shopify: true, ...rich })))).toEqual({ kind: "list", count: 24, next: true });
    expect(await suggest("https://blog.test/post", probes(null, facts({ words: 300 })))).toEqual({ kind: "text", words: 300 });
  });
  it("suggests nothing below 300 words and no list", async () => {
    expect(await suggest("https://blog.test/", probes(null, facts({ words: 299 })))).toEqual({ kind: "none" });
  });
  it("a failing or late probe counts as nothing found; the budget aborts the store request", async () => {
    let signal: AbortSignal | undefined;
    const slowShop: Probes["shopify"] = (_o, s) => ((signal = s), never());
    const t0 = Date.now();
    expect(await suggest("https://shop.test/", { shopify: slowShop, page: async () => facts({ shopify: true, list: { count: 5, next: false } }) }, 30)).toEqual({ kind: "list", count: 5, next: false });
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(signal?.aborted).toBe(true);
    expect(await suggest("https://shop.test/", { shopify: async () => shop, page: () => never() }, 30)).toEqual({ kind: "none" });
    expect(await suggest("https://shop.test/", { shopify: async () => shop, page: async () => Promise.reject(new Error("no content script")) }, 30)).toEqual({ kind: "none" });
  });
});
