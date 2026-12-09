import { createHmac } from "node:crypto";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EXTENSION_ID } from "@hasat/shared";
import { fixtureServer, LLMS, series, throughput } from "./fixtures";

const CLI = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const home = mkdtempSync(join(tmpdir(), "s61-e2e-"));
/** A port no one listens on now (the OS picks it): a random one in a range collided with daemons other runs left behind ("unauthorized"). */
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer().once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
let port = 0;
let base = "";
let fx: Awaited<ReturnType<typeof fixtureServer>> | undefined;
const client = new Client({ name: "e2e", version: "0" });

/** The roadmap's answer budget (~8k tokens): every answer an agent gets without opting out must fit it. */
const BUDGET = 24_000;

async function call(name: string, args: Record<string, unknown>) {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { text: string }[])[0].text;
  if (r.isError) throw new Error(text);
  if (args.max_response_chars !== 0) expect(text.length, `${name} answer size`).toBeLessThanOrEqual(BUDGET);
  return JSON.parse(text);
}

beforeAll(async () => {
  fx = await fixtureServer();
  base = fx.base;
  port = await freePort();
  // named sinks live in config.json, which the daemon reads when it starts: a signed webhook to the fixture server
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({
      sinks: {
        hook: { type: "webhook", url: `${base}/hook`, secret: "e2e-secret" },
      },
    }),
    { mode: 0o600 },
  );
  const env = {
    ...process.env,
    HASAT_HOME: home,
    HASAT_PORT: String(port),
  } as Record<string, string>;
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [CLI, "mcp"],
      env,
    }),
  );
});

afterAll(async () => {
  const token = readFileSync(join(home, "token"), "utf8").trim();
  await fetch(`http://127.0.0.1:${port}/api/shutdown`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  }).catch(() => {});
  await client.close();
  await fx?.close();
  // the daemon closes Chromium after answering: wait until it is gone before deleting its profile
  for (
    let i = 0;
    i < 50 &&
    (await fetch(`http://127.0.0.1:${port}/health`).then(
      () => true,
      () => false,
    ));
    i++
  )
    await new Promise((r) => setTimeout(r, 100));
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

describe("Hasat over MCP (headless)", () => {
  let listRun = "";
  let item = "";

  it("exposes the tools", async () => {
    expect(client.getServerVersion()?.name).toBe("hasat");
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "cancel_run",
      "capture_api",
      "delete_recipe",
      "detect_lists",
      "diff_runs",
      "discover_urls",
      "export_run",
      "get_recipe",
      "get_run",
      "hasat_help",
      "import_recipe",
      "list_recipes",
      "list_runs",
      "read",
      "run_recipe",
      "save_recipe",
      "scrape",
    ]);
  });

  it("detects the product list", async () => {
    const r = await call("detect_lists", {
      url: `${base}/list?page=1`,
      browser: "headless",
    });
    expect(r.candidates[0]).toMatchObject({
      index: 0,
      count: 4,
      item: "div.card-item.col",
      container: expect.any(String),
    });
    item = r.candidates[0].item;
    expect(r.candidates[0].fields).toEqual(
      expect.arrayContaining(["price", "title", "title_url"]),
    );
  });

  it("a record of several rows (a Hacker News story: title row, points row, spacer) is one candidate and one row per story", async () => {
    const r = await call("detect_lists", { url: `${base}/stories`, browser: "headless" });
    expect(r.candidates[0]).toMatchObject({ index: 0, count: 8, item: "tr.athing.submission" });
    expect(r.candidates.filter((c: { item: string; count: number }) => c.item === "tr" && c.count > 8)).toEqual([]); // not every row as an item
    const run = await call("scrape", { url: `${base}/stories`, item: r.candidates[0].item, browser: "headless" });
    expect(run).toMatchObject({ status: "completed", row_count: 8 });
    const cells = Object.values(run.rows[2]);
    expect(cells).toEqual(expect.arrayContaining(["3.", "Story number 3", "30 points", "user3", "3 hours ago", "3 comments"])); // the points row's cells are in the title row's row
    // the points row by hand: `+1 css` is the first row after the item
    const by = await call("scrape", {
      url: `${base}/stories`,
      item: "tr.athing.submission",
      fields: [{ name: "title", css: ".titleline > a" }, { name: "points", css: "+1 .score" }, { name: "who", css: "+1 .hnuser" }],
      browser: "headless",
    });
    expect(by.rows[4]).toMatchObject({ title: "Story number 5", points: "50 points", who: "user5" });
    // clean: false, or the default would drop points_by_hand as a duplicate of the auto column that reads the same cell
    const add = await call("scrape", { url: `${base}/stories`, item: "tr.athing.submission", fields_add: [{ name: "story_id", css: ":scope", attr: "id" }, { name: "points_by_hand", css: "+1 .score" }], clean: false, browser: "headless" });
    expect(add.rows[6]).toMatchObject({ story_id: "s7", points_by_hand: "70 points" });
    expect(Object.keys(add.rows[6]).length).toBeGreaterThan(Object.keys(by.rows[6]).length); // the auto columns are all still there
    const bad = await call("scrape", { url: `${base}/stories`, item: "tr.athing.submission", fields: [{ name: "bad", css: "+1 a[" }], browser: "headless" });
    expect(bad).toMatchObject({ status: "failed", row_count: 0, error: "invalid css for field bad: +1 a[" }); // fails fast, as a plain css does
  });

  it("a +N css in details mode (a page has no list item to hop from) is refused at the call, once, and says it is for lists", async () => {
    await expect(call("scrape", { mode: "details", urls: [`${base}/article`, `${base}/article`], fields: [{ name: "x", css: "+1 p" }], browser: "headless" })).rejects.toThrow(
      /`\+N css` reads following sibling rows of a list item: it works in list mode only \(field x: \+1 p\)/,
    );
  });

  it("follows next-page links with pagination auto", async () => {
    const r = await call("scrape", {
      url: `${base}/list?page=1`,
      item,
      pagination: { method: "auto" },
      browser: "headless",
    });
    expect(r).toMatchObject({ status: "completed", row_count: 12 });
    listRun = r.run_id;
  });

  it("loads an infinite-scroll list", async () => {
    expect(
      await call("scrape", {
        url: `${base}/scroll`,
        pagination: { method: "scroll" },
        browser: "headless",
      }),
    ).toMatchObject({ status: "completed", row_count: 12 });
  });

  it("clicks load more with pagination auto", async () => {
    expect(
      await call("scrape", {
        url: `${base}/more`,
        pagination: { method: "auto" },
        browser: "headless",
      }),
    ).toMatchObject({ status: "completed", row_count: 12 });
  });

  it("a list over several pages is one run: every row carries its _source_url, a page without the list and a disallowed one are a row each, quality counts pages", async () => {
    const urls = [`${base}/list?page=1`, `${base}/article`, `${base}/catalog`, `${base}/seo/x`];
    const r = await call("scrape", { urls, item, pagination: { method: "auto" }, delay_ms: 0, browser: "headless", wait_seconds: 120 });
    expect(r).toMatchObject({
      status: "completed",
      row_count: 18, // 12 over the list's three pages, 4 of the catalog, a row for each of the other two
      quality: { ok: 2, empty: 1, robots_disallowed: 1 },
      robots: "1 of 4 pages disallowed by robots.txt — their rows have _status robots_disallowed",
      url_count: 4,
      hint: `2 of 4 URLs did not come out fully: ${urls[1]}, ${urls[3]} — their rows (by _source_url) have _status and _error or _warning; every page is read with the columns of the first that gave rows: ${urls[0]}`,
    });
    expect(r.warnings).toBeUndefined();
    const rows = (await call("get_run", { run_id: r.run_id, limit: 500 })).rows as Record<string, string>[];
    expect(rows.map((x) => x._source_url)).toEqual([...Array(12).fill(urls[0]), urls[1], ...Array(4).fill(urls[2]), urls[3]]);
    expect(rows.every((x) => !Number.isNaN(Date.parse(x._fetched_at)))).toBe(true);
    expect(rows.slice(12, 17).map((x) => x.title)).toEqual(["", "Laptop 1", "Laptop 2", "Laptop 3", "Laptop 4"]); // the catalog read with the list's columns
    expect(rows[12]).toMatchObject({ _status: "empty", _error: expect.stringContaining(`list ${item} not found on page`), _http_status: 200 });
    expect(rows[17]).toMatchObject({ _status: "robots_disallowed", _error: expect.stringContaining("Disallow: /seo/") });
    expect(fx!.hits).not.toContain("/seo/x");
  });

  it("pages a run with get_run", async () => {
    const r = await call("get_run", { run_id: listRun, offset: 10, limit: 5 });
    expect(r.rows).toHaveLength(2);
    expect(r.next_offset).toBeNull();
  });

  it("extracts detail pages from a previous run's URLs", async () => {
    const urls = (
      await call("get_run", { run_id: listRun, limit: 500 })
    ).rows.map((r: Record<string, string>) => r.title_url);
    const r = await call("scrape", {
      mode: "details",
      urls,
      concurrency: 3,
      browser: "headless",
    });
    expect(r).toMatchObject({ status: "completed", row_count: 12 });
    expect(r.rows[0]).toMatchObject({ type: "Product", currency: "USD", _status: "ok", _http_status: 200 });
    expect(r.quality).toEqual({ ok: 12 });
  });

  it("exports csv", async () => {
    const r = await call("export_run", { run_id: listRun, format: "csv" });
    expect(readFileSync(r.path, "utf8").trim().split("\r\n")).toHaveLength(13);
  });

  it("get_run and export_run take a view of the run: where, sort, columns (the run stays as it is)", async () => {
    const titles = ((await call("get_run", { run_id: listRun, limit: 500 })).rows as Record<string, string>[]).map((x) => x.title);
    const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare; // text sorts in natural order, case ignored
    const r = await call("get_run", { run_id: listRun, where: `title != '${titles[0]}'`, sort: [{ by: "title", desc: true }], columns: ["title", "title_url"], limit: 3 });
    expect(r).toMatchObject({ row_count: 12, matched: 11, next_offset: 3, columns: ["title", "title_url"] });
    expect(r.rows.map((x: Record<string, string>) => x.title)).toEqual(titles.slice(1).sort(natural).reverse().slice(0, 3));
    expect(Object.keys(r.rows[0])).toEqual(["title", "title_url"]);
    await expect(call("get_run", { run_id: listRun, where: "nope > 1" })).rejects.toThrow(/where: no column nope — columns: /);
    await expect(call("get_run", { run_id: listRun, where: "title = 'x'" })).rejects.toThrow(/bad where/);
    const e = await call("export_run", { run_id: listRun, format: "csv", columns: ["title"], sort: [{ by: "title" }], path: "view.csv" });
    expect(readFileSync(e.path, "utf8").replace(/^﻿/, "").trim().split("\r\n")).toEqual(["title", ...[...titles].sort(natural)]);
    await expect(call("export_run", { run_id: listRun, sink: "hook", where: "title != 'x'" })).rejects.toThrow(/a sink gets every row of the run: write the view to a file instead/);
  });

  it("explains invalid pagination", async () => {
    await expect(
      call("scrape", {
        url: `${base}/list?page=1`,
        pagination: { method: "navigate" },
        browser: "headless",
      }),
    ).rejects.toThrow(/next_css/);
  });
});

describe("recipes over MCP (headless)", () => {
  let catalog = "";

  it("saves an agent-style recipe and runs it; its sinks get the rows", async () => {
    const { recipe } = await call("save_recipe", {
      name: "Catalog",
      mode: "list",
      start: { urls: [`${base}/catalog`] },
      item: "div.card-item.col",
      key: "title_url",
      browser: "headless",
      sinks: ["hook", { type: "csv" }],
    });
    catalog = recipe.id;
    const r = await call("run_recipe", { id: catalog });
    expect(r).toMatchObject({
      status: "completed",
      row_count: 4,
      recipe_id: catalog,
    });
    expect(r.sink_errors).toBeUndefined();
    const hook = fx!.hooks.at(-1)!;
    const ts = String(hook.headers["x-hasat-timestamp"]);
    expect(Math.abs(Number(ts) - Date.now() / 1000)).toBeLessThan(300);
    expect(hook.headers["x-hasat-signature"]).toBe(
      `sha256=${createHmac("sha256", "e2e-secret").update(`${ts}.${hook.body}`).digest("hex")}`,
    );
    expect(JSON.parse(hook.body)).toMatchObject({
      run_id: r.run_id,
      offset: 0,
      total: 4,
    });
    expect(
      readdirSync(join(home, "exports")).some((f) =>
        /^catalog-.*\.csv$/.test(f),
      ),
    ).toBe(true);
  });

  it("diffs the recipe's last two runs after the page changed", async () => {
    fx!.setVersion(2);
    expect(await call("run_recipe", { id: catalog })).toMatchObject({
      status: "completed",
      row_count: 4,
    });
    const d = await call("diff_runs", { recipe_id: catalog });
    expect(d.counts).toEqual({ added: 1, removed: 1, changed: 1, unkeyed: 0 });
    expect(d.added[0].title_url).toMatch(/\/product\/5$/);
    expect(d.removed[0].title_url).toMatch(/\/product\/1$/);
    expect(d.changed[0]).toMatchObject({
      key: expect.stringMatching(/\/product\/3$/),
      changes: { price: { from: "$103.00", to: "$999.00" } },
    });
  });

  it("imports an Ultimate Web Scraper recipe and runs it", async () => {
    const legacy = {
      kind: "ultimate-web-scraper/recipe",
      schemaVersion: 1,
      id: "rcp_e2e_legacy",
      name: "Legacy list",
      toolType: "listExtractor",
      context: { url: `${base}/list?page=1` },
      automation: {
        runnerType: "listExtractor",
        actions: [
          {
            type: "EXTRACT_LIST",
            extractionMethod: "automatic",
            allSelectors: [{ type: "selector", value: "div.grid" }],
            selector: "div.grid",
          },
          {
            type: "LOAD_MORE",
            method: "navigate",
            attempts: -1,
            buttonSelectors: [
              '//a[normalize-space(string())="›"]',
              { type: "selector", value: "a[rel=next]" },
            ],
            navigationDelay: 300,
            pageLoadDelay: 300,
            contentLoadDelay: 300,
          },
        ],
      },
    };
    const { recipe } = await call("import_recipe", {
      json: JSON.stringify(legacy),
    });
    expect(recipe).toMatchObject({
      id: "rcp_e2e_legacy",
      mode: "list",
      list: { fields: "auto" },
      pagination: { method: "navigate" },
    });
    expect(
      await call("run_recipe", { id: recipe.id, browser: "headless" }),
    ).toMatchObject({ status: "completed", row_count: 12 });
  });

  it("refuses legacy parts it cannot run, listing them", async () => {
    const bad = {
      kind: "ultimate-web-scraper/recipe",
      schemaVersion: 1,
      name: "x",
      context: { url: `${base}/list` },
      automation: {
        actions: [
          {
            type: "EXTRACT_LIST",
            allSelectors: [{ type: "selector", value: "div.grid" }],
          },
          { type: "LOAD_MORE", method: "event" },
          { type: "EXTRACT_PAGES_EMAIL" },
        ],
      },
    };
    await expect(call("import_recipe", { json: bad })).rejects.toThrow(
      /LOAD_MORE method "event".*EXTRACT_PAGES_EMAIL/,
    );
  });

  it("runs a recipe on its schedule", async () => {
    const { recipe } = await call("save_recipe", {
      name: "Every 2 s",
      mode: "list",
      start: { urls: [`${base}/catalog`] },
      browser: "headless",
      schedule: { cron: "*/2 * * * * *", enabled: true },
    });
    const done = (runs: { recipe_id?: string; status: string }[]) =>
      runs.some((r) => r.recipe_id === recipe.id && r.status === "completed");
    let runs: { recipe_id?: string; status: string }[] = [];
    for (let i = 0; i < 60 && !done(runs); i++) {
      await new Promise((r) => setTimeout(r, 500));
      runs = (await call("list_runs", {})).runs;
    }
    await call("save_recipe", {
      ...recipe,
      schedule: { cron: "*/2 * * * * *", enabled: false },
    });
    expect(done(runs)).toBe(true);
  });
});

describe("capture and discovery over MCP (headless)", () => {
  it("captures a page's JSON API and scrapes it in api mode", async () => {
    const c = await call("capture_api", { url: `${base}/spa`, actions: [{ type: "scroll" }], browser: "headless" });
    expect(c.endpoints[0]).toMatchObject({ url_pattern: `${base}/api/items`, method: "GET", count: 2, items_path: "$.data.items", item_count: 4, fields: ["id", "name", "price", "meta"] });
    expect(c.endpoints[0].sample).toBeUndefined(); // a summary unless detail / endpoint
    const ep = c.endpoints[0];
    const r = await call("scrape", {
      mode: "api",
      url: `${base}/spa`,
      api: { url_pattern: ep.url_pattern, items_path: ep.items_path },
      pagination: { method: "scroll", max_pages: 3 },
      browser: "headless",
    });
    expect(r).toMatchObject({ status: "completed", row_count: 12 });
    expect(r.rows[0]).toMatchObject({ id: 1, name: "Item 1", price: 11, "meta.sku": "SKU-1" }); // JSON types kept
    expect(r.column_types).toMatchObject({ id: "number", price: "number" });
  });

  it("api mode with a wrong items_path fails saying which path holds the list", async () => {
    const r = await call("scrape", { mode: "api", url: `${base}/spa`, api: { url_pattern: `${base}/api/items`, items_path: "$.items" }, browser: "headless" });
    expect(r).toMatchObject({ status: "failed", error: expect.stringContaining("try items_path $.data.items") });
  });

  it("discovers URLs from the sitemap index", async () => {
    const r = await call("discover_urls", { url: `${base}/list`, source: "sitemap", pattern: "/product/" });
    expect(r).toMatchObject({ count: 12, tree: { "/product": 12 } });
    expect(r.next_offset).toBeUndefined(); // 12 urls fit
    expect((await call("get_run", { run_id: r.run_id, limit: 500 })).rows).toHaveLength(12); // a run like a crawl
    expect(r.sitemaps).toEqual([`${base}/sitemap_index.xml`, `${base}/sitemap-products.xml`, `${base}/sitemap-pages.xml`]);
  });

  it("discovers URLs by crawling same-origin links", async () => {
    // depth 2 from list page 1: products 1–4 (linked from it) and 5–8 (from list page 2, opened at depth 1)
    const r = await call("discover_urls", { url: `${base}/list?page=1`, source: "crawl", depth: 2, pattern: "/product/\\d+$", browser: "headless", wait_seconds: 120 });
    expect(r).toMatchObject({ status: "completed", count: 8, tree: { "/product": 8 } });
  });
});

describe("mode json over MCP (headless)", () => {
  let models = "";
  it("a JSON URL's items as rows; a long cell is cut in the answer, whole in get_run with max_cell_chars 0 and in export_run", async () => {
    const r = await call("scrape", { mode: "json", url: `${base}/api/v1/models`, json: { items_path: "$.data" }, browser: "headless" });
    expect(r).toMatchObject({ status: "completed", row_count: 30 });
    expect(r.columns).toEqual(expect.arrayContaining(["slug", "model_type", "elo", "elo_video", "benchmark_data.categories"])); // every shape's fields
    expect(r.source_url).toBe(`${base}/api/v1/models`); // the one URL every row came from, named once on the answer
    const llm = r.rows.find((x: Record<string, unknown>) => x.model_type === "llm");
    expect(llm).toMatchObject({ open_weights: false, "benchmark_data.evaluations.artificial_analysis_intelligence_index": 21.5, "pricing.output": 0.3 }); // typed, opened to its own column
    expect(r.column_types).toMatchObject({ "benchmark_data.evaluations.artificial_analysis_intelligence_index": "number", open_weights: "boolean", elo: "number" });
    expect(llm["benchmark_data.categories"]).toMatch(/…\(\+\d+\)$/);
    models = r.run_id;
    expect(r.shape_groups.map((g: { key: string; count: number }) => `${g.key}:${g.count}`)).toEqual(["model_type=llm:12", "model_type=image:12", "model_type=video:6"]);
    expect(r.hint).toContain(`json.filter "$.model_type == 'llm'"`);
    const whole = await call("get_run", { run_id: models, limit: 1, max_cell_chars: 0, max_response_chars: 0 });
    expect(whole.rows[0]["benchmark_data.categories"].length).toBeGreaterThan(3000);
    const e = await call("export_run", { run_id: models, format: "json" });
    expect((JSON.parse(readFileSync(e.path, "utf8")) as Record<string, string>[])[0]["benchmark_data.categories"]).toBe(whole.rows[0]["benchmark_data.categories"]);
  });

  it("a URL template over the models run: every slug's providers, 429s retried, the slug on each row", async () => {
    const r = await call("scrape", {
      mode: "json",
      json: { url_template: `${base}/stats/throughput?permaslug={slug}`, items_path: "$.data.providers" },
      urls_from: { run_id: models },
      browser: "headless",
      wait_seconds: 120,
    });
    expect(r).toMatchObject({ status: "completed", row_count: 90 });
    expect(r.quality).toBeUndefined(); // no URL failed
    expect(r.rows[0]).toMatchObject({ slug: "lab1/model-1", provider: "provider-0", _source_url: `${base}/stats/throughput?permaslug=lab1%2Fmodel-1` });
  });

  it("filter and fields: only the LLMs, picked columns typed; a fan-out over them makes 12 requests", async () => {
    const llms = await call("scrape", {
      mode: "json",
      url: `${base}/api/v1/models`,
      json: { items_path: "$.data", filter: "$.model_type == 'llm'", fields: [{ name: "slug", path: "$.slug" }, { name: "intel", path: "$.benchmark_data.evaluations.artificial_analysis_intelligence_index" }] },
      browser: "headless",
    });
    expect(llms).toMatchObject({ status: "completed", row_count: 12, column_types: { intel: "number" } });
    expect(llms.rows[0]).toEqual({ slug: "lab1/model-1", intel: 21.5 });
    expect(llms.source_url).toBe(`${base}/api/v1/models`);
    const stats = await call("scrape", { mode: "json", json: { url_template: `${base}/stats/throughput?permaslug={slug}`, items_path: "$.data.providers" }, urls_from: { run_id: llms.run_id }, browser: "headless", wait_seconds: 120 });
    expect(stats).toMatchObject({ status: "completed", row_count: 36 });
  });

  it("capture_api on a model page: the stats endpoint first with its query and page param, plumbing hidden; next_call and fan_out run as given", async () => {
    const slug = LLMS.map((m) => m.slug).find((x) => !throughput(x).throttled)!; // a page whose first stats request is answered
    const c = await call("capture_api", { url: `${base}/models/${slug}`, browser: "headless" });
    const ep = c.endpoints[0];
    expect(ep).toMatchObject({ url_pattern: `${base}/stats/throughput`, query_params: { permaslug: slug }, page_params: ["permaslug"], items_path: "$.data.providers" });
    expect(c.hidden_noise).toBeGreaterThanOrEqual(3); // client, environment, initialize, newsletter
    const one = await call("scrape", { ...ep.next_call.args, browser: "headless" });
    expect(one).toMatchObject({ status: "completed", row_count: 3 });
    const src = await call("scrape", { mode: "json", url: `${base}/api/v1/models`, json: { items_path: "$.data", filter: "$.model_type == 'llm'", fields: [{ name: "permaslug", path: "$.slug" }] }, browser: "headless" });
    const all = await call("scrape", { mode: "json", json: { url_template: ep.fan_out.url_template, items_path: ep.fan_out.items_path }, urls_from: { run_id: src.run_id }, browser: "headless", wait_seconds: 120 });
    expect(all).toMatchObject({ status: "completed", row_count: 36 });
  });

  it("a wrong parameter: every URL is an http_error row with the body's reason, and the run is failed", async () => {
    const r = await call("scrape", { mode: "json", json: { url_template: `${base}/stats/throughput?slug={slug}` }, urls_from: { run_id: models }, browser: "headless", wait_seconds: 120 });
    expect(r).toMatchObject({ status: "failed", row_count: 30, quality: { http_error: 30 }, error: expect.stringContaining("permaslug is required") });
    expect(r.hint).toMatch(/^30 URLs failed/);
  });

  it("recipes chain: a json recipe takes its URLs from another recipe's last run", async () => {
    const { recipe: m } = await call("save_recipe", { name: "models", mode: "json", start: { urls: [`${base}/api/v1/models`] }, json: { itemsPath: "$.data" } });
    expect(await call("run_recipe", { id: m.id, browser: "headless" })).toMatchObject({ status: "completed", row_count: 30 });
    const { recipe: st } = await call("save_recipe", { name: "stats", mode: "json", json: { urlTemplate: `${base}/stats/throughput?permaslug={slug}`, itemsPath: "$.data.providers" }, urlsFrom: { recipeId: m.id } });
    expect(await call("run_recipe", { id: st.id, browser: "headless", wait_seconds: 120 })).toMatchObject({ status: "completed", row_count: 90 });
  });

  it("text mode on a JSON URL points at mode json", async () => {
    const r = await call("scrape", { mode: "text", urls: [`${base}/api/v1/models`], browser: "headless" });
    expect(r).toMatchObject({ status: "failed", error: expect.stringContaining("use scrape mode json") });
    expect(r.rows[0]._status).toBe("unsupported_format");
  });

  it("one table in five calls: models, two series fan-outs cut to their last day, joined, exported", async () => {
    const models = await call("scrape", {
      mode: "json",
      url: `${base}/api/v1/models`,
      json: { items_path: "$.data", filter: "$.model_type == 'llm'", fields: [{ name: "permaslug", path: "$.slug" }, { name: "price_out", path: "$.pricing.output" }, { name: "intel", path: "$.benchmark_data.evaluations.artificial_analysis_intelligence_index" }] },
      browser: "headless",
    });
    const last = (metric: string) => ({
      by: "permaslug",
      last: "x",
      columns: [{ name: `${metric}_median`, of: "y", fn: "median" }, { name: `${metric}_best`, of: "y", fn: metric === "latency" ? "min" : "max" }],
    });
    const fan = (metric: string) => ({
      mode: "json",
      json: { url_template: `${base}/stats/series?permaslug={permaslug}&metric=${metric}`, items_path: "$.data" },
      urls_from: { run_id: models.run_id },
      aggregate: last(metric),
      browser: "headless",
      wait_seconds: 120,
    });
    const tps = await call("scrape", fan("throughput"));
    expect(tps).toMatchObject({ status: "completed", row_count: 12 });
    const table = await call("scrape", {
      ...fan("latency"),
      join: [{ run_id: models.run_id, on: { permaslug: "permaslug" }, columns: ["price_out", "intel"] }, { run_id: tps.run_id, on: { permaslug: "permaslug" }, columns: ["throughput_median", "throughput_best"] }],
    });
    expect(table).toMatchObject({ status: "completed", row_count: 12, join: [{ matched: 12, unmatched: 0, duplicate_keys: 0 }, { matched: 12, unmatched: 0, duplicate_keys: 0 }] });
    expect(JSON.stringify(table).length).toBeLessThanOrEqual(24_000);
    const m = LLMS[0];
    const lastTps = Object.values(series(m.slug, "throughput").at(-1)!.y);
    const lastLat = Object.values(series(m.slug, "latency").at(-1)!.y);
    expect(table.rows.find((r: { permaslug: string }) => r.permaslug === m.slug)).toMatchObject({
      x: "2026-10-22",
      price_out: m.pricing.output,
      intel: 21.5,
      throughput_best: Math.max(...lastTps),
      latency_best: Math.min(...lastLat),
    });
    const e = await call("export_run", { run_id: table.run_id, format: "csv" });
    expect(readFileSync(e.path, "utf8").split("\n")[0]).toContain("throughput_median");
  });

  it("one table with mode join: models once, two fan-outs started without waiting, one join call that waits for them", async () => {
    const models = await call("scrape", {
      mode: "json",
      url: `${base}/api/v1/models`,
      json: { items_path: "$.data", filter: "$.model_type == 'llm'", fields: [{ name: "permaslug", path: "$.slug" }, { name: "price_out", path: "$.pricing.output" }] },
      browser: "headless",
    });
    const fan = (metric: string) =>
      call("scrape", {
        mode: "json",
        json: { url_template: `${base}/stats/series?permaslug={permaslug}&metric=${metric}`, items_path: "$.data" },
        urls_from: { run_id: models.run_id },
        aggregate: { by: "permaslug", last: "x", columns: [{ name: `${metric}_best`, of: "y", fn: metric === "latency" ? "min" : "max" }] },
        browser: "headless",
        wait_seconds: 0,
      });
    const tps = await fan("throughput");
    const lat = await fan("latency");
    const table = await call("scrape", {
      mode: "join",
      base: { run_id: models.run_id },
      join: [
        { run_id: tps.run_id, on: { permaslug: "permaslug" }, columns: ["throughput_best"] },
        { run_id: lat.run_id, on: { permaslug: "permaslug" }, columns: ["latency_best"] },
      ],
      wait_seconds: 120,
    });
    expect(table).toMatchObject({ status: "completed", mode: "join", browser: "none", row_count: models.row_count, join: [{ matched: 12, unmatched: 0 }, { matched: 12, unmatched: 0 }] });
    const m = LLMS[0];
    expect(table.rows.find((r: { permaslug: string }) => r.permaslug === m.slug)).toMatchObject({
      price_out: m.pricing.output,
      throughput_best: Math.max(...Object.values(series(m.slug, "throughput").at(-1)!.y)),
      latency_best: Math.min(...Object.values(series(m.slug, "latency").at(-1)!.y)),
    });
  });

  it("recipes chain the table: models → series (urlsFrom) with aggregate and join (recipeId)", async () => {
    const { recipe: m } = await call("save_recipe", {
      name: "llms",
      mode: "json",
      start: { urls: [`${base}/api/v1/models`] },
      json: { itemsPath: "$.data", filter: "$.model_type == 'llm'", fields: [{ name: "permaslug", path: "$.slug" }, { name: "price_out", path: "$.pricing.output" }] },
    });
    await call("run_recipe", { id: m.id, browser: "headless" });
    const { recipe: t } = await call("save_recipe", {
      name: "throughput table",
      mode: "json",
      json: { urlTemplate: `${base}/stats/series?permaslug={permaslug}&metric=throughput`, itemsPath: "$.data" },
      urlsFrom: { recipeId: m.id },
      aggregate: { by: "permaslug", last: "x", columns: [{ name: "best", of: "y", fn: "max" }] },
      join: [{ recipeId: m.id, on: { permaslug: "permaslug" } }],
      key: "permaslug",
    });
    const r = await call("run_recipe", { id: t.id, browser: "headless", wait_seconds: 120 });
    expect(r).toMatchObject({ status: "completed", row_count: 12, join: [{ matched: 12, unmatched: 0 }] });
    expect(r.columns).toEqual(expect.arrayContaining(["permaslug", "best", "price_out"]));
  });
});

describe("embedded data and the capture verdict over MCP (headless)", () => {
  for (const [path, pattern, rows] of [
    ["/ssr/next", "embedded:next_data", 12],
    ["/ssr/app", "embedded:next_f/5", 12],
    ["/ssr/jsonld", "embedded:ld_json/0", 10],
    ["/ssr/script-json", "embedded:json/__NUXT_DATA__", 8],
  ] as const)
    it(`${path}: the data is embedded — the verdict says so and the embedded next_call gives its ${rows} rows`, async () => {
      const c = await call("capture_api", { url: `${base}${path}`, browser: "headless" });
      expect(c).toMatchObject({ verdict: "embedded_has_content", embedded: [expect.objectContaining({ url_pattern: pattern, item_count: rows })] });
      const r = await call("scrape", { ...c.embedded[0].next_call.args, browser: "headless" });
      expect(r).toMatchObject({ status: "completed", row_count: rows });
    });

  it("a response over 1 MB: response_skipped names it, and mode json reads it", async () => {
    const c = await call("capture_api", { url: `${base}/feed`, browser: "headless" });
    expect(c).toMatchObject({ verdict: "response_skipped", skipped: { too_large: 1, largest: `${base}/api/feed` } });
    const r = await call("scrape", { mode: "json", url: c.skipped.largest, json: { items_path: "$.posts", fields: [{ name: "id", path: "$.id" }] }, browser: "headless", wait_seconds: 120 });
    expect(r).toMatchObject({ status: "completed", row_count: 2000 });
  });

  it("details on a page whose JSON-LD is an ItemList: the empty row says how to read the list", async () => {
    const r = await call("scrape", { mode: "details", urls: [`${base}/ssr/jsonld`], browser: "headless", max_cell_chars: 0 });
    expect(r.rows[0]._warning).toContain('url_pattern: "embedded:ld_json/0", items_path: "$.itemListElement"');
  });
});

describe("robots.txt over MCP (headless)", () => {
  it("a page robots.txt disallows is not opened: its row is robots_disallowed, the run says so; respect_robots false opens it", async () => {
    const r = await call("scrape", { mode: "text", urls: [`${base}/seo/x`, `${base}/article`], browser: "headless" });
    expect(r.rows.find((x: Record<string, unknown>) => x._url === `${base}/seo/x`)).toMatchObject({ _status: "robots_disallowed", _error: expect.stringContaining("Disallow: /seo/") });
    expect(r.robots).toBe("1 of 2 pages disallowed by robots.txt — their rows have _status robots_disallowed");
    expect(fx!.hits).not.toContain("/seo/x");
    const off = await call("scrape", { mode: "text", urls: [`${base}/seo/x`], browser: "headless", respect_robots: false });
    expect(off).toMatchObject({ status: "completed", robots: "not checked (respect_robots: false)" });
    expect(fx!.hits).toContain("/seo/x");
  });

  it("a single-page job on a disallowed path fails at once, naming the rule and the opt-out", async () => {
    await expect(call("capture_api", { url: `${base}/seo/x`, browser: "headless" })).rejects.toThrow(/robots\.txt disallows \/seo\/x \(Disallow: \/seo\/\) — pass respect_robots: false/);
    const list = await call("scrape", { url: `${base}/seo/`, browser: "headless" });
    expect(list).toMatchObject({ status: "failed", robots: "disallowed: /seo/ (Disallow: /seo/)" });
  });

  it("discover_urls says it followed robots.txt", async () => {
    const r = await call("discover_urls", { url: `${base}/list`, source: "sitemap" });
    expect(r.robots).toBe("allowed"); // the fixture's sitemaps list no /seo/ page
  });
});

/** The three lines the /echo-page fixture shows (its navigation request, the request its script makes, what its script reads from navigator), parsed. */
const pageLines = (text: string) =>
  Object.fromEntries([...text.matchAll(/^(navigation|request|script): (\{.*\})$/gm)].map((m) => [m[1], JSON.parse(m[2])])) as Record<"navigation" | "request" | "script", any>;

describe("the headless browser's identity over MCP", () => {
  /** What a site sees: no Headless in the user agent, nor in any client hint, whichever request carries them. */
  const clean = (h: Record<string, unknown>, where: string) => {
    expect(h["user-agent"], `${where}: user-agent`).toMatch(/ Chrome\/\d+[\d.]* Safari\//);
    for (const [k, v] of Object.entries(h)) if (k === "user-agent" || k.startsWith("sec-ch-ua")) expect(String(v), `${where}: ${k}`).not.toMatch(/headless/i);
  };

  it("json mode (fetched from the extension's service worker) carries a user agent without Headless", async () => {
    const r = await call("scrape", { mode: "json", url: `${base}/echo-headers`, browser: "headless" });
    expect(r).toMatchObject({ status: "completed", row_count: 1 });
    const h = Object.fromEntries(Object.entries(r.rows[0]).filter(([k]) => k.startsWith("headers.")).map(([k, v]) => [k.slice(8), v]));
    clean(h, "service worker fetch");
    expect(h["accept-language"], "service worker fetch: accept-language").toMatch(/^en-US\b/); // not the OS locale
  });

  it("a page's navigation, the request it makes and what its scripts read from navigator say Chrome, not HeadlessChrome", async () => {
    const r = await call("scrape", { mode: "text", urls: [`${base}/echo-page`], browser: "headless", max_cell_chars: 0 });
    const lines = pageLines(r.rows[0].text);
    clean(lines.navigation, "page navigation");
    clean(lines.request, "page request");
    expect(lines.navigation["sec-ch-ua"]).toMatch(/Chromium/); // the brands are still sent, as Chromium
    expect(lines.script.userAgent).toBe(lines.navigation["user-agent"]); // one identity everywhere
    expect(JSON.stringify(lines.script.brands)).not.toMatch(/headless/i);
  });

  it("speaks en-US whatever the OS locale is: Accept-Language of the navigation and of the request, navigator.language(s)", async () => {
    const r = await call("scrape", { mode: "text", urls: [`${base}/echo-page`], browser: "headless", max_cell_chars: 0 });
    const lines = pageLines(r.rows[0].text);
    expect(lines.navigation["accept-language"]).toMatch(/^en-US\b/);
    expect(lines.request["accept-language"]).toMatch(/^en-US\b/);
    expect(lines.script.language).toBe("en-US");
    expect(lines.script.languages).toEqual(["en-US", "en"]); // as a real Chrome lists them
  });
});

describe("HASAT_HEADLESS_LANG over MCP (a second daemon)", () => {
  const home2 = mkdtempSync(join(tmpdir(), "s61-lang-e2e-"));
  let port2 = 0;
  const client2 = new Client({ name: "e2e-lang", version: "0" });

  beforeAll(async () => {
    port2 = await freePort();
    const env = { ...process.env, HASAT_HOME: home2, HASAT_PORT: String(port2), HASAT_HEADLESS_LANG: "de-DE" } as Record<string, string>;
    await client2.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, "mcp"], env }));
  });

  afterAll(async () => {
    const token = readFileSync(join(home2, "token"), "utf8").trim();
    await fetch(`http://127.0.0.1:${port2}/api/shutdown`, { method: "POST", headers: { authorization: `Bearer ${token}` } }).catch(() => {});
    await client2.close();
    for (let i = 0; i < 50 && (await fetch(`http://127.0.0.1:${port2}/health`).then(() => true, () => false)); i++) await new Promise((r) => setTimeout(r, 100));
    rmSync(home2, { recursive: true, force: true, maxRetries: 5 });
  });

  it("a daemon started with HASAT_HEADLESS_LANG=de-DE browses in German, in the navigation, the page's own request and navigator", async () => {
    const r = await client2.callTool({ name: "scrape", arguments: { mode: "text", urls: [`${base}/echo-page`], browser: "headless", max_cell_chars: 0 } });
    const rows = JSON.parse((r.content as { text: string }[])[0].text).rows;
    const lines = pageLines(rows[0].text);
    expect(lines.navigation["accept-language"]).toMatch(/^de-DE\b/);
    expect(lines.request["accept-language"]).toMatch(/^de-DE\b/);
    expect(lines.script.language).toBe("de-DE");
    expect(lines.script.languages).toEqual(["de-DE", "de"]);
  });
});

describe("phase-4 tools over MCP (headless)", () => {
  it("contacts: obfuscated emails and profiles from sub-pages, the logout link never opened", async () => {
    const r = await call("scrape", { mode: "contacts", urls: [`${base}/company`], browser: "headless", wait_seconds: 120 });
    expect(r).toMatchObject({ status: "completed", row_count: 1 });
    const row = r.rows[0];
    expect(row.emails.split("; ").sort()).toEqual(["ceo@company.test", "info@company.test", "sales@company.test"]);
    expect(row).toMatchObject({ _url: `${base}/company`, linkedin: "https://www.linkedin.com/company/acme-co", twitter: "https://x.com/acme_co", facebook: "", pages_scanned: "6" }); // + the fixture's nav: /, /a, /b
    expect(fx!.hits).toContain("/company/team");
    expect(fx!.hits).not.toContain("/company/logout");
  });

  it("text: the article without navigation and share blocks, with word count, metadata and a status", async () => {
    const r = await call("scrape", { mode: "text", urls: [`${base}/article`], browser: "headless" });
    expect(r.rows[0]).toMatchObject({ _url: `${base}/article`, title: "An article", description: "An article about text", word_count: 17 });
    expect(r.rows[0].text).toBe("# Readable text\n\nThe first paragraph has exactly ten words in it, see.\n\nThe second paragraph is short.");
    // 17 words on a page that shows little more: partial, with the thin-page warning
    expect(r.rows[0]).toMatchObject({ _status: "partial", _warning: expect.stringMatching(/little text/), _http_status: 200, _final_url: `${base}/article` });
    expect(Number.isNaN(Date.parse(r.rows[0]._fetched_at))).toBe(false);
  });

  it("text: a 404 is http_error, not content; a run of only failed pages is failed", async () => {
    const r = await call("scrape", { mode: "text", urls: [`${base}/missing`], browser: "headless" });
    expect(r).toMatchObject({ status: "failed", error: "HTTP 404", quality: { http_error: 1 } });
    expect(r.rows[0]).toMatchObject({ _status: "http_error", _error: "HTTP 404", _http_status: 404 });
    expect(r.rows[0].text).toBeUndefined();
  });

  it("text: a mixed run is completed, with quality and a hint", async () => {
    const r = await call("scrape", { mode: "text", urls: [`${base}/article`, `${base}/missing`], browser: "headless" });
    expect(r).toMatchObject({ status: "completed", quality: { partial: 1, http_error: 1 }, hint: expect.stringMatching(/^2 of 2 pages/) });
  });

  it("images: rows for img, lazy data-src, CSS background and og:image; export_run images_dir downloads them", async () => {
    const r = await call("scrape", { mode: "images", urls: [`${base}/gallery`], browser: "headless" });
    expect(r.rows.map((x: Record<string, string>) => x.url).sort()).toEqual(["a", "b", "bg", "og"].map((n) => `${base}/img/${n}.png`));
    expect(r.rows[0]).toMatchObject({ page: `${base}/gallery`, width: "1", height: "1", group: "1x1", size: "icon" });
    const e = await call("export_run", { run_id: r.run_id, format: "images_dir", template: "{index}-{name}" });
    const dir = e.result.split(" → ")[1];
    expect(e.result).toBe(`4 images → ${dir}`);
    expect(readdirSync(dir).sort()).toEqual(["1-a.png", "2-b.png", "3-bg.png", "4-og.png"]);
  });
});

describe("shopify and maps over MCP (headless)", () => {
  it("shopify: products.json + detail pass as Shopify import rows, in-stock variants only", async () => {
    const r = await call("scrape", { mode: "shopify", url: `${base}/`, shopify: { detailPass: true, inStockOnly: true }, browser: "headless" });
    expect(r).toMatchObject({ status: "completed", row_count: 5 });
    expect(r.columns.slice(0, 3)).toEqual(["Handle", "Title", "Body (HTML)"]);
    // shoe-1: two variants and its third image; shoe-2's second variant is out of stock
    expect(r.rows.map((x: Record<string, string>) => `${x.Handle}|${x["Variant SKU"]}|${x["Image Position"]}`)).toEqual(["shoe-1|P1-1|1", "shoe-1|P1-2|2", "shoe-1||3", "shoe-2|P2-1|1", "shoe-3|P3-1|1"]);
    expect(r.rows[0]).toMatchObject({ Title: "Shoe 1", "Variant Barcode": "40011", "Image Src": "https://cdn.shop.test/1a.jpg", "Variant Price": "19.00" });
  });

  it("maps: scrolls the results feed to its end and extracts every place (a static look-alike — live Google Maps is not tested)", async () => {
    const r = await call("scrape", { mode: "maps", url: `${base}/maps/search/cafes`, browser: "headless", wait_seconds: 120 });
    expect(r).toMatchObject({ status: "completed", row_count: 5 });
    expect(r.rows[0]).toMatchObject({ name: "Cafe 1", rating: 4.1, review_count: 110, category: "Coffee shop", address: "Street 1, Berlin", latitude: "52.51", longitude: "13.41", phone: "+493012341", website: "https://cafe1.test/" });
  });
});

describe("unblocker over MCP (headless)", () => {
  it("unblocker: rejects the cookie banner and confirms the age gate before extracting", async () => {
    const r = await call("scrape", { mode: "text", urls: [`${base}/blocked/overlays`], unblocker: { minDelayBetweenAttempts: 300 }, browser: "headless", max_cell_chars: 0 }); // the state line ends the text
    expect(r.rows[0].text).toContain("state: consent:rejected age:confirmed");
  });

  it("unblocker: a captcha page without the solver is blocked:recaptcha_v2", async () => {
    const r = await call("scrape", { mode: "text", urls: [`${base}/blocked/captcha`], browser: "headless" });
    expect(r).toMatchObject({ status: "failed", error: "blocked:recaptcha_v2" });
    expect(r.rows[0]).toMatchObject({ _url: `${base}/blocked/captcha`, _error: "blocked:recaptcha_v2", _status: "blocked" });
  });
});

describe("bot checks and sign-in walls over MCP (headless)", () => {
  it("an AWS WAF challenge (202, a script that gets a token and reloads) is waited for: detect_lists finds the list behind it, and li.shot-thumbnail is that list", async () => {
    const r = await call("detect_lists", { url: `${base}/waf/shots`, browser: "headless" });
    expect(r.candidates[0]).toMatchObject({ item: "li.js-thumbnail.shot-thumbnail.shot-thumbnail-container", count: 8 });
    expect(r.hint).toBeUndefined();
    // another page behind the check (its token is per path here): the list run waits for it too, and a css that selects the same items is the list
    const s = await call("scrape", { url: `${base}/waf/search`, item: "li.shot-thumbnail", browser: "headless" });
    expect(s).toMatchObject({ status: "completed", row_count: 8 });
  });

  it("one that never passes: detect_lists says it is the site's bot check and what to try", async () => {
    const r = await call("detect_lists", { url: `${base}/waf/stuck`, browser: "headless" });
    expect(r).toMatchObject({ candidates: [], hint: expect.stringContaining("the page is still the site's bot check (AWS WAF)") });
    expect(r.hint).toContain('browser "chrome"');
    // the same word as a row would carry: a bot check, not an empty page
    expect(r).toMatchObject({ reason: "waf_challenge", next: expect.stringContaining('browser: "chrome"') });
  });

  it("a list that ends at a sign-up wall: the run says pagination stopped there and how to see more", async () => {
    const r = await call("scrape", { url: `${base}/wall`, pagination: { method: "auto" }, browser: "headless" });
    expect(r).toMatchObject({ status: "completed", row_count: 4 });
    expect(r.hint).toContain("pagination stopped at a sign-in wall (login_required)");
    const plain = await call("scrape", { url: `${base}/scroll`, pagination: { method: "scroll" }, browser: "headless" }); // a list that simply ends: no word of a wall
    expect(plain.hint ?? "").not.toContain("sign-in wall");
  });
});

describe("one vocabulary of reasons over MCP (headless)", () => {
  it("each page that is not ok says why in _reason and what to do in _next, reasons counts them; _status, quality and _error stay; a run that failed says run_reason", async () => {
    const urls = [`${base}/article`, `${base}/missing`, `${base}/seo/x`, `${base}/blocked/captcha`];
    const r = await call("scrape", { mode: "text", urls, delay_ms: 0, browser: "headless" });
    expect(r).toMatchObject({ status: "completed", quality: { partial: 1, http_error: 1, robots_disallowed: 1, blocked: 1 }, reasons: { empty: 1, not_found: 1, robots_disallowed: 1, captcha: 1 } });
    const byUrl = Object.fromEntries((r.rows as Record<string, unknown>[]).map((x) => [x._url, x]));
    expect(byUrl[urls[0]]).toMatchObject({ _status: "partial", _reason: "empty", _next: expect.stringContaining("the page loaded without the data") }); // 17 words: the page loaded, little came
    expect(byUrl[urls[1]]).toMatchObject({ _status: "http_error", _error: "HTTP 404", _reason: "not_found", _next: "the URL does not exist (HTTP 404): check it" });
    expect(byUrl[urls[2]]).toMatchObject({ _status: "robots_disallowed", _reason: "robots_disallowed", _next: expect.stringContaining("respect_robots: false with robots_reason only if the user gives permission") });
    expect(byUrl[urls[3]]).toMatchObject({ _status: "blocked", _error: "blocked:recaptcha_v2", _reason: "captcha", _next: expect.stringContaining('browser: "chrome"') });
    const healthy = await call("scrape", { mode: "text", urls: [`${base}/blocked/overlays`], unblocker: { minDelayBetweenAttempts: 300 }, browser: "headless" });
    expect(healthy.rows[0]._status).toBe("ok");
    expect(healthy.rows[0]._reason).toBeUndefined();
    expect(healthy.reasons).toBeUndefined();

    const list = await call("scrape", { url: `${base}/seo/`, browser: "headless" });
    expect(list).toMatchObject({ status: "failed", run_reason: "robots_disallowed", run_next: expect.stringContaining("only if the user gives permission") });
    // a page a captcha guards is no empty page in detect_lists either
    const guarded = await call("detect_lists", { url: `${base}/blocked/captcha`, browser: "headless" });
    expect(guarded).toMatchObject({ candidates: [], reason: "captcha", next: expect.stringContaining("with the user's consent"), hint: expect.stringContaining("guarded by a captcha (recaptcha_v2)") });
  });
});

describe("captcha solver in the user's Chrome (a fake provider)", () => {
  it("solves through the configured provider and injects the token into the page", async () => {
    // a second Chromium with the extension, paired as the user's "chrome" instance, solver configured in its storage
    const ext = fileURLToPath(new URL("../../extension/dist", import.meta.url));
    const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "s61-chrome-")), {
      channel: "chromium",
      headless: true,
      args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
    });
    try {
      const token = readFileSync(join(home, "token"), "utf8").trim();
      const pagePair = await ctx.newPage();
      await pagePair.goto(`chrome-extension://${EXTENSION_ID}/pair.html#token=${token}&port=${port}`);
      await pagePair.evaluate(
        (solver) => (globalThis as unknown as { chrome: { storage: { local: { set(v: object): Promise<void> } } } }).chrome.storage.local.set({ solver }),
        { enabled: true, provider: "2captcha", key: "e2e-key", endpoint: `${base}/solver` },
      );
      const connected = async () => ((await (await fetch(`http://127.0.0.1:${port}/health`, { headers: { authorization: `Bearer ${token}` } })).json()) as { instances: { kind: string }[] }).instances.some((i) => i.kind === "chrome");
      for (let i = 0; i < 50 && !(await connected()); i++) await new Promise((r) => setTimeout(r, 200));
      const r = await call("scrape", { mode: "text", urls: [`${base}/blocked/captcha`], browser: "chrome", wait_seconds: 120 });
      expect(r.rows[0]._error).toBeUndefined();
      expect(r.rows[0].text).toContain("solved:E2E-TOKEN");
      expect(fx!.solverTasks).toEqual([{ clientKey: "e2e-key", task: { type: "RecaptchaV2TaskProxyless", websiteURL: `${base}/blocked/captcha`, websiteKey: "e2e-sitekey" } }]);
    } finally {
      await ctx.close();
    }
  });
});
