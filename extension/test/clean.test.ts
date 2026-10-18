import { describe, expect, it } from "vitest";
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
});
