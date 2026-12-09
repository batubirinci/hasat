import { spawn } from "node:child_process";
import { request } from "node:http";
import { connect as connectPort } from "node:net";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { DAEMON_CALL_TIMEOUT_MS } from "@hasat/shared";
import { mcpKey, signRoots, type Config, type SignedArgs } from "./config";
import { recipePatchShape } from "./recipe";
import {
  captureShape,
  detectShape,
  diffShape,
  discoverShape,
  exportShape,
  getRunShape,
  importShape,
  listRunsShape,
  mcpCaptureShape,
  mcpDetectShape,
  mcpDiffShape,
  mcpDiscoverShape,
  mcpExportShape,
  mcpGetRunShape,
  mcpHelpShape,
  mcpImportShape,
  mcpListRunsShape,
  mcpReadShape,
  mcpRecipeIdShape,
  mcpRunIdShape,
  mcpRunRecipeShape,
  mcpSaveRecipeShape,
  mcpScrapeShape,
  recipeIdShape,
  runIdShape,
  runRecipeShape,
  scrapeShape,
  type HelpTopic,
} from "./schemas";

/** The daemon on the port: the name it gives in /health ("" from a scraper61 daemon) and its boot id; "other" when another program answers; null when nothing answers in time. */
const health = (cfg: Config) =>
  fetch(`http://127.0.0.1:${cfg.port}/health`, { signal: AbortSignal.timeout(1000) })
    .then(async (r) => {
      const b = (await r.json().catch(() => ({}))) as { ok?: unknown; name?: unknown; boot?: unknown };
      return r.ok && b.ok === true ? { name: String(b.name ?? ""), boot: String(b.boot ?? "") } : ("other" as const);
    })
    .catch(() => null);

/** True when something accepts TCP on the port (a daemon that is not answering /health, or another program). */
const portTaken = (port: number) =>
  new Promise<boolean>((resolve) => {
    const s = connectPort({ host: "127.0.0.1", port });
    const done = (open: boolean) => {
      s.removeAllListeners();
      s.destroy();
      resolve(open);
    };
    s.setTimeout(500, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });

const portBusy = (port: number, cli: string) =>
  new Error(`port ${port} is in use — is another Hasat daemon running? (run \`node ${cli} stop\` or \`hasat stop\` in the Hasat folder)`);

/**
 * Tells the daemon this MCP process is connected, and says goodbye once when its stdin closes. A daemon with another boot id
 * (stopped and started again meanwhile) is told again: it has not counted this process. told = the boot id that answered the hello;
 * the goodbye names it, so a daemon that did not count this process does not uncount another.
 */
let told: string | undefined;
let asking: string | undefined;
let hooked = false;
function registerMcp(cfg: Config, boot: string) {
  if (!hooked) {
    hooked = true;
    const bye = () => {
      if (!told) return;
      const counted = told;
      told = undefined;
      void post(cfg, "mcp_bye", JSON.stringify({ boot: counted }), 5_000).catch(() => {});
    };
    process.stdin.once("end", bye);
    process.stdin.once("close", bye);
  }
  if (told === boot || asking === boot) return;
  asking = boot;
  void post(cfg, "mcp_hello", "{}", 5_000)
    .then(() => void (told = boot))
    .catch(() => {})
    .finally(() => void (asking = undefined));
}

/** Waits up to 10 s for something on the port to answer /health (a busy daemon answers late); null if nothing does. */
async function answering(cfg: Config) {
  for (let i = 0; i < 50; i++) {
    const h = await health(cfg);
    if (h) return h;
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

/** Starts `hasat daemon` in the background when it is not running (it outlives this MCP session, then idles out). */
export async function ensureDaemon(cfg: Config) {
  const cli = fileURLToPath(import.meta.url);
  let h = await health(cfg);
  // a port held by something that did not answer in time may be our daemon in a long synchronous step: it is waited for, never told to stop
  if (!h && (await portTaken(cfg.port))) h = (await answering(cfg)) ?? "other";
  if (h === "other") throw portBusy(cfg.port, cli);
  if (h?.name === "hasat") return registerMcp(cfg, h.boot);
  // its token is ours (the token file moved with the data dir), so our stop stops it
  if (h) throw new Error(`an older scraper61 daemon is running on port ${cfg.port} — run \`node ${cli} stop\` (or \`hasat stop\`) and retry`);
  spawn(process.execPath, [cli, "daemon"], { detached: true, stdio: "ignore", env: process.env }).unref();
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 200));
    const up = await health(cfg);
    if (up && up !== "other" && up.name === "hasat") return registerMcp(cfg, up.boot);
  }
  if (await portTaken(cfg.port)) throw portBusy(cfg.port, cli);
  throw new Error(`Hasat daemon did not start on port ${cfg.port}`);
}

/** What withProgress needs of a tool handler's extra (the SDK's RequestHandlerExtra has it): the client's progress token, if it sent one, and the way to notify. */
type Notifier = {
  _meta?: { progressToken?: string | number };
  sendNotification(n: { method: "notifications/progress"; params: { progressToken: string | number; progress: number; message?: string } }): Promise<void>;
};

/**
 * Runs a long call and, when the client asked for progress (it sent a progressToken), tells it every everyMs that the call is still working —
 * a client that sees nothing for a minute gives up, and detect_lists / capture_api can take 2 to 5 minutes against a slow site. Stops with the call.
 */
export async function withProgress<T>(extra: Notifier, what: string, run: () => Promise<T>, everyMs = 10_000): Promise<T> {
  const token = extra._meta?.progressToken;
  if (token === undefined) return run();
  const t0 = Date.now();
  let n = 0;
  const timer = setInterval(() => {
    extra.sendNotification({ method: "notifications/progress", params: { progressToken: token, progress: ++n, message: `${what} (${Math.round((Date.now() - t0) / 1000)} s)` } }).catch(() => {}); // a closed client must not break the call
  }, everyMs);
  try {
    return await run();
  } finally {
    clearInterval(timer);
  }
}

/** POST body to the daemon's /api/<tool>. node:http, not fetch: fetch's own 300 s wait for response headers would end a long call silently; this one ends at timeoutMs, saying so. */
function post(cfg: Config, tool: string, body: string, timeoutMs: number): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port: cfg.port, path: `/api/${tool}`, method: "POST", headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json", "content-length": Buffer.byteLength(body) } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", reject);
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`the Hasat daemon did not answer within ${Math.round(timeoutMs / 1000)} s`))); // the daemon says nothing until it is done: idle time is waiting time
    req.on("error", reject);
    req.end(body);
  });
}

/** On-demand topic reference returned by hasat_help (zero idle token tax). */
const HELP_DOCS: Record<Exclude<HelpTopic, "all">, string> = {
  modes: [
    "scrape modes:",
    "- list: url or urls/urls_from; pass detect_lists use {item, candidate}; pagination {method: auto|scroll|navigate|click_button|none, next_css?, max_pages?}; fields replaces auto columns, fields_add appends.",
    "- details: urls or urls_from; default actions ['json_ld'] (+ 'page_metadata', 'phone') or page CSS fields.",
    "- api: url + api {url_pattern, items_path, fields?, filter?} from capture_api.",
    "- json: direct JSON/CSV/XML GET; url/urls or urls_from + json {items_path?, url_template?, fields?, filter?, retries?}.",
    "- contacts: urls; contacts {emails, social, platforms?, customPatterns?: [{name, pattern}], maxDepth, maxLinksPerPage, stayOnDomain, domainFilters?}.",
    "- images: urls; images {min_width?, largest_only?, exclude?: ['avatar','icon']}; export_run format 'images_dir'.",
    "- text: urls; text {cleanText, removeAds, removeNavigation, includeMetadata}.",
    "- shopify: store url; shopify {detailPass?, inStockOnly?, collections?}.",
    "- maps: https://www.google.com/maps/search/<word>/@lat,lng,zoomz.",
    "- join: base {run_id|recipe_id} + join [{run_id|recipe_id, on, columns?, prefix?, pick?}], no page opened.",
  ].join("\n"),
  recipes: [
    "save_recipe uses camelCase fields (patch by id; omit to keep, null to remove):",
    "  url/urls -> start: {urls}; max_items/concurrency/delay_ms/timeout_seconds -> options: {maxItems, concurrency, delayMs, timeoutMs};",
    "  pagination.next_css/max_pages -> pagination: {method, nextCss, maxPages};",
    "  api.url_pattern/items_path -> api: {urlPattern, itemsPath, fields?, filter?};",
    "  json.items_path/url_template -> json: {itemsPath, urlTemplate, fields?, filter?, retries?};",
    "  urls_from -> urlsFrom: {recipeId, column?}; join -> join: [{recipeId, on, columns?, prefix?, pick?}];",
    "  base -> base: {recipeId}; images -> images: {minWidth, largestOnly, exclude};",
    "  actions -> details: {steps: [{kind:'action', action}]}; use_session -> requiresSession; clean -> cleaning: false | {...};",
    "  respect_robots/robots_reason -> respectRobots/robotsReason; schedule: {cron, enabled}; key: '<id_col>'.",
  ].join("\n"),
  sinks: [
    "sinks (save_recipe.sinks / export_run.sink):",
    "- Named sinks live in ~/.hasat/config.json (webhook, postgres, sheets); never put secrets in a recipe.",
    "- Inline file sinks: {type: 'csv'|'json'|'jsonl'|'xlsx'|'sqlite'} or {type: 'images_dir', template?}.",
    "- export_run writes to ~/.hasat/exports/ or an allowed dir (config.json export_dirs or client roots).",
  ].join("\n"),
  filters: [
    "View & JSONPath syntax:",
    "- where: 'rating > 6.5 && year >= 2000' (ops: == != > >= < <= joined by &&; ['col name'] for spaces; == '' or == null for blank).",
    "- sort: [{by: 'col', desc?: true}] (numerals as numbers, text natural order, blanks last).",
    "- columns: ['col1', 'col2'] (includes _ columns by name).",
    "- JSONPath (api/json fields & filter): $.a.b, $['a b'], $.a[0], $.a[?(@.k=='v')].",
  ].join("\n"),
  join: [
    "aggregate & join:",
    "- aggregate: {by: 'col', last?: 'date_or_num', columns: [{name, of, fn: 'min'|'max'|'median'|'count'}]}.",
    "- join: [{run_id|recipe_id, on: {leftCol: 'rightCol'}, columns?, prefix?, pick?: {max:'col'}|{min:'col'}}].",
    "- Only mode 'join' waits for still-running sources (up to 30 min); other modes read recipe_id's last completed run.",
  ].join("\n"),
  blockers: [
    "unblocker & _reason codes:",
    "- unblocker: {<category>: 'handle'|'warn'|'error', maxBlockersToProcess?, minDelayBetweenAttempts?}.",
    "- Categories: consent_banner, age_verification, newsletter_popup, other_popup, country_chooser, cloudflare_turnstile, waf_challenge, recaptcha_v2, hcaptcha, recaptcha_v3, datadome, custom_captcha.",
    "- _reason codes: robots_disallowed, robots_unreachable, site_unreachable, waf_challenge, captcha, login_required, rate_limited, timeout, http_error, not_found, empty, unsupported_format, error.",
  ].join("\n"),
  pagination: [
    "pagination:",
    "- method: 'auto' (rel=next / aria-label next / Next / Load more, else scroll), 'scroll', 'navigate', 'click_button', 'none'.",
    "- navigate & click_button require next_css (recipe: nextCss). Stops at max_pages or repeated page.",
  ].join("\n"),
  cli: [
    "CLI commands (direct stdout, zero disk round-trip unless --out is passed):",
    "  hasat read <url> [--format md|json|text] [--section <q>] [--cursor <n>] [--max-chars <n>] [--persist] [--no-browser]",
    "  hasat fetch <url> [--items-path <p>] [--filter <f>]",
    "  hasat list <url> [--max-pages <n>] [--max-items <n>] [--where <expr>] [--columns <c1,c2>]",
    "  hasat api <url> [--detail] [--endpoint <pat>]",
    "  hasat sitemap <url> [--pattern <re>] [--max <n>]",
    "  hasat doctor [--json]",
  ].join("\n"),
};

export function getHelpText(topic?: HelpTopic): string {
  if (!topic || topic === "all") {
    return Object.entries(HELP_DOCS)
      .map(([k, v]) => `[${k}]\n${v}`)
      .join("\n\n");
  }
  return HELP_DOCS[topic];
}

function hintTopicForTool(tool: string): HelpTopic {
  if (tool === "save_recipe" || tool === "import_recipe" || tool === "run_recipe") return "recipes";
  if (tool === "export_run") return "sinks";
  if (tool === "get_run" || tool === "diff_runs") return "filters";
  return "modes";
}

/** Told to every client when it connects (MCP instructions, not part of tools/list): the rules no one tool description carries. */
const INSTRUCTIONS = `Hasat reads web pages and keeps persisted runs.
- Use \`read\` for single-page docs/articles/JSON or quick bounded list previews (ephemeral by default; pass persist: true for run_id).
- Before multi-page scrapes, try small and show columns: max_items 20, max_urls 3 (json and a list over urls only), or pagination.max_pages 2.
- Check quality, warnings, _reason and _next: follow _next; never report blocked, captcha or sign-in pages as empty.
- browser "chrome", use_session and respect_robots false (with robots_reason) require user permission.
- Call hasat_help {topic} for detailed mode, recipe, sink or filter schemas.`;

/** The MCP server with its tools; progressMs = how often a long tool tells the client it is working, callTimeoutMs = how long a call to the daemon may take (shared DAEMON_CALL_TIMEOUT_MS: above every hub wait). */
export function buildServer(
  cfg: Config,
  {
    progressMs = 10_000,
    callTimeoutMs = DAEMON_CALL_TIMEOUT_MS,
    verboseSchemas = process.env.HASAT_LEGACY_VERBOSE_SCHEMAS === "1",
  }: { progressMs?: number; callTimeoutMs?: number; verboseSchemas?: boolean } = {},
) {
  const server = new McpServer({ name: "hasat", version: "1.1.0" }, { instructions: INSTRUCTIONS });
  const call = async (tool: string, args: unknown) => {
    try {
      await ensureDaemon(cfg);
      const r = await post(cfg, tool, JSON.stringify(args), callTimeoutMs);
      const body = JSON.parse(r.text) as { error?: string };
      if (r.status < 200 || r.status >= 300) {
        const msg = body.error ?? `HTTP ${r.status}`;
        const hint = r.status === 400 ? ` (call hasat_help {topic: "${hintTopicForTool(tool)}"} for valid fields)` : "";
        return { isError: true, content: [{ type: "text" as const, text: `${msg}${hint}` }] };
      }
      return { content: [{ type: "text" as const, text: JSON.stringify(body) }] };
    } catch (e) {
      return { isError: true, content: [{ type: "text" as const, text: e instanceof Error ? e.message : String(e) }] };
    }
  };

  server.tool(
    "read",
    "Single-intent extraction: auto-routes docs/PDF/JSON/API or bounded list preview (default max_items 20, max_pages 2, returning other_candidates). Supports section/cursor chunking and ephemeral reads (persist: true saves run_id).",
    mcpReadShape,
    (a) => call("read", a),
  );

  server.tool(
    "hasat_help",
    "On-demand schema and usage guide by topic (modes, recipes, sinks, filters, join, blockers, pagination, cli, all).",
    mcpHelpShape,
    async (a) => ({ content: [{ type: "text" as const, text: getHelpText(a.topic) }] }),
  );

  server.tool(
    "detect_lists",
    "Find repeating lists on a page (up to 5 candidates with use {item, candidate} and fields_rare). Never pass container as item; use scrape mode json for JSON/CSV/XML.",
    verboseSchemas ? detectShape : mcpDetectShape,
    (a: Record<string, unknown>, extra: Notifier) => withProgress(extra, "detect_lists: waiting for the browser", () => call("detect_lists", a), progressMs),
  );

  server.tool(
    "scrape",
    "Extract data into a run (modes: list, details, api, json, contacts, images, text, shopify, maps, join). Pass detect_lists use {item, candidate} or capture_api next_call; call hasat_help {topic: \"modes\"} for mode options.",
    verboseSchemas ? scrapeShape : mcpScrapeShape,
    (a: Record<string, unknown>) => call("scrape", a),
  );

  server.tool(
    "get_run",
    "Status, progress and rows (offset/limit <= 500, limit 0 = status, wait_seconds <= 240). Supports where/sort/columns views. max_cell_chars 0 returns whole cells; unless it is given, a text run keeps the text column whole.",
    verboseSchemas ? getRunShape : mcpGetRunShape,
    (a: Record<string, unknown>) => call("get_run", a),
  );

  server.tool(
    "list_runs",
    "List runs newest first (run_id, status, source, row_count, mode, url, recipe, columns_changed).",
    verboseSchemas ? listRunsShape : mcpListRunsShape,
    (a: Record<string, unknown>) => call("list_runs", a),
  );

  server.tool(
    "cancel_run",
    "Cancel a queued or running run, keeping rows collected so far.",
    verboseSchemas ? runIdShape : mcpRunIdShape,
    (a: Record<string, unknown>) => call("cancel_run", a),
  );

  /** The folders the MCP client declared (roots/list) as paths; none, with a note, when it declares no roots or did not answer. */
  const clientRoots = async (): Promise<{ roots: string[]; note?: string }> => {
    if (!server.server.getClientCapabilities()?.roots) return { roots: [], note: "the MCP client declares no roots" };
    try {
      const { roots } = await server.server.listRoots(undefined, { timeout: 5000 });
      return {
        roots: roots.flatMap((r) => {
          try {
            return [fileURLToPath(r.uri)];
          } catch {
            return []; // not a local file: URL
          }
        }),
      };
    } catch (e) {
      return { roots: [], note: `the MCP client's roots were unavailable (${e instanceof Error ? e.message : String(e)})` };
    }
  };

  /** export_run with dir: the client's roots, signed with mcp.key for exactly this call — the daemon trusts roots only so signed. */
  const withRoots = async (a: SignedArgs) => {
    if (!a.dir) return a;
    const { roots, note } = await clientRoots();
    const key = mcpKey(cfg);
    return { ...a, ...(key ? signRoots(key, roots, note, a) : { client_roots: roots, client_roots_note: note }) };
  };

  server.tool(
    "export_run",
    "Export a run to csv, json, jsonl, xlsx, images_dir, or a configured sink. Supports where/sort/columns views on file exports.",
    verboseSchemas ? exportShape : mcpExportShape,
    async (a: SignedArgs) => call("export_run", await withRoots(a)),
  );

  server.tool(
    "save_recipe",
    "Create or patch a recipe (camelCase fields; omit to keep, null to remove). Call hasat_help {topic: \"recipes\"} for field mapping.",
    verboseSchemas ? recipePatchShape : mcpSaveRecipeShape,
    (a: Record<string, unknown>) => call("save_recipe", a),
  );

  server.tool("list_recipes", "List saved recipes with schedules, sinks and last run.", {}, (a: Record<string, unknown>) => call("list_recipes", a));
  server.tool("get_recipe", "Get full recipe JSON by id.", verboseSchemas ? recipeIdShape : mcpRecipeIdShape, (a: Record<string, unknown>) => call("get_recipe", a));
  server.tool("delete_recipe", "Delete a recipe and its schedule (runs kept).", verboseSchemas ? recipeIdShape : mcpRecipeIdShape, (a: Record<string, unknown>) => call("delete_recipe", a));

  server.tool(
    "import_recipe",
    "Import and save a Hasat or Ultimate Web Scraper recipe JSON.",
    verboseSchemas ? importShape : mcpImportShape,
    (a: Record<string, unknown>) => call("import_recipe", a),
  );

  server.tool(
    "run_recipe",
    "Run a saved recipe now (optional urls override, wait_seconds, preview view, sink delivery).",
    verboseSchemas ? runRecipeShape : mcpRunRecipeShape,
    (a: Record<string, unknown>) => call("run_recipe", a),
  );

  server.tool(
    "diff_runs",
    "Compare two runs (or recipe_id's last two completed runs) by key: added, removed, changed rows and column diffs.",
    verboseSchemas ? diffShape : mcpDiffShape,
    (a: Record<string, unknown>) => call("diff_runs", a),
  );

  server.tool(
    "capture_api",
    "Inspect page XHR/fetch JSON and embedded data (__NEXT_DATA__, RSC, JSON-LD). Returns verdict and scrape next_call.",
    verboseSchemas ? captureShape : mcpCaptureShape,
    (a: Record<string, unknown>, extra: Notifier) => withProgress(extra, "capture_api: waiting for the browser", () => call("capture_api", a), progressMs),
  );

  server.tool(
    "discover_urls",
    "Find site URLs via sitemap (including .xml.gz) or same-origin browser crawl; feed run_id via urls_from.",
    verboseSchemas ? discoverShape : mcpDiscoverShape,
    (a: Record<string, unknown>) => call("discover_urls", a),
  );

  return server;
}

export async function runMcp(cfg: Config) {
  await buildServer(cfg).connect(new StdioServerTransport());
}
