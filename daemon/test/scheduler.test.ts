import { describe, expect, it } from "vitest";
import { DEFAULT_OPTIONS, type Recipe } from "@scraper61/shared";
import { createScheduler } from "../src/scheduler";

const recipe = (id: string, schedule?: Recipe["schedule"]): Recipe => ({ kind: "scraper61/recipe", schemaVersion: 1, id, name: id, mode: "list", start: { urls: ["https://a.test"] }, options: DEFAULT_OPTIONS, schedule });

describe("scheduler", () => {
  it("fires enabled schedules only, and stops a recipe that is unscheduled", async () => {
    const fired: string[] = [];
    const s = createScheduler(async (id) => void fired.push(id));
    s.sync("a", recipe("a", { cron: "* * * * * *", enabled: true }));
    s.sync("b", recipe("b", { cron: "* * * * * *", enabled: false }));
    s.sync("c", recipe("c"));
    expect(s.scheduled()).toEqual(["a"]);
    await new Promise((r) => setTimeout(r, 1300));
    expect(fired).toContain("a");
    expect(fired).not.toContain("b");
    s.sync("a");
    expect(s.scheduled()).toEqual([]);
    const n = fired.length;
    await new Promise((r) => setTimeout(r, 1100));
    expect(fired.length).toBe(n);
    s.stop();
  });

  it("does not fire again while the previous run is in progress", async () => {
    let started = 0;
    const s = createScheduler(() => (started++, new Promise<void>((r) => setTimeout(r, 2500))));
    s.sync("a", recipe("a", { cron: "* * * * * *", enabled: true }));
    await new Promise((r) => setTimeout(r, 2300));
    expect(started).toBe(1);
    s.stop();
  });
});
