import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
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
    expect(parseWhere("x < .5 && id == 12345678901234567890")).toEqual([
      { column: "x", op: "<", lit: 0.5 },
      { column: "id", op: "==", lit: 12345678901234567890n },
    ]);
  });

  it("null, true and false take == and != only", () => {
    for (const bad of ["rating > null", "ok < true", "ok >= false"]) expect(() => parseWhere(bad), bad).toThrow(/bad where .*null, true and false take == and != only/);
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
    expect(titles(await rows("year >= '2010'"))).toEqual(["Charlie", "Echo", "Foxtrot"]); // quoted: text, in natural order
    expect(titles(await rows("rating > 6.5 && year >= 2000"))).toEqual(["Bravo", "Golf"]);
  });

  it("text compares as text; == null is an empty or missing cell, != null a filled one; an empty cell fails every other test", async () => {
    expect(titles(await rows("title > 'D'"))).toEqual(["Delta", "Echo", "Foxtrot", "Golf"]);
    expect(titles(await rows("rating == 'N/A'"))).toEqual(["Delta"]);
    expect(titles(await rows("rating == null"))).toEqual(["Echo", "Foxtrot"]);
    expect(titles(await rows("rating != null"))).toEqual(["Alpha", "Bravo", "Charlie", "Delta", "Golf"]);
    expect(titles(await rows("rating != ''"))).toEqual(["Alpha", "Bravo", "Charlie", "Delta", "Golf"]);
    expect(titles(await rows("rating == ''"))).toEqual(["Echo", "Foxtrot"]);
    expect(titles(await rows("rating != 7.5"))).toEqual(["Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf"]);
    expect(titles(await rows("rating < 'z'"))).toEqual(["Alpha", "Bravo", "Charlie", "Delta", "Golf"]);
  });

  it("a quoted value is text, compared exactly; an unquoted number is a number, exactly also past 2^53", async () => {
    const e = deps();
    const r = runOf(e, [
      { n: "a", v: "123", id: "12345678901234567890" },
      { n: "b", v: "00123", id: "12345678901234567891" },
      { n: "c", v: 123, id: 12345678901234567 },
    ]);
    const where = async (w: string) => (await getRun(e, { run_id: r, where: w })).rows.map((x) => x.n);
    expect(await where("v == '00123'")).toEqual(["b"]);
    expect(await where("v == '123'")).toEqual(["a", "c"]);
    expect(await where("v == 123")).toEqual(["a", "b", "c"]);
    expect(await where("id == 12345678901234567890")).toEqual(["a"]);
    expect(await where("id > 12345678901234567890")).toEqual(["b"]);
    expect(await where("id < 12345678901234567890")).toEqual(["c"]);
  });

  it("numbers are plain numerals only (also .5): $6.50, 1,234, 6,5, 12% fail every number test but !=, and the answer says so, naming <column>_amount when the run has it", async () => {
    const e = deps();
    const r = runOf(e, [
      { n: "a", price: "£51.77", price_amount: 51.77, x: "6,5" },
      { n: "b", price: "12", price_amount: 12, x: ".5" },
      { n: "c", price: "$6.50", price_amount: 6.5, x: "12%" },
      { n: "d", price: "", price_amount: null, x: " 7 " },
    ]);
    const v = await getRun(e, { run_id: r, where: "price < 20" });
    expect(v.rows.map((x) => x.n)).toEqual(["b"]);
    expect(v.hint).toContain('price: 2 cells are not numbers ("£51.77") — compare price_amount, which holds the number');
    expect((await getRun(e, { run_id: r, where: "price != 12" })).rows.map((x) => x.n)).toEqual(["a", "c", "d"]);
    const x = await getRun(e, { run_id: r, where: "x < 10" });
    expect(x.rows.map((y) => y.n)).toEqual(["b", "d"]);
    expect(x.hint).toContain('x: 2 cells are not numbers ("6,5")');
    expect(x.hint).not.toContain("x_amount");
    expect((await getRun(e, { run_id: r, where: "price_amount < 20" })).hint).toBeUndefined();
    expect((await exportRun(e, { run_id: r, format: "json", where: "price < 20" })).hint).toContain("price: 2 cells are not numbers");
  });

  it("text order is natural and ignores case (== and != stay exact)", async () => {
    const e = deps();
    const r = runOf(e, [{ t: "b10" }, { t: "B2" }, { t: "a" }, { t: "b2" }]);
    expect((await getRun(e, { run_id: r, sort: [{ by: "t" }] })).rows.map((x) => x.t)).toEqual(["a", "B2", "b2", "b10"]);
    expect((await getRun(e, { run_id: r, where: "t > 'B3'" })).rows.map((x) => x.t)).toEqual(["b10"]);
    expect((await getRun(e, { run_id: r, where: "t == 'b2'" })).rows.map((x) => x.t)).toEqual(["b2"]);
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

  it("== null and != null take a column the run does not have: every row is empty there", async () => {
    const d = deps();
    const id = runOf(d, films);
    expect(await getRun(d, { run_id: id, where: "nope == null" })).toMatchObject({ row_count: 7, matched: 7 });
    expect(await getRun(d, { run_id: id, where: "nope != null && rating > 1" })).toMatchObject({ matched: 0 });
  });

  it("== '' and != '' take one too, like null, and the hint names it: cleaning drops a column empty in every row; a test of another value still needs a column the run has", async () => {
    // rating is empty in every row and name repeats title: cleaning drops both, so the run has neither column
    const d = deps([{ type: "rows", startIdx: 0, rows: films.map((f) => ({ ...f, name: f.title, rating: "" })) }, { type: "done", status: "completed" }]);
    const v = await scrape(d, { mode: "list", url: "https://a.test/list", item: "li" });
    expect(v.cleaning_dropped).toEqual([
      { column: "rating", rule: "empty" },
      { column: "name", rule: "duplicate" },
    ]);
    const said = (c: string) => `where: no column ${c} — read as empty in every row; get_run's cleaning_dropped says whether cleaning dropped it and why (a duplicate or echo column had data) (columns: rank, title, year)`;
    await expect(getRun(d, { run_id: v.run_id, where: "rating == ''" })).resolves.toMatchObject({ row_count: 7, matched: 7, hint: said("rating") });
    await expect(getRun(d, { run_id: v.run_id, where: `rating != ""` })).resolves.toMatchObject({ matched: 0, hint: `${said("rating")}; where kept none of the 7 rows` });
    await expect(exportRun(d, { run_id: v.run_id, format: "json", where: "rating == ''" })).resolves.toMatchObject({ rows: 7, hint: said("rating") });
    // name had a value in every row: the file holds every row, and the answer says the run has no column name
    await expect(exportRun(d, { run_id: v.run_id, format: "json", path: "name.json", where: "name == ''" })).resolves.toMatchObject({ rows: 7, hint: said("name") });
    for (const where of ["rating > ''", "rating == 'x'", "rating != 'x'", "rating == 0", "rating != false"])
      await expect(getRun(d, { run_id: v.run_id, where }), where).rejects.toThrow(/^where: no column rating — columns: rank, title, year$/);
  });

  it("a wrong name in == / != of '' or null is read as empty in every row, never silently: the hint names it, also while the run runs or when it has no rows", async () => {
    const d = deps();
    const id = runOf(d, films);
    for (const where of ["titel == ''", "titel == null"])
      await expect(getRun(d, { run_id: id, where }), where).resolves.toMatchObject({ matched: 7, hint: "where: no column titel — read as empty in every row; get_run's cleaning_dropped says whether cleaning dropped it and why (a duplicate or echo column had data) (columns: rank, title, rating, year)" });
    await expect(exportRun(d, { run_id: id, format: "json", where: "titel != '' && year > 2003" })).resolves.toMatchObject({
      rows: 0,
      hint: "where: no column titel — read as empty in every row; get_run's cleaning_dropped says whether cleaning dropped it and why (a duplicate or echo column had data) (columns: rank, title, rating, year); where kept none of the 7 rows",
    });
    const running = randomUUID();
    d.store.createRun(running, "headless", JSON.stringify({ mode: "list", url: "https://a.test/list" }));
    d.store.addRows(running, 0, films.slice(0, 2));
    for (const where of ["score == ''", "score != null"])
      await expect(getRun(d, { run_id: running, where }), where).resolves.toMatchObject({ hint: expect.stringMatching(/^where: no column score — not yet: the run is still running/) });
    await expect(getRun(d, { run_id: runOf(d, []), where: "score == null" })).resolves.toMatchObject({ hint: expect.stringMatching(/^where: no column score — the run has no rows/) });
  });

  it("a run still running, or one with no rows: an unknown column is a hint, not an error (it may come on later pages)", async () => {
    const d = deps();
    const id = randomUUID();
    d.store.createRun(id, "headless", JSON.stringify({ mode: "list", url: "https://a.test/list" }));
    d.store.addRows(id, 0, films.slice(0, 2));
    const v = await getRun(d, { run_id: id, where: "score > 1", columns: ["title", "score"], sort: [{ by: "score" }] });
    expect(v).toMatchObject({ status: "running", matched: 0, columns: ["title", "score"] });
    expect(v.hint).toMatch(/^where: no column score; columns: no column score; sort: no column score — not yet: the run is still running and they may come on later pages \(columns so far: rank, title, rating, year\)/);
    const empty = runOf(d, []);
    const e = await getRun(d, { run_id: empty, where: "rating > 1" });
    expect(e).toMatchObject({ row_count: 0, matched: 0, rows: [], next_offset: null });
    expect(e.hint).toMatch(/^where: no column rating — the run has no rows/);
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

  it("columns: a name given twice is shown once", async () => {
    expect((await getRun(d, { run_id: id, columns: ["title", "title", "rank"] })).columns).toEqual(["title", "rank"]);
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
    expect(await getRun(d, { run_id: id, where: "keep == true", sort: [{ by: "i", desc: true }], limit: 0 })).toMatchObject({ matched: 50, rows: [], next_offset: 0 });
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

  it("a where that keeps nothing: csv still has its header (columns, else the run's), json is []", async () => {
    const d = deps();
    const id = runOf(d, films);
    const a = (await exportRun(d, { run_id: id, where: "rating > 100", columns: ["title", "rating"], path: "none.csv" })) as { path: string; rows: number };
    expect(a.rows).toBe(0);
    expect(readFileSync(a.path, "utf8").replace(/^\uFEFF/, "").trim()).toBe("title,rating");
    const b = (await exportRun(d, { run_id: id, where: "rating > 100", path: "none2.csv" })) as { path: string };
    expect(readFileSync(b.path, "utf8").replace(/^\uFEFF/, "").trim()).toBe("rank,title,rating,year");
    const c = (await exportRun(d, { run_id: id, format: "json", where: "rating > 100", path: "none.json" })) as { path: string };
    expect(JSON.parse(readFileSync(c.path, "utf8"))).toEqual([]);
  });

  it("a sink gets every row of the run: a view with sink is refused, and the run is delivered whole afterwards (sqlite keys rows by their place)", async () => {
    const d = deps();
    d.cfg.sinks = { db: { type: "sqlite" } };
    const rows: Row[] = Array.from({ length: 6 }, (_, i) => ({ title: `t${i}`, keep: i >= 3 }));
    const id = runOf(d, rows);
    for (const view of [{ where: "keep == true" }, { columns: ["title"] }, { sort: [{ by: "title", desc: true }] }])
      await expect(exportRun(d, { run_id: id, sink: "db", ...view })).rejects.toThrow(/a sink gets every row of the run: write the view to a file instead/);
    const r = (await exportRun(d, { run_id: id, sink: "db" })) as { result: string; rows: number };
    expect(r.rows).toBe(6);
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
    const db = new DatabaseSync(r.result);
    const got = db.prepare("SELECT idx, data FROM rows WHERE run_id = ? ORDER BY idx").all(id) as { idx: number; data: string }[];
    db.close();
    expect(got.map((g) => [Number(g.idx), JSON.parse(g.data)])).toEqual(rows.map((x, i) => [i, x]));
  });

  describe("images_dir", () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    const withServer = async (f: (base: string) => Promise<void>) => {
      const server = createServer((_q, s) => s.writeHead(200, { "content-type": "image/png" }).end(png));
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      try {
        await f(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      } finally {
        server.close();
      }
    };
    /** [a failed page (no url), a 50 px, b 400 px, c 200 px] */
    const imagesRun = (d: Deps, base: string) =>
      runOf(d, [{ page: `${base}/`, _status: "error", _error: "HTTP 500" }, ...["a", "b", "c"].map((n, i) => ({ url: `${base}/${n}.png`, page: `${base}/`, width: [50, 400, 200][i] }))], { mode: "images", urls: [`${base}/`] });

    it("{index} is the row's place in the run (a failed page's row keeps its number), or in the view: where and sort pick the images and their order; columns are ignored", async () => {
      await withServer(async (base) => {
        const d = deps();
        const id = imagesRun(d, base);
        const all = (await exportRun(d, { run_id: id, format: "images_dir" })) as { path: string; count: number };
        expect(readdirSync(all.path).sort()).toEqual(["2-a.png", "3-b.png", "4-c.png"]);
        const r = (await exportRun(d, { run_id: id, format: "images_dir", where: "width > 100", sort: [{ by: "width" }], columns: ["page"] })) as { path: string; count: number };
        expect(r.count).toBe(2);
        expect(readdirSync(r.path).sort()).toEqual(["1-c.png", "2-b.png"]);
        const s = (await exportRun(d, { run_id: id, format: "images_dir", sort: [{ by: "width", desc: true }] })) as { path: string };
        expect(readdirSync(s.path).sort()).toEqual(["1-b.png", "2-c.png", "3-a.png"]); // the failed page sorts last (no width) and has no image
        const json = (await exportRun(d, { run_id: id, format: "json", sort: [{ by: "width", desc: true }], path: "view.json" })) as { path: string };
        expect((JSON.parse(readFileSync(json.path, "utf8")) as Row[]).map((x) => String(x.url ?? "").slice(-5))).toEqual(["b.png", "c.png", "a.png", ""]); // place k in the file = image k
      });
    });

    it("an images_dir sink takes where and sort (it keys nothing by place)", async () => {
      await withServer(async (base) => {
        const d = deps();
        d.cfg.sinks = { pics: { type: "images_dir" } };
        const id = imagesRun(d, base);
        const r = (await exportRun(d, { run_id: id, sink: "pics", where: "width >= 200" })) as { result: string };
        expect(r.result).toMatch(/^2 images → /);
      });
    });
  });
});

describe("scrape and run_recipe answer with the view", () => {
  const events: RunEvent[] = [{ type: "rows", startIdx: 0, rows: films }, { type: "done", status: "completed" }];

  it("scrape: the preview is the view; the run's spec keeps how it was made, not the view", async () => {
    const d = deps(events);
    const v = await scrape(d, { mode: "list", url: "https://a.test/list", item: "li", where: "rating > 6.5", sort: [{ by: "rating", desc: true }], columns: ["title", "rating"], preview_rows: 2 });
    expect(v).toMatchObject({ row_count: 7, matched: 3, next_offset: 2, columns: ["title", "rating"] });
    expect(v.rows).toEqual([
      { title: "Bravo", rating: "10" },
      { title: "Golf", rating: 8 },
    ]);
    const spec = JSON.parse(d.store.getRun(v.run_id)!.spec) as Record<string, unknown>;
    expect(spec).toMatchObject({ mode: "list", url: "https://a.test/list", item: "li" });
    expect(spec).not.toHaveProperty("columns");
    expect(spec).not.toHaveProperty("sort");
    expect(spec).not.toHaveProperty("where");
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
