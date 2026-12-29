import { describe, expect, it } from "vitest";
import type { Row } from "@hasat/shared";
import { diffRows, summarizeDeltaFeed } from "../src/diff";
import { diffRuns, type Deps } from "../src/api";
import { openStore } from "../src/store";

describe("WP3: Agent Price/Content Delta Feed", () => {
  it("computes price_delta, price_pct_change, direction, and summary from diffRows", () => {
    const a: Row[] = [
      { sku: "A1", title: "Jacket", price_amount: 100, price: "$100.00" },
      { sku: "A2", title: "Boots", price_amount: 50, price: "$50.00" },
      { sku: "A3", title: "Scarf", price_amount: 20, price: "$20.00" },
    ];
    const b: Row[] = [
      { sku: "A1", title: "Jacket", price_amount: 80, price: "$80.00" }, // -20 (-20%)
      { sku: "A2", title: "Boots", price_amount: 60, price: "$60.00" },  // +10 (+20%)
      { sku: "A4", title: "Hat", price_amount: 30, price: "$30.00" },    // added
    ];

    const diff = diffRows(a, b, "sku");
    const feed = summarizeDeltaFeed(diff);

    expect(feed.summary).toEqual({
      added: 1,
      removed: 1,
      changed: 2,
      price_drops: 1,
      price_increases: 1,
      avg_price_pct_change: 0,
    });
    expect(feed.price_changes).toEqual([
      { key: "A1", column: "price_amount", from: 100, to: 80, price_delta: -20, price_pct_change: -20, direction: "down" },
      { key: "A2", column: "price_amount", from: 50, to: 60, price_delta: 10, price_pct_change: 20, direction: "up" },
    ]);
  });

  it("enriches diffRuns response with delta_feed and per-item price_delta / price_pct_change", () => {
    const store = openStore(":memory:");
    const runA = "00000000-0000-4000-8000-000000000101";
    const runB = "00000000-0000-4000-8000-000000000102";
    store.createRun(runA, "headless", JSON.stringify({ mode: "list", url: "https://shop.test" }));
    store.addRows(runA, 0, [
      { sku: "P1", price_amount: 200 },
      { sku: "P2", price_amount: 40 },
    ]);
    store.finishRun(runA, "completed", null);

    store.createRun(runB, "headless", JSON.stringify({ mode: "list", url: "https://shop.test" }));
    store.addRows(runB, 0, [
      { sku: "P1", price_amount: 150 },
      { sku: "P3", price_amount: 90 },
    ]);
    store.finishRun(runB, "completed", null);

    const deps: Deps = {
      cfg: { port: 0, token: "0".repeat(64), extensionDir: "", home: "/tmp" } as Deps["cfg"],
      store,
      hub: {} as Deps["hub"],
      instance: async () => {
        throw new Error("no browser");
      },
    };

    const res = diffRuns(deps, { run_a: runA, run_b: runB, key: "sku" }) as Record<string, unknown>;
    const feed = res.delta_feed as { summary: Record<string, unknown>; price_changes: Record<string, unknown>[] };
    expect(feed).toBeDefined();
    expect(feed.summary).toEqual({
      added: 1,
      removed: 1,
      changed: 1,
      price_drops: 1,
      price_increases: 0,
      avg_price_pct_change: -25,
    });
    const changed = res.changed as { key: string; price_delta?: number; price_pct_change?: number }[];
    expect(changed[0].price_delta).toBe(-50);
    expect(changed[0].price_pct_change).toBe(-25);

    store.close();
  });
});
