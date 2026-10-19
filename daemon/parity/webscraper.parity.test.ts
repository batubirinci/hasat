import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Parity with Ultimate Web Scraper on the webscraper.io test sites (spec §10): every laptops list has 117 items.
const CLI = join(process.cwd(), "daemon/dist/cli.mjs");
const RECIPES = join(process.cwd(), "skill/recipes");
const SITE = "https://webscraper.io/test-sites/e-commerce";
const LAPTOPS = 117;
const home = mkdtempSync(join(tmpdir(), "s61-parity-"));
const port = 19000 + Math.floor(Math.random() * 1000);
const client = new Client({ name: "parity", version: "0" });
const timings: [scenario: string, rows: number, seconds: number][] = [];
type Row = Record<string, unknown>;

async function call(name: string, args: Record<string, unknown>) {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { text: string }[])[0].text;
  if (r.isError) throw new Error(text);
  return JSON.parse(text);
}

/** Polls get_run until the run has ended, then reads every row page by page. */
async function finish(runId: string) {
  let run = await call("get_run", { run_id: runId, limit: 1 });
  while (run.status === "running") {
    await new Promise((r) => setTimeout(r, 2000));
    run = await call("get_run", { run_id: runId, limit: 1 });
  }
  const rows: Row[] = [];
  for (let offset: number | null = 0; offset !== null; ) {
    const page = await call("get_run", { run_id: runId, offset, limit: 500 });
    rows.push(...page.rows);
    offset = page.next_offset;
  }
  return { run, rows };
}

async function timed(scenario: string, start: () => Promise<{ run_id: string }>) {
  const t = Date.now();
  const result = await finish((await start()).run_id);
  timings.push([scenario, result.rows.length, Math.round((Date.now() - t) / 1000)]);
  return result;
}

const importRecipe = async (file: string) => (await call("import_recipe", { json: readFileSync(join(RECIPES, file), "utf8") })).recipe;

beforeAll(async () => {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [CLI, "mcp"],
      env: { ...process.env, SCRAPER61_HOME: home, SCRAPER61_PORT: String(port) } as Record<string, string>,
    }),
  );
});

afterAll(async () => {
  console.log(`\n| Scenario | Rows | Seconds |\n|---|---|---|\n${timings.map(([s, n, t]) => `| ${s} | ${n} | ${t} |`).join("\n")}\n`);
  try {
    const token = readFileSync(join(home, "token"), "utf8").trim();
    await fetch(`http://127.0.0.1:${port}/api/shutdown`, { method: "POST", headers: { authorization: `Bearer ${token}` } }).catch(() => {});
    await client.close();
    for (let i = 0; i < 50 && (await fetch(`http://127.0.0.1:${port}/health`).then(() => true, () => false)); i++) await new Promise((r) => setTimeout(r, 100));
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
});

describe("parity on webscraper.io (headless, network)", () => {
  let productUrls: string[] = [];
  const needUrls = () => {
    if (productUrls.length !== LAPTOPS) throw new Error("needs the product URLs from the static list test");
    return productUrls;
  };

  it("list, next-page links (static, 20 pages): 117 items", async () => {
    const { run, rows } = await timed("List, next page (static, 20 pages)", () =>
      call("scrape", { url: `${SITE}/static/computers/laptops`, pagination: { method: "auto" }, browser: "headless", wait_seconds: 5 }),
    );
    expect(run.status).toBe("completed");
    expect(rows).toHaveLength(LAPTOPS);
    productUrls = [...new Set(rows.map((r) => String(r.name_url)))];
    expect(productUrls).toHaveLength(LAPTOPS);
  });

  it("list, infinite scroll: 117 items", async () => {
    const { run, rows } = await timed("List, auto-scroll (scroll)", () =>
      call("scrape", { url: `${SITE}/scroll/computers/laptops`, pagination: { method: "scroll" }, browser: "headless", wait_seconds: 5 }),
    );
    expect(run.status).toBe("completed");
    expect(rows).toHaveLength(LAPTOPS);
  });

  it("list, load more: 117 items", async () => {
    const { run, rows } = await timed("List, load more (more)", () =>
      call("scrape", { url: `${SITE}/more/computers/laptops`, pagination: { method: "auto" }, browser: "headless", wait_seconds: 5 }),
    );
    expect(run.status).toBe("completed");
    expect(rows).toHaveLength(LAPTOPS);
  });

  it("details over the 117 product URLs: 117/117 with name and price", async () => {
    const urls = needUrls();
    const { run, rows } = await timed("Details, 117 product URLs (json_ld, 3 tabs)", () =>
      call("scrape", { mode: "details", urls, browser: "headless", wait_seconds: 5 }),
    );
    expect(run.status).toBe("completed");
    expect(rows).toHaveLength(LAPTOPS);
    expect(rows.filter((r) => r._error)).toEqual([]);
    expect(rows.filter((r) => !r.name || !r.price)).toEqual([]);
  });

  it("example recipes: paginated list and infinite scroll give 117 items with their key column", async () => {
    for (const [file, scenario] of [
      ["paginated-list.recipe.json", "Recipe: paginated-list"],
      ["infinite-scroll.recipe.json", "Recipe: infinite-scroll"],
    ]) {
      const recipe = await importRecipe(file);
      const { run, rows } = await timed(scenario, () => call("run_recipe", { id: recipe.id, browser: "headless", wait_seconds: 5 }));
      expect(run.status, file).toBe("completed");
      expect(run.sink_errors, file).toBeUndefined();
      expect(rows, file).toHaveLength(LAPTOPS);
      expect(rows[0], file).toHaveProperty(recipe.key);
    }
  });

  it("example recipe: details chain over 5 product URLs", async () => {
    const urls = needUrls().slice(0, 5);
    const recipe = await importRecipe("details-chain.recipe.json");
    const { run, rows } = await timed("Recipe: details-chain (5 URLs)", () =>
      call("run_recipe", { id: recipe.id, urls, browser: "headless", wait_seconds: 5 }),
    );
    expect(run.status).toBe("completed");
    expect(rows).toHaveLength(5);
    expect(rows.filter((r) => r._error)).toEqual([]);
    expect(rows.map((r) => String(r._url)).sort()).toEqual([...urls].sort());
  });
});
