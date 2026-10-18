import type { Row } from "@scraper61/shared";
import { describe, expect, it } from "vitest";
import { insertAt, moveItem, reshapeRows } from "../src/core/arrange";

describe("moveItem", () => {
  it("moves forward and backward without mutating", () => {
    const a = ["a", "b", "c", "d"];
    expect(moveItem(a, 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveItem(a, 3, 1)).toEqual(["a", "d", "b", "c"]);
    expect(a).toEqual(["a", "b", "c", "d"]);
  });
  it("clamps the target and ignores bad or no-op moves", () => {
    expect(moveItem(["a", "b", "c"], 0, 99)).toEqual(["b", "c", "a"]);
    expect(moveItem(["a", "b", "c"], 2, -5)).toEqual(["c", "a", "b"]);
    expect(moveItem(["a", "b"], 1, 1)).toEqual(["a", "b"]);
    expect(moveItem(["a", "b"], 5, 0)).toEqual(["a", "b"]);
    expect(moveItem([], 0, 0)).toEqual([]);
  });
  it("returns a new array even for a no-op", () => {
    const a = ["a"];
    expect(moveItem(a, 0, 0)).not.toBe(a);
  });
});

describe("insertAt", () => {
  it("inserts at the index and clamps", () => {
    expect(insertAt(["a", "c"], 1, "b")).toEqual(["a", "b", "c"]);
    expect(insertAt(["a"], 9, "b")).toEqual(["a", "b"]);
    expect(insertAt(["a"], -3, "b")).toEqual(["b", "a"]);
  });
});

describe("reshapeRows", () => {
  const rows: Row[] = [{ a: "1", b: "2", c: "3" }, { a: "4", c: "6" }];
  it("renames, reorders and drops columns by [from, to] pairs", () => {
    const out = reshapeRows(rows, [["c", "gamma"], ["a", "a"]]);
    expect(out).toEqual([{ gamma: "3", a: "1" }, { gamma: "6", a: "4" }]);
    expect(Object.keys(out[0])).toEqual(["gamma", "a"]);
  });
  it("fills missing source values with an empty string", () => {
    expect(reshapeRows(rows, [["b", "b"]])[1]).toEqual({ b: "" });
  });
});
