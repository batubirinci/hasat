import { describe, expect, it } from "vitest";
import { aggregate, joinRows } from "../src/combine";
import type { Row } from "@hasat/shared";

const U1 = "11111111-1111-1111-1111-111111111111";
const U2 = "22222222-2222-2222-2222-222222222222";
const U3 = "33333333-3333-3333-3333-333333333333";
const day = (slug: string, x: string, y: Record<string, number>) => ({ permaslug: slug, _source_url: `https://a.test/s?permaslug=${slug}`, x, y: JSON.stringify(y) });
const P1 = "https://a.test/p1";
const P2 = "https://a.test/p2";

describe("aggregate", () => {
  it("a failed or empty URL's row passes through without the of columns (no y: null column left over)", () => {
    const rows = [day("a", "2026-10-22", { [U1]: 10 }), { permaslug: "b", _source_url: "u", _status: "empty", _warning: "0 items at $.data", y: null }];
    const out = aggregate(rows, { by: "permaslug", last: "x", columns: [{ name: "best", of: "y", fn: "max" }] });
    expect(out[1]).toEqual({ permaslug: "b", _source_url: "u", _status: "empty", _warning: "0 items at $.data" });
    expect(out.some((r) => "y" in r)).toBe(false);
  });

  it("a row without the by value passes through as it is, its of columns kept", () => {
    const rows = [day("a", "2026-10-22", { [U1]: 10 }), { y: 5, note: "no key" }];
    expect(aggregate(rows, { by: "permaslug", columns: [{ name: "best", of: "y", fn: "max" }] })[1]).toEqual({ y: 5, note: "no key" });
  });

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

  it("a misspelt last or an inherited by name is an error, not a silent count of every row", () => {
    const rows = [{ k: "a", x: "2026-10-21", y: 100 }, { k: "a", x: "2026-10-22", y: 1 }];
    expect(() => aggregate(rows, { by: "k", last: "X", columns: [{ name: "m", of: "y", fn: "max" }] })).toThrow(/aggregate.last: no column X; columns: k, x, y/);
    expect(() => aggregate([{ a: 1 }], { by: "constructor", columns: [{ name: "m", of: "y", fn: "max" }] })).toThrow(/aggregate.by: no column constructor/);
  });

  it("a misspelt of is an error, not a silent null; a map's of.<key> columns are read", () => {
    expect(() => aggregate([{ k: "a", y: 1 }], { by: "k", columns: [{ name: "m", of: "yy", fn: "max" }] })).toThrow(/aggregate.columns\[0\].of: no column yy; columns: k, y/);
    expect(aggregate([{ k: "a", "y.u": 1 }], { by: "k", columns: [{ name: "m", of: "y", fn: "max" }] })).toEqual([{ k: "a", m: 1 }]);
  });

  it("last compares numbers written as text as numbers", () => {
    expect(aggregate([{ k: "a", t: "9", y: 1 }, { k: "a", t: "10", y: 2 }], { by: "k", last: "t", columns: [{ name: "m", of: "y", fn: "max" }] })).toEqual([{ k: "a", t: "10", m: 2 }]);
  });

  it("only plain decimal numbers count: Infinity and 0x10 are text", () => {
    const a = { by: "k", columns: [{ name: "n", of: "y", fn: "count" as const }] };
    expect(aggregate([{ k: "a", y: "Infinity" }, { k: "b", y: "0x10" }, { k: "c", y: " 7 " }], a)).toEqual([{ k: "a", n: 0 }, { k: "b", n: 0 }, { k: "c", n: 1 }]);
  });

  it("cleaned json rows (_status / _error null) are grouped; a JSON array cell is read", () => {
    const rows = [{ id: "a", _status: null, _error: null, v: "[1,2,3]" }, { id: "a", _status: null, _error: null, v: "[1,2,3]" }];
    expect(aggregate(rows, { by: "id", columns: [{ name: "med", of: "v", fn: "median" }] })).toEqual([{ id: "a", _status: null, _error: null, med: 2 }]);
  });

  it("a by column no row has is an error naming the columns", () => {
    expect(() => aggregate([{ slug: "a" }], { by: "permaslug", columns: [{ name: "n", of: "y", fn: "count" }] })).toThrow(/aggregate.by: no column permaslug; columns: slug/);
  });

  it("a list over several pages, cleaned: the ok rows' \"\" _status is ok, so they are grouped; the failed page's row passes through", () => {
    const rows = [
      { _source_url: P1, model: "m", score: "1", _status: "", _error: "" },
      { _source_url: P1, model: "m", score: "3", _status: "", _error: "" },
      { _source_url: P2, model: "", score: "", _status: "error", _error: "HTTP 500" },
    ];
    expect(aggregate(rows, { by: "model", columns: [{ name: "best", of: "score", fn: "max" }] })).toEqual([
      { _source_url: P1, model: "m", _status: "", _error: "", best: 3 },
      { _source_url: P2, model: "", _status: "error", _error: "HTTP 500" },
    ]);
  });

  it("a by or last column empty in every row that did not fail is an error, not rows passed through ungrouped or every row counted", () => {
    // the failed row's own cells do not count
    const failedPage = { model: "x", day: "2026-01-01", score: "9", _status: "error", _error: "HTTP 500" };
    const columns = [{ name: "best", of: "score", fn: "max" as const }];
    expect(() => aggregate([{ model: "", day: "", score: "1" }, { model: "", day: "", score: "2" }, failedPage], { by: "model", columns })).toThrow("aggregate.by: column model is empty in every row");
    expect(() => aggregate([{ model: "a", day: "", score: "1" }, { model: "a", day: null, score: "2" }, failedPage], { by: "model", last: "day", columns })).toThrow("aggregate.last: column day is empty in every row");
    expect(() => aggregate([{ model: "a", score: "" }, { model: "a", score: null }, failedPage], { by: "model", columns })).toThrow("aggregate.columns[0].of: column score is empty in every row");
    // only failed rows: nothing to group, they pass through
    expect(aggregate([failedPage], { by: "model", last: "day", columns })).toEqual([{ model: "x", day: "2026-01-01", _status: "error", _error: "HTTP 500" }]);
  });
});

describe("joinRows", () => {
  const models = [{ permaslug: "a", name: "A", price: 1 }, { permaslug: "b", name: "B", price: 2 }, { permaslug: "c", name: "C", price: 3 }];

  it("the columns an error lists are capped at 100", () => {
    const wide = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`c${i + 1}`, i]));
    expect(() => joinRows([{ k: "a" }], [wide], { on: { k: "zz" } })).toThrow(/…\(\+50\)/);
    expect(() => joinRows([{ k: "a" }], [wide], { on: { k: "zz" } })).not.toThrow(/c150/);
  });

  it("a left join: every base row in order with the other run's columns, null where no row matches", () => {
    const intel = [{ slug: "b", intel: 60 }, { slug: "a", intel: 50 }];
    expect(joinRows(models, intel, { on: { permaslug: "slug" } })).toEqual({
      rows: [{ ...models[0], intel: 50 }, { ...models[1], intel: 60 }, { ...models[2], intel: null }],
      stat: { matched: 2, unmatched: 1, duplicate_keys: 0 },
    });
  });

  it("a repeated key takes the first row and is counted; a column the base has is skipped, unless prefix renames it", () => {
    const other = [{ permaslug: "a", name: "first", tps: 10 }, { permaslug: "a", name: "second", tps: 20 }];
    expect(joinRows(models.slice(0, 1), other, { on: { permaslug: "permaslug" } })).toEqual({
      rows: [{ ...models[0], tps: 10 }],
      stat: { matched: 1, unmatched: 0, duplicate_keys: 1, picked: "first", skipped_columns: ["name"] },
    });
    expect(joinRows(models.slice(0, 1), other, { on: { permaslug: "permaslug" }, columns: ["name"], prefix: "t_" }).rows).toEqual([{ ...models[0], t_name: "first" }]);
  });

  it("pick max / min takes the row with the greatest / least number of a repeated key; none → the first", () => {
    const aa = [
      { slug: "a", variant: "High", intel: 53.6 },
      { slug: "a", variant: "Max", intel: 57.6 },
      { slug: "a", variant: "Low", intel: null },
      { slug: "b", variant: "only", intel: "41.5" },
    ];
    const base = [{ permaslug: "a" }, { permaslug: "b" }];
    const on = { permaslug: "slug" };
    expect(joinRows(base, aa, { on, pick: { max: "intel" } })).toEqual({
      rows: [{ permaslug: "a", variant: "Max", intel: 57.6 }, { permaslug: "b", variant: "only", intel: "41.5" }],
      stat: { matched: 2, unmatched: 0, duplicate_keys: 2, picked: "max:intel" },
    });
    expect(joinRows(base, aa, { on, pick: { min: "intel" } }).rows[0]).toMatchObject({ variant: "High", intel: 53.6 });
    expect(joinRows(base, aa, { on }).rows[0]).toMatchObject({ variant: "High" });
    expect(joinRows(base, aa, { on }).stat.picked).toBe("first");
  });

  it("pick: a number written as text compares as a number, a tie keeps the first, a row with no number never wins", () => {
    const other = [
      { k: "a", n: "9", tag: "nine" },
      { k: "a", n: "10", tag: "ten" },
      { k: "a", n: 10, tag: "ten again" },
      { k: "a", n: "n/a", tag: "text" },
    ];
    expect(joinRows([{ k: "a" }], other, { on: { k: "k" }, pick: { max: "n" } }).rows[0]).toMatchObject({ tag: "ten" });
    expect(joinRows([{ k: "a" }], [{ k: "a", n: null, tag: "x" }, { k: "a", n: 1, tag: "y" }], { on: { k: "k" }, pick: { min: "n" } }).rows[0]).toMatchObject({ tag: "y" });
  });

  it("pick names a column the other run must have", () => {
    expect(() => joinRows([{ k: "a" }], [{ k: "a", v: 1 }], { on: { k: "k" }, pick: { max: "intel" } })).toThrow("the other run has no column intel; columns: k, v");
  });

  it("no repeated key → no picked in the counts", () => {
    expect(joinRows([{ k: "a" }], [{ k: "a", v: 1 }], { on: { k: "k" }, pick: { max: "v" } }).stat).toEqual({ matched: 1, unmatched: 0, duplicate_keys: 0 });
  });

  it("skipped_columns names at most the first 20", () => {
    const cols = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`c${i}`, i]));
    const stat = joinRows([{ k: "a", ...cols }], [{ k: "a", ...cols }], { on: { k: "k" } }).stat;
    expect(stat.skipped_columns).toEqual(Array.from({ length: 20 }, (_, i) => `c${i}`));
  });

  it("keys compare as text, an empty key matches nothing, _ columns are not added by default", () => {
    expect(joinRows([{ id: 1 }, { id: null }], [{ id: "1", v: "x", _source_url: "u" }, { id: "", v: "y" }], { on: { id: "id" } })).toEqual({
      rows: [{ id: 1, v: "x" }, { id: null, v: null }],
      stat: { matched: 1, unmatched: 1, duplicate_keys: 0 },
    });
  });

  it("a failed / empty row of the other run is never indexed", () => {
    expect(joinRows([{ id: "a" }], [{ id: "a", v: null, _status: "http_error" }, { id: "a", v: 5 }], { on: { id: "id" } })).toEqual({
      rows: [{ id: "a", v: 5 }],
      stat: { matched: 1, unmatched: 0, duplicate_keys: 0 },
    });
  });

  it("a list over several pages, cleaned: the ok rows' \"\" _status is ok, so they match; the failed page's row does not", () => {
    const list = [
      { _source_url: P1, model: "m", score: "3", _status: "", _error: "" },
      { _source_url: P2, model: "m", score: "", _status: "error", _error: "HTTP 500" },
    ];
    expect(joinRows([{ model: "m" }], list, { on: { model: "model" } })).toEqual({ rows: [{ model: "m", score: "3" }], stat: { matched: 1, unmatched: 0, duplicate_keys: 0 } });
  });

  it("a pick column with no number in any row says first was taken, not max", () => {
    const other: Row[] = [{ k: "a", intel: "", v: "High" }, { k: "a", intel: "", v: "Max" }, { k: "a", intel: "7", v: "Gone", _status: "error" }];
    expect(joinRows([{ k: "a" }], other, { on: { k: "k" }, pick: { max: "intel" } })).toEqual({ rows: [{ k: "a", intel: "", v: "High" }], stat: { matched: 1, unmatched: 0, duplicate_keys: 1, picked: "first" } });
  });

  it("two key columns", () => {
    expect(joinRows([{ m: "a", d: "1" }], [{ m: "a", d: "2", v: 1 }, { m: "a", d: "1", v: 2 }], { on: { m: "m", d: "d" } }).rows).toEqual([{ m: "a", d: "1", v: 2 }]);
  });

  it("a key or column the runs lack is an error naming their columns", () => {
    expect(() => joinRows(models, [{ slug: "a" }], { on: { permaslug: "permaslug" } })).toThrow(/the other run has no column permaslug; columns: slug/);
    expect(() => joinRows(models, [{ slug: "a" }], { on: { id: "slug" } })).toThrow(/this run has no column id/);
    expect(() => joinRows(models, [{ slug: "a", v: 1 }], { on: { permaslug: "slug" }, columns: ["w"] })).toThrow(/the other run has no column w; columns: slug, v/);
  });
});
