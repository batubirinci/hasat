import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { RemoteJob, Row } from "@hasat/shared";
import { getRun, runRecipe, saveRecipe, scrape, type Deps } from "../src/api";
import type { Hub, HubConn, RunEvent } from "../src/hub";
import { openStore } from "../src/store";

// a fake browser: answers every job with one ok row per URL it was given, and keeps the jobs
const jobs: RemoteJob[] = [];
function deps(source: Row[] = [], delayMs = 0): Deps {
  const home = mkdtempSync(join(tmpdir(), "s61-maxitems-"));
  const hub = {
    run: (_c: HubConn, _id: string, job: RemoteJob, on: (e: RunEvent) => void) => {
      jobs.push(job);
      const rows = "urls" in job && job.urls && job.mode !== "images" ? job.urls.map((u) => ({ _url: u, _status: "ok", title: u })) : source;
      setTimeout(() => [{ type: "rows", startIdx: 0, rows } as RunEvent, { type: "done", status: "completed" } as RunEvent].forEach(on), delayMs);
    },
    detect: async () => [],
    cancel: () => {},
    pick: () => undefined,
    list: () => [{ id: "c1" }],
  } as unknown as Hub;
  return { cfg: { home, port: 0, token: "t", extensionDir: "" }, store: openStore(join(home, "t.db")), hub, instance: async () => ({ id: "c1", kind: "headless" }) as HubConn };
}
const urls = [1, 2, 3, 4, 5].map((i) => `https://a.test/p/${i}`);
const lastUrls = () => (jobs.at(-1) as { urls: string[] }).urls;

describe("max_items on the one-row-per-URL modes (details, text, contacts)", () => {
  for (const mode of ["details", "text", "contacts"] as const)
    it(`${mode}: visits the first max_items URLs in order and says how many it skipped`, async () => {
      const d = deps();
      const r = await scrape(d, { mode, urls, max_items: 2 });
      expect(lastUrls()).toEqual(urls.slice(0, 2));
      expect(r.row_count).toBe(2);
      expect(r.hint).toMatch(/max_items 2: visited the first 2 of 5 URLs, 3 skipped/);
      expect((await getRun(d, { run_id: r.run_id })).hint).toMatch(/3 skipped/); // said on the run, not only in scrape's answer
    });

  it("urls_from: a 48-row source with max_items 3 visits 3 pages", async () => {
    const source = Array.from({ length: 48 }, (_, i) => ({ url: `https://a.test/s/${i + 1}` }));
    const d = deps(source);
    const src = await scrape(d, { mode: "images", urls: ["https://a.test/"] }); // any run whose rows hold the URLs
    const r = await scrape(d, { mode: "details", urls_from: { run_id: src.run_id }, max_items: 3 });
    expect(lastUrls()).toEqual(source.slice(0, 3).map((s) => s.url));
    expect(r.hint).toMatch(/visited the first 3 of 48 URLs, 45 skipped/);
  });

  it("a recipe's options.maxItems does the same", async () => {
    const d = deps();
    const { recipe } = saveRecipe(d, { name: "pages", mode: "text", start: { urls }, options: { concurrency: 1, delayMs: 0, jitterPct: 0, timeoutMs: 30000, maxItems: 4 } });
    const r = await runRecipe(d, { id: recipe.id });
    expect(lastUrls()).toEqual(urls.slice(0, 4));
    expect(r.hint).toMatch(/max_items 4: visited the first 4 of 5 URLs, 1 skipped/);
  });

  it("says visits while the run is going, visited once it is done", async () => {
    const d = deps([], 200);
    const r = await scrape(d, { mode: "details", urls, max_items: 2, wait_seconds: 0 });
    expect(r.status).toBe("running");
    expect(r.hint).toMatch(/max_items 2: visits the first 2 of 5 URLs, 3 skipped/);
    expect((await getRun(d, { run_id: r.run_id, wait_seconds: 5 })).hint).toMatch(/max_items 2: visited the first 2 of 5 URLs, 3 skipped/);
  });

  it("no hint when nothing was skipped; images keep counting images, not URLs", async () => {
    const d = deps();
    expect((await scrape(d, { mode: "details", urls, max_items: 5 })).hint ?? "").not.toMatch(/skipped/);
    expect(lastUrls()).toEqual(urls);
    await scrape(d, { mode: "images", urls, max_items: 2 });
    expect(jobs.at(-1)).toMatchObject({ mode: "images", urls, options: { maxItems: 2 } });
  });
});
