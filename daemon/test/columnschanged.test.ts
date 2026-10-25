import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { RemoteJob, Row } from "@hasat/shared";
import { getRun, listRuns, runRecipe, runScheduled, saveRecipe, scrape, type Deps } from "../src/api";
import type { HubConn, RunEvent } from "../src/hub";
import { openStore } from "../src/store";

/** A daemon whose browser answers each run with the next of `answers`: rows (completed) or an error (failed). */
function deps(answers: (Row[] | { error: string })[]): Deps {
  const home = mkdtempSync(join(tmpdir(), "s61-cols-"));
  const conn = { id: "c1", kind: "headless" } as HubConn;
  const hub = {
    run: (_c: HubConn, _id: string, _job: RemoteJob, on: (e: RunEvent) => void) => {
      const a = answers.shift() ?? [];
      setTimeout(() => {
        if (Array.isArray(a)) on({ type: "rows", startIdx: 0, rows: a });
        on(Array.isArray(a) ? { type: "done", status: "completed" } : { type: "done", status: "failed", error: a.error });
      }, 0);
    },
    pick: () => conn,
  };
  return { cfg: { home, port: 0, token: "t", extensionDir: "" }, store: openStore(join(home, "t.db")), hub, instance: async () => conn } as unknown as Deps;
}
const recipe = { name: "HN", mode: "list", start: { urls: ["https://a.test/"] }, item: "tr.athing", cleaning: false };

describe("an automatic recipe's columns that change between runs are said, not silent", () => {
  it("the run says what it lost and gained against the recipe's previous completed run; _ columns do not count; list_runs flags it", async () => {
    const d = deps([[{ title: "a", score: "1", _url: "u" }], [{ title: "b", rank: "2", _page: 1 }]]);
    const { recipe: r } = saveRecipe(d, recipe);
    const first = await runRecipe(d, { id: r.id });
    expect(first).toMatchObject({ status: "completed", columns_changed: undefined });
    const second = await runRecipe(d, { id: r.id });
    expect(second.columns_changed).toEqual({ added: ["rank"], removed: ["score"] });
    expect(second.hint).toBe("columns changed since the previous run of this recipe: lost score, gained rank — check the page or pin fields");
    await expect(getRun(d, { run_id: second.run_id })).resolves.toMatchObject({ columns_changed: { added: ["rank"], removed: ["score"] } });
    const runs = listRuns(d, { recipe_id: r.id }).runs;
    expect(runs.map((x) => x.columns_changed)).toEqual([true, undefined]);
  });

  it("compares with the previous COMPLETED run: a failed one in between is skipped; same columns say nothing; a scrape outside a recipe never", async () => {
    const d = deps([[{ a: "1", b: "2" }], { error: "page load timeout" }, [{ a: "3", b: "4" }], [{ x: "1" }], [{ y: "1" }]]);
    const { recipe: r } = saveRecipe(d, recipe);
    await runRecipe(d, { id: r.id });
    expect(await runRecipe(d, { id: r.id })).toMatchObject({ status: "failed", columns_changed: undefined });
    expect(await runRecipe(d, { id: r.id })).toMatchObject({ status: "completed", columns_changed: undefined, hint: undefined });
    await scrape(d, { url: "https://a.test/" });
    expect(await scrape(d, { url: "https://a.test/" })).toMatchObject({ columns_changed: undefined });
  });

  it("names ten of each at most, then how many more", async () => {
    const wide = (p: string, n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${p}${i}`, "x"]));
    const d = deps([[wide("old", 13)], [wide("new", 11)]]);
    const { recipe: r } = saveRecipe(d, recipe);
    await runRecipe(d, { id: r.id });
    const v = await runRecipe(d, { id: r.id });
    expect(v.columns_changed).toEqual({ added: Array.from({ length: 10 }, (_, i) => `new${i}`), removed: Array.from({ length: 10 }, (_, i) => `old${i}`), added_more: 1, removed_more: 3 });
    expect(v.hint).toMatch(/^columns changed since the previous run of this recipe: lost old0, .*old9 and 3 more, gained new0, .*new9 and 1 more — check the page or pin fields$/);
  });

  it("a scheduled run is compared too; its sinks' delivery logs one line, and a Sheets sink's hint says the lost columns stay empty there", async () => {
    const d = deps([[{ title: "a", score: "1" }], [{ title: "b", rank: "2" }]]);
    d.cfg.sinks = { sheet: { type: "sheets", serviceAccountFile: "/nonexistent/sa.json", spreadsheetId: "s", sheet: "Data" } };
    const { recipe: r } = saveRecipe(d, { ...recipe, sinks: [{ type: "jsonl" }, "sheet"] });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await runScheduled(d, r.id);
      await runScheduled(d, r.id);
      const [last] = listRuns(d, { recipe_id: r.id }).runs;
      expect(last).toMatchObject({ source: "schedule", columns_changed: true });
      const v = await getRun(d, { run_id: last.run_id });
      expect(v.hint).toBe(
        "columns changed since the previous run of this recipe: lost score, gained rank — check the page or pin fields; the Sheets sink adds the gained columns to its header, the lost ones stay empty there",
      );
      const lines = log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("columns changed"));
      expect(lines).toEqual([`hasat: recipe "HN" run ${last.run_id}: columns changed since its previous run (lost score, gained rank) — delivered to its sinks as they are`]);
    } finally {
      log.mockRestore();
    }
  });
});
