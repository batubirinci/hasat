import { describe, expect, it } from "vitest";
import { getAt, getPath, itemRow, parseFilter, parsePath } from "@hasat/shared";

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

  it("a filter segment [?(@.k == 'v')] picks the first item of an array whose k equals the text or number; the old forms are unchanged", () => {
    const ld = { "@graph": [{ "@type": "CollectionPage", name: "p" }, { "@type": "WebSite" }, { "@type": "Organization" }, { "@type": "ItemList", itemListElement: [{ position: 1 }, { position: 2 }] }] };
    expect(getPath(ld, "$.@graph[?(@['@type']=='ItemList')].itemListElement")).toEqual([{ position: 1 }, { position: 2 }]);
    expect(getPath(ld, "$.@graph[3].itemListElement")).toEqual([{ position: 1 }, { position: 2 }]);
    expect(getPath(ld, `$['@graph'][?( @["@type"] == "WebSite" )]`)).toEqual({ "@type": "WebSite" });
    expect(getPath({ items: [{ type: "a", n: 1 }, { type: "x", n: 2 }, { type: "x", n: 3 }] }, "$.items[?(@.type=='x')].n")).toBe(2);
    expect(getPath({ items: [{ n: 1 }, { n: "3" }] }, "$.items[?(@.n==3)]")).toEqual({ n: "3" }); // numbers compare as numbers, as in filter
    expect(getPath({ items: [{ a: { b: -1.5 } }] }, "$.items[?(@.a.b==-1.5)].a")).toEqual({ b: -1.5 });
    expect(getPath(ld, "$.@graph[?(@['@type']=='Missing')].x")).toBeUndefined();
    expect(getPath({ a: { b: 1 } }, "$.a[?(@.b==1)]")).toBeUndefined(); // not an array
    expect(itemRow({ offers: [{ cur: "EUR", p: 1 }, { cur: "USD", p: 2 }] }, [{ name: "usd", path: "$.offers[?(@.cur=='USD')].p" }])).toEqual({ usd: 2 });
    expect(parseFilter("$.offers[?(@.cur=='USD')].p >= 2")({ offers: [{ cur: "USD", p: 2 }] })).toBe(true);
    expect(parsePath("$.@graph[3].itemListElement")).toEqual(["@graph", 3, "itemListElement"]);
    expect(parsePath("$['@type']")).toEqual(["@type"]);
    for (const bad of ["$.a[?(@.n > 3)]", "$.a[?(@.n == x)]", "$.a[?(@.n == true)]", "$.a[?(@.n=='x' && @.m==1)]", "$.a[?(@.n=='x')"]) expect(() => parsePath(bad), bad).toThrow(/use \$\.a\.b/);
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
