import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_OPTIONS, type Recipe } from "@hasat/shared";
import { openStore } from "../src/store";

const file = () => join(mkdtempSync(join(tmpdir(), "s61-store-")), "t.db");

describe("store", () => {
  it("stores rows out of order and pages them by index", () => {
    const s = openStore(file());
    s.createRun("r1", "headless", "{}");
    s.addRows("r1", 2, [{ a: "3" }]);
    s.addRows("r1", 0, [{ a: "1" }, { a: "2" }]);
    expect(s.rows("r1")).toEqual([{ a: "1" }, { a: "2" }, { a: "3" }]);
    expect(s.rows("r1", 1, 1)).toEqual([{ a: "2" }]);
    expect(s.countRows("r1")).toBe(3);
    expect(s.getRun("r1")).toMatchObject({ id: "r1", status: "running", browser: "headless", row_count: 0 });
  });

  it("finishRun records status and row count; replaceRows reindexes", () => {
    const s = openStore(file());
    s.createRun("r2", "chrome", "{}");
    s.addRows("r2", 0, [{ a: "1" }, { a: "2" }]);
    s.replaceRows("r2", [{ b: "x" }]);
    s.finishRun("r2", "completed", null);
    expect(s.rows("r2")).toEqual([{ b: "x" }]);
    expect(s.getRun("r2")).toMatchObject({ status: "completed", row_count: 1, error: null });
    expect(s.getRun("missing")).toBeUndefined();
  });

  it("marks runs left running by a dead daemon as partial or failed", () => {
    const f = file();
    const s = openStore(f);
    s.createRun("a", "headless", "{}");
    s.addRows("a", 0, [{ x: "1" }]);
    s.createRun("b", "headless", "{}");
    s.close();
    const s2 = openStore(f);
    expect(s2.getRun("a")).toMatchObject({ status: "running" }); // opening alone must not touch a live daemon's runs
    s2.recoverOrphans();
    expect(s2.getRun("a")).toMatchObject({ status: "partial", row_count: 1 });
    expect(s2.getRun("b")).toMatchObject({ status: "failed", row_count: 0 });
  });

  it("keeps recipes and links runs to them", () => {
    const s = openStore(file());
    const r = { kind: "hasat/recipe", schemaVersion: 1, id: "rcp1", name: "A", mode: "list", start: { urls: ["https://a.test"] }, options: DEFAULT_OPTIONS } as Recipe;
    s.saveRecipe(r);
    s.saveRecipe({ ...r, name: "B" });
    expect(s.listRecipes()).toEqual([{ ...r, name: "B" }]);
    s.createRun("x", "headless", "{}", "rcp1");
    s.finishRun("x", "completed", null);
    s.createRun("y", "headless", "{}", "rcp1");
    expect(s.recipeRuns("rcp1", 5).map((x) => x.id)).toEqual(["y", "x"]);
    expect(s.recipeRuns("rcp1", 5, "running").map((x) => x.id)).toEqual(["y"]);
    s.setSinkErrors("x", ["hook: HTTP 500"]);
    expect(s.getRun("x")).toMatchObject({ recipe_id: "rcp1", sink_errors: '["hook: HTTP 500"]' });
    expect(s.deleteRecipe("rcp1")).toBe(true);
    expect(s.deleteRecipe("rcp1")).toBe(false);
    expect(s.getRecipe("rcp1")).toBeUndefined();
  });

  it("rewrites recipes saved as scraper61/recipe to hasat/recipe when it opens", () => {
    const f = file();
    const r = { kind: "hasat/recipe", schemaVersion: 1, id: "rcp1", name: "A", mode: "list", start: { urls: ["https://a.test"] }, options: DEFAULT_OPTIONS } as Recipe;
    const s = openStore(f);
    s.saveRecipe({ ...r, kind: "scraper61/recipe" } as unknown as Recipe);
    s.saveRecipe({ ...r, id: "rcp2" });
    s.close();
    const s2 = openStore(f);
    expect(s2.getRecipe("rcp1")).toEqual(r);
    expect(s2.getRecipe("rcp2")).toEqual({ ...r, id: "rcp2" });
    s2.close();
  });

  it("a malformed recipe row does not stop the store from opening", () => {
    const f = file();
    openStore(f).close();
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
    const db = new DatabaseSync(f);
    db.prepare("INSERT INTO recipes (id, data, updated_at) VALUES ('bad', '{not json', 0)").run();
    db.close();
    expect(() => openStore(f).close()).not.toThrow();
  });

  it("adds the recipe columns to a Phase-2 database", () => {
    const f = file();
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
    const old = new DatabaseSync(f);
    old.exec(
      "CREATE TABLE runs (id TEXT PRIMARY KEY, status TEXT NOT NULL, browser TEXT NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER, row_count INTEGER NOT NULL DEFAULT 0, error TEXT, spec TEXT NOT NULL)",
    );
    old.close();
    const s = openStore(f);
    s.createRun("r", "chrome", "{}", "rcp");
    expect(s.getRun("r")).toMatchObject({ recipe_id: "rcp", sink_errors: null });
  });

  it("quality counts rows per _status; allFailed returns the first error only when every row failed", () => {
    const s = openStore(file());
    s.createRun("q", "headless", "{}");
    s.addRows("q", 0, [{ _url: "a", _status: "ok" }, { _url: "b", _status: "partial", _warning: "w" }, { _url: "c", _status: "ok" }]);
    expect(s.quality("q")).toEqual({ ok: 2, partial: 1 });
    expect(s.allFailed("q")).toBeUndefined();
    s.createRun("f", "headless", "{}");
    s.addRows("f", 0, [{ _url: "a", _error: "HTTP 404", _status: "http_error" }, { _url: "b", _error: "boom", _status: "error" }]);
    expect(s.allFailed("f")).toBe("HTTP 404");
    s.createRun("l", "headless", "{}");
    s.addRows("l", 0, [{ title: "x" }]);
    expect(s.quality("l")).toEqual({});
    s.createRun("e", "headless", "{}");
    expect(s.allFailed("e")).toBeUndefined();
  });

  it("keeps a run's join counts (databases from before get the column)", () => {
    const s = openStore(file());
    s.createRun("rj", "headless", "{}");
    expect(s.getRun("rj")!.join_stats).toBeNull();
    s.setJoinStats("rj", [{ run_id: "x", matched: 2, unmatched: 1, duplicate_keys: 0 }]);
    expect(JSON.parse(s.getRun("rj")!.join_stats!)).toEqual([{ run_id: "x", matched: 2, unmatched: 1, duplicate_keys: 0 }]);
  });
});
