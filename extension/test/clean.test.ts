import { describe, expect, it } from "vitest";
import { parseAmount, type Row } from "@hasat/shared";
import { clean } from "../src/core/clean";

describe("clean", () => {
  it("drops empty, sparse, repeating and duplicate columns when enabled", () => {
    const rows = Array.from({ length: 6 }, (_, i) => ({ name: `n${i}`, price: `${i}`, empty: "", sparse: i === 0 ? "x" : "", same: "USD", dup: `n${i}`, _url: `u${i}` }));
    rows.push({ name: "", price: "", empty: "", sparse: "", same: "", dup: "", _url: "" });
    const out = clean(rows, { ...clean.defaults, removeSparseColumns: true, removeRepeatingColumns: true });
    expect(out.columns).toEqual(["name", "price", "_url"]);
    expect(out.rows).toHaveLength(6);
    expect(out.rows[0]).toEqual({ name: "n0", price: "0", _url: "u0" });
  });

  it("keeps constant and sparse columns by default", () => {
    const rows = Array.from({ length: 6 }, (_, i) => ({ name: `n${i}`, cur: "USD", opt: i === 0 ? "x" : "" }));
    expect(clean(rows).columns.sort()).toEqual(["cur", "name", "opt"]);
  });

  it("never drops underscore columns and keeps error rows", () => {
    const rows = [{ title: "a", _error: "" }, { title: "b", _error: "" }, { title: "", _error: "timeout" }];
    const out = clean(rows);
    expect(out.columns).toContain("_error");
    expect(out.rows).toHaveLength(3);
  });

  it("does not treat a constant column as noise with fewer than 5 rows", () => {
    expect(clean([{ a: "1", c: "USD" }, { a: "2", c: "USD" }]).columns).toEqual(["a", "c"]);
  });

  it("handles 200k distinct values without overflowing the stack", () => {
    const rows = Array.from({ length: 200000 }, (_, i) => ({ a: String(i), b: String(i % 2) }));
    expect(clean(rows).columns).toEqual(["a", "b"]);
  });

  it("sorts columns by fill density, stable for ties", () => {
    expect(clean([{ a: "", b: "1", c: "2" }, { a: "1", b: "1", c: "2" }], { ...clean.defaults, removeSparseColumns: false }).columns).toEqual(["b", "c", "a"]);
  });

  it("adds a number column next to a price column, once", () => {
    const rows = [{ name: "a", price: "$1,299.99" }, { name: "b", price: "$399" }, { name: "c", price: "" }];
    const out = clean(rows);
    expect(out.columns).toEqual(["name", "price", "price_amount"]);
    expect(out.rows.map((r) => r.price_amount)).toEqual([1299.99, 399, ""]); // number cells: they sum and sort as numbers
    expect(clean(out.rows).columns).toEqual(out.columns);
    expect(clean(rows, { ...clean.defaults, addAmountColumns: false }).columns).toEqual(["name", "price"]);
    expect(clean([{ n: "4 reviews" }, { n: "12" }]).columns).toEqual(["n"]);
  });
});

describe("clean echo columns", () => {
  const rows = (f: (i: number) => Record<string, string>) => Array.from({ length: 5 }, (_, i) => f(i));

  it("drops a number column another column shows with only words around it", () => {
    const out = clean(rows((i) => ({ review_count: `${i + 9} reviews`, review_count_2: `${i + 9}`, rating: `${i % 3}` })));
    expect(out.columns).toEqual(["review_count", "rating"]);
  });

  it("keeps numbers that are only part of another value, and short runs", () => {
    expect(clean(rows((i) => ({ d: `15.6", ${i + 2}GB, 500GB`, ram: `${i + 2}` }))).columns).toEqual(["d", "ram"]);
    expect(clean(rows((i) => ({ r: `${i + 12} reviews`, n: "2" }))).columns).toEqual(["r", "n"]);
    expect(clean(rows((i) => ({ name: `n${i}`, id: `${i}` }))).columns).toEqual(["name", "id"]);
    expect(clean([{ r: "2 reviews", n: "2" }, { r: "3 reviews", n: "3" }]).columns).toEqual(["r", "n"]);
    expect(clean(rows((i) => ({ r: `${i} reviews`, n: `${i}` })), { ...clean.defaults, removeEchoColumns: false }).columns).toEqual(["r", "n"]);
  });

  it("keeps the amount next to its price", () => {
    expect(clean(rows((i) => ({ price: `$${i + 1}` }))).columns).toEqual(["price", "price_amount"]);
    const again = clean(clean(rows((i) => ({ price: `$${i + 1}` }))).rows);
    expect(again.columns).toEqual(["price", "price_amount"]);
  });
});

describe("parseAmount", () => {
  it.each([
    ["$416.99", "416.99"],
    ["$1,299.99", "1299.99"],
    ["1.299,99 TL", "1299.99"],
    ["₺1.299", "1299"],
    ["€ 12,50", "12.50"],
    ["1 299,99 €", "1299.99"],
    ["1.234.567 TL", "1234567"],
    ["USD 12.", "12"],
    ["$.99", "0.99"],
    ["n/a", ""],
  ])("%s → %s", (v, n) => expect(parseAmount(v)).toBe(n));
});

describe("clean: missing cells", () => {
  it("null stays null; a cell a row lacks is null for typed runs (missingAsNull), else empty text", () => {
    const rows: Row[] = [{ a: 1, b: 5 }, { a: 2, b: null }, { a: 3 }];
    expect(clean(rows, { ...clean.defaults, missingAsNull: true }).rows).toEqual([{ a: 1, b: 5 }, { a: 2, b: null }, { a: 3, b: null }]);
    expect(clean([{ a: "x", b: "y" }, { a: "z" }]).rows).toEqual([{ a: "x", b: "y" }, { a: "z", b: "" }]);
  });
});

describe("clean: a column the caller named is never dropped", () => {
  it("keeps an explicitly requested column that duplicates another, and reports the column a rule did drop", () => {
    const rows = Array.from({ length: 6 }, (_, i) => ({ objectID: String(i), id: String(i), noise: "" }));
    const out = clean(rows, { ...clean.defaults, keep: new Set(["id"]) });
    expect(out.columns).toContain("id");
    expect(out.columns).not.toContain("noise");
    expect(out.rows[0].id).toBe("0");
    expect(out.dropped.map((d) => d.column)).not.toContain("id");
    expect(out.dropped).toEqual(expect.arrayContaining([{ column: "noise", rule: "empty" }]));
    const both = clean(rows, { ...clean.defaults, keep: new Set(["id", "objectID"]) });
    expect(both.columns).toEqual(expect.arrayContaining(["id", "objectID"]));
    expect(both.dropped).toEqual([{ column: "noise", rule: "empty" }]);
  });
});

describe("clean: rows", () => {
  it("only an empty row is dropped: items that look alike stay, even when column removal makes them identical", () => {
    const laptop = { title: "MSI GL72M 7RDX", price: "$1099", image: "MSI GL72M 7RDX" };
    const rows = [laptop, { ...laptop }, { title: "", price: "", image: "" }, { title: "Acer", price: "$300", image: "Acer" }];
    const out = clean(rows);
    expect(out.columns).toEqual(["title", "price", "price_amount"]); // image repeats title: the column goes, the rows stay
    expect(out.rows.map((r) => r.title)).toEqual(["MSI GL72M 7RDX", "MSI GL72M 7RDX", "Acer"]);
  });
});
