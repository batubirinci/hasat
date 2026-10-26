import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { RemoteJob, Row } from "@hasat/shared";
import { exportRun, getRun, runRecipe, saveRecipe, scrape, type Deps } from "../src/api";
import type { Hub, HubConn, RunEvent } from "../src/hub";
import { openStore } from "../src/store";

// a fake browser: answers every job with the given rows
function deps(rows: Row[]): Deps {
  const home = mkdtempSync(join(tmpdir(), "s61-redirects-"));
  const hub = {
    run: (_c: HubConn, _id: string, _job: RemoteJob, on: (e: RunEvent) => void) =>
      setTimeout(() => [{ type: "rows", startIdx: 0, rows } as RunEvent, { type: "done", status: "completed" } as RunEvent].forEach(on)),
    detect: async () => [],
    cancel: () => {},
    pick: () => undefined,
    list: () => [{ id: "c1" }],
  } as unknown as Hub;
  return { cfg: { home, port: 0, token: "t", extensionDir: "" }, store: openStore(join(home, "t.db")), hub, instance: async () => ({ id: "c1", kind: "headless" }) as HubConn };
}
const jw = (dest: string) => `https://click.justwatch.com/a?cx=eyJ&r=${encodeURIComponent(dest)}&uct_country=us`;
const offers: Row[] = [
  { title: "A", offer: jw("https://www.netflix.com/title/1") },
  { title: "B", offer: jw("https://www.primevideo.com/detail/0B") },
  { title: "C", offer: "https://www.hulu.com/movie/c" },
];

describe("tracking links of a run get their destination", () => {
  for (const mode of ["json", "list"] as const)
    it(`${mode}: <col>_destination, _destination_host, _provider, _country in the answer, get_run and the export; the link stays`, async () => {
      const d = deps(offers);
      const r = await scrape(d, mode === "json" ? { mode, url: "https://a.test/offers.json" } : { url: "https://a.test/offers" });
      expect(r.rows![0]).toMatchObject({
        offer: offers[0].offer,
        offer_destination: "https://www.netflix.com/title/1",
        offer_destination_host: "www.netflix.com",
        offer_provider: "Netflix",
        offer_country: "US",
      });
      expect(r.rows![2]).toMatchObject({ offer_destination: "https://www.hulu.com/movie/c", offer_provider: "Hulu", offer_country: "" });
      expect((await getRun(d, { run_id: r.run_id })).rows![1]).toMatchObject({ offer_provider: "Prime Video" });
      const out = (await exportRun(d, { run_id: r.run_id, format: "csv", path: `${mode}.csv` })) as { path: string };
      expect(readFileSync(out.path, "utf8").replace(/^﻿/, "").split("\r\n")[0].split(",").sort()).toEqual(
        ["offer", "offer_country", "offer_destination", "offer_destination_host", "offer_provider", "title"],
      );
    });

  it("nothing new for a run without tracking links, with clean: false, or a recipe's cleaning.addDestinationColumns: false", async () => {
    expect(Object.keys((await scrape(deps([{ a: "https://shop.test/1" }]), { url: "https://a.test" })).rows![0])).toEqual(["a"]);
    expect(Object.keys((await scrape(deps(offers), { url: "https://a.test", clean: false })).rows![0])).toEqual(["title", "offer"]);
    const d = deps(offers);
    const { recipe } = saveRecipe(d, { name: "offers", mode: "json", start: { urls: ["https://a.test/offers.json"] }, cleaning: { addDestinationColumns: false } });
    expect(Object.keys((await runRecipe(d, { id: recipe.id })).rows![0]).sort()).toEqual(["offer", "title"]);
  });
});
