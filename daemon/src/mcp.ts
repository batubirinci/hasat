import { spawn } from "node:child_process";
import { request } from "node:http";
import { connect as connectPort } from "node:net";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { DAEMON_CALL_TIMEOUT_MS } from "@hasat/shared";
import { mcpKey, signRoots, type Config, type SignedArgs } from "./config";
import { recipePatchShape } from "./recipe";
import { captureShape, detectShape, diffShape, discoverShape, exportShape, getRunShape, importShape, listRunsShape, recipeIdShape, runIdShape, runRecipeShape, scrapeShape } from "./schemas";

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

/** Told to every client when it connects (MCP instructions, not part of tools/list): the rules no one tool description carries. */
const INSTRUCTIONS = `Hasat reads web pages in a browser and keeps every run's rows.
- Before a run over pagination or many pages, try it small and show the user the columns: max_items 20 (in details, text and contacts the first 20 URLs), max_urls 3 (json and a list over urls only) or pagination.max_pages 2.
- Read each answer's quality, hint and warnings. A row that is not ok has _reason and _next: follow _next, asking the user first where it says so; never report a blocked, captcha or sign-in page as empty.
- browser "chrome", use_session and respect_robots false (with robots_reason) only with the user's permission.
- Get web data through these tools only, not with a fetch of your own; give big results as an export_run file.
- If you have the hasat skill, read it before the first call: it holds the full rules.`;

/** The MCP server with its tools; progressMs = how often a long tool tells the client it is working, callTimeoutMs = how long a call to the daemon may take (shared DAEMON_CALL_TIMEOUT_MS: above every hub wait). */
export function buildServer(cfg: Config, { progressMs = 10_000, callTimeoutMs = DAEMON_CALL_TIMEOUT_MS }: { progressMs?: number; callTimeoutMs?: number } = {}) {
  const server = new McpServer({ name: "hasat", version: "1.1.0" }, { instructions: INSTRUCTIONS });
  const call = async (tool: string, args: unknown) => {
    try {
      await ensureDaemon(cfg);
      const r = await post(cfg, tool, JSON.stringify(args), callTimeoutMs);
      const body = JSON.parse(r.text) as { error?: string };
      if (r.status < 200 || r.status >= 300) return { isError: true, content: [{ type: "text" as const, text: body.error ?? `HTTP ${r.status}` }] };
      return { content: [{ type: "text" as const, text: JSON.stringify(body) }] };
    } catch (e) {
      return { isError: true, content: [{ type: "text" as const, text: e instanceof Error ? e.message : String(e) }] };
    }
  };

  server.tool(
    "detect_lists",
    "Open a page and find the repeating lists on it (products, results, table rows). Returns up to 5 candidates, best first, each with use {item, candidate} — pass that object to scrape or save_recipe as it is. container is only where the list lives; never pass it as item. A css that selects exactly one candidate's items is that candidate; anything else fails and names the closest, or says it is a container or not valid css. fields_rare lists leaves under 20% of the items ({name, css, attr?, items}); pass one unchanged as fields_add. An empty answer is not an empty page: reason and next use a row's _reason codes. JSON, CSV and XML (including RSS shown as text) are not list pages — use scrape mode json. timeout_seconds is 5–120 (default 30).",
    detectShape,
    (a, extra) => withProgress(extra, "detect_lists: waiting for the browser", () => call("detect_lists", a), progressMs),
  );
  server.tool(
    "scrape",
    "Extract data into one run — never one run per page. Modes — list: url, or urls / urls_from of one template (not beside url); pass a detect_lists use {item, candidate} as it is; pagination {method: \"auto\"}; fields replace auto columns, fields_add adds a fields_rare entry as it is; max_items counts rows. details: urls or urls_from, JSON-LD by default; max_items is the first N URLs. api: url plus api {url_pattern, items_path} from capture_api next_call. json: GET JSON, CSV or XML; json.items_path; json.url_template {column} from urls_from; a scalar array is {value} rows. contacts, text, images: urls. shopify: the store url; max_items counts products. maps: https://www.google.com/maps/search/<word>/@lat,lng,zoomz. join: base and join, no page, wait_seconds 240. where, sort and columns shape the preview only. respect_robots false needs robots_reason. wait_seconds (default 25); if still running, get_run {run_id, wait_seconds: 240, limit: 0}. retry_failed_from re-runs rows that are not ok, merged in the original order. Follow _next.",
    scrapeShape,
    (a) => call("scrape", a),
  );
  server.tool(
    "get_run",
    "Status, progress and a page of rows (offset/limit, limit ≤ 500). wait_seconds (≤ 240) waits until a running run ends; call again if it is still running. limit 0 is status only. where, sort and columns view the run without changing it. where uses == != > >= < <= joined by &&; == '' and == null are an empty cell; != '' excludes blanks. next_offset is null on the last page. Ok rows omit empty _error, _reason and _next. A _source_url shared by every row is source_url on the answer. max_cell_chars 0 returns cells whole; unless it is given, a text run keeps the text column whole and a contacts run keeps its data columns.",
    getRunShape,
    (a) => call("get_run", a),
  );
  server.tool(
    "list_runs",
    "Runs newest first: run_id, status, source (mcp, recipe, schedule), row_count, progress, started_at, finished_at, mode, url, recipe and robots_override. columns_changed: true marks an automatic list recipe whose columns differ from its previous completed run. offset/limit (limit ≤ 200); total is the count; recipe_id lists one recipe. Use it to find a run_id again.",
    listRunsShape,
    (a) => call("list_runs", a),
  );
  server.tool("cancel_run", "Stop a run. A queued run becomes cancelled at once. A started run answers running until the browser confirms, then cancelled, and keeps the rows collected so far. get_run with wait_seconds gives the final status. A join run stops waiting for its sources.", runIdShape, (a) => call("cancel_run", a));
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
    "Write every row of a run to csv (UTF-8 BOM, formula-safe), json, jsonl or xlsx, or deliver again to a sink named in ~/.hasat/config.json. where, sort and columns write the view (a sink refuses them, except images_dir which takes where and sort). Files go to ~/.hasat/exports/, or to dir: an absolute folder inside export_dirs or a root this client declared. path is a file name only, ending with .<format>. format images_dir downloads a run's images. The stored rows are written whole, including cells the answer omits.",
    exportShape,
    // the agent names dir, the client says which folders are its roots: the daemon allows dir inside one of them (or export_dirs)
    async (a) => call("export_run", await withRoots(a)),
  );

  server.tool(
    "save_recipe",
    "Save a recipe the daemon can run now (run_recipe) and on a schedule. Passing id updates that recipe: omitted fields stay, null removes a field, and changed lists what changed. A new id is a create and needs name and mode. mode list, details, api, json, contacts, images, text, shopify, maps or join — the same arguments as scrape, in camelCase where the recipe uses it (start.urls, maxItems). schedule {cron, enabled}. A scheduled recipe needs start.urls unless it is join. key is the column that identifies an item (diff_runs). Sinks are names from config.json or inline file sinks; never put credentials in a recipe.",
    recipePatchShape,
    (a) => call("save_recipe", a),
  );
  server.tool("list_recipes", "All saved recipes: id, name, mode, start url, key, schedule, sinks and the last run.", {}, (a) => call("list_recipes", a));
  server.tool("get_recipe", "The full recipe JSON by id.", recipeIdShape, (a) => call("get_recipe", a));
  server.tool("delete_recipe", "Delete a recipe and its schedule; its runs are kept.", recipeIdShape, (a) => call("delete_recipe", a));
  server.tool(
    "import_recipe",
    "Import a recipe file's text and save it. Hasat (kind \"hasat/recipe\", or \"scraper61/recipe\" from an older file) is saved as it is, with an enabled schedule turned off. An Ultimate Web Scraper export is converted where it can be; what cannot be converted is listed in the error.",
    importShape,
    (a) => call("import_recipe", a),
  );
  server.tool(
    "run_recipe",
    "Run a saved recipe now, in its browser or the one given. urls replaces start.urls for this run (a list recipe then reads each of them in one run). Waits like scrape (wait_seconds, preview_rows; where, sort and columns view the answer). respect_robots false overrides the recipe and needs robots_reason. retry_failed_from re-runs the rows of a previous run of this recipe that are not ok. When the run ends, rows go to the recipe's sinks; failures are sink_errors. Then get_run to wait for the end.",
    runRecipeShape,
    (a) => call("run_recipe", a),
  );

  server.tool(
    "diff_runs",
    "Compare two runs by a key column: added, removed, and changed rows with from → to. Pass recipe_id for its last two completed runs, or run_a (older) and run_b. key defaults to the recipe's key. A column only one run has is listed once in columns_added / columns_removed. _fetched_at, _warning and _duplicate_of are ignored. Lists cut at limit (default 100) and to ~24,000 characters. Between two contacts runs the data columns stay whole, and between two text runs the text column stays whole, unless max_cell_chars is set. counts are complete.",
    diffShape,
    (a) => call("diff_runs", a),
  );

  server.tool(
    "capture_api",
    "Open a page and record the JSON it fetches and the data it embeds (__NEXT_DATA__, RSC, JSON-LD). Returns a verdict (api_has_content, embedded_has_content, page_blocked, response_skipped, endpoint_error, content_in_dom, no_content_seen) and, when there is something to call, each endpoint's next_call to run as scrape. page_blocked and no_content_seen also return reason and next. fan_out is a json.url_template for every value of a column; values_from names the list that holds those values. respect_robots false needs robots_reason. timeout_seconds is 5–120. Follow next_call as given.",
    captureShape,
    (a, extra) => withProgress(extra, "capture_api: waiting for the browser", () => call("capture_api", a), progressMs),
  );

  server.tool(
    "discover_urls",
    "Find a site's URLs. source \"sitemap\" reads robots.txt Sitemap lines and /sitemap.xml (not .gz); max default 1000. source \"crawl\" follows same-origin links in the browser up to depth (1–2), max default 200. pattern is a regex filter. Both are runs: feed urls to the next scrape with urls_from {run_id}. respect_robots false needs robots_reason. timeout_seconds (crawl) is 5–120.",
    discoverShape,
    (a) => call("discover_urls", a),
  );

  return server;
}

export async function runMcp(cfg: Config) {
  await buildServer(cfg).connect(new StdioServerTransport());
}
