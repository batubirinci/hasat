import { describe, expect, it } from "vitest";
import type { Row } from "@hasat/shared";
import { diffRows } from "../src/diff";

describe("diffRows", () => {
  it("added, removed and field-level changes by key", () => {
    const a: Row[] = [{ u: "1", p: "10" }, { u: "2", p: "20", s: "in" }, { u: "", p: "x" }];
    const b = [{ u: "2", p: "25" }, { u: "3", p: "30" }];
    expect(diffRows(a, b, "u")).toEqual({
      added: [{ u: "3", p: "30" }],
      removed: [{ u: "1", p: "10" }],
      changed: [{ key: "2", changes: { p: { from: "20", to: "25" } } }],
      unkeyed: 1,
      columns: { added: [], removed: ["s"] },
    });
  });

  it("a run from before typed cells and one after: the same number written two ways is no change; a numeric key matches its text", () => {
    const before: Row[] = [{ id: "7", price: "100.00", ok: "true", n: "" }];
    const after: Row[] = [{ id: 7, price: 100, ok: true, n: null }];
    expect(diffRows(before, after, "id")).toMatchObject({ added: [], removed: [], changed: [] });
    expect(diffRows(before, [{ id: 7, price: 101, ok: true, n: null }], "id").changed).toEqual([{ key: "7", changes: { price: { from: "100.00", to: 101 } } }]);
  });

  it("identical runs have no differences; a repeated key keeps its last row", () => {
    expect(diffRows([{ u: "1", p: "a" }, { u: "1", p: "b" }], [{ u: "1", p: "b" }], "u")).toEqual({ added: [], removed: [], changed: [], unkeyed: 0, columns: { added: [], removed: [] } });
  });

  it("a column only one run has is not a change of every row", () => {
    const a: Row[] = [{ u: "1", p: "$10", n: "" }, { u: "2", p: "$20", n: "x" }];
    const b: Row[] = [{ u: "1", p: "$10", p_amount: "10", n: "y" }, { u: "2", p: "$20", p_amount: "20", n: "x" }];
    expect(diffRows(a, b, "u")).toMatchObject({ changed: [{ key: "1", changes: { n: { from: "", to: "y" } } }], columns: { added: ["p_amount"], removed: [] } });
  });

  it("fetch time, warnings and duplicate marks are not changes; _status is", () => {
    const a: Row[] = [{ _url: "1", text: "t", _status: "ok", _fetched_at: "2026-10-20T00:00:00Z" }, { _url: "2", text: "x", _status: "partial", _warning: "27 words" }];
    const b: Row[] = [{ _url: "1", text: "t", _status: "ok", _fetched_at: "2026-10-21T00:00:00Z" }, { _url: "2", text: "", _status: "empty", _warning: "no main text", _duplicate_of: "1" }];
    expect(diffRows(a, b, "_url")).toEqual({
      added: [],
      removed: [],
      changed: [{ key: "2", changes: { text: { from: "x", to: "" }, _status: { from: "partial", to: "empty" } } }],
      unkeyed: 0,
      columns: { added: [], removed: [] },
    });
  });
});
