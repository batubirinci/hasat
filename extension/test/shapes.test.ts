import { describe, expect, it } from "vitest";
import { shapeGroups, type Row } from "@hasat/shared";

const llm = (i: number): Row => ({ slug: `m${i}`, model_type: "llm", intel: i, price: i / 10, ...(i % 3 ? { note: "x" } : {}), _source_url: "u" });
const image = (i: number): Row => ({ slug: `i${i}`, model_type: "image", elo: 1000 + i, style: "photo", _source_url: "u" });
const video = (i: number): Row => ({ slug: `v${i}`, model_type: "video", elo_video: 900 + i, max_seconds: 10, _source_url: "u" });
const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

describe("shapeGroups", () => {
  it("rows of several shapes: a group each, named by the column that tells them apart, with its own columns and a filter for the largest", () => {
    const rows = [...range(12).map(llm), ...range(12).map(image), ...range(6).map(video)];
    const g = shapeGroups(rows)!;
    expect(g.groups).toEqual([
      { key: "model_type=llm", count: 12, columns: ["intel", "price", "note"] },
      { key: "model_type=image", count: 12, columns: ["elo", "style"] },
      { key: "model_type=video", count: 6, columns: ["elo_video", "max_seconds"] },
    ]);
    expect(g.filter).toBe("$.model_type == 'llm'");
  });

  it("one shape, a field some items lack, or a sliver of odd rows: no groups", () => {
    expect(shapeGroups(range(20).map(llm))).toBeUndefined(); // note is missing in a third: still one shape
    expect(shapeGroups([...range(40).map(llm), image(1)])).toBeUndefined(); // 1 of 41 is under 5%
    expect(shapeGroups([])).toBeUndefined();
  });

  it("shapes without a telling column are named by their own columns; small shapes add up as other", () => {
    const a = range(10).map((i): Row => ({ a: i, b: i }));
    const b = range(10).map((i): Row => ({ a: i, b: i, c: i, d: i }));
    const odd: Row = { z: 1 };
    expect(shapeGroups([...a, ...b, odd])).toEqual({
      groups: [
        { key: "common columns only", count: 10, columns: [] },
        { key: "with c, d", count: 10, columns: ["c", "d"] },
        { key: "other", count: 1, columns: [] },
      ],
    });
  });
});
