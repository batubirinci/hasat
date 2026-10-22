import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Config } from "./config";
import { recipeObject } from "./recipe";
import { captureShape, detectShape, diffShape, discoverShape, exportShape, getRunShape, importShape, listRunsShape, recipeIdShape, runIdShape, runRecipeShape, scrapeShape } from "./schemas";

/** The name the daemon on the port gives in /health ("" from a scraper61 daemon); null when none answers. */
const health = (cfg: Config) =>
  fetch(`http://127.0.0.1:${cfg.port}/health`, { signal: AbortSignal.timeout(1000) })
    .then(async (r) => {
      const b = (await r.json()) as { ok?: unknown; name?: unknown };
      return r.ok && b.ok === true ? String(b.name ?? "") : null;
    })
    .catch(() => null);

/** Starts `hasat daemon` in the background when it is not running (it outlives this MCP session). */
export async function ensureDaemon(cfg: Config) {
  const name = await health(cfg);
  if (name === "hasat") return;
  const cli = fileURLToPath(import.meta.url);
  // its token is ours (the token file moved with the data dir), so our stop stops it
  if (name !== null) throw new Error(`an older scraper61 daemon is running on port ${cfg.port} — run \`node ${cli} stop\` (or \`hasat stop\`) and retry`);
  spawn(process.execPath, [cli, "daemon"], { detached: true, stdio: "ignore", env: process.env }).unref();
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 200));
    if ((await health(cfg)) === "hasat") return;
  }
  throw new Error(`Hasat daemon did not start on port ${cfg.port}`);
}

export async function runMcp(cfg: Config) {
  const server = new McpServer({ name: "hasat", version: "1.0.0" });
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
      return { content: [{ type: "text" as const, text: JSON.stringify(body) }] };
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
    'Extract data. mode "list": the list on url — pass item (and candidate) from detect_lists; without them the best list is used, optionally across pages — pagination.method "auto" finds a next/load-more control and falls back to infinite scroll. Fields are auto-detected unless you pass fields [{name, css, attr?}] (CSS relative to each item). mode "details": visit urls (e.g. a *_url column of a previous run from get_run) and extract schema.org/JSON-LD (actions ["json_ld"], default), "page_metadata", "phone", and/or fields with page-level CSS. mode "api": the items of the JSON responses the page at url fetches — pass api {url_pattern, items_path} from capture_api; pagination (e.g. "scroll") triggers more requests. mode "json": GET JSON URLs directly, no page — url / urls, or json.url_template with {column} slots filled from each row of urls_from {run_id | recipe_id} (e.g. a stats API per slug of an earlier run); the items at json.items_path (default: the largest array of objects) become rows, each with the template\'s values and _source_url; concurrency (default 4), delay_ms (default 250), json.retries (429 / 5xx, Retry-After honoured); a failed URL is a row with _status and _error (the start of the response body names a missing parameter). api and json take filter (keep items: "$.model_type == \'llm\' && $.price < 1") and fields (columns by JSONPath, typed: [{name: "intel", path: "$.benchmark_data.evaluations.index"}]); without fields nested objects open into a.b.c columns. Cells keep their JSON type; column_types lists the columns that are not text. When an api / json run mixes item shapes, shape_groups says so ({key: "model_type=llm", count, columns only that shape fills}) and the hint gives the filter that keeps one. An api run that makes no rows fails saying why (no response matched — what the page called; or the list is at another items_path). urls_from also gives details / text / contacts / images their urls (column, default "url", e.g. a discover_urls run). mode "contacts": emails (plain, obfuscated, mailto) and social profile links of urls and their sub-pages (contacts {maxDepth, maxLinksPerPage, stayOnDomain, platforms, customPatterns, domainFilters}), one row per url. mode "text": the main text, word count and metadata of urls (text {cleanText, removeAds, removeNavigation, includeMetadata}). mode "images": every image of urls, one row each (url, width, height, alt, page, group, size, source) — export_run format "images_dir" downloads them. mode "shopify": url = a Shopify store; its products as Shopify product-import CSV rows, one per variant (shopify {detailPass, inStockOnly, collections}). mode "maps": url = a Google Maps search URL; one row per place (name, rating, review_count, category, address, latitude, longitude, phone, website, hours, images). Blockers (cookie banners, popups, captchas) are handled per the unblocker policy; a page that stays blocked becomes a row with _error "blocked:<category>". Hasat follows robots.txt (respect_robots: false only when the user takes responsibility): a page it disallows is not opened — a row with _status robots_disallowed, or a single-page job (list, api, capture, Maps place pages) fails at once — and the run says robots: "allowed" | "N of M pages disallowed…" | "disallowed: <path> (<rule>)". Rows of details, text and contacts carry _status (ok, partial, empty, http_error, blocked, robots_disallowed, unsupported_format, error), _warning (partial / empty: what and what to try) or _error, _http_status, _final_url and _fetched_at; the run quality counts them. Returns the run_id quickly: waits up to wait_seconds (default 25, max 240) and returns status, row_count and the first preview_rows (default 10) rows; longer runs continue — poll get_run with the run_id (list_runs finds it again). Answers stay under ~24,000 characters (max_response_chars): string cells are cut at 200 characters to …(+N), N = the characters left out (max_cell_chars: 0 for whole cells; export_run always writes them whole), and rows past the budget move to next_offset.',
    scrapeShape,
    (a) => call("scrape", a),
  );
  server.tool(
    "get_run",
    "Status, progress and a page of rows of a run (offset/limit, limit ≤ 500; a page cut short says truncated: true). next_offset is null on the last page. Answers stay under ~24,000 characters (max_response_chars): string cells are cut at 200 characters to …(+N), N = the characters left out (max_cell_chars: 0 for whole cells; export_run always writes them whole), and rows past the budget move to next_offset. cells_cut counts the cut cells. quality counts the rows of details, text and contacts runs by _status; a run whose every page failed is failed.",
    getRunShape,
    (a) => call("get_run", a),
  );
  server.tool(
    "list_runs",
    "Runs newest first, 20 at a time: run_id, status, source (mcp, recipe, schedule), row_count, started_at, finished_at, mode, url and the recipe. offset/limit page through them (limit ≤ 200), total says how many there are; recipe_id lists one recipe's runs. Use it to find a run_id again.",
    listRunsShape,
    (a) => call("list_runs", a),
  );
  server.tool("cancel_run", "Stop a running run. It ends as cancelled and keeps the rows collected so far; poll get_run for the final status.", runIdShape, (a) => call("cancel_run", a));
  server.tool(
    "export_run",
    "Write all rows of a run to a file: csv (UTF-8 BOM, formula-safe), json, jsonl or xlsx. Files go to ~/.hasat/exports/: path is an optional file name (no folders, must end with .<format>, default <run_id>.<format>); an existing file is never overwritten. format images_dir (an images run): downloads its images into a new folder there, named by template (default {index}-{name}). Or pass sink (a name from ~/.hasat/config.json) to deliver the rows there, e.g. again after sink_errors (sqlite and postgres skip rows they already have; webhook posts again; sheets: a retry appends again).",
    exportShape,
    (a) => call("export_run", a),
  );

  server.tool(
    "save_recipe",
    'Save a recipe (create, or replace by id) that the daemon can run now (run_recipe) and on a schedule. mode "list": start.urls = [the page] and either item/candidate from detect_lists (+ optional fields [{name, css, attr?}] and pagination {method: "auto"}) or a list picked in the side panel. mode "details": details.steps or fields; the urls may also be given to run_recipe. modes "contacts", "images", "text" take start.urls (or urls at run time) and their options object like scrape; mode "json": start.urls, or json {urlTemplate, itemsPath} with urlsFrom {recipeId, column?} — the URLs come from that recipe\'s last completed run at every run (a scheduled chain); "shopify" and "maps" take one start url. unblocker = a per-recipe blocker policy. key = the column that identifies an item (for diff_runs). schedule = {cron, enabled} (5 fields, or 6 with seconds first). sinks = names from ~/.hasat/config.json (webhook, postgres, sheets: their secrets live only there) or inline files {type: "csv"|"json"|"jsonl"|"xlsx"|"sqlite"} written to ~/.hasat/exports. Returns the recipe with its id, plus warnings.',
    recipeObject.shape,
    (a) => call("save_recipe", a),
  );
  server.tool("list_recipes", "All saved recipes: id, name, mode, start url, key, schedule, sinks and the last run.", {}, (a) => call("list_recipes", a));
  server.tool("get_recipe", "The full recipe JSON by id.", recipeIdShape, (a) => call("get_recipe", a));
  server.tool("delete_recipe", "Delete a recipe and its schedule; its runs are kept.", recipeIdShape, (a) => call("delete_recipe", a));
  server.tool(
    "import_recipe",
    'Import a recipe file and save it: Hasat (kind "hasat/recipe", or "scraper61/recipe" from before the rename) or Ultimate Web Scraper v1 (kind "ultimate-web-scraper/recipe": list extractor with scroll / next page / load more, page extractor with json_ld / page_metadata / phone / google_maps, email & social, text and Google Maps extractors). Returns the recipe and warnings; parts it cannot convert are listed in the error.',
    importShape,
    (a) => call("import_recipe", a),
  );
  server.tool(
    "run_recipe",
    "Run a saved recipe now, in the recipe's browser (default auto) or the one given. urls replaces start.urls for this run. Waits up to wait_seconds (default 25) like scrape and answers like it (preview_rows, cut cells), then poll get_run. When the run ends its rows go to the recipe's sinks; failures show as sink_errors on the run.",
    runRecipeShape,
    (a) => call("run_recipe", a),
  );

  server.tool(
    "diff_runs",
    "Compare two runs by a key column: added and removed rows, and changed rows with field-level from → to; a column only one run has is listed once in columns_added / columns_removed instead of as a change of every row. Pass recipe_id for its last two completed runs, or run_a (older) and run_b; key defaults to the recipe's key. _fetched_at, _warning and _duplicate_of are ignored. Lists are cut at limit (default 100) and to fit ~24,000 characters (truncated: true), long values to 200 characters (max_cell_chars 0 / max_response_chars 0 for all of it); counts are complete.",
    diffShape,
    (a) => call("diff_runs", a),
  );

  server.tool(
    "capture_api",
    'Open a page and record the JSON responses it fetches (fetch and XHR, ≤ 1 MB each, ≤ 200) and the data it embeds for its scripts (__NEXT_DATA__, the app router\'s RSC data, application/json scripts, JSON-LD: the embedded list, url_pattern "embedded:…", read by scrape mode api like a response), optionally after actions (scroll, click css, wait ms). It answers first a verdict with a suggestion: api_has_content, embedded_has_content, response_skipped (a response over 1 MB was not kept: skipped.largest names it — read it with mode json), content_in_dom (use list / text / details) or no_content_seen. Returns endpoints grouped by url_pattern (numeric/uuid path segments → :id, no query), each summarised: method, count, status, items_path (the largest array of objects, e.g. $.data.items), item_count, its field names, query_params (credentials as <masked>), varying_params, page_params (query values taken from the page URL: they change with the page) and page_text_match (0–1, how much of the page\'s text the response holds; endpoints are ranked by it and by items). Each endpoint has next_call — a scrape call to run as is — and, when its query follows the page, fan_out: a json.url_template to fetch it for every value of a run\'s column. Sign-in, analytics, feature-flag and newsletter calls are hidden (hidden_noise counts them; include_noise: true lists them). detail: true, or endpoint: <url_pattern> for one, adds item_shape and 2 flattened sample items (cells cut at 200 characters). Then call scrape with mode "api" and api {url_pattern, items_path}. Use it for SPAs whose DOM is empty or hard to select.',
    captureShape,
    (a) => call("capture_api", a),
  );

  server.tool(
    "discover_urls",
    'Find a site\'s URLs. source "sitemap": robots.txt Sitemap: lines and /sitemap.xml, sitemap indexes followed (not .gz); max default 1000. source "crawl": the browser follows same-origin links breadth-first up to depth hops (1–2), max default 200 (≤ 500); it is a run (run_id) that waits up to wait_seconds (default 25). pattern = a regex filter. Returns a run_id, count, a tree of counts by first path segment and urls — the first that fit ~24,000 characters; next_offset says where get_run on the run_id continues. Feed the urls to scrape mode "details".',
    discoverShape,
    (a) => call("discover_urls", a),
  );

  await server.connect(new StdioServerTransport());
}
