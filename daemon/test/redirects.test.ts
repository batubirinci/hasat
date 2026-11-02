import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { linkDestination, redirectColumns, type RemoteJob, type Row } from "@hasat/shared";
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
/** click-outs of the live JustWatch Inception page: Amazon Video rent, Apple TV Store buy, Plex rent */
const LIVE: string[] = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../extension/test/fixtures/justwatch-clickouts.json"), "utf8"));
const offers: Row[] = [
  { title: "A", offer: LIVE[0] },
  { title: "B", offer: LIVE[1] },
  { title: "C", offer: LIVE[2] },
  { title: "D", offer: "https://www.hulu.com/movie/d" },
];
const DERIVED = ["offer_country", "offer_currency", "offer_destination", "offer_destination_host", "offer_monetization", "offer_presentation", "offer_price", "offer_provider"];

describe("a 300 KB cell", () => {
  it("is read in linear time (urldefense v3 without its end, many /v3/__, a long valid one, 15000 parameters)", () => {
    // Ten reads of a short cell do the same work as one read of a cell ten times as long, when the walk is linear.
    // The old /v3/__ regex was quadratic: the long cell took about 16 s, ~100× a cell a tenth as long.
    const once = (c: string) => {
      linkDestination(c, "shop.test/go");
      redirectColumns("c", [c, c, c]);
    };
    const elapsed = (c: string, n: number) => {
      once(c);
      const t = performance.now();
      for (let i = 0; i < n; i++) once(c);
      return performance.now() - t;
    };
    const pairs: [string, string][] = [
      [`https://urldefense.com/v3/__https://example.com/${"a".repeat(30_000)}`, `https://urldefense.com/v3/__https://example.com/${"a".repeat(300_000)}`],
      [`https://urldefense.com/v3/__https://x.test/${"/v3/__".repeat(5_000)}`, `https://urldefense.com/v3/__https://x.test/${"/v3/__".repeat(50_000)}`],
      [`https://urldefense.com/v3/__https://example.com/${"a".repeat(30_000)}__;!!x$`, `https://urldefense.com/v3/__https://example.com/${"a".repeat(300_000)}__;!!x$`],
      [`https://shop.test/go?${"url=https%3A%2F%2F&".repeat(1_500)}`, `https://shop.test/go?${"url=https%3A%2F%2F&".repeat(15_000)}`],
    ];
    for (const [small, big] of pairs) expect(elapsed(big, 1)).toBeLessThan(elapsed(small, 10) * 3);
  });
});

describe("tracking links of a run get their destination", () => {
  for (const mode of ["json", "list"] as const)
    it(`${mode}: the derived columns in the answer, get_run and the export; the link stays`, async () => {
      const d = deps(offers);
      const r = await scrape(d, mode === "json" ? { mode, url: "https://a.test/offers.json", max_cell_chars: 0 } : { url: "https://a.test/offers", max_cell_chars: 0 });
      expect(r.rows![0]).toMatchObject({
        offer: offers[0].offer,
        offer_destination: expect.stringMatching(/^https:\/\/watch\.amazon\.com\/detail\?gti=/),
        offer_destination_host: "watch.amazon.com",
        offer_provider: "Amazon Video",
        offer_monetization: "rent",
        offer_presentation: "4K",
        offer_price: 4.99,
        offer_currency: "USD",
        offer_country: "US",
      });
      expect(r.rows![3]).toMatchObject({ offer_destination: "https://www.hulu.com/movie/d", offer_provider: "Hulu", offer_country: "" });
      expect((await getRun(d, { run_id: r.run_id })).rows![2]).toMatchObject({ offer_provider: "Plex", offer_price: 2.99 });
      const out = (await exportRun(d, { run_id: r.run_id, format: "csv", path: `${mode}.csv` })) as { path: string };
      expect(readFileSync(out.path, "utf8").replace(/^﻿/, "").split("\r\n")[0].split(",").sort()).toEqual(["offer", ...DERIVED, "title"]);
    });

  it("json: a row without the link has null in the new columns", async () => {
    const r = await scrape(deps([...offers, { title: "E" }]), { mode: "json", url: "https://a.test/offers.json" });
    expect(r.rows![4]).toMatchObject({ title: "E", offer: null, offer_destination: null, offer_provider: null });
  });

  it("nothing new for a run without tracking links, with clean: false, destinations: false, or a recipe's cleaning.addDestinationColumns: false", async () => {
    expect(Object.keys((await scrape(deps([{ a: "https://shop.test/1" }]), { url: "https://a.test" })).rows![0])).toEqual(["a"]);
    expect(Object.keys((await scrape(deps(offers), { url: "https://a.test", clean: false })).rows![0])).toEqual(["title", "offer"]);
    // destinations: false leaves the rest of cleaning on: the empty column still goes
    const only = await scrape(deps(offers.map((o) => ({ ...o, empty: "" }))), { url: "https://a.test", destinations: false });
    expect(Object.keys(only.rows![0]).sort()).toEqual(["offer", "title"]);
    const json = await scrape(deps(offers), { mode: "json", url: "https://a.test/offers.json", destinations: false });
    expect(Object.keys(json.rows![0]).sort()).toEqual(["offer", "title"]);
    const d = deps(offers);
    const { recipe } = saveRecipe(d, { name: "offers", mode: "json", start: { urls: ["https://a.test/offers.json"] }, cleaning: { addDestinationColumns: false } });
    expect(Object.keys((await runRecipe(d, { id: recipe.id })).rows![0]).sort()).toEqual(["offer", "title"]);
  });
});
