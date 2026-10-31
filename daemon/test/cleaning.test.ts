import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { RemoteJob, Row } from "@hasat/shared";
import { getRun, runRecipe, saveRecipe, scrape, type Deps } from "../src/api";
import type { Hub, HubConn, RunEvent } from "../src/hub";
import { openStore } from "../src/store";

function deps(events: RunEvent[]): Deps {
  const home = mkdtempSync(join(tmpdir(), "hasat-clean-"));
  const store = openStore(join(home, "t.db"));
  const conn = { id: "c1", kind: "headless" } as HubConn;
  const hub = {
    run: (_c: HubConn, _id: string, _job: RemoteJob, on: (e: RunEvent) => void) => setTimeout(() => events.forEach(on), 0),
    pick: () => undefined,
    list: () => [{ id: "c1" }],
  } as unknown as Hub;
  return { cfg: { home, port: 0, token: "t", extensionDir: "" }, store, hub, instance: async () => conn };
}

describe("cleaning_dropped", () => {
  it("json.fields named columns survive duplicate cleaning, and the answer lists what a rule dropped", async () => {
    const rows: Row[] = Array.from({ length: 6 }, (_, i) => ({ objectID: i, id: i, noise: "" }));
    const d = deps([{ type: "rows", startIdx: 0, rows }, { type: "done", status: "completed" }]);
    const r = await scrape(d, { mode: "json", url: "https://hn.test/item.json", json: { fields: [{ name: "id", path: "$.id" }, { name: "objectID", path: "$.objectID" }] } });
    expect(r.columns).toEqual(expect.arrayContaining(["id", "objectID"]));
    expect(r.cleaning_dropped).toEqual([{ column: "noise", rule: "empty" }]);
    expect((await getRun(d, { run_id: r.run_id })).cleaning_dropped).toEqual([{ column: "noise", rule: "empty" }]);
    expect(r.rows[0].id).toBe(0);
  });

  it("a recipe's columns picked in the side panel (a list's fields, a details recipe's steps) survive like named fields: an empty one stays", async () => {
    const pick = (name: string) => ({ name, selector: { candidates: [{ type: "css", value: `.${name}` }] }, attr: "text", type: "text" });
    const d = deps([{ type: "rows", startIdx: 0, rows: [{ title: "One", badge: "" }, { title: "Two", badge: "" }] }, { type: "done", status: "completed" }]);
    const scraped = await scrape(d, { url: "https://a.test/list", item: "li", fields: [{ name: "title", css: ".title" }, { name: "badge", css: ".badge" }] });
    expect(scraped.columns).toEqual(["title", "badge"]);
    const list = saveRecipe(d, { name: "Picked", mode: "list", start: { urls: ["https://a.test/list"] }, list: { container: { candidates: [{ type: "css", value: "ul" }] }, item: "li", fields: [pick("title"), pick("badge")] } }).recipe;
    // every elements step counts, not only the first step or the first elements step (save_recipe takes them in any order)
    const steps = [{ kind: "action", action: "json_ld" }, { kind: "elements", fields: [pick("title")] }, { kind: "elements", fields: [pick("badge")] }];
    const details = saveRecipe(d, { name: "Page", mode: "details", start: { urls: ["https://a.test/p"] }, details: { steps } }).recipe;
    for (const recipe of [list, details]) {
      const r = await runRecipe(d, { id: recipe.id });
      expect(r.columns).toEqual(["title", "badge"]);
      expect(r.cleaning_dropped).toBeUndefined();
    }
  });

  it("a wide API's many dropped columns are counted past the first 10: the answer keeps its budget and its rows", async () => {
    const rows: Row[] = Array.from({ length: 30 }, (_, i) => ({ id: i, title: `Item ${i}`, ...Object.fromEntries(Array.from({ length: 600 }, (_, k) => [`field_with_a_long_name_${k}`, null])) }));
    const d = deps([{ type: "rows", startIdx: 0, rows }, { type: "done", status: "completed" }]);
    const r = await scrape(d, { mode: "json", url: "https://api.test/items.json" });
    const page = await getRun(d, { run_id: r.run_id, max_response_chars: 4000 });
    expect(page.cleaning_dropped).toHaveLength(10);
    expect(page.cleaning_dropped_more).toBe(590);
    expect(JSON.stringify(page).length).toBeLessThanOrEqual(4000);
    expect(page.rows.length).toBeGreaterThan(10);
  });

  it("a text run's long text alone over the budget is cut to the default 200 characters, not 50", async () => {
    const text = "w".repeat(30_000);
    const d = deps([{ type: "rows", startIdx: 0, rows: [1, 2, 3].map((i) => ({ _url: `https://a.test/${i}`, text, _status: "ok" })) }, { type: "done", status: "completed" }]);
    const r = await scrape(d, { mode: "text", urls: ["https://a.test/1", "https://a.test/2", "https://a.test/3"] });
    expect(r.rows).toHaveLength(1);
    expect(String(r.rows[0].text)).toMatch(/^w{200}…\(\+29800\)$/);
  });
});
