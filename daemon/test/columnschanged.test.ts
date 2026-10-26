import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { RemoteJob, Row } from "@hasat/shared";
import { getRun, listRuns, runRecipe, runScheduled, saveRecipe, scrape, type Deps } from "../src/api";
import type { HubConn, RunEvent } from "../src/hub";
import { openStore } from "../src/store";

/** What the browser answers a run: rows, then completed — or failed with error (rows too: a partial run); after delay ms. */
type Answer = { rows?: Row[]; error?: string; delay?: number; grown?: string[] };
/** A daemon whose browser answers each run with the next of `answers` (a Row[] is { rows }). */
function deps(answers: (Answer | Row[])[]): Deps {
  const home = mkdtempSync(join(tmpdir(), "s61-cols-"));
  const conn = { id: "c1", kind: "headless" } as HubConn;
  const hub = {
    run: (_c: HubConn, _id: string, _job: RemoteJob, on: (e: RunEvent) => void) => {
      const next = answers.shift() ?? [];
      const a: Answer = Array.isArray(next) ? { rows: next } : next;
      setTimeout(() => {
        if (a.rows) on({ type: "rows", startIdx: 0, rows: a.rows });
        const end = a.grown ? { grown: a.grown } : {};
        on(a.error ? { type: "done", status: "failed", error: a.error, ...end } : { type: "done", status: "completed", ...end });
      }, a.delay ?? 0);
    },
    pick: () => conn,
  };
  return { cfg: { home, port: 0, token: "t", extensionDir: "" }, store: openStore(join(home, "t.db")), hub, instance: async () => conn } as unknown as Deps;
}
/** An agent's automatic list recipe: item from detect_lists, no fields. */
const auto = { name: "HN", mode: "list", start: { urls: ["https://a.test/"] }, item: "tr.athing" };
const tick = () => new Promise((r) => setTimeout(r, 5));
/** Runs the recipe once per answer queued and gives each run's columns_changed. */
async function changes(d: Deps, id: string, n: number) {
  const out: unknown[] = [];
  for (let i = 0; i < n; i++) out.push((await runRecipe(d, { id })).columns_changed);
  return out;
}

describe("an automatic recipe's columns that change between runs are said, not silent", () => {
  it("the run says what it lost and gained against the recipe's previous completed run; _ columns do not count; list_runs flags it", async () => {
    const d = deps([[{ title: "a", score: "1", _url: "u" }], [{ title: "b", rank: "2", _page: 1 }]]);
    const { recipe: r } = saveRecipe(d, auto);
    const first = await runRecipe(d, { id: r.id });
    expect(first).toMatchObject({ status: "completed", columns_changed: undefined });
    const second = await runRecipe(d, { id: r.id });
    expect(second.columns_changed).toEqual({ added: ["rank"], removed: ["score"] });
    expect(second.hint).toBe("columns changed since the previous completed run of this recipe: lost score, gained rank — check the page or pin fields");
    await expect(getRun(d, { run_id: second.run_id })).resolves.toMatchObject({ columns_changed: { added: ["rank"], removed: ["score"] } });
    expect(listRuns(d, { recipe_id: r.id }).runs.map((x) => x.columns_changed)).toEqual([true, undefined]);
  });

  it("a list recipe over several pages is compared only with runs over the same pages (urlsFrom changes them)", async () => {
    const [x, y, z] = ["https://a.test/x", "https://a.test/y", "https://a.test/z"];
    const d = deps([[{ link: x }, { link: y }], [{ a: "1", _source_url: x }], [{ b: "1", _source_url: x }], [{ link: z }], [{ c: "1", _source_url: z }]]);
    const { recipe: src } = saveRecipe(d, { name: "S", mode: "list", start: { urls: ["https://a.test/"] }, item: "li", fields: [{ name: "link", css: "a", attr: "href" }] });
    const { recipe: many } = saveRecipe(d, { name: "M", mode: "list", start: {}, urlsFrom: { recipeId: src.id, column: "link" }, item: "li.r" });
    await runRecipe(d, { id: src.id });
    expect(await changes(d, many.id, 2)).toEqual([undefined, { added: ["b"], removed: ["a"] }]);
    await runRecipe(d, { id: src.id });
    expect(await changes(d, many.id, 1)).toEqual([undefined]); // other pages: nothing to compare with
  });

  it("a panel-picked list with fields auto is compared; one with picked fields is not", async () => {
    const container = { candidates: [{ type: "css", value: "ul.items" }] };
    const picked = { name: "t", selector: { candidates: [{ type: "css", value: "h2" }] } };
    for (const [fields, expected] of [["auto", { added: ["b"], removed: ["a"] }], [[picked], undefined]] as const) {
      const d = deps([[{ a: "1" }], [{ b: "1" }]]);
      const { recipe: r } = saveRecipe(d, { name: "P", mode: "list", start: { urls: ["https://a.test/"] }, list: { container, fields } });
      expect(await changes(d, r.id, 2), String(fields)).toEqual([undefined, expected]);
    }
  });

  it("pinned fields are never compared — cleaning drops a pinned field that is empty in every row, and that is no change", async () => {
    const d = deps([[{ title: "a", price: "" }], [{ title: "b", price: "5" }], [{ other: "x" }]]);
    const { recipe: r } = saveRecipe(d, { ...auto, fields: [{ name: "title", css: "a" }, { name: "price", css: ".p" }] });
    expect(await changes(d, r.id, 3)).toEqual([undefined, undefined, undefined]);
  });

  it("columns as extracted, before cleaning: a derived price_amount (cleaning adds it at 80 % prices) or an empty column cleaning drops is no change", async () => {
    const prices = (p: string) => Array.from({ length: 5 }, (_, i) => ({ title: `t${i}`, price: p, note: "" }));
    const d = deps([prices("$5"), prices("call us")]);
    const { recipe: r } = saveRecipe(d, auto);
    const first = await runRecipe(d, { id: r.id });
    expect(first.columns).toContain("price_amount"); // the derived column is there after cleaning
    expect(first.columns).not.toContain("note");
    const second = await runRecipe(d, { id: r.id });
    expect(second.columns).not.toContain("price_amount");
    expect(second.columns_changed).toBeUndefined();
  });

  it("api and json recipes are not compared: their keys are what the items have", async () => {
    const d = deps([[{ id: 1, a: 1 }], [{ id: 2, b: 2 }]]);
    const { recipe: r } = saveRecipe(d, { name: "J", mode: "json", start: { urls: ["https://a.test/api"] } });
    expect(await changes(d, r.id, 2)).toEqual([undefined, undefined]);
  });

  it("a completed run without data columns (no rows, only _ columns) is no previous run: it never poisons the next comparison", async () => {
    const d = deps([[{ title: "a" }], [], [{ title: "b" }], [{ _url: "u", _page: 1 }], [{ title: "c" }]]);
    const { recipe: r } = saveRecipe(d, auto);
    expect(await changes(d, r.id, 5)).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it("an edit of the list (url, item, fields, pagination, mode) is no page change: only runs started after it are compared", async () => {
    const d = deps([[{ a: "1" }], [{ b: "1" }], [{ c: "1" }]]);
    const { recipe: r } = saveRecipe(d, auto);
    await runRecipe(d, { id: r.id });
    await tick();
    saveRecipe(d, { ...auto, id: r.id, item: "tr.other" });
    await tick();
    expect(await changes(d, r.id, 2)).toEqual([undefined, { added: ["c"], removed: ["b"] }]);
  });

  it("a save that leaves the list as it was (the same recipe again, a new name, a schedule turned on, sinks) keeps the comparison point", async () => {
    const d = deps([[{ a: "1" }], [{ b: "1" }]]);
    const { recipe: r } = saveRecipe(d, auto);
    await runRecipe(d, { id: r.id });
    await tick();
    saveRecipe(d, r); // get_recipe → save_recipe as it is
    saveRecipe(d, { ...auto, id: r.id, name: "HN renamed", schedule: { cron: "0 8 * * *", enabled: true }, sinks: [{ type: "csv" }] });
    await tick();
    expect((await runRecipe(d, { id: r.id })).columns_changed).toEqual({ added: ["b"], removed: ["a"] });
  });

  it("a run on other urls (run_recipe urls) is not compared and is no previous run: only runs of the recipe's own start url count", async () => {
    const d = deps([[{ a: "1" }], [{ b: "1" }], [{ a: "2" }]]);
    const { recipe: r } = saveRecipe(d, auto);
    await runRecipe(d, { id: r.id });
    expect(await runRecipe(d, { id: r.id, urls: ["https://other.test/"] })).toMatchObject({ columns_changed: undefined });
    expect(await runRecipe(d, { id: r.id })).toMatchObject({ columns_changed: undefined }); // against the first run, not the other url's
  });

  it("a leaf that is a first-page column in one run and grown in another is no change either way", async () => {
    const d = deps([[{ title: "a", badge: "new" }], { rows: [{ title: "b" }, { title: "c", badge: "sale" }], grown: ["badge"] }, { rows: [{ title: "d", badge: "x" }], grown: [] }]);
    const { recipe: r } = saveRecipe(d, auto);
    expect(await changes(d, r.id, 3)).toEqual([undefined, undefined, undefined]);
  });

  it("overlapping runs: the previous run is one that FINISHED before this one started, not one that ended meanwhile", async () => {
    const d = deps([[{ x: "1" }], { rows: [{ x: "2" }], delay: 60 }, [{ y: "1" }]]);
    const { recipe: r } = saveRecipe(d, auto);
    await runRecipe(d, { id: r.id }); // the history: x
    await tick();
    const slow = await runRecipe(d, { id: r.id, wait_seconds: 0 }); // x again, ends last
    const fast = await runRecipe(d, { id: r.id }); // y, starts after slow and ends before it
    expect(fast.columns_changed).toEqual({ added: ["y"], removed: ["x"] });
    const end = await getRun(d, { run_id: slow.run_id, wait_seconds: 5 });
    expect(end).toMatchObject({ status: "completed", columns_changed: undefined }); // against the first run (x), not against fast (y)
  });

  it("columns the list grew on later pages (by design: a later page's new leaf, a series going on) are not compared, only the ones the run started with", async () => {
    const d = deps([[{ title: "a" }], { rows: [{ title: "b" }, { title: "c", sale: "30%" }], grown: ["sale"] }, { rows: [{ title: "d", tag_6: "x" }], grown: ["tag_6"] }, [{ rank: "1" }]]);
    const { recipe: r } = saveRecipe(d, auto);
    expect(await changes(d, r.id, 4)).toEqual([undefined, undefined, undefined, { added: ["rank"], removed: ["title"] }]);
  });

  it("a partial run whose grown columns came with its failed end leaves them out; one whose grown columns are unknown is not compared", async () => {
    const d = deps([[{ title: "a" }], { rows: [{ title: "b" }, { title: "c", badge: "sale" }], error: "page 3: page load timeout", grown: ["badge"] }, { rows: [{ title: "d", badge: "x" }], error: "page 2: page load timeout" }]);
    const { recipe: r } = saveRecipe(d, auto);
    expect(await changes(d, r.id, 3)).toEqual([undefined, undefined, undefined]);
  });

  it("a partial run is compared and says so", async () => {
    const d = deps([[{ title: "a", score: "1" }], { rows: [{ title: "b" }], error: "page 2: page load timeout", grown: [] }]);
    const { recipe: r } = saveRecipe(d, auto);
    await runRecipe(d, { id: r.id });
    const v = await runRecipe(d, { id: r.id });
    expect(v).toMatchObject({ status: "partial", columns_changed: { added: [], removed: ["score"] } });
    expect(v.hint).toMatch(/^columns changed since the previous completed run of this recipe: lost score \(this run was partial\) — check the page or pin fields/);
  });

  it("names ten of each at most, then how many more", async () => {
    const wide = (p: string, n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${p}${i}`, "x"]));
    const d = deps([[wide("old", 13)], [wide("new", 11)]]);
    const { recipe: r } = saveRecipe(d, { ...auto, cleaning: false });
    await runRecipe(d, { id: r.id });
    const v = await runRecipe(d, { id: r.id });
    expect(v.columns_changed).toEqual({ added: Array.from({ length: 10 }, (_, i) => `new${i}`), removed: Array.from({ length: 10 }, (_, i) => `old${i}`), added_more: 1, removed_more: 3 });
    expect(v.hint).toMatch(/^columns changed since the previous completed run of this recipe: lost old0, .*old9 and 3 more, gained new0, .*new9 and 1 more — check the page or pin fields$/);
  });

  it("a scheduled run is compared too; its sinks' delivery logs one line, and a Sheets sink's hint says gained columns grow its header and lost ones stay empty, whatever changed", async () => {
    const d = deps([[{ title: "a" }], [{ title: "b", rank: "2" }]]);
    d.cfg.sinks = { sheet: { type: "sheets", serviceAccountFile: "/nonexistent/sa.json", spreadsheetId: "s", sheet: "Data" } };
    const { recipe: r } = saveRecipe(d, { ...auto, sinks: [{ type: "jsonl" }, "sheet"] });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await runScheduled(d, r.id);
      await runScheduled(d, r.id);
      const [last] = listRuns(d, { recipe_id: r.id }).runs;
      expect(last).toMatchObject({ source: "schedule", columns_changed: true });
      const v = await getRun(d, { run_id: last.run_id });
      expect(v.hint).toBe(
        "columns changed since the previous completed run of this recipe: gained rank — check the page or pin fields; a Sheets sink adds the gained columns to its header, the lost ones stay empty there",
      );
      const lines = log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("columns changed"));
      expect(lines).toEqual([`hasat: recipe "HN" run ${last.run_id}: columns changed since its previous completed run (gained rank) — delivered to its sinks as they are`]);
    } finally {
      log.mockRestore();
    }
  });

  it("a scrape outside a recipe is never compared", async () => {
    const d = deps([[{ a: "1" }], [{ b: "1" }]]);
    await scrape(d, { url: "https://a.test/" });
    expect(await scrape(d, { url: "https://a.test/" })).toMatchObject({ columns_changed: undefined });
  });
});
