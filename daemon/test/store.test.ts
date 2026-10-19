import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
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
});
