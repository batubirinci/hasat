import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixtureServer } from "./fixtures";

const CLI = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const home = mkdtempSync(join(tmpdir(), "s61-e2e-"));
const port = 17000 + Math.floor(Math.random() * 2000);
let base = "";
let stopFixtures: () => Promise<void> = async () => {};
const client = new Client({ name: "e2e", version: "0" });

async function call(name: string, args: Record<string, unknown>) {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { text: string }[])[0].text;
  if (r.isError) throw new Error(text);
  return JSON.parse(text);
}

beforeAll(async () => {
  ({ base, close: stopFixtures } = await fixtureServer());
  const env = { ...process.env, SCRAPER61_HOME: home, SCRAPER61_PORT: String(port) } as Record<string, string>;
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, "mcp"], env }));
});

afterAll(async () => {
  const token = readFileSync(join(home, "token"), "utf8").trim();
  await fetch(`http://127.0.0.1:${port}/api/shutdown`, { method: "POST", headers: { authorization: `Bearer ${token}` } }).catch(() => {});
  await client.close();
  await stopFixtures();
  // the daemon closes Chromium after answering: wait until it is gone before deleting its profile
  for (let i = 0; i < 50 && (await fetch(`http://127.0.0.1:${port}/health`).then(() => true, () => false)); i++) await new Promise((r) => setTimeout(r, 100));
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

describe("scraper61 over MCP (headless)", () => {
  let listRun = "";
  let item = "";

  it("exposes the six tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["cancel_run", "detect_lists", "export_run", "get_run", "list_runs", "scrape"]);
  });

  it("detects the product list", async () => {
    const r = await call("detect_lists", { url: `${base}/list?page=1`, browser: "headless" });
    expect(r.candidates[0]).toMatchObject({ index: 0, count: 4, item: "div.card-item.col", container: expect.any(String) });
    item = r.candidates[0].item;
    expect(r.candidates[0].fields).toEqual(expect.arrayContaining(["price", "title", "title_url"]));
  });

  it("follows next-page links with pagination auto", async () => {
    const r = await call("scrape", { url: `${base}/list?page=1`, item, pagination: { method: "auto" }, browser: "headless" });
    expect(r).toMatchObject({ status: "completed", row_count: 12 });
    listRun = r.run_id;
  });

  it("loads an infinite-scroll list", async () => {
    expect(await call("scrape", { url: `${base}/scroll`, pagination: { method: "scroll" }, browser: "headless" })).toMatchObject({ status: "completed", row_count: 12 });
  });

  it("clicks load more with pagination auto", async () => {
    expect(await call("scrape", { url: `${base}/more`, pagination: { method: "auto" }, browser: "headless" })).toMatchObject({ status: "completed", row_count: 12 });
  });

  it("pages a run with get_run", async () => {
    const r = await call("get_run", { run_id: listRun, offset: 10, limit: 5 });
    expect(r.rows).toHaveLength(2);
    expect(r.next_offset).toBeNull();
  });

  it("extracts detail pages from a previous run's URLs", async () => {
    const urls = (await call("get_run", { run_id: listRun, limit: 500 })).rows.map((r: Record<string, string>) => r.title_url);
    const r = await call("scrape", { mode: "details", urls, concurrency: 3, browser: "headless" });
    expect(r).toMatchObject({ status: "completed", row_count: 12 });
    expect(r.rows[0]).toMatchObject({ type: "Product", currency: "USD" });
  });

  it("exports csv", async () => {
    const r = await call("export_run", { run_id: listRun, format: "csv" });
    expect(readFileSync(r.path, "utf8").trim().split("\r\n")).toHaveLength(13);
  });

  it("explains invalid pagination", async () => {
    await expect(call("scrape", { url: `${base}/list?page=1`, pagination: { method: "navigate" }, browser: "headless" })).rejects.toThrow(/next_css/);
  });
});
