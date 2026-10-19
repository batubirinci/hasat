import { describe, expect, it } from "vitest";
import type { Row } from "@scraper61/shared";
import { diffRows } from "../src/diff";

describe("diffRows", () => {
  it("added, removed and field-level changes by key", () => {
    const a: Row[] = [{ u: "1", p: "10" }, { u: "2", p: "20", s: "in" }, { u: "", p: "x" }];
    const b = [{ u: "2", p: "25" }, { u: "3", p: "30" }];
    expect(diffRows(a, b, "u")).toEqual({
      added: [{ u: "3", p: "30" }],
      removed: [{ u: "1", p: "10" }],
      changed: [{ key: "2", changes: { p: { from: "20", to: "25" }, s: { from: "in", to: "" } } }],
      unkeyed: 1,
    });
  });

  it("identical runs have no differences; a repeated key keeps its last row", () => {
    expect(diffRows([{ u: "1", p: "a" }, { u: "1", p: "b" }], [{ u: "1", p: "b" }], "u")).toEqual({ added: [], removed: [], changed: [], unkeyed: 0 });
  });
});
