import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { RemoteJob, Row } from "@hasat/shared";
import { exportRun, getRun, runRecipe, saveRecipe, scrape, type Deps } from "../src/api";
import type { Hub, HubConn, RunEvent } from "../src/hub";
import { openStore } from "../src/store";
import { parseWhere } from "../src/view";

const jobs: RemoteJob[] = [];
function deps(events: RunEvent[] = []): Deps {
  const home = mkdtempSync(join(tmpdir(), "hasat-view-"));
  const store = openStore(join(home, "t.db"));
  const conn = { id: "c1", kind: "headless" } as HubConn;
  const hub = {
    run: (_c: HubConn, _id: string, job: RemoteJob, on: (e: RunEvent) => void) => {
      jobs.push(job);
      setTimeout(() => events.forEach(on), 0);
    },
    pick: () => undefined,
    list: () => [{ id: "c1" }],
  } as unknown as Hub;
  return { cfg: { home, port: 0, token: "t", extensionDir: "" }, store, hub, instance: async () => conn };
}
/** A completed run of these rows, written straight into the store. */
function runOf(d: Deps, rows: Row[], spec: object = { mode: "list", url: "https://a.test/list" }) {
  const id = randomUUID();
  d.store.createRun(id, "headless", JSON.stringify(spec));
  d.store.addRows(id, 0, rows);
  d.store.finishRun(id, "completed", null);
  return id;
}
const films: Row[] = [
  { rank: "1", title: "Alpha", rating: "7.5", year: "1999" },
  { rank: "2", title: "Bravo", rating: "10", year: "2004" },
  { rank: "3", title: "Charlie", rating: "6.5", year: "2010" },
  { rank: "4", title: "Delta", rating: "N/A", year: "2001" },
  { rank: "5", title: "Echo", rating: "", year: "2015" },
  { rank: "6", title: "Foxtrot", rating: null, year: "2020" },
  { rank: "7", title: "Golf", rating: 8, year: "2008" },
];
const titles = (rows: Row[]) => rows.map((r) => r.title);

describe("where: parsing", () => {
  it("column names, quoted names, && between tests (not inside quotes), no spaces needed", () => {
    expect(parseWhere("rating > 6.5 && year >= 2000")).toEqual([
      { column: "rating", op: ">", lit: 6.5 },
      { column: "year", op: ">=", lit: 2000 },
    ]);
    expect(parseWhere("rating>6.5&&year>=2000")).toHaveLength(2);
    expect(parseWhere("['item.name'] == 'a && b'")).toEqual([{ column: "item.name", op: "==", lit: "a && b" }]);
    expect(parseWhere(`["my col"] != "it's" && _status == null && ok == true`)).toEqual([
      { column: "my col", op: "!=", lit: "it's" },
      { column: "_status", op: "==", lit: null },
      { column: "ok", op: "==", lit: true },
    ]);
    expect(parseWhere("price.amount < 10")).toEqual([{ column: "price.amount", op: "<", lit: 10 }]);
  });

  it("a bad where says where it went wrong and how to write one", () => {
    for (const bad of ["rating >", "rating > 6.5 &&", "rating ~ 3", "rating > six", "> 3", "rating > 6.5 || year > 1"]) expect(() => parseWhere(bad), bad).toThrow(/bad where .*column > 6\.5/);
  });

  it("is checked before anything runs: get_run, and scrape before its run starts", async () => {
    const d = deps();
    const id = runOf(d, films);
    await expect(getRun(d, { run_id: id, where: "rating >" })).rejects.toThrow(/bad where/);
    const before = jobs.length;
    await expect(scrape(d, { mode: "list", url: "https://a.test/list", where: "rating = 7" })).rejects.toThrow(/bad where/);
    expect(jobs.length).toBe(before);
  });
});

describe("where: values", () => {
  const d = deps();
  const id = runOf(d, films);
  const rows = async (where: string) => (await getRun(d, { run_id: id, where })).rows;

  it("numbers written as text compare as numbers (10 > 6.5, not as text); text that is no number never passes a number test", async () => {
    expect(titles(await rows("rating > 6.5"))).toEqual(["Alpha", "Bravo", "Golf"]);
    expect(titles(await rows("rating <= 7.5"))).toEqual(["Alpha", "Charlie"]);
    expect(titles(await rows("rating == 10"))).toEqual(["Bravo"]);
    expect(titles(await rows("year >= '2010'"))).toEqual(["Charlie", "Echo", "Foxtrot"]); // a number in quotes is a number too
    expect(titles(await rows("rating > 6.5 && year >= 2000"))).toEqual(["Bravo", "Golf"]);
  });

  it("text compares as text; == null is an empty or missing cell, != null a filled one; an empty cell fails every other test", async () => {
    expect(titles(await rows("title > 'D'"))).toEqual(["Delta", "Echo", "Foxtrot", "Golf"]);
    expect(titles(await rows("rating == 'N/A'"))).toEqual(["Delta"]);
    expect(titles(await rows("rating == null"))).toEqual(["Echo", "Foxtrot"]);
    expect(titles(await rows("rating != null"))).toEqual(["Alpha", "Bravo", "Charlie", "Delta", "Golf"]);
    expect(titles(await rows("rating != 7.5"))).toEqual(["Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf"]);
    expect(titles(await rows("rating < 'z'"))).toEqual(["Alpha", "Bravo", "Charlie", "Delta", "Golf"]);
  });

  it("booleans as they are or as text", async () => {
    const e = deps();
    const r = runOf(e, [{ n: "a", ok: true }, { n: "b", ok: false }, { n: "c", ok: "true" }]);
    expect((await getRun(e, { run_id: r, where: "ok == true" })).rows.map((x) => x.n)).toEqual(["a", "c"]);
    expect((await getRun(e, { run_id: r, where: "ok != true" })).rows.map((x) => x.n)).toEqual(["b"]);
  });
});

describe("unknown columns", () => {
  it("where, columns and sort name the missing column and list the run's columns (the first 30)", async () => {
    const d = deps();
    const id = runOf(d, films);
    await expect(getRun(d, { run_id: id, where: "ratingg > 1" })).rejects.toThrow(/where: no column ratingg — columns: rank, title, rating, year$/);
    await expect(getRun(d, { run_id: id, columns: ["title", "nope"] })).rejects.toThrow(/columns: no column nope — columns: rank, title, rating, year/);
    await expect(getRun(d, { run_id: id, sort: [{ by: "x" }] })).rejects.toThrow(/sort: no column x — columns/);
    await expect(exportRun(d, { run_id: id, where: "x == 1" })).rejects.toThrow(/where: no column x/);
    const wide = runOf(d, [Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`c${i}`, i]))]);
    await expect(getRun(d, { run_id: wide, where: "nope == 1" })).rejects.toThrow(/columns: c0, c1, .*, c29 …\(\+10\)$/);
  });

  it("a run with no rows has nothing to check: none matched", async () => {
    const d = deps();
    const id = runOf(d, []);
    expect(await getRun(d, { run_id: id, where: "rating > 1" })).toMatchObject({ row_count: 0, matched: 0, rows: [], next_offset: null });
  });

  it("scrape: the answer's error names the run, which went on", async () => {
    const d = deps([{ type: "rows", startIdx: 0, rows: films.slice(0, 3) }, { type: "done", status: "completed" }]);
    await expect(scrape(d, { mode: "list", url: "https://a.test/list", item: "li", where: "score > 1" })).rejects.toThrow(/where: no column score .*get_run \{"run_id":"[0-9a-f-]{36}"\}/);
  });
});

describe("sort and columns", () => {
  const d = deps();
  const id = runOf(d, films);

  it("sort: numbers as numbers (numbers written as text too), text after numbers, empty last also when desc, ties keep the run's order", async () => {
    expect(titles((await getRun(d, { run_id: id, sort: [{ by: "rating" }] })).rows)).toEqual(["Charlie", "Alpha", "Golf", "Bravo", "Delta", "Echo", "Foxtrot"]);
    expect(titles((await getRun(d, { run_id: id, sort: [{ by: "rating", desc: true }] })).rows)).toEqual(["Bravo", "Golf", "Alpha", "Charlie", "Delta", "Echo", "Foxtrot"]);
    const e = deps();
    const r = runOf(e, [
      { k: "b", n: "2", i: 1 },
      { k: "a", n: "2", i: 2 },
      { k: "b", n: "1", i: 3 },
      { k: "a", n: "2", i: 4 },
    ]);
    expect((await getRun(e, { run_id: r, sort: [{ by: "n" }] })).rows.map((x) => x.i)).toEqual([3, 1, 2, 4]);
    expect((await getRun(e, { run_id: r, sort: [{ by: "k" }, { by: "n", desc: true }] })).rows.map((x) => x.i)).toEqual([2, 4, 1, 3]);
  });

  it("columns: only these, in this order (_ columns by name too); a missing cell is null", async () => {
    const e = deps();
    const r = runOf(e, [
      { title: "A", rating: "7", _url: "https://a.test/1" },
      { title: "B", _url: "https://a.test/2" },
    ]);
    const v = await getRun(e, { run_id: r, columns: ["_url", "rating", "title"] });
    expect(v.columns).toEqual(["_url", "rating", "title"]);
    expect(v.columns_more).toBeUndefined();
    expect(v.rows).toEqual([
      { _url: "https://a.test/1", rating: "7", title: "A" },
      { _url: "https://a.test/2", rating: null, title: "B" },
    ]);
    expect(Object.keys(v.rows[0])).toEqual(["_url", "rating", "title"]);
  });

  it("where → sort → offset/limit → columns, in one call; no view: no matched, rows as before", async () => {
    const v = await getRun(d, { run_id: id, where: "rating > 6.5", sort: [{ by: "rating", desc: true }], columns: ["title", "rating", "rank"] });
    expect(v).toMatchObject({ row_count: 7, matched: 3, next_offset: null, columns: ["title", "rating", "rank"] });
    expect(v.rows).toEqual([
      { title: "Bravo", rating: "10", rank: "2" },
      { title: "Golf", rating: 8, rank: "7" },
      { title: "Alpha", rating: "7.5", rank: "1" },
    ]);
    const plain = await getRun(d, { run_id: id });
    expect(JSON.parse(JSON.stringify(plain))).not.toHaveProperty("matched");
    expect(plain.rows).toEqual(films);
  });
});

describe("paging and the budget over the matched rows", () => {
  const d = deps();
  const rows: Row[] = Array.from({ length: 100 }, (_, i) => ({ i, keep: i % 2 === 0, text: "x".repeat(150) }));
  const id = runOf(d, rows);

  it("offset / limit / next_offset count matched rows; row_count stays the run's", async () => {
    const a = await getRun(d, { run_id: id, where: "keep == true", limit: 20 });
    expect(a).toMatchObject({ row_count: 100, matched: 50, next_offset: 20 });
    expect(a.rows.map((r) => r.i)).toEqual(Array.from({ length: 20 }, (_, k) => 2 * k));
    const b = await getRun(d, { run_id: id, where: "keep == true", limit: 20, offset: 40 });
    expect(b).toMatchObject({ matched: 50, next_offset: null });
    expect(b.rows.map((r) => r.i)).toEqual(Array.from({ length: 10 }, (_, k) => 80 + 2 * k));
    const s = await getRun(d, { run_id: id, where: "keep == true", sort: [{ by: "i", desc: true }], limit: 5, offset: 5 });
    expect(s.rows.map((r) => r.i)).toEqual([88, 86, 84, 82, 80]);
    expect((await getRun(d, { run_id: id, where: "keep == true", limit: 0 })).matched).toBe(50);
  });

  it("the response budget applies to the view: rows past it move to next_offset among the matched", async () => {
    const v = await getRun(d, { run_id: id, where: "keep == true", columns: ["i", "text"], max_response_chars: 3000 });
    expect(JSON.stringify(v).length).toBeLessThanOrEqual(3000);
    expect(v.truncated).toBe(true);
    expect(v.next_offset).toBe(v.rows.length);
    expect(v.rows.every((r) => (r.i as number) % 2 === 0)).toBe(true);
    const next = await getRun(d, { run_id: id, where: "keep == true", columns: ["i", "text"], max_response_chars: 3000, offset: v.next_offset! });
    expect(next.rows[0].i).toBe(2 * v.rows.length);
  });

  it("the cells-cut hint keeps the view in its next call", async () => {
    const e = deps();
    const r = runOf(e, [{ t: "y".repeat(300), n: 1 }]);
    expect((await getRun(e, { run_id: r, where: "n == 1" })).hint).toContain(`get_run {"run_id":"${r}","where":"n == 1","max_cell_chars":0}`);
  });

  it("a where that keeps nothing says so", async () => {
    expect((await getRun(d, { run_id: id, where: "i > 1000" })).hint).toMatch(/where kept none of the 100 rows/);
  });

  it("a 100k-row run with where and sort answers in a few seconds", async () => {
    const e = deps();
    const many: Row[] = Array.from({ length: 100_000 }, (_, i) => ({ rank: String(i + 1), title: `Film ${i}`, rating: ((i * 7919) % 100) / 10 + "", year: String(1950 + (i % 75)) }));
    const r = runOf(e, many);
    const t = Date.now();
    const v = await getRun(e, { run_id: r, where: "rating > 6.5 && year >= 2000", sort: [{ by: "rating", desc: true }], columns: ["title", "rating"], limit: 50 });
    const ms = Date.now() - t;
    const want = many.filter((x) => Number(x.rating) > 6.5 && Number(x.year) >= 2000).length;
    expect(v).toMatchObject({ row_count: 100_000, matched: want, next_offset: 50 });
    expect(v.rows[0].rating).toBe("9.9");
    expect(ms).toBeLessThan(5000);
    const ex = await exportRun(e, { run_id: r, format: "jsonl", where: "rating > 9.8", columns: ["rank"] });
    expect(ex.rows).toBe(many.filter((x) => Number(x.rating) > 9.8).length);
  }, 60_000);
});

describe("export_run writes the view", () => {
  it("csv and json: the matched rows, sorted, these columns in this order; none of the three: every row as before", async () => {
    const d = deps();
    const id = runOf(d, films);
    const csv = (await exportRun(d, { run_id: id, where: "rating > 6.5", sort: [{ by: "rating", desc: true }], columns: ["title", "rating"], path: "top.csv" })) as { path: string; rows: number };
    expect(csv.rows).toBe(3);
    expect(readFileSync(csv.path, "utf8").replace(/^﻿/, "").trim().split(/\r?\n/)).toEqual(["title,rating", "Bravo,10", "Golf,8", "Alpha,7.5"]);
    const json = (await exportRun(d, { run_id: id, format: "json", sort: [{ by: "year" }], columns: ["year", "title"], path: "all.json" })) as { path: string };
    const out = JSON.parse(readFileSync(json.path, "utf8")) as Row[];
    expect(out.map((r) => r.year)).toEqual(["1999", "2001", "2004", "2008", "2010", "2015", "2020"]);
    expect(Object.keys(out[0])).toEqual(["year", "title"]);
    const plain = (await exportRun(d, { run_id: id, format: "json", path: "plain.json" })) as { path: string; rows: number };
    expect(plain.rows).toBe(7);
    expect(JSON.parse(readFileSync(plain.path, "utf8"))).toEqual(films);
  });

  it("images_dir: where and sort pick the images and their order; columns are ignored", async () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    const server = createServer((_q, s) => s.writeHead(200, { "content-type": "image/png" }).end(png));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const d = deps();
      const id = runOf(
        d,
        ["a", "b", "c"].map((n, i) => ({ url: `${base}/${n}.png`, page: `${base}/`, width: [50, 400, 200][i] })),
        { mode: "images", urls: [`${base}/`] },
      );
      const r = (await exportRun(d, { run_id: id, format: "images_dir", where: "width > 100", sort: [{ by: "width" }], columns: ["page"] })) as { path: string; count: number };
      expect(r.count).toBe(2);
      expect(readdirSync(r.path).sort()).toEqual(["1-c.png", "2-b.png"]);
    } finally {
      server.close();
    }
  });
});

describe("scrape and run_recipe answer with the view", () => {
  const events: RunEvent[] = [{ type: "rows", startIdx: 0, rows: films }, { type: "done", status: "completed" }];

  it("scrape: the preview is the view", async () => {
    const v = await scrape(deps(events), { mode: "list", url: "https://a.test/list", item: "li", where: "rating > 6.5", sort: [{ by: "rating", desc: true }], columns: ["title", "rating"], preview_rows: 2 });
    expect(v).toMatchObject({ row_count: 7, matched: 3, next_offset: 2, columns: ["title", "rating"] });
    expect(v.rows).toEqual([
      { title: "Bravo", rating: "10" },
      { title: "Golf", rating: 8 },
    ]);
  });

  it("run_recipe: the answer is the view; the run keeps every row", async () => {
    const d = deps(events);
    const { recipe } = saveRecipe(d, { name: "Films", mode: "list", start: { urls: ["https://a.test/list"] }, item: "li" });
    const v = await runRecipe(d, { id: recipe.id, where: "year >= 2010", columns: ["rank", "title"], sort: [{ by: "rank", desc: true }] });
    expect(v).toMatchObject({ row_count: 7, matched: 3 });
    expect(v.rows).toEqual([
      { rank: "6", title: "Foxtrot" },
      { rank: "5", title: "Echo" },
      { rank: "3", title: "Charlie" },
    ]);
    expect((await getRun(d, { run_id: v.run_id })).rows).toHaveLength(7);
  });
});
