import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { focusDocument, summarizeJsonLd } from "../src/budget";
import { readPage, type Deps } from "../src/api";
import { FastEngine } from "../src/fast_engine";
import { openStore, type Store } from "../src/store";

describe("Faz 1: focusDocument (query-focused section extraction)", () => {
  it("extracts only the highest-relevance sections for a query and lists omitted sections", () => {
    const doc = [
      "# Introduction\n\n" + "General overview filler text. ".repeat(80),
      "## Authentication & OAuth\n\nUse Bearer tokens with PKCE and refresh rotation. Tokens expire in 3600 seconds.",
      "## Pricing\n\n" + "Pricing tiers and billing cycles. ".repeat(80),
      "## Rate Limits\n\nDefault limit is 120 requests per minute per API key with Retry-After header.",
    ].join("\n\n");

    const res = focusDocument(doc, "Bearer PKCE token refresh", 600);
    expect(res.query_matched).toBe(true);
    expect(res.content).toContain("Authentication & OAuth");
    expect(res.content).toContain("PKCE");
    expect(res.content).not.toContain("Pricing tiers");
    expect(res.returned_chars).toBeLessThan(doc.length * 0.25);
    expect(res.omitted_sections.some((s) => s.includes("Pricing"))).toBe(true);
  });

  it("handles Turkish Unicode queries (İ/ı/ş/ç/ö/ü) cleanly", () => {
    const doc = [
      "# Genel Bilgi\n\nÜrün açıklaması burada yer alır.",
      "## İade ve Değişim Koşulları\n\n15 gün içinde ücretsiz iade ve değişim yapılabilir.",
      "## Kargo\n\nAynı gün kargo seçeneği mevcuttur.",
    ].join("\n\n");

    const res = focusDocument(doc, "ücretsiz iade değişim", 300);
    expect(res.query_matched).toBe(true);
    expect(res.content).toContain("İade ve Değişim Koşulları");
    expect(res.content).not.toContain("Aynı gün kargo");
  });
});

describe("Faz 1: summarizeJsonLd", () => {
  it("summarizes Product JSON-LD inside @graph", () => {
    const summary = summarizeJsonLd([
      {
        "@context": "https://schema.org",
        "@graph": [
          { "@type": "WebSite", name: "Shop" },
          {
            "@type": "Product",
            name: "Vizon Blazer Ceket",
            brand: { "@type": "Brand", name: "Trendyol Collection" },
            sku: "TWOAW23",
            offers: { "@type": "Offer", price: "36.46", priceCurrency: "EUR", availability: "https://schema.org/InStock" },
            aggregateRating: { "@type": "AggregateRating", ratingValue: "4.4", reviewCount: "7542" },
          },
        ],
      },
    ]);
    expect(summary).toEqual({
      type: "Product",
      name: "Vizon Blazer Ceket",
      brand: "Trendyol Collection",
      sku: "TWOAW23",
      price: 36.46,
      price_amount: 36.46,
      currency: "EUR",
      price_currency: "EUR",
      availability: "InStock",
      in_stock: true,
      rating: 4.4,
      review_count: 7542,
    });
  });

  it("summarizes Article and FAQPage JSON-LD", () => {
    expect(
      summarizeJsonLd([{ "@type": "TechArticle", headline: "Fast Fetch", author: { name: "Ada" }, datePublished: "2026-12-01" }]),
    ).toEqual({ type: "TechArticle", name: "Fast Fetch", author: "Ada", date_published: "2026-12-01" });

    expect(
      summarizeJsonLd([{ "@type": "FAQPage", mainEntity: [{ name: "How does it work?" }, { name: "Is it local?" }] }]),
    ).toEqual({ type: "FAQPage", faq_count: 2, faq_sample: ["How does it work?", "Is it local?"] });
  });
});

describe("Faz 1: readPage query focus, batch urls, and structured JSON-LD", () => {
  let baseUrl = "";
  let server: ReturnType<typeof createServer>;
  let engine: FastEngine;
  let store: Store;
  let deps: Deps;

  beforeAll(async () => {
    server = createServer((req, res) => {
      res.setHeader("content-type", "text/html; charset=utf-8");
      if (req.url === "/docs") {
        const longPad = "<p>" + "Filler documentation paragraph about unrelated widgets. ".repeat(60) + "</p>";
        res.end(`<!doctype html><html><head><title>API Docs</title></head><body><main>
          <h1>API Reference</h1>${longPad}
          <h2>Webhooks &amp; Signatures</h2><p>Verify HMAC-SHA256 using header X-Hasat-Sig before processing payloads.</p>
          <h2>Changelog</h2>${longPad}
        </main></body></html>`);
      } else if (req.url === "/product") {
        res.end(`<!doctype html><html><head><title>Blazer</title>
          <script type="application/ld+json">{"@type":"Product","name":"Blazer Jacket","brand":{"name":"Trendyol"},"offers":{"price":36.46,"priceCurrency":"EUR","availability":"https://schema.org/InStock"}}</script>
        </head><body><main><h1>Blazer Jacket</h1><p>Regular fit lined woven blazer jacket.</p></main></body></html>`);
      } else if (req.url === "/a" || req.url === "/b") {
        const id = req.url.slice(1).toUpperCase();
        res.end(`<!doctype html><html><head><title>Page ${id}</title></head><body><main><h1>Page ${id}</h1><p>Unique payload for page ${id}.</p></main></body></html>`);
      } else {
        res.statusCode = 404;
        res.end("Not Found");
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    engine = new FastEngine();
    // Allow loopback in unit test by wrapping engine.read with allowPrivate: true
    const origRead = engine.read.bind(engine);
    engine.read = (u, o) => origRead(u, { ...o, allowPrivate: true });
    store = openStore(":memory:");
    deps = {
      cfg: { port: 0, token: "0".repeat(64), extensionDir: "", homeDir: "/tmp" } as unknown as Deps["cfg"],
      store,
      hub: {} as Deps["hub"],
      instance: async () => {
        throw new Error("no browser needed");
      },
      fastEngine: engine,
    };
  });

  afterAll(async () => {
    engine.close();
    store.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("supports query-focused read() with huge token savings", async () => {
    const res = await readPage(deps, { url: `${baseUrl}/docs`, query: "HMAC-SHA256 webhook signature", max_chars: 1200, respect_robots: false, robots_reason: "local unit test" });
    expect(res.query_matched).toBe(true);
    expect(String(res.content)).toContain("X-Hasat-Sig");
    expect(Number(res.returned_chars)).toBeLessThan(Number(res.total_chars) * 0.3);
  });

  it("attaches compact structured JSON-LD summary on Product pages", async () => {
    const res = await readPage(deps, { url: `${baseUrl}/product`, respect_robots: false, robots_reason: "local unit test" });
    expect(res.status).toBe("ok");
    expect(res.structured).toMatchObject({ type: "Product", name: "Blazer Jacket", brand: "Trendyol", price: 36.46, currency: "EUR" });
  });

  it("supports batch read({ urls: [...] }) sharing max_chars budget in one call", async () => {
    const res = await readPage(deps, { urls: [`${baseUrl}/a`, `${baseUrl}/b`, `${baseUrl}/product`], max_chars: 6000, respect_robots: false, robots_reason: "local unit test" });
    expect(res.batch).toBe(true);
    expect(res.status).toBe("ok");
    expect(res.count).toBe(3);
    expect(res.ok_count).toBe(3);
    expect(res.per_url_max_chars).toBe(2000);
    const items = res.items as Record<string, unknown>[];
    expect(String(items[0].content)).toContain("Unique payload for page A");
    expect(String(items[1].content)).toContain("Unique payload for page B");
    expect(items[2].structured).toMatchObject({ type: "Product", price: 36.46 });
  });
});
