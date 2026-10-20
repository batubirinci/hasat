import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TableMeta } from "../src/db";
import { setLang } from "../src/ui/i18n";
import { diffSummary, filterRuns, fromDaemon, fromPanel, mergeRuns, previousCompleted, type DaemonRun } from "../src/ui/masa/runs";

beforeEach(() => setLang("tr"));
afterEach(() => setLang("en"));

const panel = (id: number, createdAt: number, extra: Partial<TableMeta> = {}) =>
  fromPanel({ id, name: `p${id}`, url: "https://shop.test/", kind: "list", createdAt, columns: [], rowCount: 5, status: "completed", ms: 1200, ...extra });
const daemon = (run_id: string, started: number, extra: Partial<DaemonRun> = {}) =>
  fromDaemon({ run_id, status: "completed", row_count: 3, started_at: new Date(started).toISOString(), mode: "list", url: "https://a.test/x", ...extra });

describe("masa run list", () => {
  it("panel runs: route, rows, duration (none while running)", () => {
    expect(panel(4, 1000)).toEqual({ key: "p4", source: "panel", route: { page: "run", source: "panel", id: 4 }, name: "p4", status: "completed", rows: 5, started: 1000, ms: 1200 });
    expect(panel(5, 1000, { status: "running" }).ms).toBeUndefined();
  });
  it("daemon runs: source, a name from the recipe or the tool and host, duration from finished_at", () => {
    const r = daemon("d1", 10_000, { source: "schedule", recipe_id: "rcp_1", recipe_name: "Kahve", finished_at: new Date(12_500).toISOString() });
    expect(r).toMatchObject({ key: "dd1", source: "schedule", route: { page: "run", source: "daemon", id: "d1" }, name: "Kahve", started: 10_000, ms: 2500, recipeId: "rcp_1" });
    expect(daemon("d2", 0, { source: "mcp" }).name).toBe("Liste · a.test");
    expect(daemon("d3", 0, { mode: "details", url_count: 3 }).name).toBe("Sayfalar · a.test +2");
    expect(daemon("d4", 0, { mode: "crawl", url: undefined }).name).toBe("crawl");
    expect(daemon("d5", 0).ms).toBeUndefined();
  });
  it("a daemon from before the masa (no source): recipe runs count as Tarif, the rest as MCP", () => {
    expect(daemon("d6", 0, { recipe_id: "rcp_1" }).source).toBe("recipe");
    expect(daemon("d7", 0).source).toBe("mcp");
  });
  it("merges both stores newest first and filters by source, status and name", () => {
    const all = mergeRuns([panel(1, 100), panel(2, 300, { status: "failed" })], [daemon("a", 200, { source: "mcp" }), daemon("b", 400, { source: "recipe", recipe_name: "Kahve" })]);
    expect(all.map((r) => r.key)).toEqual(["db", "p2", "da", "p1"]);
    expect(filterRuns(all, { source: "panel", status: "all" }).map((r) => r.key)).toEqual(["p2", "p1"]);
    expect(filterRuns(all, { source: "all", status: "failed" }).map((r) => r.key)).toEqual(["p2"]);
    expect(filterRuns(all, { source: "all", status: "all", q: " kah" }).map((r) => r.key)).toEqual(["db"]);
  });
  it("a diff compares with the recipe's previous completed run", () => {
    const r = (run_id: string, status: DaemonRun["status"]) => ({ run_id, status, row_count: 0, started_at: "", mode: "list" });
    const runs = [r("new", "completed"), r("this", "completed"), r("failed", "failed"), r("older", "completed"), r("oldest", "completed")];
    expect(previousCompleted(runs, "this")?.run_id).toBe("older");
    expect(previousCompleted(runs, "oldest")).toBeUndefined();
    expect(previousCompleted(runs, "missing")).toBeUndefined();
  });
  it("diff summary: the non-zero parts, or no changes", () => {
    expect(diffSummary({ added: 3, removed: 1, changed: 4 })).toBe("+3 yeni · −1 kalkan · 4 değişti");
    expect(diffSummary({ added: 0, removed: 2, changed: 0 })).toBe("−2 kalkan");
    expect(diffSummary({ added: 0, removed: 0, changed: 0 })).toBe("Değişiklik yok");
    setLang("en");
    expect(diffSummary({ added: 1, removed: 0, changed: 12 })).toBe("+1 new · 12 changed");
  });
});
