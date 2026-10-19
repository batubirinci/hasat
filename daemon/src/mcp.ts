import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Config } from "./config";
import { detectShape, exportShape, getRunShape, listRunsShape, runIdShape, scrapeShape } from "./schemas";

const healthy = (cfg: Config) =>
  fetch(`http://127.0.0.1:${cfg.port}/health`, { signal: AbortSignal.timeout(1000) })
    .then((r) => r.ok)
    .catch(() => false);

/** Starts `scraper61 daemon` in the background when it is not running (it outlives this MCP session). */
async function ensureDaemon(cfg: Config) {
  if (await healthy(cfg)) return;
  spawn(process.execPath, [fileURLToPath(import.meta.url), "daemon"], { detached: true, stdio: "ignore", env: process.env }).unref();
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 200));
    if (await healthy(cfg)) return;
  }
  throw new Error(`scraper61 daemon did not start on port ${cfg.port}`);
}

export async function runMcp(cfg: Config) {
  const server = new McpServer({ name: "scraper61", version: "0.2.0" });
  const call = async (tool: string, args: unknown) => {
    try {
      await ensureDaemon(cfg);
      const r = await fetch(`http://127.0.0.1:${cfg.port}/api/${tool}`, {
        method: "POST",
        headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
        body: JSON.stringify(args),
      });
      const body = (await r.json()) as { error?: string };
      if (!r.ok) return { isError: true, content: [{ type: "text" as const, text: body.error ?? `HTTP ${r.status}` }] };
      return { content: [{ type: "text" as const, text: JSON.stringify(body, null, 2) }] };
    } catch (e) {
      return { isError: true, content: [{ type: "text" as const, text: e instanceof Error ? e.message : String(e) }] };
    }
  };

  server.tool(
    "detect_lists",
    "Open a page in the browser and find the repeating lists on it (products, search results, table rows…). Returns up to 5 candidates ranked best-first, each with its item signature, container selector, item count, auto-detected field names and 3 sample rows. Pass the chosen candidate's item (and index) to scrape.",
    detectShape,
    (a) => call("detect_lists", a),
  );
  server.tool(
    "scrape",
    'Extract data. mode "list": the list on url — pass item (and candidate) from detect_lists; without them the best list is used, optionally across pages — pagination.method "auto" finds a next/load-more control and falls back to infinite scroll. Fields are auto-detected unless you pass fields [{name, css, attr?}] (CSS relative to each item). mode "details": visit urls (e.g. a *_url column of a previous run from get_run) and extract schema.org/JSON-LD (actions ["json_ld"], default), "page_metadata", "phone", and/or fields with page-level CSS. Returns the run_id quickly: waits up to wait_seconds (default 25, max 240) and returns status, row_count and the first 20 rows; longer runs continue — poll get_run with the run_id (list_runs finds it again).',
    scrapeShape,
    (a) => call("scrape", a),
  );
  server.tool(
    "get_run",
    "Status, progress and a page of rows of a run (offset/limit, limit ≤ 500; a page stops at ~1 MB and says truncated: true). next_offset is null on the last page.",
    getRunShape,
    (a) => call("get_run", a),
  );
  server.tool("list_runs", "The latest 20 runs, newest first: run_id, status, row_count, started_at, mode and url. Use it to find a run_id again.", listRunsShape, (a) => call("list_runs", a));
  server.tool("cancel_run", "Stop a running run. It ends as cancelled and keeps the rows collected so far; poll get_run for the final status.", runIdShape, (a) => call("cancel_run", a));
  server.tool(
    "export_run",
    "Write all rows of a run to a file: csv (UTF-8 BOM, formula-safe), json, jsonl or xlsx. Files go to ~/.scraper61/exports/: path is an optional file name (no folders, must end with .<format>, default <run_id>.<format>); an existing file is never overwritten.",
    exportShape,
    (a) => call("export_run", a),
  );

  await server.connect(new StdioServerTransport());
}
