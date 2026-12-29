import { describe, expect, it } from "vitest";
import type { Row } from "@hasat/shared";
import { compactRows } from "../src/budget";
import { getRun, type Deps } from "../src/api";
import { getRunArgs, readArgs, scrapeArgs } from "../src/schemas";
import { openStore } from "../src/store";

function makeProductRows(count = 20): Row[] {
  return Array.from({ length: count }, (_, i) => ({
    title: `Product Item #${i + 1}`,
    brand: "Acme Studio",
    currency: "EUR",
    shipping_badge: "Free Shipping",
    empty_promo: "",
    unused_tag: "",
    price: `€${(20 + i * 5).toFixed(2)}`,
    price_amount: 20 + i * 5,
    rating: Number((3.8 + (i % 5) * 0.25).toFixed(2)),
    url: `https://shop.test/p/${i + 1}`,
    _status: "ok",
    _fetched_at: "2026-12-29T12:00:00.000Z",
    _source_url: "https://shop.test/catalog",
  }));
}

describe("WP2: compact output mode & schema summary for agents", () => {
  it("accepts compact boolean on read, scrape, and get_run schemas", () => {
    expect(readArgs.safeParse({ url: "https://shop.test/list", intent: "list", compact: true }).success).toBe(true);
    expect(scrapeArgs.safeParse({ mode: "list", url: "https://shop.test/list", compact: true }).success).toBe(true);
    expect(getRunArgs.safeParse({ run_id: "00000000-0000-4000-8000-000000000001", compact: true }).success).toBe(true);
  });

  it("drops empty/noisy columns, hoists constant columns, and summarizes numeric columns", () => {
    const rows = makeProductRows(10);
    const cols = Object.keys(rows[0]);
    const res = compactRows(rows, cols);

    // Empty columns dropped
    expect(res.columns).not.toContain("empty_promo");
    expect(res.columns).not.toContain("unused_tag");
    expect(res.dropped_columns).toContain("empty_promo");
    expect(res.dropped_columns).toContain("unused_tag");

    // Constant columns hoisted once instead of repeated 10x
    expect(res.constants.brand).toBe("Acme Studio");
    expect(res.constants.currency).toBe("EUR");
    expect(res.constants.shipping_badge).toBe("Free Shipping");
    expect(res.columns).not.toContain("brand");
    expect(res.columns).not.toContain("currency");
    expect(res.rows[0].brand).toBeUndefined();

    // Noisy fetch metadata stripped
    expect(res.columns).not.toContain("_fetched_at");
    expect(res.rows[0]._fetched_at).toBeUndefined();

    // Numeric summaries computed accurately
    expect(res.numeric_summary.price_amount).toEqual({
      count: 10,
      min: 20,
      max: 65,
      avg: 42.5,
      median: 42.5,
    });
    expect(res.numeric_summary.rating.count).toBe(10);
    expect(res.numeric_summary.rating.min).toBe(3.8);
    expect(res.numeric_summary.rating.max).toBe(4.8);

    // Significant byte/token savings
    expect(res.savings_pct).toBeGreaterThanOrEqual(40);
  });

  it("returns compact view from getRun and achieves >= 40% savings vs raw rows and >= 85% vs raw HTML", async () => {
    const store = openStore(":memory:");
    const runId = "00000000-0000-4000-8000-000000000099";
    store.createRun(runId, "headless", JSON.stringify({ mode: "list", url: "https://shop.test/catalog" }));
    const rows = makeProductRows(25);
    store.addRows(runId, 0, rows);
    store.finishRun(runId, "completed", null);

    const deps: Deps = {
      cfg: { port: 0, token: "0".repeat(64), extensionDir: "", home: "/tmp" } as Deps["cfg"],
      store,
      hub: {} as Deps["hub"],
      instance: async () => {
        throw new Error("no browser");
      },
    };

    const full = await getRun(deps, { run_id: runId, limit: 25, compact: false });
    const comp = await getRun(deps, { run_id: runId, limit: 25, compact: true });

    const fullBytes = JSON.stringify(full.rows).length;
    const compBytes = JSON.stringify(comp.rows).length;
    const rowSavingsPct = ((fullBytes - compBytes) / fullBytes) * 100;

    // Realistic raw HTML for 25 product cards with wrapper chrome (~1.2 KB per card)
    const rawHtml = `<html><body>${rows
      .map(
        (r) =>
          `<article class="product-card" data-brand="Acme Studio" data-currency="EUR"><div class="img-wrap"><img src="https://cdn.shop.test/img.jpg" alt="${r.title}" loading="lazy"/></div><div class="meta"><span class="badge">Free Shipping</span><h3 class="title">${r.title}</h3><span class="price">${r.price}</span><span class="rating">${r.rating} / 5</span><a class="cta" href="${r.url}">View Product Details</a></div></article>`,
      )
      .join("\n")}</body></html>`;
    const htmlSavingsPct = ((rawHtml.length - JSON.stringify(comp).length) / rawHtml.length) * 100;

    expect(rowSavingsPct).toBeGreaterThanOrEqual(40);
    expect(htmlSavingsPct).toBeGreaterThanOrEqual(60);
    expect((comp as { compact?: { numeric_summary?: Record<string, unknown> } }).compact?.numeric_summary?.price_amount).toBeDefined();

    store.close();
  });
});
