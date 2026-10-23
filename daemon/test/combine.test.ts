import { describe, expect, it } from "vitest";
import { aggregate } from "../src/combine";

const U1 = "11111111-1111-1111-1111-111111111111";
const U2 = "22222222-2222-2222-2222-222222222222";
const U3 = "33333333-3333-3333-3333-333333333333";
const day = (slug: string, x: string, y: Record<string, number>) => ({ permaslug: slug, _source_url: `https://a.test/s?permaslug=${slug}`, x, y: JSON.stringify(y) });

describe("aggregate", () => {
  it("the last day of an id-keyed map series: median, best and count of its values; constant columns kept, the map dropped", () => {
    const rows = [day("a", "2026-10-21", { [U1]: 10, [U2]: 90 }), day("a", "2026-10-22", { [U1]: 30, [U2]: 50, [U3]: 70 }), day("b", "2026-10-22", { [U1]: 5 })];
    const a = { by: "permaslug", last: "x", columns: [{ name: "med", of: "y", fn: "median" as const }, { name: "best", of: "y", fn: "max" as const }, { name: "n", of: "y", fn: "count" as const }] };
    expect(aggregate(rows, a)).toEqual([
      { permaslug: "a", _source_url: "https://a.test/s?permaslug=a", x: "2026-10-22", med: 50, best: 70, n: 3 },
      { permaslug: "b", _source_url: "https://a.test/s?permaslug=b", x: "2026-10-22", med: 5, best: 5, n: 1 },
    ]);
  });

  it("without last every row of the group counts: a number column (numbers as text too) over one row per provider", () => {
    const rows = [{ slug: "a", provider: "p0", tps: 40 }, { slug: "a", provider: "p1", tps: "120" }, { slug: "b", provider: "p0", tps: 7 }];
    const a = { by: "slug", columns: [{ name: "best", of: "tps", fn: "max" as const }, { name: "low", of: "tps", fn: "min" as const }, { name: "med", of: "tps", fn: "median" as const }] };
    // b has one row: its provider is one value across the group, so it stays
    expect(aggregate(rows, a)).toEqual([{ slug: "a", best: 120, low: 40, med: 80 }, { slug: "b", provider: "p0", best: 7, low: 7, med: 7 }]);
  });

  it("a map whose keys are names, opened into of.<key> columns, counts too", () => {
    expect(aggregate([{ m: "a", "y.openai": 3, "y.azure": 9 }], { by: "m", columns: [{ name: "best", of: "y", fn: "max" }] })).toEqual([{ m: "a", best: 9 }]);
  });

  it("a failed / empty URL's row and a row without the by value pass through; no numbers → null, count 0", () => {
    const failed = { permaslug: "c", _status: "http_error", _error: "HTTP 404" };
    const a = { by: "permaslug", columns: [{ name: "best", of: "y", fn: "max" as const }, { name: "n", of: "y", fn: "count" as const }] };
    expect(aggregate([failed, { permaslug: "d", y: "{}" }, { other: 1 }], a)).toEqual([failed, { permaslug: "d", best: null, n: 0 }, { other: 1 }]);
  });

  it("last compares numbers as numbers", () => {
    expect(aggregate([{ k: "a", t: 9, v: 1 }, { k: "a", t: 10, v: 2 }], { by: "k", last: "t", columns: [{ name: "v", of: "v", fn: "max" }] })).toEqual([{ k: "a", t: 10, v: 2 }]);
  });

  it("a by column no row has is an error naming the columns", () => {
    expect(() => aggregate([{ slug: "a" }], { by: "permaslug", columns: [{ name: "n", of: "y", fn: "count" }] })).toThrow(/aggregate.by: no column permaslug; columns: slug/);
  });
});
