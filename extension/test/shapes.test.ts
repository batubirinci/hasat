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

  it("shapes that share a value of one column are one group by that value: AA's LLM shapes are all model_type=llm", () => {
    // five LLM shapes (each with its own evaluations), then image, video and speech models, and one lone music model
    const llmShape = (s: number) => (i: number): Row => ({ slug: `l${s}-${i}`, model_type: "llm", intel: i, [`e${s}_1`]: 1, [`e${s}_2`]: 2, [`e${s}_3`]: 3, [`e${s}_4`]: 4 });
    // image, video and speech models fill the same columns: one mixed cluster, model_type has no dominant value in it
    const media = (type: string) => (i: number): Row => ({ slug: `${type}${i}`, model_type: type, elo: 1000 + i, style: "photo" });
    const rows = [...[1, 2, 3, 4, 5].flatMap((s) => range(20).map(llmShape(s))), ...range(6).map(media("text-to-image")), ...range(3).map(media("text-to-video")), ...range(2).map(media("text-to-speech")), { slug: "m1", model_type: "music", bpm: 120 }];
    const g = shapeGroups(rows)!;
    expect(g.by).toBe("model_type");
    expect(g.filter).toBe("$.model_type == 'llm'");
    expect(g.groups.map((x) => `${x.key} ${x.count}`)).toEqual([
      "model_type=llm 100",
      "model_type=text-to-image 6",
      "model_type=text-to-video 3",
      "model_type=text-to-speech 2",
      "other 1",
    ]);
    expect(g.groups[0].columns).toEqual(["intel"]); // each evaluation set is under half of the LLMs
    // failed fan-out rows (too few to count as a shape) do not hide the kind
    const failed = range(3).map((): Row => ({ slug: "x", _status: "http_error", _error: "e" }));
    expect(shapeGroups([...rows, ...failed])!.by).toBe("model_type");
  });

  it("a column with more than 10 values is no kind, so there are never more than 10 groups by value", () => {
    const a = range(30).map((i): Row => ({ id: i, kind: "a", x: i }));
    const b = range(30).map((i): Row => ({ id: i, kind: "b", y: i, z: i, w: i }));
    const rare = range(12).flatMap((n) => range(2).map((i): Row => ({ id: i, kind: `r${n}`, x: i })));
    expect(shapeGroups([...a, ...b, ...rare])!.by).toBeUndefined();
  });

  it("a column of many values (an id, a name) is no kind; among kinds, the one with more values wins", () => {
    const a = range(10).map((i): Row => ({ id: `a${i}`, free: true, kind: "chat", x: i, y: i }));
    const b = range(10).map((i): Row => ({ id: `b${i}`, free: false, kind: "image", p: i, q: i, r: i }));
    const c = range(10).map((i): Row => ({ id: `c${i}`, free: true, kind: "audio", s: i, t: i, u: i, v: i }));
    const g = shapeGroups([...a, ...b, ...c])!;
    expect(g.by).toBe("kind"); // free also tells the shapes apart, but with 2 values against 3
    expect(g.groups.map((x) => x.key)).toEqual(["kind=chat", "kind=image", "kind=audio"]);
  });

  it("without a telling column each key names the columns only that group has, so two groups never read alike", () => {
    // catalog-like: both endpoint shapes start with the same three columns
    const base = (i: number) => ({ "endpoint.id": i, "endpoint.name": `e${i}`, "endpoint.context_length": 1000 });
    const a = range(10).map((i): Row => ({ ...base(i), "pricing.prompt": i, "pricing.completion": i, "pricing.image": i }));
    const b = range(10).map((i): Row => ({ ...base(i), "stats.p50": i, "stats.p90": i, "stats.uptime": i }));
    const common = range(10).map((i): Row => ({ "endpoint.id": i, x: i }));
    const g = shapeGroups([...a, ...b, ...common])!;
    expect(g.by).toBeUndefined();
    const keys = g.groups.map((x) => x.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain("with pricing.prompt, pricing.completion, pricing.image");
    expect(keys).toContain("with stats.p50, stats.p90, stats.uptime");
  });
});
