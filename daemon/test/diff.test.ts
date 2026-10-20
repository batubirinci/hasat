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

  it("identical runs have no differences; a repeated key keeps its last row", () => {
    expect(diffRows([{ u: "1", p: "a" }, { u: "1", p: "b" }], [{ u: "1", p: "b" }], "u")).toEqual({ added: [], removed: [], changed: [], unkeyed: 0, columns: { added: [], removed: [] } });
  });

  it("a column only one run has is not a change of every row", () => {
    const a: Row[] = [{ u: "1", p: "$10", n: "" }, { u: "2", p: "$20", n: "x" }];
    const b: Row[] = [{ u: "1", p: "$10", p_amount: "10", n: "y" }, { u: "2", p: "$20", p_amount: "20", n: "x" }];
    expect(diffRows(a, b, "u")).toMatchObject({ changed: [{ key: "1", changes: { n: { from: "", to: "y" } } }], columns: { added: ["p_amount"], removed: [] } });
  });
});
