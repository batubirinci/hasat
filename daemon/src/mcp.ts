import { spawn } from "node:child_process";
import { request } from "node:http";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { DAEMON_CALL_TIMEOUT_MS } from "@hasat/shared";
import { rootsSig, type Config } from "./config";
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

/** The MCP server with its tools; progressMs = how often a long tool tells the client it is working, callTimeoutMs = how long a call to the daemon may take (shared DAEMON_CALL_TIMEOUT_MS: above every hub wait). */
export function buildServer(cfg: Config, { progressMs = 10_000, callTimeoutMs = DAEMON_CALL_TIMEOUT_MS }: { progressMs?: number; callTimeoutMs?: number } = {}) {
  const server = new McpServer({ name: "hasat", version: "1.1.0" });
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
    "Open a page in the browser and find the repeating lists on it (products, search results, table rows…). Returns up to 5 candidates ranked best-first, each with its item signature, container selector, item count, auto-detected field names and 3 sample rows. The ranking favours the main content of the page: lists in its main region (an element such as main or #content holding 40% of its text or more) and in data tables (a th or thead) rank up; citations, lists in navboxes, sidebars, tables of contents and breadcrumbs, lists outside the main region, prose paragraphs and words inside sentences rank down. Lines that are each one link or no link (letter headings between them) are offered as the list of their links; rows striped odd / even and built alike are one list. Pass the chosen candidate's item (and index) to scrape. The fields come from the first page's items: fields_rare lists the leaves that fewer than 20% of them have and the auto fields left out ({name, css, attr?, items}; css is relative to the item, :scope is the item itself; fields_rare_more counts those not shown) — pass an entry as it is in scrape fields_add to keep it (fields would replace every auto column). fields_rare is about the first page: a scrape of an automatic list adds, within caps, the leaves common on later pages as columns and lists the later ones that are no column in fields_rare_later. An element that has a class and repeats in its parent (a quote's tags, a.tag) is a field when the one before it is — also under a wrapper per member, ul > li > a.tag — up to 5 past the last one that 20% of them have; a run of bare li, td or span is not a series. A table column is named by its header (population, not number) when there is one (the thead or up to 3 leading rows of th, a unit or year in brackets and a bare trailing year dropped where the columns stay distinct) and at least 90% of the sampled rows agree on it; without a header, from a rowspan in the body on, or over tables with other column orders the type and tag names stay. A header-less table of cells that are links or images (an index of links) is also a list of its cells (item td, within that table); when the answer is full and none of it is inside a table, the last slot goes to the best candidate that is. Sibling rows that make one record (a Hacker News story: title row, points row, spacer; an arXiv paper: dt and dd) can be one candidate headed by the first row (item is the head, count the heads) only when every head has one period of 2 to 6, the last one too, each followed by the same kinds of rows built unlike the head and not lists of their own (peers that alternate, an ad slot after every record, a header row before every record stay plain lists; the one exception is a dd that is no peer of its dt), the heads are every match of item on the page, and it scores better than the plain list of the same rows. Rows of another tag between records (section headings) split them into sections that must each be exactly periodic and are in no record; a parent per section makes one group when every parent is one. A page that is not exactly periodic keeps the plain list. Its fields read the other rows with a css written +N(sig) css (the Nth following sibling of the item, sig the tag and classes of that row, then css inside it; +1(tr) .score, +1(tr.spacer) :scope), empty where the row is not of that kind; a pager or ad built exactly like a note row is read in place of a missing one. An RSS, Atom or other XML document, like a JSON or CSV one, is no list page: the browser shows XML as a tree viewer whose lines are not data, so the answer has no candidates and a hint to use scrape mode json. Answers stay under ~24,000 characters like every tool: sample cells cut at 200 characters, the first 30 fields (fields_more counts the rest) and 10 fields_rare (fields_rare_more counts the rest), candidates past the budget counted in candidates_more. A page that answered HTTP 400 or more comes with a hint naming the status and the way out (usually browser chrome) — also when lists were found, which may be an error page menu; a page with no list whose whole title is a known block page (a challenge like Just a moment on any status; a refusal like Access Denied only on an error or unknown status) gets the same hint; a JSON, CSV or XML document the browser shows (an RSS or Atom feed too, also one shown as plain text) gets no candidates and the hint to use scrape mode json; a file the browser downloads instead of showing (a CSV) makes the call fail with that pointer as its error. An empty answer is not an empty page. timeout_seconds (5–120, default 30) is how long the page may take to load. A slow site (robots.txt that does not answer, a page that loads slowly) can make the call take up to 120 s, up to 210 s with timeout_seconds 120; when neither robots.txt nor the root of the site gives any HTTP answer, the call fails with <host> did not answer (what failed) — the site looks down or blocks this network (respect_robots: false lets the page itself try in the browser); it sends MCP progress notifications every 10 s to a client that asked for them.",
    detectShape,
    (a, extra) => withProgress(extra, "detect_lists: waiting for the browser", () => call("detect_lists", a), progressMs),
  );
  server.tool(
    "scrape",
    'Extract data into a run. Modes — list: the list on url (pass item from detect_lists; pagination.method "auto" follows a rel=next link, an aria-label next or a control whose text is Next / Next page / Load more / Show more (arrows and punctuation around it are ignored) and scrolls when there is none; items that merely look alike stay separate rows: with navigate and click_button two rows identical in every cell are two items, on one page and across pages; the one exception is a row with its own link (a real URL, not # or javascript:, and not the same link on every row), counted once when it shows up again after an overlapping page — so rows without such a link that two pages share are emitted twice, while a scroll or load-more list that re-shows its rows does not repeat them; pagination stops when a page comes back that was already read (a Next that wraps to page 1, a last page that links to itself) or after max_pages; after a click or a navigation a page is read once its row count has held for 0.4 s (up to 1.6 s while requests are in flight), so one that renders a few items first is read whole; fields [{name, css, attr?}] REPLACE every auto column, fields_add [{name, css, attr?}] (the entries of detect_lists fields_rare, attr included) ADDS columns to them; in list mode a css written +N(sig) css (+1(tr) .score, sig optional) starts at the Nth following sibling of the item, for a record of several rows as detect_lists reports it, and is empty where that row is not of kind sig (details mode refuses it); a recipe takes fields only; from the second read of a run on, an automatic list (no fields, no fields_add) adds columns on reads that hold items no earlier read weighed: the next members of a series that goes on past its columns (siblings of one parent whose own element has a class, like a.tag: tag_6, tag_url_6 …, provided a column of the series reads by position, at most 5 past the last one read) and any other leaf no column reads that at least 3 and 20% of the last 50 items of a read of 10 or more have (a sale badge), named as on the first page; at most 10 series and 10 leaf fields per read, 20 of each per run; rows read before lack them, and a page read again after its columns grew emits none of its rows again; the leaves of later pages that are no column come back as fields_rare_later {name, css, attr?, items, of}: pass one as it is in fields_add of the next scrape (that run then grows no columns) or pin fields in a recipe). details: urls (or urls_from a run) with JSON-LD by default, actions page_metadata / phone, or page-level CSS fields. api: the JSON responses the page at url fetches, or its "embedded:…" data — api {url_pattern, items_path} from capture_api\'s next_call; identical records inside one response are separate items, a record repeated by a later response is dropped. json: GET JSON, CSV / TSV or XML URLs directly (CSV: one row per line keyed by its header, values stay text, filter drops a row the file marks missing; the delimiter is the most frequent of , ; tab | in the header line outside quotes (a tie goes to the earlier of them, none to comma), .tsv and text/tab-separated-values are always tab, and a tab-separated file has no quoting; a file that ends inside a quote is read and its first row is partial with a warning; XML such as RSS or Atom: repeated tags are arrays, attributes are @name keys, a namespace prefix stays in the key, nesting deeper than 200 levels is unsupported_format; CSV and XML are decoded by the content type charset, else the XML declaration encoding, else UTF-8 (UTF-16 only when the content type names it), JSON is always UTF-8; a CSV or XML over 25 MB is not read, its row is unsupported_format saying response too large, JSON has no ceiling; the Accept header asks for JSON first, then CSV and XML types, never */*, so content-negotiating sites keep answering JSON) — url / urls, or json.url_template with {column} slots filled from each row of urls_from {run_id | recipe_id}; each row gets the template\'s values and _source_url; json.items_path says where the rows are: an array gives its objects, an object is ONE row, so "$" makes the whole response object one row (fields paths are then relative to it, e.g. items_path "$" with fields [{name: "count", path: "$.metadata.count"}]), "$.message" a nested object, "$[1]" the rows of a [meta, rows] body; unset = the items of a feed ($.rss.channel.item, then $.feed.entry, then $.rdf:RDF.item; a feed with one item is one row), else the largest array of objects, else the response object; a failed URL is a row with _status / _error (the start of the response body), one that answered no items (or an empty object at items_path) a row with _status empty and _warning; max_urls tries the first N. api and json take filter and fields (JSONPath); cells keep their JSON type (column_types), nested objects open into a.b.c columns (id-keyed maps stay one JSON cell), mixed item shapes show in shape_groups. contacts: emails and social links of urls and their sub-pages; contacts.platforms (default all): linkedin, twitter (x.com too), facebook, instagram, youtube, tiktok, github, pinterest, bluesky (bsky.app/profile links), mastodon (/@user links on known instances such as fosstodon.org or mastodon.social, or links marked rel=me or named Mastodon; a /@user link on a site with its own such profiles — Medium, YouTube, TikTok, Threads, Substack, Flipboard, Odysee, Hashnode, Observable, HackMD, Steemit, subdomains included — is not taken for Mastodon, rel=me or not); social false turns the platforms off, while customPatterns [{name, pattern}] still run on their own, each column holds the whole matching link as it is (the built-in columns keep only the profile part) and a name like emails, pages_scanned or a platform is renamed <name>_custom and a name an earlier pattern has gets _2, _3… (warnings say so). text: main text and metadata. images: every image, one row each (export_run images_dir downloads them). shopify: a store\'s products as Shopify import rows (a store that blocks /products.json fails naming what /meta.json and /products.json answered — then detect_lists and mode list on a collection page, or capture_api). maps: the places of a Google Maps search of a category word at a map position (https://www.google.com/maps/search/restaurants/@41.9981,21.4254,13z; a place name alone fails, saying so); Maps runs go one at a time (the others wait, progress "queued"); place rows carry _status (blocked = Google\'s captcha); rating and review_count are numbers; maps_id is the same for a place two searches found; answers leave out images (hidden_columns; export_run has them). join: no page — the rows of base {run_id | recipe_id}, then aggregate and join; a join or base source still running (run_id, or the running run of recipe_id) is waited for (up to 30 min; cancel_run ends the wait) and one that failed or was cancelled — or is still running after 30 min — fails this run, naming it, so start the fan-outs with wait_seconds 0 and make one join call with wait_seconds 240: it returns the whole table (url, urls, urls_from, browser and use_session are refused). Any mode: aggregate {by, last?, columns [{name, of, fn: min | max | median | count}]}: after the run, one row per by value — fn over a number column or an id-keyed map cell\'s values, at the greatest last only (numbers written as text compare as numbers; e.g. the last day\'s median and best throughput per model); by and last must name existing columns. join [{run_id | recipe_id, on: {this_col: other_col}, columns?, prefix?, pick?}]: after aggregate, a left join of other runs\' columns by key (a repeated key gives its first row — pick {max: col} / {min: col} takes the row with the greatest / least number instead, e.g. an Artificial Analysis model\'s best intelligence_index of its variants; a failed or empty URL\'s row never matches; null when none matches; columns this run already has are kept, skipped_columns lists them, prefix renames; the answer\'s join counts matched, unmatched, duplicate_keys and — only when there are repeats — picked (first, max:col, min:col)) — on the last fan-out (a source still running is refused there: get_run with wait_seconds first), or in mode join (above) when the table starts from another run such as the model list. Page rows carry _status (ok, partial, empty, http_error, blocked, robots_disallowed, unsupported_format, error) with _warning or _error; quality counts them (unsupported_format: a json URL that is HTML or an image — use mode text or details; a text or details URL that is JSON, CSV or XML — use mode json). A page not loaded within timeout_seconds (5–120, default 30) fails as page load timeout; details, text, contacts and images try such a page a second time after the delay (a contacts sub-page is skipped instead) and the _error of its row then says 2 tries — pass more seconds for a slow site. Hasat follows robots.txt (the run says robots: allowed, N pages disallowed, or N pages whose robots.txt was unreachable — a transient outage, the pages may be fine; both kinds of row are _status robots_disallowed and their _error says which; respect_robots: false only on the word of the user; when neither robots.txt nor the root of the site gives any HTTP answer, the error says <host> did not answer, with what failed — the site looks down or blocks this network: such rows are _status error, a job that starts from one page fails, and respect_robots: false only lets the page itself try in the browser) and the unblocker policy (a page that stays blocked: _error "blocked:<category>"). Waits up to wait_seconds, then returns status, row_count and the first preview_rows rows — a long run (50 pages of pagination took about 2 minutes, measured) answers status running then and goes on: get_run {run_id, wait_seconds: 240, limit: 0} waits for it in one call (no polling); while it still says running call it again (wait_seconds 60 where a tool call is cut off sooner), never start the run again. A browser takes 3 runs at once: a further run waits in a queue (status running, progress "queued: N run(s) ahead", N = the runs running and queued in front of it) and starts when one ends — never retry on busy, start the runs and wait with get_run wait_seconds; a run still queued after 10 minutes fails, cancel_run cancels a queued run at once. Answers stay under ~24k characters: the first 100 columns (fewer on a small max_response_chars; columns_more), cells cut to …(+N) (max_cell_chars: 0 for whole cells; a contacts run keeps its emails and social columns whole unless max_cell_chars is given), more rows via next_offset; export_run writes everything.',
    scrapeShape,
    (a) => call("scrape", a),
  );
  server.tool(
    "get_run",
    "Status, progress and a page of rows of a run (offset/limit, limit ≤ 500; a page cut short says truncated: true). wait_seconds (≤ 240) first waits for a running run to end and answers as soon as it does — one call instead of polling (still running after it: call again; several runs: wait on each in turn); limit 0 answers the status only (no rows, no shape_groups). A run waiting for a free browser slot (3 runs at once per browser) is running with progress queued: N run(s) ahead (N = the runs running and queued in front of it); it starts when one ends and fails after 10 minutes queued. next_offset is null on the last page. Answers stay under ~24,000 characters (max_response_chars): string cells are cut at 200 characters to …(+N), N = the characters left out (max_cell_chars: 0 for whole cells; a contacts run keeps its emails and social columns whole unless max_cell_chars is given — in get_run, scrape, run_recipe, cancel_run and diff_runs alike; export_run always writes them whole), and rows past the budget move to next_offset; past 100 columns the first 100 (fewer on a small max_response_chars) are listed and shown (columns_more counts the rest), and a lone row over the budget is cut shorter (row_cut). A small max_response_chars (≥ 2000) holds too: when the meta and one row would not fit, the meta shrinks first — shape_groups to key + count, column_types to a count per type (column_types_cut: true; its keys are then types, not columns), the columns shown drop toward 10 (columns_more counts the rest) — then rows. cells_cut counts the cut cells. quality counts the rows of details, text, contacts and maps runs by _status; a run whose every page failed is failed. join (runs with join): per other run, matched / unmatched / duplicate_keys (extra rows of repeated keys) / picked (when there are repeats: first, max:col or min:col — first means the first row of each repeated key was used; pick chooses) / skipped_columns. columns_changed {added, removed} (a run of a list recipe without fields, on its own start url): the data columns it lost and gained against the latest completed run of the recipe that finished before it started and started after the list of the recipe last changed, ten names each (added_more / removed_more count the rest), with a hint; a column grown on later pages in either run is no change, and pinning fields stops it. fields_rare_later (automatic list runs): the leaves of later pages that never became columns, {name, css, attr?, items, of} (items of the of sampled items), the first 10 whose css is at most 200 characters (fields_rare_later_more counts the rest); an entry goes as it is in fields_add of a scrape (that run then grows no columns), a recipe pins fields instead.",
    getRunShape,
    (a) => call("get_run", a),
  );
  server.tool(
    "list_runs",
    "Runs newest first, 20 at a time: run_id, status, source (mcp, recipe, schedule), row_count, progress (running runs), started_at, finished_at, mode, url and the recipe; columns_changed: true marks a run of an automatic list recipe whose columns differ from its previous completed run (get_run says which). offset/limit page through them (limit ≤ 200), total says how many there are; recipe_id lists one recipe's runs. Use it to find a run_id again.",
    listRunsShape,
    (a) => call("list_runs", a),
  );
  server.tool("cancel_run", "Stop a run (a mode join run: ends its wait for the sources). A run still queued for the browser is cancelled at once and the answer says cancelled; a started run answers running until its browser confirms, then ends as cancelled and keeps the rows collected so far — get_run with wait_seconds gives the final status.", runIdShape, (a) => call("cancel_run", a));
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
  /** export_run with dir: the client's roots, signed with mcp.key over run_id and dir — the daemon trusts roots only so signed. */
  const withRoots = async (a: { run_id: string; dir?: string }) => {
    if (!a.dir) return a;
    const { roots, note } = await clientRoots();
    return { ...a, client_roots: roots, client_roots_sig: cfg.mcpKey ? rootsSig(cfg.mcpKey, roots, a.run_id, a.dir) : undefined, client_roots_note: note };
  };

  server.tool(
    "export_run",
    "Write all rows of a run to a file: csv (UTF-8 BOM, formula-safe), json, jsonl or xlsx. Files go to ~/.hasat/exports/: path is an optional file name (no folders, must end with .<format>, default <run_id>.<format>); an existing file is never overwritten. format images_dir (an images run): downloads its images into a new folder there, named by template (default {index}-{name}). Or pass sink (a name from ~/.hasat/config.json) to deliver the rows there, e.g. again after sink_errors (sqlite and postgres skip rows they already have; webhook posts again; sheets: a retry appends again — a sheets answer or sink_errors entry that says the rows are in the sheet (the header changed while delivering, an empty row 1 above data, a read-back that failed) was delivered: do not deliver again).",
    exportShape,
    // the agent names dir, the client says which folders are its roots: the daemon allows dir inside one of them (or export_dirs)
    async (a) => call("export_run", await withRoots(a)),
  );

  server.tool(
    "save_recipe",
    'Save a recipe (create, or replace by id) that the daemon can run now (run_recipe) and on a schedule. mode "list": start.urls = [the page] and either item/candidate from detect_lists (+ optional fields [{name, css, attr?}] and pagination {method: "auto"}; fields_add is for scrape runs, a recipe keeps fields or auto and ignores it) or a list picked in the side panel. mode "details": details.steps or fields; the urls may also be given to run_recipe. modes "contacts", "images", "text" take start.urls (or urls at run time) and their options object like scrape (a contacts custom pattern named like a built-in column — a platform, emails or pages_scanned — is renamed <name>_custom and one named like an earlier pattern gets _2, _3…, with a warning); mode "json": start.urls, or json {urlTemplate, itemsPath} (reads JSON, CSV and XML; itemsPath: an array gives its objects, an object is one row, "$" the whole response object) with urlsFrom {recipeId, column?} — the URLs come from that recipe\'s last completed run at every run (a scheduled chain); "shopify" and "maps" take one start url. "join" takes base {recipeId} and join, no start urls: at every run the table from the last completed runs of those recipes, no page opened (schedule it after them; a source recipe still running then is waited for, up to 30 min, never replaced by its previous run). Any mode: aggregate as in scrape; join [{recipeId, on, columns?, prefix?, pick?}] adds those recipes\' last completed runs\' columns at every run (schedule them earlier; only a mode join recipe waits for one still running; in other recipes the run fails). unblocker = a per-recipe blocker policy. key = the column that identifies an item (for diff_runs). schedule = {cron, enabled} (5 fields, or 6 with seconds first). sinks = names from ~/.hasat/config.json (webhook, postgres, sheets: their secrets live only there) or inline files {type: "csv"|"json"|"jsonl"|"xlsx"|"sqlite"} written to ~/.hasat/exports. Returns the recipe with its id, plus warnings.',
    recipeObject.shape,
    (a) => call("save_recipe", a),
  );
  server.tool("list_recipes", "All saved recipes: id, name, mode, start url, key, schedule, sinks and the last run.", {}, (a) => call("list_recipes", a));
  server.tool("get_recipe", "The full recipe JSON by id.", recipeIdShape, (a) => call("get_recipe", a));
  server.tool("delete_recipe", "Delete a recipe and its schedule; its runs are kept.", recipeIdShape, (a) => call("delete_recipe", a));
  server.tool(
    "import_recipe",
    'Import a recipe file and save it: Hasat (kind "hasat/recipe", or "scraper61/recipe" from before the rename) or Ultimate Web Scraper v1 (kind "ultimate-web-scraper/recipe": list extractor with scroll / next page / load more, page extractor with json_ld / page_metadata / phone / google_maps, email & social, text and Google Maps extractors). Returns the recipe and warnings (a custom contacts pattern named like a built-in column — a platform, emails, pages_scanned — is renamed <name>_custom and one named like an earlier pattern gets _2, _3…, with a warning); parts it cannot convert are listed in the error.',
    importShape,
    (a) => call("import_recipe", a),
  );
  server.tool(
    "run_recipe",
    "Run a saved recipe now, in the recipe's browser (default auto) or the one given. urls replaces start.urls for this run. Waits up to wait_seconds (default 25) like scrape and answers like it (preview_rows, cut cells), then get_run {run_id, wait_seconds: 240, limit: 0} waits for the end — call it again while it says running. A browser takes 3 runs at once: further runs queue (see scrape), so start them all and wait with get_run wait_seconds. When the run ends its rows go to the recipe's sinks; failures show as sink_errors on the run. A list recipe without fields answers fields_rare_later and, run on its own start url, columns_changed with a hint when the columns it started with differ from its previous completed run (see get_run).",
    runRecipeShape,
    (a) => call("run_recipe", a),
  );

  server.tool(
    "diff_runs",
    "Compare two runs by a key column: added and removed rows, and changed rows with field-level from → to; a column only one run has is listed once in columns_added / columns_removed instead of as a change of every row. Pass recipe_id for its last two completed runs, or run_a (older) and run_b; key defaults to the recipe's key. _fetched_at, _warning and _duplicate_of are ignored. Lists are cut at limit (default 100) and to fit ~24,000 characters (truncated: true); a row that alone is over the budget is cut shorter, never dropped (row_cut: true), long values to 200 characters (max_cell_chars 0 / max_response_chars 0 for all of it; between two contacts runs the emails and social columns stay whole unless max_cell_chars is given); counts are complete.",
    diffShape,
    (a) => call("diff_runs", a),
  );

  server.tool(
    "capture_api",
    'Open a page and record what it fetches (JSON fetch / XHR responses ≤ 1 MB, ≤ 200) and the data it embeds (__NEXT_DATA__, Next.js RSC data, application/json scripts, JSON-LD — under embedded, url_pattern "embedded:…"), optionally after actions (scroll, click, wait). First a verdict and suggestion: api_has_content, embedded_has_content, page_blocked (the document answered an HTTP status of 400 or more, or its whole title is a known block page — a challenge such as Just a moment, Robot Check or Attention Required, or, when the status is an error or unknown, a refusal such as Access Denied, 403 Forbidden or Request Rejected — and no endpoint carried content: nothing to extract — the suggestion says which it was: a refusal 401 / 403, usually browser chrome; a missing page 404 / 410; a rate limit 429; a failing server 5xx; a bot challenge. A response over 1 MB that could be JSON still gives response_skipped first), response_skipped (a response that looks like JSON and was over 1 MB was not kept — judged by its first byte, { or [, whatever its content type or URL says; when that could not be read, by content type and URL: a JSON type counts, a media, model, playlist, document, archive, page, script, protobuf or event-stream type and a file with a media or data extension never do, a binary download without one such as S3 octet-stream does — and what was kept barely matches the page: run skipped.next_call), endpoint_error (the site\'s endpoint answered 429 / 5xx on this load), content_in_dom (use list / text / details) or no_content_seen. Each endpoint, best first (sign-in, analytics, flag, newsletter and cookie-consent calls hidden: a named analytics or consent-manager host such as OneTrust, Cookiebot, Usercentrics, Didomi, TrustArc or Quantcast, unless the captured page is on that vendor domain; otherwise a path segment /consent, /consents, /cookie-consent, /cookieconsentpub, /cookie-banner, /cookie-settings, /cookie-preferences, /gdpr, /ccpa, /privacy-center or /cmp, a host label cmp, cmp1… or consent, or items with the IAB TCF keys (purposes with vendors, two of purposes / legIntPurposes / flexiblePurposes / specialPurposes / specialFeatures, or vendorId with purposeIds / consentPurposes) — except a response that holds at least half of the page text (page_text_match 0.5), which is the page content and stays; hidden_noise counts the hidden ones and hidden_noise_patterns names the first 5; include_noise shows them), gives url_pattern, items_path, item_count, field names, query_params (credentials <masked>), page_params (values from the page URL), page_text_match, a next_call to run as is, and — when its query follows the page, or another endpoint\'s items hold its value (values_from) — fan_out: a json.url_template for every value of a run\'s column. Said once for all endpoints: fan_out_how (how to run one), values_from (the list whose items hold the values, its distinct count, alternatives and a next_call that makes the run of values — fan out over the widest, or a list you know covers every item; the fan_out of an endpoint names its own values_from source only when the endpoints have several) and values_note (a response over 1 MB was not kept and may hold more values: read it with skipped.next_call, without max_items and with json.fields naming the value column). public_api_hints lists the page links to the site API docs (docs, developers, reference, an api page or api. subdomain, llms.txt; same site, no query or hash, at most 5; nothing fetched) — where a public JSON API such as /api/v1/models may be described. window_cut: true says the actions did not all run in the capture window — 90 s from the start of the call, the robots.txt check and the page loads included, with at least 6.5 s after the last load — and the hint says to pass fewer actions. robots says whether robots.txt was followed (when neither robots.txt nor the root of the site gives any HTTP answer, the call fails: the site looks down or blocks this network). detail: true or endpoint: <url_pattern> adds item_shape and sample items. timeout_seconds (5–120, default 30) is how long the page may take to load. A slow site (robots.txt that does not answer, a page that loads slowly, a redirect to another host that loads again) can make the call take up to 200 s, up to 330 s with timeout_seconds 120; it sends MCP progress notifications every 10 s to a client that asked for them.',
    captureShape,
    (a, extra) => withProgress(extra, "capture_api: waiting for the browser", () => call("capture_api", a), progressMs),
  );

  server.tool(
    "discover_urls",
    'Find a site\'s URLs. source "sitemap": robots.txt Sitemap: lines and /sitemap.xml, sitemap indexes followed (not .gz); max default 1000. source "crawl": the browser follows same-origin links breadth-first up to depth hops (1–2), max default 200 (≤ 500), timeout_seconds (5–120, default 30) per page; it is a run (run_id) that waits up to wait_seconds (default 25). pattern = a regex filter. Returns a run_id, count, a tree of counts by first path segment and urls — the first that fit ~24,000 characters; next_offset says where get_run on the run_id continues. Feed the urls to scrape mode "details".',
    discoverShape,
    (a) => call("discover_urls", a),
  );

  return server;
}

export async function runMcp(cfg: Config) {
  await buildServer(cfg).connect(new StdioServerTransport());
}
