import { describe, expect, it } from "vitest";
import { getAt, itemRow, parseFilter, parsePath } from "@hasat/shared";

const model = { slug: "lab1/model-1", model_type: "llm", open: true, price: { output: 0.3 }, "a.b": 1, tags: ["x", "y"], benchmark_data: { evaluations: { artificial_analysis_intelligence_index: 21.5 } }, gone: null };

describe("JSONPath subset", () => {
  it("$, .key, ['key'] and [n]; a path without $ is relative to the item", () => {
    expect(parsePath("$")).toEqual([]);
    expect(parsePath("$.benchmark_data.evaluations.artificial_analysis_intelligence_index")).toEqual(["benchmark_data", "evaluations", "artificial_analysis_intelligence_index"]);
    expect(parsePath("$['a.b']")).toEqual(["a.b"]);
    expect(parsePath('$.tags[1]')).toEqual(["tags", 1]);
    expect(parsePath("data.items")).toEqual(["data", "items"]);
    expect(getAt(model, parsePath("$.tags[1]"))).toBe("y");
    expect(getAt(model, parsePath("$['a.b']"))).toBe(1);
    expect(getAt(model, parsePath("$.price.missing.deeper"))).toBeUndefined();
    expect(() => parsePath("$..price")).toThrow(/use \$\.a\.b/);
    expect(() => parsePath("$.tags[*]")).toThrow(/use \$\.a\.b/);
  });

  it("filter: comparisons joined with &&; numbers numerically, text as text, a missing field is null", () => {
    const f = (e: string) => parseFilter(e)(model);
    expect(f("$.model_type == 'llm'")).toBe(true);
    expect(f('$.model_type != "llm"')).toBe(false);
    expect(f("$.price.output < 1 && $.open == true")).toBe(true);
    expect(f("$.benchmark_data.evaluations.artificial_analysis_intelligence_index >= 21.5")).toBe(true);
    expect(f("$.nope == null && $.gone == null")).toBe(true);
    expect(f("$.slug >= 'lab1'")).toBe(true); // text compares as text (ISO dates work)
    expect(f("$.model_type > 3")).toBe(false); // not a number: no order
    expect(() => parseFilter("model_type = llm")).toThrow(/use \$\.path == 'text'/);
    expect(() => parseFilter("$.a == 'x' || $.b == 'y'")).toThrow(/use \$\.path == 'text'/);
  });

  it("itemRow: fields pick typed values by path (objects and arrays as JSON text); without fields the item is flattened", () => {
    expect(itemRow(model, [{ name: "intel", path: "$.benchmark_data.evaluations.artificial_analysis_intelligence_index" }, { name: "tags", path: "$.tags" }, { name: "x", path: "$.nope" }])).toEqual({ intel: 21.5, tags: '["x","y"]', x: null });
    expect(itemRow({ a: { b: 1 } })).toEqual({ "a.b": 1 });
  });
});
