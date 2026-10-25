import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_OPTIONS, type Endpoint } from "@hasat/shared";
import { captureApi, toRemoteJob, type Deps } from "../src/api";
import type { Hub, HubConn } from "../src/hub";
import { scrapeArgs } from "../src/schemas";
import { openStore } from "../src/store";

/** Deps whose extension answers every request with reply. */
function deps(reply: unknown): Deps {
  const home = mkdtempSync(join(tmpdir(), "drib-"));
  const hub = { request: async () => reply, pick: () => undefined, list: () => [{ id: "c1" }] } as unknown as Hub;
  return { cfg: { home, port: 0, token: "t", extensionDir: "" }, store: openStore(join(home, "t.db")), hub, instance: async () => ({ id: "c1", kind: "headless" }) as HubConn };
}
const ep = (o: Partial<Endpoint>): Endpoint => ({ url_pattern: "https://dribbble.com/x", method: "GET", count: 1, status: 200, items_path: "$", item_count: 0, item_shape: {}, sample: [], ...o });

describe("capture_api on Dribbble's search page", () => {
  const filter = "$.@graph[?(@['@type']=='ItemList')].itemListElement";
  const page = "https://dribbble.com/search/football-dashboard";
  const got = {
    page_words: 809,
    skipped: { too_large: 0, not_json: 17 },
    endpoints: [
      ep({ url_pattern: "https://cdn-cookieyes.com/client_data/0a1b/zdv7PAbX.json", item_count: 4, item_shape: { targetBanner: "object", condition: "string" }, page_text_match: 0 }),
      ep({ url_pattern: "https://dribbble.com/screenshot_boost", items_path: "$.data", item_count: 6, page_text_match: 0.15 }),
      ep({ url_pattern: "embedded:ld_json/0", method: "EMBED", items_path: filter, item_count: 48, item_shape: { "@type": "string", position: "number", item: "object" }, page_text_match: 0.69, graph_types: ["CollectionPage", "WebSite", "Organization", "ItemList"] }),
    ],
  };

  it("the JSON-LD ItemList is the verdict, the consent CDN is hidden, the detail names each @graph node and next_call reads the ItemList by its @type", async () => {
    const r = await captureApi(deps(got), { url: page });
    expect(r).toMatchObject({ verdict: "embedded_has_content", suggestion: expect.stringContaining(`embedded:ld_json/0 holds 48 items at ${filter}`), hidden_noise_patterns: ["https://cdn-cookieyes.com/client_data/0a1b/zdv7PAbX.json"] });
    expect(r.endpoints.map((e) => e.url_pattern)).toEqual(["https://dribbble.com/screenshot_boost"]);
    const one = await captureApi(deps(got), { url: page, endpoint: "embedded:ld_json/0" });
    expect(one.embedded[0]).toMatchObject({ graph_types: ["CollectionPage", "WebSite", "Organization", "ItemList"], next_call: { tool: "scrape", args: { mode: "api", url: page, api: { url_pattern: "embedded:ld_json/0", items_path: filter } } } });
  });

  it("scrape takes the filter path and the old index path, in items_path and in fields", () => {
    for (const items_path of [filter, "$.@graph[3].itemListElement", "$.@graph"])
      expect(scrapeArgs.parse({ mode: "api", url: page, api: { url_pattern: "embedded:ld_json/0", items_path, fields: [{ name: "type", path: "$['@type']" }, { name: "usd", path: "$.offers[?(@.currency=='USD')].price" }] } }).api?.items_path).toBe(items_path);
    expect(() => scrapeArgs.parse({ mode: "api", url: page, api: { url_pattern: "embedded:ld_json/0", items_path: "$.@graph[?(@.type > 1)]" } })).toThrow(/\$\.a\[\?\(@\.k == 'v'\)\]/);
  });
});

describe("images options", () => {
  const urls = ["https://dribbble.com/search/football-dashboard", "https://dribbble.com/search/recipe-website"];
  it("min_width, largest_only and exclude reach the job; without them the job is as before", () => {
    expect(toRemoteJob(scrapeArgs.parse({ mode: "images", urls, images: { min_width: 800, largest_only: true, exclude: ["avatar", "icon"] } }))).toEqual({
      mode: "images",
      urls,
      images: { minWidth: 800, largestOnly: true, exclude: ["avatar", "icon"] },
      options: DEFAULT_OPTIONS,
    });
    expect(toRemoteJob(scrapeArgs.parse({ mode: "images", urls }))).toStrictEqual({ mode: "images", urls, options: DEFAULT_OPTIONS });
    for (const images of [{ exclude: ["face"] }, { min_width: 0 }, { exclude: [] }, { largest: true }]) expect(() => scrapeArgs.parse({ mode: "images", urls, images }), JSON.stringify(images)).toThrow();
  });
});
