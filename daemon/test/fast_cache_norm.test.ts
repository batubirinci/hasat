import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clean, parseCurrency, parseInStock, parsePrice } from "@hasat/shared";
import { summarizeJsonLd } from "../src/budget";
import { FastEngine } from "../src/fast_engine";

describe("Phase 6 WP4: FastEngine Conditional 304 Cache & Normalization v2", () => {
  let baseUrl = "";
  let server: ReturnType<typeof createServer>;
  let etagVersion = '"v1"';
  let bodyVersion = "First version content with rich details about Hasat caching.";
  let lastMod = "Tue, 29 Dec 2026 10:00:00 GMT";
  let seenIfNoneMatch: string | undefined;
  let seenIfModifiedSince: string | undefined;
  let fullBodyTransfers = 0;

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === "/robots.txt") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("User-agent: *\nAllow: /\n");
        return;
      }
      if (req.url === "/etag-page") {
        seenIfNoneMatch = typeof req.headers["if-none-match"] === "string" ? req.headers["if-none-match"] : undefined;
        if (seenIfNoneMatch === etagVersion) {
          res.writeHead(304, { etag: etagVersion });
          res.end();
          return;
        }
        fullBodyTransfers++;
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", etag: etagVersion });
        res.end(`<!doctype html><html><head><title>ETag Page</title></head><body><main><h1>ETag Page</h1><p>${bodyVersion}</p></main></body></html>`);
        return;
      }
      if (req.url === "/lastmod-page") {
        seenIfModifiedSince = typeof req.headers["if-modified-since"] === "string" ? req.headers["if-modified-since"] : undefined;
        if (seenIfModifiedSince === lastMod) {
          res.writeHead(304, { "last-modified": lastMod });
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "last-modified": lastMod });
        res.end(`<!doctype html><html><head><title>LastMod Page</title></head><body><main><h1>LastMod Page</h1><p>Stable documentation body.</p></main></body></html>`);
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("revalidates ETag with If-None-Match and returns 0-byte transfer + cacheHit=true on 304", async () => {
    const engine = new FastEngine({ conditionalCache: true, robots: { allowPrivate: true } });
    try {
      fullBodyTransfers = 0;
      const first = await engine.read(`${baseUrl}/etag-page`, { allowPrivate: true });
      expect(first.status).toBe("ok");
      expect(first.httpStatus).toBe(200);
      expect(first.bytesRead).toBeGreaterThan(0);
      expect(first.cacheHit).toBeFalsy();
      expect(first.markdown).toContain("First version content");

      const second = await engine.read(`${baseUrl}/etag-page`, { allowPrivate: true });
      expect(seenIfNoneMatch).toBe('"v1"');
      expect(second.status).toBe("ok");
      expect(second.httpStatus).toBe(304);
      expect(second.bytesRead).toBe(0);
      expect(second.cacheHit).toBe(true);
      expect(second.markdown).toContain("First version content");
      expect(fullBodyTransfers).toBe(1);

      // Bypassing cache forces a fresh 200
      const bypass = await engine.read(`${baseUrl}/etag-page`, { allowPrivate: true, useCache: false });
      expect(bypass.httpStatus).toBe(200);
      expect(bypass.cacheHit).toBeFalsy();

      // Server content & ETag changes -> refreshes cache
      etagVersion = '"v2"';
      bodyVersion = "Updated v2 content after invalidation.";
      const refreshed = await engine.read(`${baseUrl}/etag-page`, { allowPrivate: true });
      expect(refreshed.httpStatus).toBe(200);
      expect(refreshed.cacheHit).toBeFalsy();
      expect(refreshed.markdown).toContain("Updated v2 content");
    } finally {
      engine.close();
    }
  });

  it("revalidates Last-Modified with If-Modified-Since and returns cacheHit=true on 304", async () => {
    const engine = new FastEngine({ conditionalCache: true, robots: { allowPrivate: true } });
    try {
      const first = await engine.read(`${baseUrl}/lastmod-page`, { allowPrivate: true });
      expect(first.httpStatus).toBe(200);
      expect(first.cacheHit).toBeFalsy();

      const second = await engine.read(`${baseUrl}/lastmod-page`, { allowPrivate: true });
      expect(seenIfModifiedSince).toBe(lastMod);
      expect(second.httpStatus).toBe(304);
      expect(second.bytesRead).toBe(0);
      expect(second.cacheHit).toBe(true);
      expect(second.markdown).toContain("Stable documentation body.");
    } finally {
      engine.close();
    }
  });

  it("normalizes multi-currency European/TR/US prices and stock status booleans", () => {
    expect(parsePrice("1.299,90 TL")).toEqual({ amount: 1299.9, currency: "TRY" });
    expect(parsePrice("₺ 4.500,50")).toEqual({ amount: 4500.5, currency: "TRY" });
    expect(parsePrice("€1.099,00")).toEqual({ amount: 1099, currency: "EUR" });
    expect(parsePrice("$249.95")).toEqual({ amount: 249.95, currency: "USD" });
    expect(parsePrice("49,90 EUR")).toEqual({ amount: 49.9, currency: "EUR" });
    expect(parseCurrency("1.299,90 TL")).toBe("TRY");
    expect(parseCurrency("₺250")).toBe("TRY");

    expect(parseInStock("https://schema.org/InStock")).toBe(true);
    expect(parseInStock("https://schema.org/OutOfStock")).toBe(false);
    expect(parseInStock("Stokta var")).toBe(true);
    expect(parseInStock("Tükendi")).toBe(false);
    expect(parseInStock("Currently unavailable")).toBe(false);

    const summary = summarizeJsonLd([
      {
        "@type": "Product",
        name: "Yün Kaban",
        offers: {
          "@type": "Offer",
          price: "1.299,90 TL",
          availability: "https://schema.org/InStock",
        },
      },
    ]);
    expect(summary).toMatchObject({
      type: "Product",
      name: "Yün Kaban",
      price: 1299.9,
      price_amount: 1299.9,
      currency: "TRY",
      price_currency: "TRY",
      in_stock: true,
    });

    const cleaned = clean(
      [
        { title: "Kaban", price: "1.299,90 TL", stock: "Stokta var" },
        { title: "Bot", price: "2.499,00 ₺", stock: "Tükendi" },
      ],
      { ...clean.defaults, addCurrencyColumns: true, addStockColumns: true },
    );
    expect(cleaned.rows[0]).toMatchObject({ price_amount: 1299.9, price_currency: "TRY", in_stock: true });
    expect(cleaned.rows[1]).toMatchObject({ price_amount: 2499, price_currency: "TRY", in_stock: false });
  });
});
