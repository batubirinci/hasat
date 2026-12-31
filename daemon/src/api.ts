import {stockSource} from "./stock_source";
import { z } from "zod";
import { withRecipeBudget, SiteBudgetError } from "./site_budget";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { Cron } from "croner";
import { SITE_DOWN, blockedAdvice, captureTimeoutMs, captureVerdict, failureReason, nextStep, pageBlocked, pageReason, rowReason, structuredNote, type Instance, type ReasonContext, type PageFacts, clean, type CleaningDrop, isNoise, shapeGroups, DEFAULT_CONTACTS, DEFAULT_OPTIONS, DEFAULT_SHOPIFY, DEFAULT_TEXT, type CleanOptions, type DetailsAction, type CaptureResult, type Endpoint, type Recipe, type RemoteJob, type RemoteStatus, type Row, type SessionCookie, cellText, type Cell, type Aggregate, type Candidate, type JoinSpec, type RareField } from "@hasat/shared";
import { aggregate, joinRows, type JoinCounts } from "./combine";
import { BUDGET, chunkDocument, compactRows, cutCell, cutRow, DOC_DEFAULT_MAX_CHARS, fit, fitDocumentRow, focusDocument, summarizeJsonLd, type Budget, type DocSection } from "./budget";
import { mcpKey, saveSinkConfig, signedRoots, sinkDef, type Config } from "./config";
import type { DirectBrowser } from "./direct_browser";
import { diffRows, summarizeDeltaFeed } from "./diff";
import { exportDir, writeExport } from "./exportfile";
import { FastEngine, wrapUntrustedContent } from "./fast_engine";
import { runFastJsonJob, runFastShopifyJob, runFastTextJob } from "./fast_jobs";
import { useMv3Headless } from "./headless";
import type { Hub, HubConn, RunEvent } from "./hub";
import { importLegacy } from "./legacy";
import { JSON_OPTIONS, recipeSchema, recipeToJob } from "./recipe";
import { DeliveredWithWarning, deliver, deliverAll, namedSink, slug, testSink, toImagesDir, type SinkTarget } from "./sinks";
import { pathTree, sitemapUrls } from "./sitemap";
import { capped, jsonRequests, urlValues } from "./urls";
import { captureArgs, detectArgs, diffArgs, discoverArgs, exportArgs, getRunArgs, importArgs, listPick, listRunsArgs, readArgs, recipeIdArgs, renameReservedIn, runIdArgs, runRecipeArgs, scrapeArgs, type ScrapeArgs } from "./schemas";
import type { ColumnsChanged, DataColumns, RunRecord, Store } from "./store";
import { checkColumns, notNumbersHint, project, viewOf, viewRows, withoutView, type View } from "./view";

type Browser = "auto" | "chrome" | "headless";
export type Deps = {
  cfg: Config;
  store: Store;
  hub: Hub;
  instance(browser: Browser): Promise<HubConn>;
  /** set by the daemon: re-schedules a recipe after save/delete */
  scheduler?: { sync(id: string, r?: Recipe): void };
  /** set by the daemon: in-memory session cookies for the headless browser (use_session) */
  session?: { add(cookies: SessionCookie[]): Promise<void>; remove(cookies: SessionCookie[]): Promise<void> };
  /** set by the daemon: browser-free fast HTTP/MD/PDF/IPI/robots/router engine (H_1, H_3, H_6, H_7, H_8, H_9) */
  fastEngine?: FastEngine;
  /** set by the daemon: isolated direct Playwright engine (H_2) */
  directBrowser?: DirectBrowser;
};

const progress = new Map<string, { done: number; total?: number; message?: string }>();
/** The runs this daemon is running: each one's done (after its sinks), for get_run wait_seconds. Gone once it ends. */
const ending = new Map<string, Promise<void>>();
/** A run that has not ended with its `after` (sinks, cleanup): running, finishing, or delivering. */
export const working = () => ending.size > 0;
/** p, or s seconds, whichever comes first. */
const within = (p: Promise<unknown>, s: number) => Promise.race([p, new Promise((r) => setTimeout(r, s * 1000).unref())]);
const MAX_RESPONSE_BYTES = 1_000_000; // rows per response; the rest via next_offset
const MAX_COLUMNS = 100; // per answer: a run of an API's every field (484 columns) shows the first, and rows those only
const MIN_COLUMNS = 10; // a small max_response_chars still shows this many
const HINTS: Record<string, string> = {
  list: "No rows — call detect_lists to see the lists on this page and pass item",
  api: "No rows — call capture_api to see the JSON endpoints this page calls and pass their url_pattern and items_path; a URL that is JSON itself takes mode json",
  json: "No rows — json.filter kept no item, or the responses held no array of objects at json.items_path",
  maps: "No places — pass a Google Maps search of a category word at a map position (https://www.google.com/maps/search/restaurants/@41.9981,21.4254,13z); a place name alone (/maps/search/Skopje/) or ?api=1&query= finds none",
};
/** A list run whose pagination ran out at a sign-in wall (stopReason login_required, the status word it may become). */
const LOGIN_WALL = 'pagination stopped at a sign-in wall (login_required): the site shows more only to a signed-in user — use browser: "chrome" or use_session: true (the user\'s own Chrome session) if the user agrees';
const MAPS_BLOCKED = "Google showed a captcha — Maps searches too close together? Hasat runs them one at a time; wait a few minutes, then run the blocked ones again";
/** Modes with fixed columns (Shopify's import template, image and contact columns): cleaning would drop or reorder them. */
const FIXED_COLUMNS = new Set(["contacts", "images", "text", "shopify", "maps"]);
/**
 * Cleaning for a run: given (clean: true → {}, clean: false → false) over the mode's default. An API names its own fields,
 * so api and json runs keep a number column that another column repeats (an id beside "Item 1") and sparse columns (the
 * fields of one item shape among several: a video model's elo_video).
 */
export const defaultCleaning = (mode: string, given?: Partial<CleanOptions> | false) => {
  if (given === false) return false;
  if (mode === "api" || mode === "json") return { removeEchoColumns: false, removeSparseColumns: false, missingAsNull: true, ...given };
  return given ?? (FIXED_COLUMNS.has(mode) ? false : undefined);
};
/** The columns a contacts run's default cut spares: its data (emails, social links, custom patterns), not the _ columns (_url, _warning, _error…). */
const keepData = (column: string) => !column.startsWith("_");
/** Columns the default cut leaves whole: a contacts run's data, or a text run's text. An explicit max_cell_chars cuts them too. */
const spare = (mode: string): ((column: string) => boolean) | undefined => (mode === "contacts" ? keepData : mode === "text" ? (column) => column === "text" : undefined);
/** Empty cells cleaning added so the columns line up. An ok row (as rowReason says it) does not send them. */
const BLANK_ON_OK = ["_error", "_reason", "_next"];
function quietRow(row: Row, mode: string, source?: string, keepSource = false): Row {
  const ok = !rowReason(row, { mode }); // a _status missing, "" or null (a json item beside a failed URL), and json's CSV read with a caveat (partial)
  const out: Row = { ...row };
  let changed = false;
  if (ok)
    for (const k of BLANK_ON_OK)
      if (out[k] === "" || out[k] === null) {
        delete out[k];
        changed = true;
      }
  if (source !== undefined && !keepSource && out._source_url === source) {
    delete out._source_url;
    changed = true;
  }
  return changed ? out : row;
}
/** The answer budget an agent asked for (zod fills ~24k characters; max_cell_chars stays unset when not given: 200, and a contacts run's data columns whole). */
const budgetOf = (a: { max_cell_chars?: number; max_response_chars: number }): Budget => ({ cellChars: a.max_cell_chars, responseChars: a.max_response_chars });
/** timeout_seconds as the milliseconds of a page load's timeout; undefined = the extension's default. */
const loadMs = (a: { timeout_seconds?: number }) => (a.timeout_seconds ? a.timeout_seconds * 1000 : undefined);
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const NO_SESSION = 'use_session borrows cookies from the user\'s Chrome with Hasat connected (Hasat masası → Bağlantılar) — none is connected; or run with browser: "chrome"';
const jobUrl = (job: RemoteJob) => ("requests" in job ? job.requests[0].url : "url" in job ? job.url : job.urls[0]);
/**
 * use_session for a headless run: the connected Chrome asks the user, then hands over the cookies Chrome would send to url. They go into the
 * headless context in memory only (never SQLite, files or logs). Returns the cleanup that drops them after the run.
 */
async function useSession(d: Deps, url: string): Promise<() => Promise<void>> {
  const chrome = d.hub.pick("chrome");
  const session = d.session;
  if (!chrome || !session) throw new Error(NO_SESSION);
  const r = await d.hub.request<{ granted: boolean; cookies?: SessionCookie[] }>(chrome, { type: "cookies", url }, 150_000);
  if (!r.granted) throw new Error(`the user did not allow using the ${new URL(url).hostname} session (or did not answer within 2 minutes)`);
  const cookies = r.cookies ?? [];
  await session.add(cookies);
  return () => session.remove(cookies); // exactly these: a concurrent run on the same site keeps its own
}

/** The job for scrape args; source = the urls_from run's rows (the caller reads them). */
export function toRemoteJob(a: ScrapeArgs, source?: Row[]): RemoteJob {
  if (a.pre_actions?.length && a.mode !== "list" && a.mode !== "details" && a.mode !== "text") {
    throw new Error(`pre_actions are only supported for list, details and text modes (got "${a.mode}")`);
  }
  let job: RemoteJob = a.unblocker ? { ...jobOf(a, source), unblocker: a.unblocker } : jobOf(a, source);
  if (a.pre_actions?.length) job = { ...job, preActions: a.pre_actions };
  return a.respect_robots === false ? { ...job, respectRobots: false } : job; // the extension follows robots.txt unless told not to
}

/** What max_items left out of a one-row-per-URL run: the run's spec keeps it, its hint says it. */
type UrlsSkipped = { max_items: number; of: number };
/** details, text and contacts give one row per URL: max_items keeps the first that many URLs (scrape and recipes alike). */
function firstUrls(job: RemoteJob): { job: RemoteJob; skipped?: UrlsSkipped } {
  const max = job.options.maxItems;
  if ((job.mode !== "details" && job.mode !== "contacts") || !max || job.urls.length <= max) return { job };
  return { job: { ...job, urls: job.urls.slice(0, max) }, skipped: { max_items: max, of: job.urls.length } };
}

/** A scrape's options: the defaults, then concurrency, delay_ms, timeout_seconds and max_items as given. */
const optionsOf = (a: ScrapeArgs) => ({
  ...DEFAULT_OPTIONS,
  ...(a.mode === "json" ? JSON_OPTIONS : {}), // requests, not tabs: lighter on both ends
  ...(a.concurrency ? { concurrency: a.concurrency } : {}),
  ...(a.delay_ms !== undefined ? { delayMs: a.delay_ms } : {}),
  ...(a.timeout_seconds !== undefined ? { timeoutMs: loadMs(a) } : {}),
  ...(a.max_items ? { maxItems: a.max_items } : {}),
});

function jobOf(a: ScrapeArgs, source?: Row[]): RemoteJob {
  if (a.fields_add?.length && a.mode !== "list") throw new Error(`fields_add adds columns to the auto fields of a list run: it needs mode "list" (mode ${a.mode} has none) — use fields`);
  const options = optionsOf(a);
  if (a.mode === "json")
    return {
      mode: "json",
      requests: jsonRequests({ urls: a.urls ?? (a.url ? [a.url] : undefined), template: a.json?.url_template, source, column: a.urls_from?.column }).slice(0, a.max_urls),
      json: { itemsPath: a.json?.items_path, fields: a.json?.fields, filter: a.json?.filter, retries: a.json?.retries ?? 2 },
      options,
    };
  if (a.mode === "details" || a.mode === "contacts" || a.mode === "images" || a.mode === "text") {
    const urls = a.urls ?? (a.url ? [a.url] : source ? capped(urlValues(source, a.urls_from?.column ?? "url")) : []);
    if (!urls.length) throw new Error(`${a.mode} mode needs urls (or url)`);
    if (a.mode === "contacts") return { mode: "contacts", urls, contacts: a.contacts ?? DEFAULT_CONTACTS, options };
    if (a.mode === "images") return { mode: "images", urls, ...(a.images ? { images: { minWidth: a.images.min_width, largestOnly: a.images.largest_only, exclude: a.images.exclude } } : {}), options };
    if (a.mode === "text") return { mode: "details", urls, actions: [], steps: [{ kind: "text", options: a.text ?? DEFAULT_TEXT }], options };
    // a hop (+N css, +N(sig) css) starts at the rows after a list item: a page has none, and refusing it here is once, not per page
    const hop = a.fields?.find((f) => /^\+\d+(?:\([^()\s]*\))?\s/.test(f.css));
    if (hop) throw new Error(`\`+N css\` reads following sibling rows of a list item: it works in list mode only (field ${hop.name}: ${hop.css})`);
    const actions: DetailsAction[] = a.actions ?? (a.fields?.length ? [] : ["json_ld"]);
    return { mode: "details", urls, fields: a.fields, actions, options };
  }
  const many = a.mode === "list" ? listUrls(a, source) : undefined;
  const url = many?.[0] ?? a.url;
  if (!url) throw new Error(a.mode === "list" ? "list mode needs url, urls or urls_from" : `${a.mode} mode needs url`);
  if (a.mode === "shopify") return { mode: "shopify", url, shopify: a.shopify ?? DEFAULT_SHOPIFY, options };
  if (a.mode === "maps") return { mode: "maps", url, options };
  const p = a.pagination ?? { method: "none" as const };
  if ((p.method === "navigate" || p.method === "click_button") && !p.next_css)
    throw new Error(`pagination.next_css is required for method "${p.method}" — or use method "auto" to detect the next/load-more control`);
  const pagination = { method: p.method, nextCss: p.next_css, maxPages: p.max_pages };
  if (a.mode === "api") {
    if (!a.api) throw new Error("api mode needs api {url_pattern, items_path} — call capture_api first");
    return { mode: "api", url, api: { urlPattern: a.api.url_pattern, itemsPath: a.api.items_path, fields: a.api.fields, filter: a.api.filter }, pagination, options };
  }
  const pick = listPick(a);
  return { mode: "list", url, ...(many?.length ? { urls: many } : {}), candidate: pick.candidate ?? 0, item: pick.item, fields: a.fields, ...(a.fields_add?.length ? { fieldsAdd: a.fields_add.map(({ items: _, of: __, ...f }) => f) } : {}), pagination, options };
}

/**
 * The pages of a list over several: urls, or urls_from's column — never beside url —, each once in its first place, the first max_urls of
 * them (then at most 5000); undefined for a list of one page (url).
 */
function listUrls(a: ScrapeArgs, source?: Row[]): string[] | undefined {
  if (a.url && (a.urls || a.urls_from)) throw new Error(a.urls ? "give url or urls, not both: url is one page, urls several read with the same list" : "give url or urls_from, not both");
  const column = a.urls_from?.column ?? "url";
  const urls = a.urls ?? (source ? urlValues(source, column) : undefined);
  if (urls && !urls.length && !a.urls) throw new Error(`urls_from gave no URLs: no row of the run has a value in column ${column}`);
  return urls && capped([...new Set(urls)].slice(0, a.max_urls));
}

/** Modes that visit pages: only their rows carry _status / _error of ours (images: page failures are _error rows). */
const PAGE_MODES = new Set(["details", "text", "contacts", "images", "maps"]);
/** json: a failed URL is a row with _status / _error; its other rows are items (no _status). */
const FAILABLE = new Set([...PAGE_MODES, "json"]);
/** Modes whose rows carry a _status of ours (a list's: the own row of a page in a list over several): a row that is not ok gets _reason and _next. */
const REASONED = new Set([...FAILABLE, "list"]);
const withReason = (row: Row, ctx: ReasonContext): Row => {
  const r = rowReason(row, ctx);
  return r ? { ...row, ...r } : row;
};

/** The run urls_from, a join or a base points at: run_id, or a recipe's last completed run — in mode join (waiting) its running run first, waited for. A running one is refused unless waiting. */
function sourceRun(d: Deps, u: { run_id?: string; recipe_id?: string }, waiting = false): string {
  const runId = u.run_id ?? (waiting ? d.store.recipeRuns(u.recipe_id ?? "", 1, "running")[0]?.id : undefined) ?? d.store.recipeRuns(u.recipe_id ?? "", 1, "completed")[0]?.id;
  if (!runId) throw new Error(`recipe ${u.recipe_id} has no completed run — run it first (run_recipe)`);
  const run = d.store.getRun(runId);
  if (!run) throw new Error(`unknown run_id ${runId}`);
  if (run.status === "running" && !waiting) throw new Error(`run ${runId} is still running — wait for it (get_run {run_id: "${runId}", wait_seconds: 240, limit: 0}), then call again`);
  return runId;
}
const sourceRows = (d: Deps, u: { run_id?: string; recipe_id?: string }): Row[] => d.store.rows(sourceRun(d, u));

/** What a run does to its rows once they are in. */
type Combine = { aggregate?: Aggregate; join?: (JoinSpec & { runId: string })[] };
/** The joins' runs are resolved now: a missing source fails before the run starts (a running one too, unless waiting). */
function combineOf(d: Deps, agg?: Aggregate, join?: (JoinSpec & { run_id?: string; recipe_id?: string })[], waiting = false): Combine | undefined {
  if (!agg && !join?.length) return undefined;
  return { aggregate: agg, join: join?.map(({ run_id, recipe_id, ...j }) => ({ ...j, runId: sourceRun(d, { run_id, recipe_id }, waiting) })) };
}

// ponytail: on page modes aggregate leaves one row per group, so quality counts groups, not pages
/** aggregate, then each join, over the run's cleaned rows; the join counts go on the run. An error leaves the rows as they were and is returned. */
function combineRows(d: Deps, runId: string, c: Combine): string | undefined {
  try {
    let rows = d.store.rows(runId);
    if (c.aggregate) rows = aggregate(rows, c.aggregate);
    const stats = (c.join ?? []).map((j, i) => {
      try {
        const r = joinRows(rows, d.store.rows(j.runId), j);
        rows = r.rows;
        return { run_id: j.runId, ...r.stat };
      } catch (e) {
        throw new Error(`join[${i}] (run ${j.runId}): ${errorText(e)}`);
      }
    });
    d.store.replaceRows(runId, rows);
    if (stats.length) d.store.setJoinStats(runId, stats);
    return undefined;
  } catch (e) {
    return errorText(e);
  }
}

/** autoColumns: an automatic list recipe's run, whose columns are compared with the recipe's previous run (noteColumns). keepColumns: names from fields / json.fields / api.fields or picked in the side panel, which cleaning must not drop. */
type RunOpts = { cleaning?: Partial<CleanOptions> | false; combine?: Combine; recipeId?: string; autoColumns?: boolean; keepColumns?: string[]; mergeFrom?: string; after?: (runId: string) => Promise<void> };

/** Column names the caller asked for (fields, fields_add, json.fields, api.fields) or picked in the side panel (a recipe's list.fields, details.steps' fields). Cleaning never drops them. */
function namedColumns(a: { fields?: { name: string }[]; fields_add?: { name: string }[]; json?: { fields?: { name: string }[] }; api?: { fields?: { name: string }[] }; list?: Recipe["list"]; details?: Recipe["details"] }): string[] {
  const picked = [a.list?.fields === "auto" ? undefined : a.list?.fields, ...(a.details?.steps ?? []).map((s) => (s.kind === "elements" ? s.fields : undefined))];
  return [a.fields, a.fields_add, a.json?.fields, a.api?.fields, ...picked].flatMap((fs) => fs?.map((f) => f.name) ?? []);
}

/**
 * grown = the columns an automatic list added on later pages (by design), as the browser sent them with the run's end; undefined =
 * not known (an end without them): such a partial run's columns are not compared.
 */
/** The page a row came from: _url (details), _source_url (a list over several pages, json), page (an image), else url. */
const rowUrl = (r: Row) => {
  for (const k of ["_url", "_source_url", "page", "url"]) {
    const v = r[k];
    if (typeof v === "string" && /^https?:\/\//i.test(v)) return v;
  }
  return undefined;
};
/** Not ok as the answers say it (rowReason): a status other than ok, or an images page's _error — "" is cleaning's filler of an ok row. */
const notOkIn = (mode: string) => (r: Row) => rowReason(r, { mode }) !== undefined;

/** URLs of the rows that are not ok, in the order they first appear. A failed row with no URL throws. */
function failedUrls(rows: Row[], notOk: (r: Row) => boolean): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (!notOk(r)) continue;
    const u = rowUrl(r);
    if (!u) throw new Error("a failed row has no URL (_url, _source_url, page or url)");
    if (!seen.has(u)) {
      seen.add(u);
      urls.push(u);
    }
  }
  return urls;
}

const byUrl = (rows: Row[]) => {
  const m = new Map<string, Row[]>();
  for (const r of rows) {
    const u = rowUrl(r);
    if (!u) continue;
    const got = m.get(u);
    if (got) got.push(r); // not a copy per row: that was quadratic, the retry of a list page of 100k rows took 10 s
    else m.set(u, [r]);
  }
  return m;
};

/**
 * Original order: the rows of a URL that was not ok become the retry's rows for it. They stay as they were when the retry sent
 * none for it (cancelled, cut by max_items), or only failures where the old rows held data (a partial page blocked this time:
 * a list page's ok rows beside its partial note, or a details or text page's partial row itself).
 */
function mergeRetry(old: Row[], fresh: Row[], notOk: (r: Row) => boolean): Row[] {
  const now = byUrl(fresh);
  const before = byUrl(old);
  const retried = new Set(failedUrls(old, notOk));
  const ok = (rows: Row[]) => rows.some((r) => !notOk(r) || r._status === "partial");
  const done = new Set<string>();
  const out: Row[] = [];
  for (const r of old) {
    const u = rowUrl(r);
    if (!u || !retried.has(u)) out.push(r);
    else if (!done.has(u)) {
      done.add(u);
      const got = now.get(u);
      // one by one, not push(...rows): a call argument per row overflows the stack past about 125k rows (a big CSV URL)
      for (const x of got && (ok(got) || !ok(before.get(u)!)) ? got : before.get(u)!) out.push(x);
    }
  }
  return out;
}

/** Rows cleaned apart (a retry's and its source's) lined up: every row gets every column, none dropped, added or moved. */
const lineUp = (rows: Row[], missingAsNull?: boolean) =>
  clean(rows, { ...clean.defaults, removeEmptyRows: false, removeEmptyColumns: false, removeDuplicateColumns: false, removeEchoColumns: false, sortColumnsByDensity: false, addAmountColumns: false, addDestinationColumns: false, missingAsNull }).rows;

function finish(d: Deps, runId: string, mode: string, status: RemoteStatus, error: string | undefined, o: RunOpts, grown?: string[]) {
  let n = d.store.countRows(runId);
  // every page has _error: nothing was extracted (a list over several pages: no page gave a row)
  const failedAll = () => (status !== "cancelled" && (FAILABLE.has(mode) || (mode === "list" && d.store.sources(runId).pages)) ? d.store.allFailed(runId) : undefined);
  let allFailed = failedAll();
  // the columns as extracted, before cleaning drops or derives any (an empty column, price_amount) and before aggregate / join; the
  // ones the list grew on later pages are its design, not a change: only the columns the run started with are compared
  const data = o.autoColumns && o.recipeId && n ? d.store.columns(runId).filter((c) => !c.startsWith("_") && !grown?.includes(c)) : [];
  let dropped: CleaningDrop[] = [];
  if (o.cleaning !== false && n) {
    // a retry's few rows must not drop a column of its source because they alone make it look redundant (sku = mpn on one page)
    const keep = [...(o.keepColumns ?? []), ...(o.mergeFrom ? d.store.columns(o.mergeFrom) : [])];
    const cleaned = clean(d.store.rows(runId), { ...clean.defaults, ...o.cleaning, ...(keep.length ? { keep: new Set(keep) } : {}) });
    d.store.replaceRows(runId, cleaned.rows);
    dropped = cleaned.dropped;
  }
  const combineError = n > 0 && allFailed === undefined && o.combine ? combineRows(d, runId, o.combine) : undefined;
  if (o.mergeFrom) {
    // a retry's rows, cleaned and joined like any run's, take the place of the source's failed ones (finished when that run ended)
    const merged = mergeRetry(d.store.rows(o.mergeFrom), d.store.rows(runId), notOkIn(mode));
    d.store.replaceRows(runId, o.cleaning === false ? merged : lineUp(merged, o.cleaning?.missingAsNull));
    const kept = new Set(d.store.columns(runId));
    // the source saw every page: why it dropped a column (a duplicate with data) wins over the retry's few rows (empty there)
    const theirs = JSON.parse(d.store.getRun(o.mergeFrom)?.cleaning_dropped ?? "[]") as CleaningDrop[];
    dropped = [...theirs, ...dropped.filter((x) => !theirs.some((t) => t.column === x.column))].filter((x) => !kept.has(x.column));
    n = d.store.countRows(runId);
    allFailed = failedAll();
  }
  if (dropped.length) d.store.setCleaningDropped(runId, dropped);
  if (allFailed !== undefined) d.store.finishRun(runId, "failed", allFailed);
  else d.store.finishRun(runId, (status === "failed" && n > 0) || (combineError && status !== "cancelled") ? "partial" : status, [error, combineError].filter(Boolean).join("; ") || null);
  if (data.length) noteColumns(d, runId, o.recipeId!, { columns: data, grown: grown ?? [] }, grown !== undefined);
}

/**
 * An automatic list recipe's run that ended with data columns: they are kept on the run (with the ones it grew), and when it completed (or
 * is partial and said what it grew) they are compared with the recipe's previous run — the latest completed one of the same start url with
 * data columns that finished before this one started and started after the recipe's list last changed (an edit is no page change). A
 * column grown in one of the two runs is no change (a leaf on the first page of one run and on a later page of the other). What it lost or
 * gained is stored on the run: such a recipe finds its columns again every run, and a page change or a better name must not change them silently.
 */
function noteColumns(d: Deps, runId: string, recipeId: string, data: DataColumns, grownKnown: boolean) {
  const run = d.store.getRun(runId);
  if (!run || (run.status !== "completed" && run.status !== "partial") || (run.status === "partial" && !grownKnown)) return;
  d.store.setDataColumns(runId, data);
  const spec = JSON.parse(run.spec) as RunSpec;
  const prev = d.store.previousDataColumns(recipeId, runId, spec.urls_key ?? spec.url, run.started_at, d.store.recipeListChangedAt(recipeId) ?? 0);
  if (!prev) return;
  const seenNow = new Set([...data.columns, ...data.grown]);
  const seenBefore = new Set([...prev.columns, ...prev.grown]);
  const added = data.columns.filter((c) => !seenBefore.has(c));
  const removed = prev.columns.filter((c) => !seenNow.has(c));
  if (!added.length && !removed.length) return;
  d.store.setColumnsChanged(runId, {
    added: added.slice(0, 10),
    removed: removed.slice(0, 10),
    ...(added.length > 10 ? { added_more: added.length - 10 } : {}),
    ...(removed.length > 10 ? { removed_more: removed.length - 10 } : {}),
  });
}

/** A list recipe whose columns are found on the page every run (no fields: auto, row groups included) — the one whose columns can change unasked. */
const autoList = (r: Recipe) => r.mode === "list" && (r.list ? r.list.fields === "auto" : !r.fields?.length);

/** "lost a, b and 3 more, gained c": a ColumnsChanged in words, for the answer's hint and the sinks' log line. */
const changedWords = (c: ColumnsChanged) =>
  [
    c.removed.length ? `lost ${c.removed.join(", ")}${c.removed_more ? ` and ${c.removed_more} more` : ""}` : "",
    c.added.length ? `gained ${c.added.join(", ")}${c.added_more ? ` and ${c.added_more} more` : ""}` : "",
  ]
    .filter(Boolean)
    .join(", ");

/** A list run's rareLater as the browser sent it: well-formed entries only, 50 at most (the extension's own cap). */
const rareFields = (x: unknown): RareField[] =>
  (Array.isArray(x) ? x : [])
    .filter((f): f is RareField => !!f && typeof f.name === "string" && typeof f.css === "string" && typeof f.items === "number" && (f.attr === undefined || typeof f.attr === "string"))
    .slice(0, 50);

type Started = { runId: string; done: Promise<void> };

/** What starts a run and reports its rows, progress and end to on: a browser job through the hub, or mode join's own work. It must end with a done event and never reject (a lost rejection leaves the run running). */
type Exec = (runId: string, on: (e: RunEvent) => void) => void;
/** A Maps search, or a Maps run's places opened again (retry_failed_from: details with the google_maps step). */
const onMaps = (job: RemoteJob) => job.mode === "maps" || (job.mode === "details" && !!job.steps?.some((s) => s.kind === "action" && s.action === "google_maps"));
const viaHub =
  (d: Deps, conn: HubConn, job: RemoteJob): Exec =>
  (runId, on) =>
    onMaps(job) ? mapsTurn(d, conn, runId, on, (o) => d.hub.run(conn, runId, job, o)) : d.hub.run(conn, runId, job, on);

/**
 * Creates the run (browser = kind) and streams its rows into SQLite; exec starts the work. done resolves once the run has
 * ended and `after` (sinks, cleanup) has run.
 */
function startRun(d: Deps, kind: string, exec: Exec, spec: object, o: RunOpts = {}): Started {
  const runId = randomUUID();
  d.store.createRun(runId, kind, JSON.stringify(spec), o.recipeId ?? null);
  const mode = (spec as RunSpec).mode ?? "list";
  const ctx: ReasonContext = { browser: kind === "chrome" ? "chrome" : "headless", mode };
  const ended = new Promise<void>((resolve) =>
    exec(runId, (e) => {
      if (e.type === "rows") d.store.addRows(runId, e.startIdx, REASONED.has(mode) ? e.rows.map((r) => withReason(r, ctx)) : e.rows);
      else if (e.type === "progress") progress.set(runId, { done: e.done, total: e.total, message: e.message });
      else {
        try {
          const later = rareFields(e.rareLater);
          if (later.length) d.store.setRareLater(runId, later);
          if (e.stopReason === "login_required") d.store.setStopReason(runId, e.stopReason); // only a reason the daemon knows
          finish(d, runId, mode, e.status, e.error, o, Array.isArray(e.grown) ? e.grown.filter((g) => typeof g === "string") : undefined);
        } finally {
          progress.delete(runId);
          resolve();
        }
      }
    }),
  );
  const after = o.after;
  const done = after ? ended.then(() => after(runId)).catch((e) => console.error(`hasat: after run ${runId}: ${errorText(e)}`)) : ended;
  ending.set(runId, done);
  void done.finally(() => ending.delete(runId));
  return { runId, done };
}

/** cancel_run for the runs waiting in the daemon (mode join, a Maps run before its turn): ends their wait. */
const stops = new Map<string, () => void>();
const JOIN_WAIT_S = 30 * 60; // ponytail: a fixed cap; a fan-out that runs longer is joined by a later call

/**
 * Maps searches go one at a time (per store: one daemon): seven at once got five blocked by Google's captcha. A Maps run
 * waits here for the one before it to end, then goes to its browser like any run (whose FIFO queue may hold it again).
 * ponytail: one queue for every Maps run, whatever the browser; a per-browser queue if headless and Chrome runs must overlap
 */
const mapsTail = new WeakMap<object, Promise<void>>();
const QUEUED = "queued — Maps searches run one at a time; this one starts when the one before it ends";

/** viaHub for a Maps job: launch once the Maps run before it has ended; until then cancel_run (stops) ends it. */
function mapsTurn(d: Deps, conn: HubConn, runId: string, on: (e: RunEvent) => void, launch: (on: (e: RunEvent) => void) => void) {
  let ended!: () => void;
  const done = new Promise<void>((r) => (ended = r));
  const pass = (e: RunEvent) => {
    try {
      on(e);
    } finally {
      if (e.type === "done") ended();
    }
  };
  const before = mapsTail.get(d.store) ?? Promise.resolve();
  mapsTail.set(d.store, before.then(() => done)); // a cancelled run ends at once: the next still waits for the one before it
  on({ type: "progress", done: 0, message: QUEUED });
  stops.set(runId, () => {
    stops.delete(runId);
    pass({ type: "done", status: "cancelled" });
  });
  void before.then(() => {
    if (!stops.delete(runId)) return; // cancelled while it waited
    // the browser can go while a run waits (headless closes when idle): a run sent to it would never end
    if (!d.hub.list().some((c) => c.id === conn.id)) pass({ type: "done", status: "failed", error: "browser extension disconnected while the run waited its turn" });
    else {
      progress.delete(runId); // its turn: "queued" no more, the browser's progress follows
      launch(pass);
    }
  });
}

/**
 * mode join: a run that opens no page — the base run's rows, then aggregate and join (finish). A source still running is
 * waited for (≤ 30 min); one that failed or was cancelled, or is still running then, fails this run, naming it.
 */
function startJoin(d: Deps, p: { base: string; combine: Combine }, spec: object, o: RunOpts = {}): Started {
  const ids = [...new Set([p.base, ...(p.combine.join ?? []).map((j) => j.runId)])];
  return startRun(
    d,
    "none",
    (runId, on) => {
      const work = async (): Promise<RunEvent> => {
        const running = ids.filter((id) => d.store.getRun(id)?.status === "running");
        if (running.length) {
          on({ type: "progress", done: 0, total: running.length, message: `waiting for ${running.length} run${running.length > 1 ? "s" : ""}: ${running.join(", ")}` });
          const stopped = new Promise<true>((r) => stops.set(runId, () => r(true)));
          if ((await Promise.race([within(Promise.all(running.map((id) => ending.get(id))), JOIN_WAIT_S), stopped])) === true) return { type: "done", status: "cancelled" };
        }
        for (const id of ids) {
          const s = d.store.getRun(id)?.status;
          if (s === "running") return { type: "done", status: "failed", error: `run ${id} did not end within ${JOIN_WAIT_S / 60} minutes — join it with a later call` };
          if (s === "failed" || s === "cancelled") return { type: "done", status: "failed", error: `run ${id} ended ${s} — nothing to join` };
        }
        on({ type: "rows", startIdx: 0, rows: d.store.rows(p.base) });
        return { type: "done", status: "completed" };
      };
      // done goes out once, outside the catch: a throwing finish must not run again (a second combine) or escape
      void work()
        .catch((e): RunEvent => ({ type: "done", status: "failed", error: errorText(e) }))
        .then(on)
        .catch((e) => console.error(`hasat: join run ${runId}: ${errorText(e)}`))
        .finally(() => stops.delete(runId));
    },
    spec,
    { ...o, cleaning: false, combine: p.combine },
  );
}

/**
 * startRun for a run holding use_session cookies: they are dropped when the run ends, or at once when it cannot start.
 * A failing cleanup is logged and never skips `after` (the recipe's sinks).
 */
async function startWithSession(d: Deps, conn: HubConn, job: RemoteJob, spec: object, o: RunOpts, cleanup?: () => Promise<void>): Promise<Started> {
  if (!cleanup) return startRun(d, conn.kind, viaHub(d, conn, job), spec, o);
  const drop = () => cleanup().catch((e) => console.error(`hasat: dropping the session cookies: ${errorText(e)}`));
  try {
    return startRun(d, conn.kind, viaHub(d, conn, job), spec, {
      ...o,
      after: async (runId) => {
        await drop();
        await o.after?.(runId);
      },
    });
  } catch (e) {
    await drop();
    throw e;
  }
}

/**
 * Routes a job to the fastest safe execution engine:
 * 1. Browser-free FastEngine for text, json, and shopify (when !chrome, !use_session, !unblocker, !HASAT_DISABLE_FAST_HTTP, !HASAT_USE_MV3_HEADLESS)
 * 2. Isolated DirectBrowser for headless list/details/api/contacts/images (passing per-run use_session cookies into isolated BrowserContext)
 * 3. MV3/Hub fallback for Chrome, Maps, unblocker, HASAT_USE_MV3_HEADLESS=1, or unit test mock Deps.
 */
async function startJob(
  d: Deps,
  browser: Browser,
  wantSession: boolean | undefined,
  job: RemoteJob,
  spec: object,
  o: RunOpts,
  robotsReason?: string,
  fastOpts?: { pageCursor?: number },
): Promise<Started> {
  const chromeConnected = browser !== "headless" && Boolean(d.hub?.pick?.("chrome"));
  const chromeOnly = browser === "chrome" || chromeConnected;
  const mv3Forced = process.env.HASAT_USE_MV3_HEADLESS === "1";
  const fastAllowed = Boolean(d.fastEngine) && process.env.HASAT_DISABLE_FAST_HTTP !== "1" && !mv3Forced && !chromeOnly && !wantSession && !job.unblocker;
  const directAllowed = Boolean(d.directBrowser?.isEnabled()) && !useMv3Headless() && !chromeOnly && !job.unblocker;

  const metered=Boolean(o.recipeId) && d.store.traffic.active();
  const isTextJob = job.mode === "details" && Boolean(job.steps?.some((s) => s.kind === "text"));

  // Saved and scheduled recipes share one local ledger. No automatic escalation to an
  // uncontrolled browser, credentials, alternate TLS client, or third-party traffic.
  if(metered){
    if(!d.fastEngine || process.env.HASAT_DISABLE_FAST_HTTP==="1" || mv3Forced || browser==="chrome" ||
      wantSession || job.unblocker || job.preActions?.length || job.respectRobots===false ||
      (!isTextJob && job.mode!=="json"))throw Error("Site budget: this recipe needs an unmetered browser or an unsupported route. No request sent.");
    const origins=new Set(("requests" in job?job.requests.map(x=>x.url):"urls" in job?job.urls:[]).map(u=>new URL(u).origin));
    const checkRules=async(u:URL)=>{
      const rules=await d.fastEngine!.robots.check(u.href,{respectRobots:true});
      if(!rules.allowed)throw new SiteBudgetError("Site rules do not permit this request");
      // A site-mandated minimum spacing across all clients cannot be verified here.
      if(rules.crawlDelayMs)throw new SiteBudgetError("Site spacing rule cannot be guaranteed; no data request sent");
    };
    return startRun(d,"fast",(runId,on)=>{
      const ac=new AbortController();stops.set(runId,()=>ac.abort());
      void withRecipeBudget({traffic:d.store.traffic,runId,signal:ac.signal,origins,checkRules},()=>
        job.mode==="json"
          ?runFastJsonJob(job,d.fastEngine!,on,{signal:ac.signal})
          :runFastTextJob(job as Extract<RemoteJob,{mode:"details"}>,d.fastEngine!,undefined,on,{signal:ac.signal})
      ).finally(()=>stops.delete(runId));
    },spec,o);
  }

  if (fastAllowed && isTextJob) {
    return startRun(
      d,
      "fast",
      (runId, on) => {
        const ac = new AbortController();
        stops.set(runId, () => ac.abort());
        void runFastTextJob(job, d.fastEngine!, directAllowed ? d.directBrowser : undefined, on, {
          robotsReason,
          signal: ac.signal,
          ...(fastOpts?.pageCursor !== undefined ? { pageCursor: fastOpts.pageCursor } : {}),
        }).finally(() => stops.delete(runId));
      },
      spec,
      o,
    );
  }

  if (fastAllowed && job.mode === "json") {
    return startRun(
      d,
      "fast",
      (runId, on) => {
        const ac = new AbortController();
        stops.set(runId, () => ac.abort());
        void runFastJsonJob(job, d.fastEngine!, on, { robotsReason, signal: ac.signal }).finally(() => stops.delete(runId));
      },
      spec,
      o,
    );
  }

  if (fastAllowed && job.mode === "shopify") {
    return startRun(
      d,
      "fast",
      (runId, on) => {
        const ac = new AbortController();
        stops.set(runId, () => ac.abort());
        void runFastShopifyJob(job, on, { signal: ac.signal }).finally(() => stops.delete(runId));
      },
      spec,
      o,
    );
  }

  if (directAllowed && d.directBrowser!.canHandle(job)) {
    let cookies: SessionCookie[] | undefined;
    if (wantSession) {
      const chrome = d.hub.pick("chrome");
      if (!chrome) throw new Error(NO_SESSION);
      const url = jobUrl(job);
      const r = await d.hub.request<{ granted: boolean; cookies?: SessionCookie[] }>(chrome, { type: "cookies", url }, 150_000);
      if (!r.granted) throw new Error(`the user did not allow using the ${new URL(url).hostname} session (or did not answer within 2 minutes)`);
      cookies = r.cookies ?? [];
    }
    return startRun(
      d,
      "headless",
      (runId, on) => {
        const ac = new AbortController();
        stops.set(runId, () => ac.abort());
        void d.directBrowser!.runJob(job, on, { cookies, signal: ac.signal }).finally(() => stops.delete(runId));
      },
      spec,
      o,
    );
  }

  const conn = await d.instance(browser);
  const cleanup = wantSession && conn.kind === "headless" ? await useSession(d, jobUrl(job)) : undefined;
  return startWithSession(d, conn, job, spec, o, cleanup);
}

type DocChunkOpts = { cursor?: number; section?: string };

/** Waits up to wait_seconds for the run, then returns its view (the run continues in the background). */
async function waitView(d: Deps, s: Started, waitSeconds = 25, rows = 10, b: Budget = BUDGET, w?: View, chunkOpts?: DocChunkOpts, compact = false) {
  await within(s.done, waitSeconds);
  try {
    return view(d, s.runId, 0, rows, b, w, chunkOpts, true, compact);
  } catch (e) {
    if (!w) throw e;
    throw new Error(`${errorText(e)} — the run ${s.runId} was started: get_run ${JSON.stringify({ run_id: s.runId })} with a fixed where, columns or sort reads it`);
  }
}

type RunSpec = { mode?: string; url?: string; urls?: string[]; url_count?: number; urls_key?: string; urls_skipped?: UrlsSkipped; recipe?: string; scheduled?: boolean; respect_robots?: boolean; robots_reason?: string; picked?: boolean; aggregate?: unknown; api?: { fields?: unknown[] }; json?: { fields?: unknown[] } };
/** The run's columns were picked by path (api / json fields): its rows have no item shapes of their own, only empty cells. */
const picked = (spec: RunSpec) => !!(spec.picked || spec.aggregate || spec.api?.fields?.length || spec.json?.fields?.length);

/** respect_robots false wants the user's word for it (robots_reason): for one release its absence is a warning, later an error. */
const noReason = (respect: boolean | undefined, reason: string | undefined, [flag, field] = ["respect_robots", "robots_reason"]) =>
  respect === false && !reason ? [`${flag} false without ${field} — say why (the user's permission); it will be required in a later version`] : [];
/** A recipe's robotsReason is the word for its own respectRobots false only: a one-off override (run_recipe respect_robots false) never borrows it. */
const ownReason = (r: Recipe) => (r.respectRobots === false ? r.robotsReason : undefined);
/** What a run spec keeps of robots.txt turned off: respect_robots false, and the reason when given. */
const robotsSpec = (respect: boolean | undefined, reason: string | undefined) => (respect === false ? { respect_robots: false, ...(reason ? { robots_reason: reason } : {}) } : {});

/**
 * What robots.txt did to a run: allowed, how many pages it disallowed, how many it could not read (robots.txt unreachable: a transient outage,
 * the pages may be fine — their rows too are _status robots_disallowed), how many were on a host that answered neither robots.txt nor its root (rows _status error),
 * the start page it disallowed or could not read, or not checked.
 */
function robotsOf(spec: RunSpec, error: string | null, quality: Record<string, number>, pages: number, u = { robots: 0, site: 0 }): string | undefined {
  if (spec.mode === "join") return undefined; // no page was opened
  if (spec.respect_robots === false) return "not checked (respect_robots: false)";
  const n = (quality.robots_disallowed ?? 0) - u.robots;
  const said = [
    n > 0 ? `${n} of ${pages} pages disallowed by robots.txt — their rows have _status robots_disallowed` : "",
    u.robots ? `${u.robots} of ${pages} pages: robots.txt unreachable (a transient outage, the pages may be fine; asked again after 60 s) — their rows have _status robots_disallowed too` : "",
    u.site ? `${u.site} of ${pages} pages: their site did not answer robots.txt nor its root (it looks down or blocks this network) — their rows have _status error` : "",
  ].filter(Boolean);
  if (said.length) return said.join("; ");
  if (error?.includes(SITE_DOWN)) return "not read: the site did not answer robots.txt nor its root (see error)";
  if (error?.startsWith("robots.txt unreachable")) return `unreachable: ${error.replace(/ — .*$/, "")} — a transient outage, the page itself may be fine; asked again after 60 s`;
  if (error?.startsWith("robots.txt")) return `disallowed: ${error.replace(/^robots\.txt disallows /, "").replace(/ — .*$/, "")}`;
  return "allowed";
}

/** Where a run came from: a recipe's schedule, a recipe run on request (run_recipe), or an agent's / API call (scrape, discover_urls). */
export const runSource = (r: Pick<RunRecord, "recipe_id" | "spec">): "schedule" | "recipe" | "mcp" =>
  !r.recipe_id ? "mcp" : (JSON.parse(r.spec) as RunSpec).scheduled ? "schedule" : "recipe";

/** What list_runs says about a run (get_run says the same, plus rows). */
function summary(d: Deps, r: RunRecord, reasonChars = 0) {
  const spec = JSON.parse(r.spec) as RunSpec;
  return {
    run_id: r.id,
    status: r.status,
    source: runSource(r),
    row_count: r.status === "running" ? d.store.countRows(r.id) : r.row_count,
    progress: r.status === "running" ? progress.get(r.id) : undefined,
    started_at: new Date(r.started_at).toISOString(),
    finished_at: r.finished_at ? new Date(r.finished_at).toISOString() : undefined,
    mode: spec.mode ?? "list",
    url: spec.url ?? spec.urls?.[0],
    url_count: spec.url_count ?? spec.urls?.length,
    recipe_id: r.recipe_id ?? undefined,
    recipe_name: r.recipe_id ? spec.recipe : undefined,
    robots_override: spec.respect_robots === false ? { reason: spec.robots_reason ? cutCell(spec.robots_reason, reasonChars) : null } : undefined, // null: turned off without saying why
    columns_changed: r.columns_changed ? (true as const) : undefined,
  };
}

/**
 * A list over several pages in words: the pages that did not come out fully (the first 5), the ones never read (max_items reached, or the
 * run cancelled or stopped) and the page whose columns every page is read with.
 */
function manyHint(src: ReturnType<Store["sources"]>, notOk: number, given: number, status: string): string {
  const unread = status === "running" ? 0 : given - src.pages;
  const why = status === "cancelled" ? "the run was cancelled" : status === "completed" ? "max_items reached" : "the run stopped: see error";
  return [
    notOk ? `${notOk} of ${src.pages} URLs did not come out fully: ${src.notOk.join(", ")}${notOk > src.notOk.length ? ` and ${notOk - src.notOk.length} more` : ""} — their rows (by _source_url) have _status and _error or _warning` : "",
    unread > 0 ? `${unread} of ${given} URLs not read (${why})` : "",
    src.columnsFrom && (given > 1 || src.pages > 1) ? `every page is read with the columns of the first that gave rows: ${src.columnsFrom}` : "",
  ]
    .filter(Boolean)
    .join("; ");
}

/** The columns of `shown` that are not text (number, boolean, null, mixed); undefined when every one is text, as in DOM modes. */
function columnTypes(types: Record<string, string>, shown: Set<string>) {
  const t = Object.entries(types).filter(([k]) => shown.has(k));
  return t.length ? Object.fromEntries(t) : undefined;
}
/** Column types as a count per type ({number: 5, boolean: 31}), when the budget has no room for their names. */
const typeCounts = (t: Record<string, string>) => Object.values(t).reduce<Record<string, number>>((m, x) => ((m[x] = (m[x] ?? 0) + 1), m), {});

/**
 * A run and a page of its rows. b: the budget goes to the meta first — when it and one row cut hardest would not fit, shape groups
 * shrink to key + count, column types to a count per type (column_types_cut) and the columns shown halve down to 10 — then rows are dropped from the
 * end to fit (next_offset then points at the first row left out) and a lone row over it is cut harder (row_cut); with b off
 * only the 1 MB page cap applies. w: where → sort → offset/limit → columns over the rows (matched counts those passing where; next_offset pages them).
 */
function view(d: Deps, runId: string, offset: number, limit: number, b: Budget = BUDGET, w?: View, chunkOpts?: DocChunkOpts, compactDoc = false, compact = false) {
  // ponytail: error, url, sink_errors, hint, join stats and failed-URL text are never cut — a run whose meta is still over the budget at 10 columns answers over it
  const r = d.store.getRun(runId);
  if (!r) throw new Error(`unknown run_id ${runId}`);
  const s = summary(d, r);
  // max_cell_chars not given: 200, except a contacts run's data columns and a text run's text stay whole — the response budget still applies
  const cells = b.cellChars ?? BUDGET.cellChars;
  const keep = b.cellChars === undefined ? spare(s.mode) : undefined;
  const all = d.store.columns(runId);
  const dropped = r.cleaning_dropped ? (JSON.parse(r.cleaning_dropped) as CleaningDrop[]) : [];
  // without a response budget (max_response_chars 0: the masa's whole read it exports from) the rows go as stored; with one, a
  // _source_url every row shares is named once and an ok row's blank _error, _reason, _next are left out
  const whole = !b.responseChars;
  const source = !whole && all.includes("_source_url") ? d.store.uniformSource(runId) : undefined;
  const keepSource = !!w?.columns?.includes("_source_url");
  const shape = whole ? (row: Row) => row : (row: Row) => quietRow(row, s.mode, source, keepSource);
  const unknown = w && checkColumns(w, all, r.status === "running");
  // the view's rows, once: matched (where) and the page come from one pass over the run
  const sel = w && viewRows(d.store, runId, w, offset, limit);
  const viewHint = sel && [unknown, notNumbersHint(sel.notNumbers, all)].filter(Boolean).join("; ");
  // Maps' image URLs are long and alike: an agent's answer leaves them out (unless columns names them), export_run (and the masa) has them
  const hidden: string[] = b.responseChars && s.mode === "maps" && !w?.columns ? all.filter((c) => c === "images") : [];
  const types = d.store.columnTypes(runId);
  // a failed run says why in its error: the "no rows" hint (json.filter, items_path…) would blame the wrong thing
  const empty = s.row_count === 0 && r.status !== "running" && r.status !== "cancelled" && !(r.status === "failed" && r.error);
  const sources = s.mode === "list" ? d.store.sources(runId) : undefined; // a list over several pages: quality counts its pages
  const quality = FAILABLE.has(s.mode) ? d.store.quality(runId) : (sources?.quality ?? {});
  const pages = Object.values(quality).reduce((a, b) => a + b, 0);
  const notOk = pages - (quality.ok ?? 0);
  const reasons = REASONED.has(s.mode) ? d.store.quality(runId, "_reason") : {}; // the rows that are not ok, per code
  // why the run itself failed, or stopped short: its error, else a list's pagination that ran out at a sign-in wall
  const runReason = r.error ? failureReason(r.error) : r.stop_reason === "login_required" ? "login_required" : undefined;
  // ponytail: the first 5000 rows of an api / json run, for agents only (the masa reads with the budget off)
  const spec = JSON.parse(r.spec) as RunSpec;
  const shapes = (s.mode === "api" || s.mode === "json") && limit && b.responseChars && !picked(spec) ? shapeGroups(d.store.rows(runId, 0, 5000)) : undefined;
  const shapeHint = shapes
    ? `rows have ${shapes.groups.length} shapes${shapes.by ? ` by ${shapes.by}` : ""} (shape_groups)${shapes.filter ? ` — ${s.mode}.filter "${shapes.filter}" keeps the largest (${shapes.groups[0].count} rows${s.row_count > 5000 ? " of the first 5000" : ""})` : " — fields picks the columns of one"}`
    : undefined;
  const emptyUrls = quality.empty ?? 0;
  // the rows rowReason found not ok (_reason), not every _status: a CSV read with a caveat (partial) is an item row, said apart
  // ponytail: a json run from before _reason (2026-10-26) counts no failed URL here, its quality still does; count by _status if those matter
  const failed = Object.values(reasons).reduce((a, b) => a + b, 0) - emptyUrls;
  const failedUrls =
    s.mode === "json" && pages
      ? [
          failed > 0 ? `${failed} URLs failed — their rows have _status and _error (an HTTP error keeps the start of the response body)` : "",
          emptyUrls ? `${emptyUrls} URLs answered no items — their rows have _status empty and a _warning saying why` : "",
          quality.partial ? `${quality.partial} URLs read with a caveat — their first row has _status partial and a _warning saying why` : "",
        ]
          .filter(Boolean)
          .join("; ")
      : sources?.pages
        ? manyHint(sources, notOk, spec.url_count ?? 0, r.status) || undefined
        : undefined;
  const joins = r.join_stats ? (JSON.parse(r.join_stats) as (JoinCounts & { run_id: string })[]) : undefined;
  // the first row of a repeated key is a silent choice (an AA model's High score instead of its Max): say so, and how to choose
  const firstTaken = joins
    ?.map((j, i) => (j.picked === "first" ? `join[${i}]: ${j.duplicate_keys} extra rows of repeated keys — the first row of each key was taken; pick {max: "<column>"} or {min: "<column>"} chooses one` : ""))
    .filter(Boolean)
    .join("; ");
  const skip = spec.urls_skipped;
  const done = r.status === "completed" || r.status === "partial"; // running, cancelled or failed: not every one of them was visited
  const skippedHint = skip && `max_items ${skip.max_items}: ${done ? "visited" : "visits"} the first ${skip.max_items} of ${skip.of} URLs, ${skip.of - skip.max_items} skipped — raise or drop max_items to visit them`;
  const changed = r.columns_changed ? (JSON.parse(r.columns_changed) as ColumnsChanged) : undefined;
  const sheets = changed && r.recipe_id && d.store.getRecipe(r.recipe_id)?.sinks?.some((s) => (typeof s === "string" ? namedSink(d.cfg.sinks, s)?.type : s.type) === "sheets");
  const changedHint =
    changed &&
    `columns changed since the previous completed run of this recipe: ${changedWords(changed)}${r.status === "partial" ? " (this run was partial)" : ""} — check the page or pin fields${sheets ? "; a Sheets sink adds the gained columns to its header, the lost ones stay empty there" : ""}`;
  // a list run's leaves of later pages that never became columns: like detect_lists' fields_rare, the first 10 whose css is at most 200
  // characters (a css is never cut: a cut one reads another element), as many of them as the budget leaves; _more counts the rest
  const later = s.mode === "list" && r.rare_later ? (JSON.parse(r.rare_later) as RareField[]) : [];
  const laterShown = later.filter((f) => f.css.length <= MAX_RARE_CSS).slice(0, MAX_RARE);
  let laterN = laterShown.length;
  // Google's captcha met a Maps search (blocked place rows, or the search itself with no rows): the hint is the pace, not the URL
  const blocked = s.mode === "maps" && (quality.blocked || (!s.row_count && r.error?.startsWith("blocked:"))) ? MAPS_BLOCKED : undefined;
  const noneMatched = w?.where && s.row_count && !sel!.matched && `where kept none of the ${s.row_count} rows`;
  /** The answer without its rows, showing the first n columns; slim: shape groups as key + count, column types as counts. */
  const meta = (n: number, slim: boolean) => {
    const base0 = w?.columns ?? all.filter((c) => !hidden.includes(c));
    const base = source && !keepSource ? base0.filter((c) => c !== "_source_url") : base0;
    const columns = b.responseChars ? base.slice(0, n) : base;
    const columnsMore = base.length - columns.length || undefined;
    const ct = columnTypes(types, new Set(columns));
    const rest = failedUrls
      ? failedUrls
      : notOk
        ? `${notOk} of ${pages} pages did not come out fully (partial, empty or failed) — see quality and the _warning / _error columns${blocked ? `; ${blocked}` : ""}`
        : blocked
          ? blocked
          : columnsMore
            ? `${columnsMore} more columns not shown (rows show the first ${columns.length}) — ${s.mode === "api" || s.mode === "json" ? `${s.mode}.fields picks the ones you need; ` : ""}export_run writes all`
            : shapeHint;
    return {
      ...s,
      matched: w?.where ? sel!.matched : undefined,
      browser: r.browser,
      error: r.error ?? undefined,
      run_reason: runReason,
      run_next: runReason && nextStep(runReason, { browser: r.browser === "chrome" ? "chrome" : "headless", mode: s.mode, text: r.error ?? "" }),
      sink_errors: r.sink_errors ? (JSON.parse(r.sink_errors) as string[]) : undefined,
      columns_changed: changed,
      columns,
      columns_more: columnsMore,
      hidden_columns: hidden.length ? hidden : undefined,
      column_types: slim && ct ? typeCounts(ct) : ct,
      column_types_cut: slim && ct ? (true as const) : undefined,
      rows: [] as Row[],
      next_offset: null as number | null,
      truncated: undefined as true | undefined,
      row_cut: undefined as true | undefined,
      cells_cut: undefined as number | undefined,
      quality: pages ? quality : undefined,
      reasons: Object.keys(reasons).length ? reasons : undefined,
      fields_rare_later: laterN ? laterShown.slice(0, laterN) : undefined,
      fields_rare_later_more: later.length - laterN || undefined,
      ...(source ? { source_url: source } : {}),
      robots: robotsOf(spec, r.error, quality, pages, quality.robots_disallowed || quality.error ? d.store.robotsUnreachable(runId) : undefined),
      cleaning_dropped: dropped.length ? dropped.slice(0, 10) : undefined, // 600 empty columns of a wide API must not fill the answer
      cleaning_dropped_more: dropped.length > 10 ? dropped.length - 10 : undefined,
      join: joins,
      shape_groups: slim ? shapes?.groups.map(({ key, count }) => ({ key, count })) : shapes?.groups,
      hint: [viewHint, r.stop_reason === "login_required" ? (sources?.walls.length ? LOGIN_WALL.replace("(login_required)", `(login_required) on ${sources.walls.join(", ")}`) : LOGIN_WALL) : "", ...(empty ? [HINTS[s.mode]] : [noneMatched, skippedHint, changedHint, firstTaken, rest])].filter(Boolean).join("; ") || undefined,
    };
  };
  let n = MAX_COLUMNS;
  let slim = false;
  const rawFirst = limit ? (sel ? sel.rows[0] : d.store.rows(runId, offset, 1)[0]) : undefined;
  const first = rawFirst ? shape(rawFirst) : undefined;
  // a page always shows one row: the meta shrinks until it fits beside that row cut hardest (row_cut's 10 characters)
  const over = () => {
    if (!b.responseChars) return false;
    const m = meta(n, slim);
    const shownNow = new Set(m.columns);
    const one = first ? JSON.stringify(cutRow(Object.fromEntries(Object.entries(first).filter(([k]) => shownNow.has(k))), 10)).length : 0;
    return JSON.stringify(m).length + one + 300 > b.responseChars; // 300: next_offset, truncated, row_cut, cells_cut and the cells-cut hint
  };
  if (over()) slim = true;
  while (laterN && over()) laterN--; // the later rare leaves go before the columns do
  while (n > MIN_COLUMNS && over()) n = Math.max(MIN_COLUMNS, n >> 1);
  const v = meta(n, slim);
  const shown = new Set(v.columns);
  const only = (row: Row): Row => (w?.columns ? project(row, v.columns) : v.columns.length < all.length ? Object.fromEntries(Object.entries(row).filter(([k]) => shown.has(k))) : row);
  const rows = v.rows;
  const raws: Row[] = [];
  const cuts: number[] = []; // cells cut per row
  let bytes = 0;
  for (const raw of sel ? sel.rows : d.store.rows(runId, offset, limit)) {
    const cut = { n: 0 };
    const row = cutRow(only(shape(raw)), cells, cut, keep);
    bytes += Buffer.byteLength(JSON.stringify(row));
    if (rows.length && bytes > MAX_RESPONSE_BYTES) {
      v.truncated = true;
      break;
    }
    raws.push(raw);
    rows.push(row);
    cuts.push(cut.n);
  }
  v.next_offset = offset + rows.length < (v.matched ?? s.row_count) ? offset + rows.length : null;
  // the next call, ready: an agent that sees …(+N) and no way on fetches the data around Hasat. Set before fit so the
  // budget counts it; fewer rows only shorten it.
  const hint = v.hint;
  const noteCuts = () => {
    const n = cuts.slice(0, rows.length).reduce((a, x) => a + x, 0);
    v.cells_cut = n || undefined;
    v.hint = hint ?? (n ? `${n} cells cut${v.row_cut ? "" : ` to ${cells} characters`} — get_run ${JSON.stringify({ run_id: runId, ...w?.args, max_cell_chars: 0 })} returns them whole` : undefined);
  };
  noteCuts();
  if (fit(v, ["rows"], b.responseChars, 1).rows) Object.assign(v, { truncated: true, next_offset: offset + rows.length });
  // For single-row text/read documents, use lossless section-indexed chunking instead of collapsing the cell to a 209-char stub (H_5).
  let docMeta: { total_chars: number; returned_range: [number, number]; next_cursor: number | null; sections: DocSection[]; useful_ratio: number; matched_section?: DocSection; section_not_found?: true } | undefined;
  const isDocMode = s.mode === "text" || s.mode === "read";
  const singleDocEligible =
    isDocMode &&
    rows.length === 1 &&
    s.row_count === 1 &&
    s.status === "completed" &&
    !r.error &&
    !v.hint &&
    !v.reasons &&
    !v.sink_errors &&
    !v.columns_changed &&
    (!v.robots || v.robots === "allowed") &&
    !w?.where &&
    !w?.columns &&
    !w?.sort &&
    b.responseChars > 0 &&
    b.cellChars === undefined &&
    typeof raws[0]?.text === "string";
  if (
    isDocMode &&
    rows.length === 1 &&
    s.row_count === 1 &&
    b.cellChars === undefined &&
    ((b.responseChars && JSON.stringify(v).length > b.responseChars) || chunkOpts?.cursor !== undefined || chunkOpts?.section !== undefined)
  ) {
    const reserve = singleDocEligible && compactDoc ? 650 : Math.max(1500, JSON.stringify({ ...v, rows: [] }).length + 450);
    const baseRow = singleDocEligible && compactDoc ? ({ _status: raws[0]._status, text: raws[0].text } as Row) : only(shape(raws[0]));
    const fitted = fitDocumentRow(baseRow, {
      textColumn: "text",
      maxResponseChars: b.responseChars,
      cursor: chunkOpts?.cursor,
      section: chunkOpts?.section,
      reserveOverhead: reserve,
    });
    if (fitted) {
      rows[0] = fitted.chunk.truncated ? { ...fitted.row, _status: "partial" } : fitted.row;
      if (fitted.chunk.truncated) v.truncated = true;
      docMeta = {
        total_chars: fitted.chunk.total_chars,
        returned_range: fitted.chunk.returned_range,
        next_cursor: fitted.chunk.next_cursor,
        sections: fitted.chunk.sections,
        useful_ratio: fitted.chunk.useful_ratio,
        ...(fitted.chunk.matched_section ? { matched_section: fitted.chunk.matched_section } : {}),
        ...(fitted.chunk.section_not_found ? { section_not_found: true } : {}),
      };
    }
  }
  // a row that alone is over the budget: its cells cut shorter, not the answer — first to the default cut, which a text run's text was spared
  if (!docMeta) {
    for (const n of [cells, 50, 10])
      if (b.responseChars && rows.length === 1 && JSON.stringify(v).length > b.responseChars) {
        const cut = { n: 0 };
        rows[0] = cutRow(only(shape(raws[0])), n, cut);
        cuts[0] = cut.n;
        v.row_cut = true;
      }
  }
  noteCuts();
  // H_5 v2: On single-row healthy or chunked document scrapes, strip redundant tabular wrapper fields so useful content density stays >= 0.80 (static) / >= 0.90 (large).
  if (compactDoc && singleDocEligible && !v.row_cut && (rows[0]._status === "ok" || Boolean(docMeta))) {
    const docRow: Row = { _status: rows[0]._status, text: rows[0].text };
    if (docMeta) {
      const compactSections = docMeta.sections.slice(0, 12).map((sec) => `${sec.start}:${sec.heading}`);
      const nextPageCursor = typeof raws[0]?.next_page_cursor === "number" ? raws[0].next_page_cursor : undefined;
      const rowWarning = typeof raws[0]?._warning === "string" && raws[0]._warning ? raws[0]._warning : undefined;
      return {
        ...({} as typeof v),
        run_id: s.run_id,
        status: s.status,
        ...(v.truncated ? { truncated: true as const } : {}),
        total_chars: docMeta.total_chars,
        returned_range: docMeta.returned_range,
        next_cursor: docMeta.next_cursor,
        ...(nextPageCursor !== undefined ? { next_page_cursor: nextPageCursor } : {}),
        ...(rowWarning ? { _warning: rowWarning } : {}),
        ...(compactSections.length ? { sections: compactSections } : {}),
        ...(docMeta.matched_section ? { matched_section: docMeta.matched_section } : {}),
        ...(docMeta.section_not_found ? { section_not_found: true as const } : {}),
        rows: [docRow],
      };
    }
    return {
      ...({} as typeof v),
      status: s.status,
      rows: [docRow],
    };
  }
  const out = docMeta ? { ...v, ...docMeta } : v;
  if (compact && out.rows.length > 0 && !docMeta) {
    const c = compactRows(out.rows, out.columns);
    return {
      ...out,
      columns: c.columns,
      rows: c.rows,
      compact: {
        constants: c.constants,
        dropped_columns: c.dropped_columns,
        numeric_summary: c.numeric_summary,
        savings_pct: c.savings_pct,
      },
    };
  }
  return out;
}

/**
 * The lists on a page, best first. Within the answer budget like every tool: each candidate's first 30 fields (fields_more
 * counts the rest) in sample rows of cells cut at 200 characters, and candidates past the budget counted (candidates_more)
 * — a page of long items (arXiv's list) once answered 584K. The rare leaves (fields_rare, fields_rare_more counts the others)
 * come last: the first 10 whose css is at most 200 characters (a css is never cut: a cut one reads another element), as many as the
 * budget leaves once the candidates are in.
 */
/** Why a detect answer needs a word: the page answered an error (its lists may be its menu), or there is no list and the page is a block page or a JSON / CSV / XML document. */
function detectHint(page: PageFacts, found: number, browser: Instance): string | undefined {
  if (pageBlocked(page)) return found ? `the lists found may belong to the error page, not the content: ${blockedAdvice(page, browser)}` : `no list: ${blockedAdvice(page, browser)}`;
  const note = structuredNote(page.contentType, page.sniffed);
  return note && !found ? `no list: ${note}` : undefined;
}

export async function detectLists(d: Deps, raw: unknown) {
  const a = detectArgs.parse(raw);
  const browser = a.browser ?? "auto";
  const chromeConnected = browser !== "headless" && Boolean(d.hub?.pick?.("chrome"));
  const useDirect = Boolean(d.directBrowser?.isEnabled()) && browser !== "chrome" && !chromeConnected;
  let kind: Instance;
  let reply: Awaited<ReturnType<Hub["detect"]>>;
  if (useDirect) {
    kind = "headless";
    reply = await d.directBrowser!.detectLists(a.url, { respectRobots: a.respect_robots !== false, timeoutMs: loadMs(a) });
    // If an AWS WAF challenge (202) or captcha page was detected with no candidates, let MV3 unblocker attempt its 15 s auto-clear / captcha diagnosis
    const page = Array.isArray(reply) ? undefined : reply.page;
    const cands = Array.isArray(reply) ? reply : reply.candidates;
    if (!cands.length && page && (page.challenge || (page.status ?? 0) === 202)) {
      const conn = await d.instance(browser);
      kind = conn.kind;
      reply = await d.hub.detect(conn, a.url, a.respect_robots === false ? false : undefined, loadMs(a));
    }
  } else {
    const conn = await d.instance(browser);
    kind = conn.kind;
    reply = await d.hub.detect(conn, a.url, a.respect_robots === false ? false : undefined, loadMs(a));
  }
  const conn = { kind };
  const rares: { rare: RareField[]; more: number }[] = [];
  // a page with no list that answered an error (or is a block page) comes with its status: the empty answer then says why
  const blocked = Array.isArray(reply) ? undefined : reply.page;
  const candidates = (Array.isArray(reply) ? reply : reply.candidates).map(({ fields_rare = [], fields_rare_more = 0, ...c }) => {
    const fields = c.fields.slice(0, MAX_FIELDS);
    const shown = new Set(fields);
    const more = c.fields.length - fields.length;
    const sample = c.sample.map((r) => cutRow(more ? Object.fromEntries(Object.entries(r).filter(([k]) => shown.has(k))) : r, BUDGET.cellChars));
    const rare = fields_rare.filter((r) => r.css.length <= MAX_RARE_CSS).slice(0, MAX_RARE);
    rares.push({ rare, more: fields_rare_more + fields_rare.length - rare.length });
    // use: what to copy into scrape — item (or candidate) picks the list; container is only where it lives, never an item
    const use = { item: c.item, candidate: c.index };
    return { use, ...c, fields, ...(more ? { fields_more: more } : {}), sample } as Omit<Candidate, "fields_rare" | "fields_rare_more"> & { use: typeof use; fields_more?: number; fields_rare?: RareField[]; fields_rare_more?: number };
  });
  // every candidate carries how many rare leaves it has before the candidates are fitted, so a cut is always counted
  const total = rares.map((r) => r.more + r.rare.length);
  candidates.forEach((c, i) => {
    if (total[i]) c.fields_rare_more = total[i];
  });
  const warnings = noReason(a.respect_robots, a.robots_reason);
  // what the page was when it is no content (an error page's lists too), else no list on a page that loaded
  const reason = (blocked && pageReason(blocked)) || (candidates.length ? undefined : "empty");
  const res = {
    url: a.url,
    browser: conn.kind,
    candidates,
    candidates_more: undefined as number | undefined,
    reason,
    next: reason && nextStep(reason, { browser: conn.kind, mode: "detect", http: blocked?.status }),
    hint: blocked ? detectHint(blocked, candidates.length, conn.kind) : undefined,
    warnings: warnings.length ? warnings : undefined,
  };
  let dropped = fit(res, ["candidates"], BUDGET.responseChars, 1).candidates;
  if (dropped) {
    res.candidates_more = dropped; // the count is part of the answer: fit again with it in
    dropped += fit(res, ["candidates"], BUDGET.responseChars, 1).candidates;
  }
  res.candidates_more = dropped || undefined;
  // then the entries, candidate by candidate, as many as the budget leaves; the count becomes what is not shown
  res.candidates.forEach((c, i) => {
    const { rare } = rares[i];
    const show = (k: number) => {
      if (k) c.fields_rare = rare.slice(0, k);
      else delete c.fields_rare;
      if (total[i] - k) c.fields_rare_more = total[i] - k;
      else delete c.fields_rare_more;
    };
    let k = 0;
    while (k < rare.length) {
      show(k + 1);
      if (JSON.stringify(res).length > BUDGET.responseChars) break;
      k++;
    }
    show(k);
  });
  return res;
}

/** mode join's sources, resolved before the run starts (running ones allowed: the run waits for them). */
function joinPlan(d: Deps, a: ScrapeArgs) {
  if (!a.base) throw new Error('mode "join" needs base {run_id | recipe_id}: the run whose rows the table starts from');
  if (!a.join?.length) throw new Error('mode "join" needs join [{run_id | recipe_id, on}]: the runs to add by key');
  const extra = (["url", "urls", "urls_from", "browser", "use_session"] as const).filter((k) => a[k] !== undefined);
  if (extra.length) throw new Error(`mode "join" reads runs only — drop ${extra.join(", ")}`);
  return { base: sourceRun(d, a.base, true), combine: combineOf(d, a.aggregate, a.join, true)! };
}

const NOT_RETRYABLE = new Set(["shopify", "join", "api", "crawl"]);

/** A new run of only the rows that are not ok, then those rows replaced into the original order. */
async function retryFailed(
  d: Deps,
  a: { retry_failed_from?: string; wait_seconds?: number; preview_rows?: number; browser?: Browser; use_session?: boolean; respect_robots?: boolean; robots_reason?: string; timeout_seconds?: number; concurrency?: number; delay_ms?: number; max_cell_chars?: number; max_response_chars: number; where?: string; columns?: string[]; sort?: { by: string; desc?: boolean }[] },
  recipe?: Recipe,
) {
  const runId = sourceRun(d, { run_id: a.retry_failed_from }); // a running run is refused: its failed rows are not all in yet
  const run = d.store.getRun(runId)!;
  const spec = (() => {
    try {
      return JSON.parse(run.spec) as Record<string, unknown>;
    } catch {
      return {};
    }
  })();
  const owned = run.recipe_id ? d.store.getRecipe(run.recipe_id) : undefined;
  if (recipe && run.recipe_id && run.recipe_id !== recipe.id) throw new Error(`run ${runId} belongs to recipe ${run.recipe_id}, not ${recipe.id}`);
  if (run.recipe_id && !owned && !recipe) throw new Error(`run ${runId}'s recipe ${run.recipe_id} is gone — it cannot be retried`);
  const useRecipe = recipe ?? owned;
  const mode = (useRecipe?.mode ?? spec.mode) as string | undefined;
  if (!mode) throw new Error(`run ${runId} has no mode in its spec — it cannot be retried`);
  if (NOT_RETRYABLE.has(mode)) throw new Error(`a ${mode} run cannot be retried from its rows: the job is not a list of page URLs`);
  if (useRecipe?.aggregate ?? spec.aggregate) throw new Error(`run ${runId} is aggregated: its rows are groups over every page, not one page each — run it again instead`);
  const notOk = notOkIn(mode);
  const failed = d.store.rows(runId).filter(notOk);
  let urls: string[];
  try {
    urls = failedUrls(failed, notOk);
  } catch (e) {
    throw new Error(`run ${runId} cannot be retried: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!urls.length) throw new Error(`run ${runId} has no row that is not ok`);
  const wait = { wait_seconds: a.wait_seconds, preview_rows: a.preview_rows };
  const budget = budgetOf(a);
  const view = viewOf(a);
  // what this call says over what the run was started with (a session, robots, a longer timeout its rows' _next asked for)
  const given = Object.fromEntries(
    Object.entries({ use_session: a.use_session, respect_robots: a.respect_robots, robots_reason: a.robots_reason, timeout_seconds: a.timeout_seconds, concurrency: a.concurrency, delay_ms: a.delay_ms }).filter(([, v]) => v !== undefined),
  );
  const { url: _url, urls: _urls, retry_failed_from: _again, urls_skipped: _sk, url_count: _uc, urls_key: _uk, recipe: _name, scheduled: _sch, picked: _pk, ...rest } = spec;
  const fromSpec = (args: object) => {
    try {
      return scrapeArgs.parse({ ...rest, ...args, ...given });
    } catch (e) {
      throw new Error(`run ${runId} cannot be retried from its spec: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  if (mode === "maps") {
    // its places, each opened with the google_maps step; still a Maps run (one at a time, its own options, columns and sinks)
    if(useRecipe && d.store.traffic.active())throw new SiteBudgetError("Site budget: browser-only recipe retry is paused; no request sent");
    const release=useRecipe ? d.store.traffic.enterLegacy() : ()=>{};
    let started:Started;
    try {
      const own = useRecipe ? undefined : fromSpec({ mode: "maps", url: (spec.url as string | undefined) ?? urls[0] });
      const respect = a.respect_robots ?? (useRecipe ? useRecipe.respectRobots : own!.respect_robots);
      const { maxItems: _all, ...options } = useRecipe?.options ?? optionsOf(own!); // the places to retry, not the first max_items
      const job: RemoteJob = { mode: "details", urls, actions: [], steps: [{ kind: "action", action: "google_maps" }], options, ...(respect === false ? { respectRobots: false } : {}) };
      const conn = await d.instance(a.browser ?? useRecipe?.browser ?? own?.browser ?? "auto");
      const session = useRecipe ? a.use_session || useRecipe.requiresSession : own!.use_session;
      const cleanup = session && conn.kind === "headless" ? await useSession(d, urls[0]) : undefined;
      // the run's own args go with it: a retry of this retry is still the same Maps run (options, browser, session)
      const specOut = { ...(own ? withoutView(own) : {}), mode: "maps", urls, retried_from: runId, ...(useRecipe ? { recipe: useRecipe.name } : {}), ...robotsSpec(job.respectRobots, a.robots_reason ?? (useRecipe ? ownReason(useRecipe) : (spec.robots_reason as string | undefined))) };
      started = await startWithSession(d, conn, job, specOut, { cleaning: defaultCleaning("maps", useRecipe?.cleaning), mergeFrom: runId, recipeId: useRecipe?.id, ...(useRecipe ? { after: (id: string) => deliverSinks(d, id, useRecipe) } : {}) }, cleanup);
    }catch(e){release();throw e;}
    void started.done.then(release,release);
    return waitView(d, started, wait.wait_seconds, wait.preview_rows, budget, view);
  }
  // a json url_template fan-out is retried from its failed rows: they hold the {column} values the template fills
  const template = mode === "json" && (useRecipe ? useRecipe.json?.urlTemplate : (spec.json as { url_template?: string } | undefined)?.url_template);
  if (useRecipe) {
    // the call's timeout, concurrency and delay over the recipe's: what the failed rows' _next asked for
    const options = { ...(a.concurrency ? { concurrency: a.concurrency } : {}), ...(a.delay_ms !== undefined ? { delayMs: a.delay_ms } : {}), ...(a.timeout_seconds ? { timeoutMs: loadMs(a) } : {}) };
    const started = await launchRecipe(d, useRecipe, { ...(template ? { source: failed } : { urls }), browser: a.browser, useSession: a.use_session, respectRobots: a.respect_robots, robotsReason: a.robots_reason, mergeFrom: runId, options });
    return waitView(d, started, wait.wait_seconds, wait.preview_rows, budget, view);
  }
  const parsed = fromSpec({ mode, ...(template ? {} : { urls, urls_from: undefined }) });
  const { job, skipped } = firstUrls(toRemoteJob(parsed, template ? failed : undefined));
  const conn = await d.instance(a.browser ?? parsed.browser ?? "auto");
  const cleanup = parsed.use_session && conn.kind === "headless" ? await useSession(d, jobUrl(job)) : undefined;
  const specOut = { ...withoutView(parsed), retried_from: runId, ...(skipped ? { urls_skipped: skipped } : {}), ...pagesSpec(job) };
  const started = await startWithSession(d, conn, job, specOut, { cleaning: cleaningOf(parsed), combine: combineOf(d, undefined, parsed.join), keepColumns: namedColumns(parsed), mergeFrom: runId }, cleanup);
  return waitView(d, started, wait.wait_seconds, wait.preview_rows, budget, view);
}

/** A scrape's cleaning: clean over the mode's default, without the destination columns when destinations is false. */
function cleaningOf(a: ScrapeArgs) {
  const cleaned = defaultCleaning(a.mode, a.clean === undefined ? undefined : a.clean ? {} : false);
  return cleaned !== false && a.destinations === false ? { ...cleaned, addDestinationColumns: false } : cleaned;
}

export async function scrape(d: Deps, given: unknown) {
  const { raw, warnings } = renameReservedIn(given);
  const a = scrapeArgs.parse(raw);
  if (a.retry_failed_from) {
    if (a.url || a.urls || a.urls_from) throw new Error("retry_failed_from re-runs that run's failed rows — drop url, urls and urls_from");
    return { ...(await retryFailed(d, a)), warnings: undefined };
  }
  if (a.mode === "join") {
    const p = joinPlan(d, a);
    return waitView(d, startJoin(d, p, { ...withoutView(a), base: { run_id: p.base } }), a.wait_seconds, a.preview_rows, budgetOf(a), viewOf(a));
  }
  if (a.base) throw new Error('base is for mode "join" (a table from runs, no pages)');
  const { job, skipped } = firstUrls(toRemoteJob(a, a.urls_from ? sourceRows(d, a.urls_from) : undefined));
  const combine = combineOf(d, a.aggregate, a.join);
  const spec = { ...withoutView(a), ...(skipped ? { urls_skipped: skipped } : {}), ...pagesSpec(job) };
  const started = await startJob(
    d,
    a.browser ?? "auto",
    a.use_session,
    job,
    spec,
    { cleaning: cleaningOf(a), combine, keepColumns: namedColumns(a) },
    a.robots_reason,
    a.page_cursor !== undefined ? { pageCursor: a.page_cursor } : undefined,
  );
  const chunkOpts = a.cursor !== undefined || a.section !== undefined ? { cursor: a.cursor, section: a.section } : undefined;
  const v = await waitView(d, started, a.wait_seconds, a.preview_rows, budgetOf(a), viewOf(a), chunkOpts, Boolean(a.compact));
  const dropped = job.mode === "list" && a.urls ? a.urls.length - new Set(a.urls).size : 0;
  const said = [
    ...warnings,
    ...noReason(a.respect_robots, a.robots_reason),
    ...(dropped ? [`${dropped} duplicate url${dropped > 1 ? "s" : ""} dropped: each page is read once`] : []),
    ...(job.mode === "list" ? manyWarnings(job, job.urls, { session: a.use_session }) : []),
  ];
  return { ...v, warnings: said.length ? said : undefined };
}

/**
 * What to know of a list over several pages (pages: how many when not urls' count — urlsFrom: several, not known yet): without item the
 * candidate index is each page's own and may be another list there; pages of several sites are read with one schema; use_session lends
 * the first page's site's session only.
 */
function manyWarnings(l: { item?: string; list?: unknown; candidate?: number }, urls: string[] = [], o: { pages?: number; session?: boolean } = {}): string[] {
  if ((o.pages ?? urls.length) < 2) return [];
  const hosts = [...new Set(urls.map((u) => new URL(u).host))];
  return [
    ...(l.item === undefined && !l.list
      ? [`a list run over several urls without item picks candidate ${l.candidate ?? 0} on each page — the index is the page's own and can point at a different list on another page; pass item (detect_lists' use.item) to read the same list on every page`]
      : []),
    ...(hosts.length > 1
      ? [`urls span ${hosts.length} sites (${hosts.slice(0, 3).join(", ")}${hosts.length > 3 ? ", …" : ""}) — read with one schema: pages should share one site's template; a page of another layout reads empty cells and gets a partial row`]
      : []),
    ...(o.session && hosts.length > 1 ? [`use_session lends the session of ${hosts[0]} only (the first page's site): the pages of ${hosts.slice(1, 4).join(", ")} are read without it`] : []),
  ];
}

/** A list over several pages keeps how many it was given (pages not read are said) and a key of which (columns_changed compares runs over the same ones). */
const pagesSpec = (job: RemoteJob) => (job.mode === "list" && job.urls ? { url_count: job.urls.length, urls_key: createHash("sha256").update(job.urls.join("\n")).digest("hex").slice(0, 16) } : {});

/** A page of a run; wait_seconds first waits for a run this daemon is running to end (one call instead of polling). */
export async function getRun(d: Deps, raw: unknown) {
  const a = getRunArgs.parse(raw);
  const running = ending.get(a.run_id);
  if (running && a.wait_seconds) await within(running, a.wait_seconds);
  const chunkOpts = a.cursor !== undefined || a.section !== undefined ? { cursor: a.cursor, section: a.section } : undefined;
  return view(d, a.run_id, a.offset, a.limit, budgetOf(a), viewOf(a), chunkOpts, false, Boolean(a.compact));
}

/** Writes a file into the exports dir, or (sink) delivers again to a sink named in config.json, e.g. after sink_errors. where / sort / columns: the view's rows instead (images_dir: where and sort only). */
export async function exportRun(d: Deps, raw: unknown) {
  const a = exportArgs.parse(raw);
  const run = d.store.getRun(a.run_id);
  if (!run) throw new Error(`unknown run_id ${a.run_id}`);
  const w = viewOf(a);
  // sqlite and postgres key a delivered row by its place in the rows given (a later whole delivery would skip the first places), a webhook
  // counts offset / total in them, Sheets appends: a sink gets every row of the run. An images_dir sink keys nothing: a new folder each time
  const sinkType = a.sink ? namedSink(d.cfg.sinks, a.sink)?.type : undefined;
  if (w && sinkType && sinkType !== "images_dir")
    throw new Error("where, columns and sort make a view, and a sink gets every row of the run: write the view to a file instead (export_run with format, without sink)");
  const all = d.store.columns(a.run_id);
  const unknown = w && checkColumns(w, all, run.status === "running");
  const sel = w ? viewRows(d.store, a.run_id, w, 0, -1) : undefined;
  const chosen = sel ? sel.rows : d.store.rows(a.run_id);
  const rows = w?.columns ? chosen.map((r) => project(r, w.columns)) : chosen;
  const hint = sel && ([unknown, notNumbersHint(sel.notNumbers, all), w?.where && !sel.matched ? `where kept none of the ${d.store.countRows(a.run_id)} rows` : ""].filter(Boolean).join("; ") || undefined);
  const spec = JSON.parse(run.spec) as SinkTarget["spec"];
  if (a.sink) {
    if (a.dir) throw new Error("dir is for files and images_dir: a sink writes where its entry in ~/.hasat/config.json says");
    const def = namedSink(d.cfg.sinks, a.sink);
    if (!def) throw new Error(`no sink named "${a.sink}" in ~/.hasat/config.json`);
    const recipe = run.recipe_id ? d.store.getRecipe(run.recipe_id) : undefined;
    const result = await deliver(def, { runId: a.run_id, rows: def.type === "images_dir" ? chosen : rows, exportsDir: join(d.cfg.home, "exports"), base: slug(recipe?.name ?? a.run_id), spec }).catch((e: unknown) => {
      if (e instanceof DeliveredWithWarning) return e.message; // delivered: the answer says what to look at, it is no failure to retry
      throw e;
    });
    return { run_id: a.run_id, sink: a.sink, result, rows: rows.length, hint };
  }
  // dir: only inside export_dirs of config.json or the MCP client's roots — those count only signed with mcp.key by the MCP process for
  // exactly this call (mcp.ts), so neither the agent's arguments nor a caller holding just the daemon token can widen the list
  const signed = a.dir ? signedRoots(mcpKey(d.cfg), raw, { run_id: a.run_id, dir: a.dir, format: a.format, path: a.path, template: a.template }) : undefined;
  const out = a.dir
    ? exportDir(a.dir, { exportDirs: d.cfg.exportDirs ?? [], clientRoots: signed?.roots ?? [], rootsNote: signed?.note, signed: !!signed, hasatHome: d.cfg.home, configFile: join(d.cfg.home, "config.json") })
    : { dir: join(d.cfg.home, "exports"), guard: undefined };
  if (a.format === "images_dir") {
    const { result, path, count } = await toImagesDir({ template: a.template }, { runId: a.run_id, rows: chosen, exportsDir: out.dir, base: slug(a.run_id), spec, guard: out.guard });
    return { run_id: a.run_id, format: a.format, result, path, count, rows: rows.length, hint };
  }
  const path = writeExport(rows, a.format, out.dir, a.path ?? `${a.run_id}.${a.format}`, out.guard, w?.columns ?? all);
  return { run_id: a.run_id, format: a.format, path, rows: rows.length, hint };
}

/** Runs newest first, a page at a time (offset/limit, total): an agent recovers a run_id it lost; the masa lists them all. */
export function listRuns(d: Deps, raw: unknown) {
  const a = listRunsArgs.parse(raw);
  return { total: d.store.countRuns(a.recipe_id), runs: d.store.listRuns(a.limit, a.offset, a.recipe_id).map((r) => summary(d, r, 80)) }; // 80: a 300-character reason on each of 200 runs would fill the page
}

/** Asks the browser running it to stop (a mode join run, or a Maps run before its turn: ends its wait); the run ends as cancelled (rows so far are kept). */
export function cancelRun(d: Deps, raw: unknown) {
  const a = runIdArgs.parse(raw);
  if (d.store.getRun(a.run_id)?.status === "running") (stops.get(a.run_id) ?? (() => d.hub.cancel(a.run_id)))();
  return view(d, a.run_id, 0, 10, { responseChars: BUDGET.responseChars }); // as get_run's default: after the cancel, a queued run is already cancelled, a started one ends when its browser answers
}

/** Creates a recipe, or patches one (same id): omitted fields stay, null removes a field. changed names the top-level fields a patch actually moved. */
export function saveRecipe(d: Deps, given: unknown, replace = false) {
  // a custom contacts pattern named like a platform (a recipe from before bluesky and mastodon) is renamed, not refused: get_recipe → save_recipe works
  const { raw, warnings: renamed } = renameReservedIn(given);
  const incoming = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const existing = !replace && typeof incoming.id === "string" ? d.store.getRecipe(incoming.id) : undefined;
  let body: unknown = raw;
  let changed: string[] | undefined;
  if (existing) {
    const merged: Record<string, unknown> = { ...(existing as unknown as Record<string, unknown>) };
    changed = [];
    for (const [k, v] of Object.entries(incoming)) {
      if (k === "id" || v === undefined) continue;
      if (v === null) {
        if (merged[k] !== undefined) changed.push(k);
        delete merged[k];
      } else if (JSON.stringify(merged[k]) !== JSON.stringify(v)) {
        merged[k] = v;
        changed.push(k);
      }
    }
    body = merged;
  }
  const { robotsReason, ...p } = recipeSchema.parse(body);
  // a reason is for the recipe's own respectRobots false: kept beside one that follows robots.txt, it would excuse a later one-off override
  const stray = robotsReason !== undefined && p.respectRobots !== false;
  const recipe = { ...p, ...(robotsReason && !stray ? { robotsReason } : {}), id: p.id ?? `rcp_${randomUUID()}` } as Recipe;
  d.store.saveRecipe(recipe);
  d.scheduler?.sync(recipe.id, recipe);
  const warnings = [
    ...renamed,
    ...noReason(recipe.respectRobots, recipe.robotsReason, ["respectRobots", "robotsReason"]),
    ...(stray ? ["robotsReason dropped: the recipe follows robots.txt (respectRobots is not false) — give it with respectRobots false"] : []),
    ...(recipe.mode === "list" ? manyWarnings(recipe, recipe.start.urls, { pages: recipe.urlsFrom ? Infinity : undefined, session: recipe.requiresSession }) : []),
    ...(recipe.sinks ?? [])
      .filter((s): s is string => typeof s === "string" && !namedSink(d.cfg.sinks, s))
      .map((s) => `sink "${s}" is not defined (edit ~/.hasat/config.json, then restart the daemon: node daemon/dist/cli.mjs stop)`), // config.json is read at start
  ];
  return { recipe, warnings, ...(changed ? { changed } : {}) };
}

/** The next n fire times of an enabled schedule (ISO); none when it is off. A pattern croner cannot read gives none. */
function nextRuns(s: Recipe["schedule"], n: number): string[] {
  try {
    return s?.enabled ? new Cron(s.cron).nextRuns(n).map((t) => t.toISOString()) : []; // no callback: nothing is scheduled
  } catch {
    return [];
  }
}

export function listRecipes(d: Deps, raw: unknown) {
  // The authenticated Masa roster asks for one bit, so an empty new installation
  // remains uncluttered but the last saved budget is still manageable without recipes.
  // The default public/MCP response is unchanged.
  const includeBudget = (raw as { include_site_budget?: unknown } | null)?.include_site_budget === true;
  return {
    recipes: d.store.listRecipes().map((r) => {
      const last = d.store.recipeRuns(r.id, 1)[0];
      return {
        id: r.id,
        name: r.name,
        mode: r.mode,
        url: r.start.urls?.[0],
        url_count: r.start.urls?.length,
        key: r.key,
        schedule: r.schedule,
        next_run: nextRuns(r.schedule, 1)[0],
        sinks: r.sinks,
        last_run: last && { run_id: last.id, status: last.status, row_count: last.row_count, started_at: new Date(last.started_at).toISOString() },
      };
    }),
    ...(includeBudget ? { site_budget_active: d.store.traffic.active() } : {}),
  };
}

export function getRecipe(d: Deps, raw: unknown) {
  const a = recipeIdArgs.parse(raw);
  const recipe = d.store.getRecipe(a.id);
  if (!recipe) throw new Error(`unknown recipe id ${a.id} — list_recipes shows the saved ones`);
  return { recipe, next_runs: nextRuns(recipe.schedule, 3) };
}

/** Its runs are kept. */
export function deleteRecipe(d: Deps, raw: unknown) {
  const a = recipeIdArgs.parse(raw);
  d.scheduler?.sync(a.id);
  return { deleted: d.store.deleteRecipe(a.id) };
}

/** A Hasat recipe or an Ultimate Web Scraper v1 file → saved recipe + warnings. */
export function importRecipe(d: Deps, raw: unknown) {
  const a = importArgs.parse(raw);
  const j = (typeof a.json === "string" ? JSON.parse(a.json) : a.json) as Record<string, unknown> | null;
  let input: unknown = j;
  let warnings: string[] = [];
  if (j?.kind === "ultimate-web-scraper/recipe") {
    if (j.schemaVersion !== 1) throw new Error(`unsupported Ultimate Web Scraper recipe version ${String(j.schemaVersion)} (v1 only)`);
    ({ raw: input, warnings } = importLegacy(j));
  } else if (j?.kind === "scraper61/recipe") input = { ...j, kind: "hasat/recipe" }; // a file saved before the rename to Hasat
  else if (j?.kind !== "hasat/recipe") throw new Error('not a recipe: kind must be "hasat/recipe" (or the older "scraper61/recipe") or "ultimate-web-scraper/recipe"');
  // a file from elsewhere must not start running on its own
  const schedule = (input as { schedule?: { enabled?: unknown } }).schedule;
  if (schedule?.enabled) {
    input = { ...(input as object), schedule: { ...schedule, enabled: false } };
    warnings.push("schedule imported disabled — enable it in the Hasat masası (Tarifler) or with save_recipe");
  }
  const saved = saveRecipe(d, input, true); // a file is the whole recipe: one with an existing id replaces it, nothing of the old stays
  return { recipe: saved.recipe, warnings: [...warnings, ...saved.warnings] };
}

/**
 * One run of r (run_recipe, the scheduler). A recipe that needs a session runs in the user's Chrome, or, when told to run
 * headless, with the user's cookies for the site (use_session: the user is asked).
 */
type RecipeLaunchOptions = { urls?: string[]; source?: Row[]; browser?: Browser; useSession?: boolean; scheduled?: boolean; respectRobots?: boolean; robotsReason?: string; mergeFrom?: string; options?: Partial<Recipe["options"]> };
export async function launchRecipe(d:Deps,r:Recipe,o:RecipeLaunchOptions={}):Promise<Started>{
  // Takes the lock synchronously; a policy cannot be activated between engine selection and sending.
  if(d.store.traffic.active()){
    if(r.sinks?.some(ref=>typeof ref==="string" || ref.type==="images_dir"))
      throw Error("Site budget: external or named destinations are unsupported; no request sent.");
    return launchRecipeCore(d,r,o);
  }
  const release=d.store.traffic.enterLegacy();
  try{
    const started=await launchRecipeCore(d,r,o);void started.done.then(release,release);return started;
  }catch(e){release();throw e;}
}
async function launchRecipeCore(d:Deps,r:Recipe,o:RecipeLaunchOptions):Promise<Started>{
  if (r.mode === "join") {
    if (o.urls) throw new Error("a join recipe opens no page — run_recipe takes no urls for it");
    // a source recipe still running (a fan-out late for its 06:30 join) is waited for, never replaced by its previous run
    const plan = { base: sourceRun(d, { recipe_id: r.base!.recipeId }, true), combine: combineOf(d, r.aggregate, r.join?.map(({ recipeId, ...j }) => ({ ...j, recipe_id: recipeId })), true)! };
    return startJoin(d, plan, { mode: "join", base: { run_id: plan.base }, recipe: r.name, ...(o.scheduled ? { scheduled: true } : {}) }, { recipeId: r.id, after: (runId) => deliverSinks(d, runId, r) });
  }
  const { job, skipped } = firstUrls(recipeToJob(o.options ? { ...r, options: { ...r.options, ...o.options } } : r, o.urls, o.source ?? (r.urlsFrom && !o.urls ? sourceRows(d, { recipe_id: r.urlsFrom.recipeId }) : undefined), o.respectRobots));
  const combine = combineOf(d, r.aggregate, r.join?.map(({ recipeId, ...j }) => ({ ...j, recipe_id: recipeId })));
  const browser = o.browser ?? r.browser ?? "auto";
  const effectiveBrowser: Browser = r.requiresSession && browser !== "headless" ? "chrome" : browser;
  const evidenceSource = o.scheduled && !o.urls && !o.source && !o.options ? stockSource(r) : null;
  const spec = { mode: r.mode, recipe: r.name, ...(o.scheduled ? { scheduled: true } : {}), ...(evidenceSource ? { stock_source: evidenceSource } : {}), ...(o.mergeFrom ? { retried_from: o.mergeFrom } : {}), ...(r.api?.fields?.length || r.json?.fields?.length || r.aggregate ? { picked: true } : {}), ...robotsSpec(job.respectRobots, o.robotsReason ?? ownReason(r)), ...(skipped ? { urls_skipped: skipped } : {}), ...("requests" in job ? { urls: job.requests.map((q) => q.url) } : "urls" in job ? { urls: job.urls } : { url: job.url }), ...pagesSpec(job) };
  return startJob(
    d,
    effectiveBrowser,
    o.useSession || r.requiresSession,
    job,
    spec,
    { cleaning: defaultCleaning(r.mode, r.cleaning), combine, recipeId: r.id, autoColumns: autoList(r) && !o.urls, keepColumns: namedColumns(r), mergeFrom: o.mergeFrom, after: (runId) => deliverSinks(d, runId, r) },
    o.robotsReason ?? ownReason(r),
  );
}

/** After a recipe run with a result (completed or partial): every sink gets the rows; failures are recorded on the run. */
async function deliverSinks(d: Deps, runId: string, r: Recipe): Promise<void> {
  const run = d.store.getRun(runId);
  if (!r.sinks?.length || !run || (run.status !== "completed" && run.status !== "partial")) return;
  const t = { runId, rows: d.store.rows(runId), exportsDir: join(d.cfg.home, "exports"), base: slug(r.name), spec: JSON.parse(run.spec) as SinkTarget["spec"] };
  d.store.setSinkErrors(runId, await deliverAll(d.cfg.sinks ?? {}, r.sinks, t));
  if (run.columns_changed) console.error(`hasat: recipe "${r.name}" run ${runId}: columns changed since its previous completed run (${changedWords(JSON.parse(run.columns_changed) as ColumnsChanged)}) — delivered to its sinks as they are`);
}

/**
 * A scheduled run that could not start, recorded as a failed run on browser "none" (the daemon's output goes nowhere).
 * One record per streak of the same error — a seconds cron fires every second — whose finished_at moves on.
 */
function notStarted(d: Deps, r: Recipe, error: string) {
  const last = d.store.recipeRuns(r.id, 1)[0];
  if (last?.status === "failed" && last.browser === "none" && last.error === error) return d.store.finishRun(last.id, "failed", error);
  const runId = randomUUID();
  d.store.createRun(runId, "none", JSON.stringify({ mode: r.mode, recipe: r.name, scheduled: true, url: r.start.urls?.[0] }), r.id);
  d.store.finishRun(runId, "failed", error);
}

/** The scheduler's run: never overlaps a running run of the recipe; recorded as skipped when it needs Chrome and none is connected. */
export async function runScheduled(d: Deps, id: string): Promise<void> {
  const r = d.store.getRecipe(id);
  if (!r || d.store.recipeRuns(id, 1, "running").length) return;
  const skip = r.requiresSession
    ? "skipped: the recipe needs a logged-in session and no Chrome with Hasat is connected"
    : r.browser === "chrome"
      ? 'skipped: the recipe runs in Chrome (browser: "chrome") and no Chrome with Hasat is connected'
      : undefined;
  if (skip && !d.hub.pick("chrome")) return notStarted(d, r, skip);
  let started: Started;
  try {
    started = await launchRecipe(d, r, { scheduled: true });
  } catch (e) {
    return notStarted(d, r, errorText(e));
  }
  await started.done;
}

export async function runRecipe(d: Deps, raw: unknown) {
  const a = runRecipeArgs.parse(raw);
  const { recipe } = getRecipe(d, { id: a.id });
  if (a.retry_failed_from) {
    if (a.urls) throw new Error("retry_failed_from re-runs that run's failed rows — drop urls");
    return { ...(await retryFailed(d, a, recipe)), warnings: undefined };
  }
  const v = await waitView(d, await launchRecipe(d, recipe, { urls: a.urls, browser: a.browser, useSession: a.use_session, respectRobots: a.respect_robots, robotsReason: a.robots_reason }), a.wait_seconds, a.preview_rows, budgetOf(a), viewOf(a));
  const warnings = [
    ...noReason(a.respect_robots ?? recipe.respectRobots, a.robots_reason ?? ownReason(recipe)),
    ...(recipe.mode === "list" ? manyWarnings(recipe, a.urls ?? recipe.start.urls, { pages: !a.urls && recipe.urlsFrom ? Infinity : undefined, session: a.use_session || recipe.requiresSession }) : []),
  ];
  return { ...v, warnings: warnings.length ? warnings : undefined };
}

const MAX_FIELDS = 30;
const MAX_RARE = 10;
const MAX_RARE_CSS = 200;

/** The call that scrapes an endpoint as it is: api mode on the page (its list), else its URL as JSON (the object as one row). */
function nextCall(e: Endpoint, page: string) {
  if (e.items_path) return { tool: "scrape", args: { mode: "api", url: page, api: { url_pattern: e.url_pattern, items_path: e.items_path } } };
  if (e.method === "GET" && !e.url_pattern.includes("/:id")) return { tool: "scrape", args: { mode: "json", url: e.example_url ?? e.url_pattern } };
  return undefined;
}

/** Where a fan-out's values come from: "<url_pattern> <items_path>[*].<field>". */
const sourceOf = (f: { url_pattern: string; items_path: string; path: string }) => `${f.url_pattern} ${f.items_path}[*].${f.path.replace(/^\$\./, "")}`;

/**
 * For an endpoint whose query follows the page (one model's stats per model page), or whose query value another
 * endpoint's items hold (values_from: the model list's permaslug): a json URL template over a run's column. How to run it
 * is said once for all endpoints (fanOutGuide); shared: every fan-out takes its values from one source, said there too.
 */
function fanOut(e: Endpoint, shared = false) {
  const q = e.query_params;
  const from = e.page_params?.length ? undefined : e.values_from;
  const slots = e.page_params?.length ? e.page_params : from ? [from.param] : [];
  if (e.method !== "GET" || !slots.length || !q || !e.example_url) return undefined;
  const slot = new Set(slots);
  const query = Object.entries(q)
    .map(([k, v]) => `${encodeURIComponent(k)}=${slot.has(k) ? `{${k}}` : encodeURIComponent(v)}`)
    .join("&");
  return {
    url_template: `${e.example_url.split("?")[0]}?${query}`,
    items_path: e.items_path ?? undefined,
    values_from: from && !shared ? sourceOf(from) : undefined,
  };
}

/**
 * What capture_api says once for all its fan-outs: how to run one (fan_out_how), where the values come from and how many
 * distinct values that list holds (values_from — compare it with the list you will fan out over) and, when a response over
 * 1 MB was not kept, that it may hold more (values_note). shared: one source, so the endpoints need not name it.
 */
function fanOutGuide(eps: Endpoint[], skipped: CaptureResult["skipped"], page: string) {
  const fans = eps.filter((e) => fanOut(e));
  const froms = [...new Map(fans.flatMap((e) => (e.values_from && !e.page_params?.length ? [[`${e.values_from.param} ${sourceOf(e.values_from)}`, e.values_from] as const] : []))).values()];
  const how = [
    ...froms.map((f) => `fan_out with values_from ${sourceOf(f)}: first run values_from's next_call (a run with a ${f.param} column), then scrape mode json with the fan_out's url_template and urls_from {run_id}`),
    ...(fans.some((e) => e.page_params?.length) ? ['fan_out without values_from: scrape mode json with its url_template and urls_from {run_id} of a run with a column named after each {slot} — e.g. fields [{name: "<slot>", path: "$.slug"}] on the list run'] : []),
  ];
  const note = skipped.too_large && skipped.largest
    ? froms
        .map((f) => `${f.param} values come from ${sourceOf(f)}${f.distinct ? ` (${f.distinct} distinct)` : ""}; a larger response was not kept (${skipped.largest}) — scrape skipped.next_call without max_items and with json.fields [{name: "${f.param}", path: "<its field, like ${f.path}>"}] may hold more`)
        .join("; ")
    : "";
  return {
    shared: froms.length === 1 && !fans.some((e) => e.page_params?.length),
    fan_out_how: how.length ? how : undefined,
    values_from: froms.length
      ? froms.map((f) => ({
          param: f.param,
          source: sourceOf(f),
          distinct: f.distinct,
          alternatives: f.alternatives?.map((x) => ({ source: sourceOf(x), distinct: x.distinct })),
          next_call: { tool: "scrape", args: { mode: "api", url: page, api: { url_pattern: f.url_pattern, items_path: f.items_path, fields: [{ name: f.param, path: f.path }] } } },
        }))
      : undefined,
    values_note: note || undefined,
  };
}

/** capture_api's default view of an endpoint: what to call next, its query, and its field names. */
function endpointSummary(e: Endpoint, page: string, shared = false) {
  const fields = Object.keys(e.item_shape);
  return {
    url_pattern: e.url_pattern,
    method: e.method,
    count: e.count,
    status: e.status,
    items_path: e.items_path,
    item_count: e.item_count,
    fields: fields.slice(0, MAX_FIELDS),
    fields_more: fields.length > MAX_FIELDS ? fields.length - MAX_FIELDS : undefined,
    query_params: e.query_params,
    varying_params: e.varying_params,
    page_params: e.page_params,
    page_text_match: e.page_text_match,
    next_call: nextCall(e, page),
    fan_out: fanOut(e, shared),
  };
}

const isEmbedded = (e: Endpoint) => e.url_pattern.startsWith("embedded:");
/** Why a capture's actions did not all run: they share a 90 s window with the robots.txt check and the page loads. */
const WINDOW_CUT = "window_cut: the actions did not all run in the capture's window (90 s from the start of the call, the robots.txt check and the page loads included) — pass fewer actions, or none; a slow page is what uses it up (timeout_seconds sets how long one load may take, not the window)";
/** The response capture_api could not keep (over 1 MB), read directly and small first. */
const skippedCall = (url?: string) => (url ? { tool: "scrape", args: { mode: "json", url, max_items: 20 } } : undefined);

/**
 * The JSON endpoints a page calls (fetch/XHR) and the data it embeds, for scrape mode "api": a verdict with what to do,
 * then summaries (or one / all in detail: item_shape, cut samples). Plumbing endpoints are hidden unless include_noise.
 */
export async function captureApi(d: Deps, raw: unknown) {
  const a = captureArgs.parse(raw);
  const browser = a.browser ?? "auto";
  const chromeConnected = browser !== "headless" && Boolean(d.hub?.pick?.("chrome"));
  const useDirect = Boolean(d.directBrowser?.isEnabled()) && browser !== "chrome" && !chromeConnected;
  const load = loadMs(a);
  let kind: Instance;
  let reply: CaptureResult | Endpoint[];
  if (useDirect) {
    kind = "headless";
    reply = await d.directBrowser!.captureApi(a.url, a.actions, { respectRobots: a.respect_robots !== false, timeoutMs: load });
  } else {
    const conn = await d.instance(browser);
    kind = conn.kind;
    reply = await d.hub.request<CaptureResult | Endpoint[]>(conn, { type: "capture", url: a.url, actions: a.actions, ...(a.respect_robots === false ? { respectRobots: false } : {}), ...(load ? { timeoutMs: load } : {}) }, captureTimeoutMs(load));
  }
  const conn = { kind };
  // an extension from before the verdict answers the endpoints alone
  const got: CaptureResult = Array.isArray(reply) ? { endpoints: reply, page_words: 0, skipped: { too_large: 0, not_json: 0 } } : reply;
  const all = got.endpoints;
  const network = all.filter((e) => !isEmbedded(e));
  const hidden = network.filter((e) => isNoise(e.url_pattern, e.item_shape, e.page_text_match, new URL(a.url).hostname));
  const site = network.filter((e) => !hidden.includes(e));
  const embedded = all.filter(isEmbedded);
  const pick = (list: Endpoint[]) => (a.endpoint ? list.filter((e) => e.url_pattern === a.endpoint) : list);
  const detail = a.detail || !!a.endpoint;
  const shown = pick(a.include_noise || a.endpoint ? network : site);
  const guide = fanOutGuide([...shown, ...pick(embedded)], got.skipped, a.url);
  const view = (e: Endpoint) =>
    detail ? { ...e, sample: e.sample.map((r) => cutRow(r, BUDGET.cellChars)), next_call: nextCall(e, a.url), fan_out: fanOut(e, guide.shared), values_from: guide.shared ? undefined : e.values_from } : endpointSummary(e, a.url, guide.shared);
  const found = pick(all).length;
  const challenge = got.page_challenge === "waf_challenge" ? "waf_challenge" : undefined;
  const captcha = typeof got.page_captcha === "string" ? got.page_captcha : undefined;
  const verdict = a.endpoint ? undefined : captureVerdict({ endpoints: site, embedded, page_words: got.page_words, skipped: got.skipped, page_status: got.page_status, page_title: got.page_title, page_challenge: challenge, page_captcha: captcha, browser: conn.kind });
  // what the page was when nothing came of it: a block page, a captcha, a sign-in wall — else it showed little (empty)
  const facts: PageFacts = { status: got.page_status, title: got.page_title, challenge, captcha, ...(got.page_wall === true ? { wall: true as const } : {}) };
  const reason = verdict?.verdict === "page_blocked" ? (pageReason(facts) ?? "http_error") : verdict?.verdict === "no_content_seen" ? (pageReason(facts) ?? "empty") : undefined;
  const res = {
    url: a.url,
    browser: conn.kind,
    ...verdict,
    ...(reason ? { reason, next: nextStep(reason, { browser: conn.kind, mode: "capture", http: got.page_status }) } : {}),
    endpoints: shown.map(view),
    embedded: pick(embedded).map(view),
    endpoints_more: undefined as number | undefined,
    hidden_noise: a.endpoint || !hidden.length ? undefined : hidden.length,
    hidden_noise_patterns: a.endpoint || !hidden.length ? undefined : hidden.slice(0, 5).map((e) => e.url_pattern), // what was left out, so a wrong guess can be seen
    skipped: got.skipped.too_large || got.skipped.not_json ? { ...got.skipped, next_call: skippedCall(got.skipped.largest) } : undefined,
    fan_out_how: guide.fan_out_how,
    values_from: guide.values_from,
    values_note: guide.values_note,
    page_words: got.page_words || undefined,
    public_api_hints: got.public_api_hints?.length ? got.public_api_hints : undefined, // links to the site's API docs on the page: nothing was fetched
    robots: a.respect_robots === false ? "not checked (respect_robots: false)" : "allowed", // a disallowed page is an error
    warnings: noReason(a.respect_robots, a.robots_reason).length ? noReason(a.respect_robots, a.robots_reason) : undefined,
    window_cut: got.window_cut ? (true as const) : undefined,
    hint: [a.endpoint && !found ? `no endpoint ${a.endpoint} on this load; it called: ${all.map((e) => e.url_pattern).join(", ") || "nothing"}` : "", got.window_cut ? WINDOW_CUT : ""].filter(Boolean).join("; ") || undefined,
  };
  const more = Object.values(fit(res, ["endpoints", "embedded"], BUDGET.responseChars)).reduce((x, y) => x + y, 0);
  if (more) res.endpoints_more = more;
  return res;
}

/** discover_urls' answer: the urls that fit the budget; next_offset = where get_run on run_id continues. */
function urlsAnswer<T extends { urls: string[] }>(res: T) {
  const more = fit(res, ["urls"], BUDGET.responseChars).urls;
  return { ...res, next_offset: more ? res.urls.length : undefined };
}

/**
 * A site's URLs: from its sitemaps (fetched here), or by crawling links in the browser (a run: it continues past
 * wait_seconds). Both end up as a run of {url} rows, so a long list is paged with get_run instead of filling the answer.
 */
export async function discoverUrls(d: Deps, raw: unknown) {
  const a = discoverArgs.parse(raw);
  if (a.source === "sitemap") {
    const r = await sitemapUrls(a.url, a.max ?? 1000, a.pattern ? new RegExp(a.pattern) : undefined, a.respect_robots !== false);
    const runId = randomUUID();
    d.store.createRun(runId, "daemon", JSON.stringify({ mode: "sitemap", url: a.url, ...robotsSpec(a.respect_robots, a.robots_reason) }));
    d.store.addRows(runId, 0, r.urls.map((url) => ({ url })));
    d.store.finishRun(runId, "completed", null);
    const robots = a.respect_robots === false ? "not checked (respect_robots: false)" : r.disallowed ? `${r.disallowed} sitemap URLs left out: robots.txt disallows them` : "allowed";
    const warnings = [...r.warnings, ...noReason(a.respect_robots, a.robots_reason)];
    return urlsAnswer({ url: a.url, source: a.source, run_id: runId, count: r.urls.length, robots, tree: pathTree(r.urls), sitemaps: r.sitemaps, warnings: warnings.length ? warnings : undefined, urls: r.urls });
  }
  const max = a.max ?? 200;
  if (max > 500) throw new Error("crawl max is 500 — use source sitemap for more");
  const conn = await d.instance(a.browser ?? "auto");
  const job: RemoteJob = { mode: "crawl", url: a.url, depth: a.depth ?? 1, max, pattern: a.pattern, options: { ...DEFAULT_OPTIONS, delayMs: 500, ...(a.timeout_seconds ? { timeoutMs: loadMs(a) } : {}) }, ...(a.respect_robots === false ? { respectRobots: false } : {}) };
  const v = await waitView(d, startRun(d, conn.kind, viaHub(d, conn, job), { mode: "crawl", url: a.url, ...robotsSpec(a.respect_robots, a.robots_reason) }, { cleaning: false }), a.wait_seconds);
  const urls = d.store.rows(v.run_id).map((r) => cellText(r.url));
  const robots = a.respect_robots === false ? "not checked (respect_robots: false)" : "followed: links robots.txt disallows were neither opened nor listed";
  const warnings = noReason(a.respect_robots, a.robots_reason);
  return urlsAnswer({ url: a.url, source: a.source, run_id: v.run_id, status: v.status, count: urls.length, robots, tree: pathTree(urls), warnings: warnings.length ? warnings : undefined, urls });
}

/** What changed between two runs, by a key column (the recipe's key unless given). */
export function diffRuns(d: Deps, raw: unknown) {
  const a = diffArgs.parse(raw);
  let runA = a.run_a;
  let runB = a.run_b;
  if (a.recipe_id && (runA || runB)) throw new Error("pass recipe_id or run_a and run_b, not both");
  if (a.recipe_id) {
    const [newer, older] = d.store.recipeRuns(a.recipe_id, 2, "completed");
    if (!older) throw new Error(`recipe ${a.recipe_id} has fewer than two completed runs`);
    [runA, runB] = [older.id, newer.id];
  }
  if (!runA || !runB) throw new Error("pass run_a and run_b, or recipe_id");
  const A = d.store.getRun(runA);
  const B = d.store.getRun(runB);
  if (!A || !B) throw new Error(`unknown run_id ${A ? runB : runA}`);
  const recipeId = a.recipe_id ?? B.recipe_id ?? A.recipe_id;
  const key = a.key ?? (recipeId ? d.store.getRecipe(recipeId)?.key : undefined);
  if (!key) throw new Error("no key column: pass key, or save the recipe with key (a column that identifies an item, e.g. title_url)");
  const rowsA = d.store.rows(runA);
  const rowsB = d.store.rows(runB);
  const all = [...rowsA, ...rowsB];
  // a misspelt key would otherwise diff as "nothing changed"
  if (all.length && !all.some((x) => x[key])) throw new Error(`no row has column "${key}"; columns: ${[...new Set(all.flatMap((x) => Object.keys(x)))].join(", ")}`);
  const r = diffRows(rowsA, rowsB, key);
  const feed = summarizeDeltaFeed(r);
  const priceByKey = new Map(feed.price_changes.map((p) => [p.key, p]));
  const b = budgetOf(a);
  const cells = b.cellChars ?? BUDGET.cellChars;
  // max_cell_chars not given and both runs are the same mode: a contacts run's data, or a text run's text, stays whole, as in get_run
  const modeA = summary(d, A).mode;
  const keep = b.cellChars === undefined && modeA === summary(d, B).mode ? spare(modeA) : undefined;
  const lists = { added: r.added.slice(0, a.limit), removed: r.removed.slice(0, a.limit), changed: r.changed.slice(0, a.limit) };
  /** The lists' first n entries with their cells cut to `chars` (default: as asked; the columns keep accepts stay whole): always cut from the whole values. */
  const shown = (n: { added: number; removed: number; changed: number }, chars = cells, whole: ((column: string) => boolean) | null | undefined = keep) => {
    const cut = (v: Cell, column: string) => (typeof v === "string" && !whole?.(column) ? cutCell(v, chars) : v);
    return {
      added: lists.added.slice(0, n.added).map((x) => cutRow(x, chars, undefined, whole ?? undefined)),
      removed: lists.removed.slice(0, n.removed).map((x) => cutRow(x, chars, undefined, whole ?? undefined)),
      changed: lists.changed.slice(0, n.changed).map((c) => {
        const pc = priceByKey.get(c.key);
        return {
          key: c.key,
          changes: Object.fromEntries(Object.entries(c.changes).map(([k, v]) => [k, { from: cut(v.from, k), to: cut(v.to, k) }])),
          ...(pc ? { price_delta: pc.price_delta, price_pct_change: pc.price_pct_change } : {}),
        };
      }),
    };
  };
  const res = {
    run_a: runA,
    run_b: runB,
    key,
    counts: { added: r.added.length, removed: r.removed.length, changed: r.changed.length, unkeyed: r.unkeyed },
    columns_added: r.columns.added.length ? r.columns.added : undefined,
    columns_removed: r.columns.removed.length ? r.columns.removed : undefined,
    ...(feed.price_changes.length
      ? {
          delta_feed: {
            summary: feed.summary,
            price_changes: feed.price_changes.slice(0, a.limit),
          },
        }
      : {}),
    ...shown({ added: Infinity, removed: Infinity, changed: Infinity }),
    truncated: [r.added, r.removed, r.changed].some((l) => l.length > a.limit) || undefined,
    row_cut: undefined as true | undefined,
  };
  // each list keeps at least its first entry: a row that alone is over the budget is cut shorter (row_cut, as get_run does), not dropped
  if (Object.values(fit(res, ["added", "removed", "changed"], b.responseChars, 1)).some(Boolean)) res.truncated = true;
  for (const chars of [50, 10]) {
    if (!b.responseChars || JSON.stringify(res).length <= b.responseChars) break;
    Object.assign(res, shown({ added: res.added.length, removed: res.removed.length, changed: res.changed.length }, chars, null)); // null: every column is cut now, the whole ones too
    res.row_cut = true;
  }
  return res;
}

/** The masa's Bağlantılar: sink names and types, whether a headless proxy is set — never a URL, secret or path. */
export function daemonInfo(d: Deps, _raw: unknown) {
  return { sinks: Object.entries(d.cfg.sinks ?? {}).map(([name, s]) => ({ name, type: s.type })), proxy: !!d.cfg.proxy };
}

/**
 * Single-intent compound extraction (H_10) & ephemeral read fast-path (H_5).
 * Routes via FastEngine first -> escalates to DirectBrowser when needed -> applies lossless chunking.
 * Skips SQLite writes unless `persist: true`. Bounded auto-list preview caps max_items <= 50, max_pages <= 5,
 * and returns `other_candidates[]` so callers can override with `use: {item, candidate}`.
 */
export async function readPage(d: Deps, raw: unknown): Promise<Record<string, unknown>> {
  const a = readArgs.parse(raw);

  // Batch read: 1-15 URLs sharing a single response budget in parallel (max 5 in flight)
  if (a.urls?.length) {
    const ownedEngine = !d.fastEngine;
    const engine = d.fastEngine ?? new FastEngine();
    const sharedDeps = ownedEngine ? { ...d, fastEngine: engine } : d;
    const totalBudget = a.max_chars ?? DOC_DEFAULT_MAX_CHARS;
    const perUrlCap = totalBudget === 0 ? 0 : Math.max(1200, Math.floor(totalBudget / a.urls.length));
    const concurrency = Math.min(5, a.urls.length);
    const items: Record<string, unknown>[] = new Array(a.urls.length);
    let idx = 0;
    try {
      const worker = async () => {
        while (idx < a.urls!.length) {
          const i = idx++;
          const u = a.urls![i];
          try {
            const one = await readPage(sharedDeps, {
              ...a,
              url: u,
              urls: undefined,
              max_chars: perUrlCap,
            });
            items[i] = { url: u, ...one };
          } catch (e) {
            items[i] = { url: u, status: "error", _error: e instanceof Error ? e.message : String(e) };
          }
        }
      };
      await Promise.all(Array.from({ length: concurrency }, worker));
    } finally {
      if (ownedEngine) engine.close();
    }
    const okCount = items.filter((it) => it.status === "ok" || it.status === "partial").length;
    const errCount = items.length - okCount;
    return {
      status: okCount > 0 ? (errCount > 0 ? "partial" : "ok") : "error",
      batch: true,
      count: items.length,
      ok_count: okCount,
      error_count: errCount,
      per_url_max_chars: perUrlCap,
      items,
    };
  }

  const url = a.url!;
  const intent = a.use ? "list" : (a.intent ?? "auto");
  const persist = Boolean(a.persist);
  const warnings = noReason(a.respect_robots, a.robots_reason);

  // Bounded compound list preview (H_10 Counterexamples #1 & #2)
  if (intent === "list") {
    const det = await detectLists(d, {
      url,
      browser: a.browser,
      respect_robots: a.respect_robots,
      robots_reason: a.robots_reason,
      timeout_seconds: a.timeout_seconds,
    });
    if (!det.candidates.length) {
      return {
        status: det.reason && det.reason !== "empty" ? "blocked" : "empty",
        url,
        intent: "list",
        rows: [] as Row[],
        other_candidates: [] as { item: string; candidate: number; count: number; fields: string[] }[],
        _reason: det.reason ?? "empty",
        _next: det.next,
        hint: det.hint,
        persisted: false,
        ...(warnings.length ? { warnings } : {}),
      };
    }
    const chosenUse = a.use ?? det.candidates[0].use;
    const otherCandidates = det.candidates
      .filter((c) => c.index !== chosenUse.candidate || c.item !== chosenUse.item)
      .map((c) => ({ item: c.item, candidate: c.index, count: c.count, fields: c.fields.slice(0, 8) }));
    const maxItems = Math.min(a.max_items ?? 20, 50);
    const maxPages = Math.min(a.max_pages ?? 2, 5);
    const scraped = await scrape(d, {
      mode: "list",
      url,
      use: chosenUse,
      pagination: { method: "auto", max_pages: maxPages },
      max_items: maxItems,
      preview_rows: Math.min(maxItems, 50),
      ...(a.where ? { where: a.where } : {}),
      ...(a.columns ? { columns: a.columns } : {}),
      ...(a.compact ? { compact: true } : {}),
      ...(a.pre_actions?.length ? { pre_actions: a.pre_actions } : {}),
      browser: a.browser,
      use_session: a.use_session,
      respect_robots: a.respect_robots,
      robots_reason: a.robots_reason,
      timeout_seconds: a.timeout_seconds,
    });
    const compactMeta = "compact" in scraped ? (scraped as { compact?: unknown }).compact : undefined;
    return {
      status: scraped.status === "completed" ? "ok" : scraped.status,
      url,
      intent: "list",
      used: chosenUse,
      other_candidates: otherCandidates,
      columns: scraped.columns,
      row_count: scraped.row_count,
      rows: scraped.rows,
      ...(compactMeta ? { compact: compactMeta } : {}),
      preview_capped: { max_items: maxItems, max_pages: maxPages },
      persisted: true,
      run_id: scraped.run_id,
      ...(scraped.hint ? { hint: scraped.hint } : {}),
      ...(warnings.length ? { warnings } : {}),
    };
  }

  if (intent === "api") {
    return captureApi(d, {
      url,
      browser: a.browser,
      respect_robots: a.respect_robots,
      robots_reason: a.robots_reason,
      timeout_seconds: a.timeout_seconds,
    });
  }

  // Document / data ephemeral fast-path (H_1, H_3, H_5, H_6, H_7, H_8, H_9)
  const ownedEngine = !d.fastEngine;
  const engine = d.fastEngine ?? new FastEngine();
  try {
    const res = await engine.read(url, {
      mode: intent === "data" ? "json" : "read",
      browser: a.browser === "chrome" ? "chrome" : "headless",
      useSession: a.use_session,
      respectRobots: a.respect_robots !== false,
      robotsReason: a.robots_reason,
      timeoutMs: loadMs(a),
      ...(a.page_cursor !== undefined ? { pageCursor: a.page_cursor } : {}),
    });

    let content = res.markdown;
    let title = res.title;
    let finalUrl = res.finalUrl;
    let contentType = res.contentType;
    let status: string = res.status;
    let reason = res.reason;
    let next = res.next;
    let warning = res.warning;
    let error = res.error;
    let lane: string = res.lane;

    // Escalate cleanly to DirectBrowser when FastEngine detects zero-SSR SPA or pre_actions are requested
    let preActionReport: { executed: number; skipped: { index: number; kind: string; reason: string }[] } | undefined;
    if ((res.needsBrowser || a.pre_actions?.length) && d.directBrowser?.isEnabled() && a.browser !== "chrome") {
      const direct = await d.directBrowser.extractText(url, {
        respectRobots: a.respect_robots !== false,
        timeoutMs: loadMs(a),
        ...(a.pre_actions?.length ? { preActions: a.pre_actions } : {}),
      });
      content = typeof direct.row.text === "string" ? direct.row.text : "";
      title = typeof direct.row.title === "string" ? direct.row.title : title;
      finalUrl = typeof direct.row._final_url === "string" ? direct.row._final_url : finalUrl;
      status = typeof direct.row._status === "string" ? direct.row._status : content ? "ok" : "empty";
      reason = typeof direct.row._reason === "string" ? (direct.row._reason as typeof reason) : undefined;
      next = typeof direct.row._next === "string" ? direct.row._next : undefined;
      warning = typeof direct.row._warning === "string" ? direct.row._warning : undefined;
      error = typeof direct.row._error === "string" ? direct.row._error : undefined;
      preActionReport = direct.preActions;
      lane = "direct_browser";
    } else if (a.pre_actions?.length) {
      warnings.push("pre_actions require direct browser rendering; skipped on static HTTP lane");
    }

    if (status === "blocked" || status === "robots_disallowed" || status === "http_error" || status === "unsupported_format" || status === "error") {
      return {
        status,
        url,
        final_url: finalUrl,
        lane,
        _reason: reason,
        _next: next,
        ...(error ? { _error: error } : {}),
        ...(warning ? { _warning: warning } : {}),
        persisted: false,
        ...(warnings.length ? { warnings } : {}),
      };
    }

    const maxChars = a.max_chars ?? DOC_DEFAULT_MAX_CHARS;
    const focused = a.query ? focusDocument(content, a.query, maxChars) : undefined;
    const chunk = focused ? undefined : chunkDocument(content, { maxChars, cursor: a.cursor, section: a.section });

    let runId: string | undefined;
    if (persist) {
      runId = randomUUID();
      d.store.createRun(runId, lane, JSON.stringify({ mode: "read", url, ...robotsSpec(a.respect_robots, a.robots_reason) }));
      d.store.addRows(runId, 0, [
        {
          _url: url,
          _final_url: finalUrl,
          _fetched_at: new Date().toISOString(),
          _status: status === "ok" ? "ok" : status,
          title,
          text: content,
          word_count: (content.match(/\S+/g) ?? []).length,
        },
      ]);
      d.store.finishRun(runId, "completed", null);
    }

    let parsedJson: unknown;
    const bodyText = focused ? focused.content : chunk!.content;
    const bodyTruncated = focused ? focused.truncated : chunk!.truncated;
    if (res.mediaKind === "json" && !bodyTruncated) {
      try {
        parsedJson = JSON.parse(res.rawBody ?? content);
      } catch {
        // leave as text
      }
    }

    const structured = summarizeJsonLd(res.ssr?.jsonLd);
    const compactSections = focused
      ? focused.omitted_sections
      : chunk!.truncated || chunk!.section_not_found
        ? chunk!.sections.slice(0, 12).map((sec) => `${sec.start}:${sec.heading}`)
        : [];
    const sourceTruncated = status === "partial" || Boolean(res.truncatedByByteCap) || Boolean(res.pdf?.truncatedByPageCap);
    const outStatus = status === "empty" ? "empty" : sourceTruncated ? "partial" : focused ? (focused.truncated ? "partial" : "ok") : chunk!.status;
    const outTruncated = bodyTruncated || sourceTruncated;
    const outWarning =
      warning ??
      (res.truncatedByByteCap
        ? `response truncated at streaming byte cap (${res.bytesRead} bytes)`
        : res.pdf?.truncatedByPageCap
          ? `PDF truncated at page cap: extracted ${res.pdf.extractedPages} of ${res.pdf.pages} pages${res.pdf.nextPageCursor != null ? ` (next_page_cursor=${res.pdf.nextPageCursor})` : ""}`
          : undefined);
    const wrapDefault = process.env.HASAT_DISABLE_UNTRUSTED_WRAP !== "1";
    const outContent =
      parsedJson !== undefined
        ? undefined
        : wrapDefault && bodyText
          ? wrapUntrustedContent(bodyText, { url: finalUrl || url, contentType })
          : bodyText;

    return {
      status: outStatus,
      content_trust: "untrusted_web" as const,
      ...(res.cacheHit ? { cache_hit: true } : {}),
      ...(title ? { title } : {}),
      ...(finalUrl && finalUrl !== url ? { final_url: finalUrl } : {}),
      ...(structured ? { structured } : {}),
      ...(preActionReport ? { pre_actions: preActionReport } : {}),
      ...(parsedJson !== undefined ? { data: parsedJson } : { content: outContent }),
      ...(focused
        ? {
            query: a.query,
            query_matched: focused.query_matched,
            matched_sections: focused.matched_sections,
            truncated: outTruncated,
            total_chars: focused.total_chars,
            returned_chars: focused.returned_chars,
          }
        : outTruncated || a.cursor !== undefined || a.section !== undefined
          ? {
              truncated: outTruncated,
              total_chars: chunk!.total_chars,
              returned_range: chunk!.returned_range,
              next_cursor: chunk!.next_cursor,
            }
          : {}),
      ...(res.pdf && (res.pdf.truncatedByPageCap || a.page_cursor !== undefined || res.pdf.ocrUsed)
        ? {
            pdf_pages: res.pdf.totalPages,
            pdf_extracted_pages: res.pdf.extractedPages,
            ...(res.pdf.pageRange ? { pdf_page_range: res.pdf.pageRange } : {}),
            next_page_cursor: res.pdf.nextPageCursor ?? null,
            ...(res.pdf.ocrUsed ? { ocr_used: true, ocr_backend: res.pdf.ocrBackend } : {}),
          }
        : {}),
      ...(res.officeFormat ? { office_format: res.officeFormat } : {}),
      ...(compactSections.length ? { sections: compactSections } : {}),
      ...(chunk?.matched_section ? { matched_section: chunk.matched_section } : {}),
      ...(chunk?.section_not_found ? { section_not_found: true } : {}),
      ...(runId ? { run_id: runId } : {}),
      ...(reason ? { _reason: reason } : {}),
      ...(next ? { _next: next } : {}),
      ...(outWarning ? { _warning: outWarning } : {}),
      ...(warnings.length ? { warnings } : {}),
    };
  } finally {
    if (ownedEngine) engine.close();
  }
}

export const TOOLS: Record<string, (d: Deps, raw: unknown) => unknown> = {
  read: readPage,
  capture_api: captureApi,
  diff_runs: diffRuns,
  discover_urls: discoverUrls,
  detect_lists: detectLists,
  scrape,
  get_run: getRun,
  export_run: exportRun,
  list_runs: listRuns,
  cancel_run: cancelRun,
  save_recipe: saveRecipe,
  list_recipes: listRecipes,
  get_recipe: getRecipe,
  delete_recipe: deleteRecipe,
  import_recipe: importRecipe,
  run_recipe: runRecipe,
};

function saveSinkApi(d: Deps, raw: unknown) {
  const input = (raw ?? {}) as { name?: unknown; sink?: unknown };
  if (typeof input.name !== "string" || !input.name.trim()) throw new Error("name is required");
  const def = sinkDef.parse(input.sink);
  const updated = saveSinkConfig(d.cfg.home, input.name.trim(), def);
  d.cfg.sinks = updated;
  return {
    ok: true,
    sinks: Object.entries(updated).map(([name, s]) => ({ name, type: s.type })),
  };
}

async function testSinkApi(d: Deps, raw: unknown) {
  const input = (raw ?? {}) as { name?: unknown; sink?: unknown };
  let def;
  if (typeof input.name === "string" && input.name.trim()) {
    def = namedSink(d.cfg.sinks, input.name.trim());
    if (!def) throw new Error(`no sink named "${input.name.trim()}" in ~/.hasat/config.json`);
  } else {
    def = sinkDef.parse(input.sink);
  }
  return testSink(def, { exportsDir: join(d.cfg.home, "exports") });
}

/** HTTP-only calls for the masa (not MCP tools). */
/** Local authenticated Masa controls: deliberately not MCP tools. A budget never grants permission. */
const budgetPolicyInput=z.object({host:z.string().min(1).max(253),limit:z.number().int().min(1).max(100_000),hours:z.literal(24)}).strict();
export const PAGE_TOOLS: Record<string, (d: Deps, raw: unknown) => unknown> = {
  workspace_transfer: (d,raw)=>d.store.workspaceTransfer(raw),
  stock_history: (d,raw)=>{const {id,product}=z.object({id:z.string().min(1).max(256),product:z.union([z.string().min(1).max(256),z.number().int().safe()]).optional()}).strict().parse(raw);return d.store.stockHistory(id,product??null);},
  site_budget_status: (d,raw)=>{z.object({}).strict().parse(raw);return {policies:d.store.traffic.status()};},
  set_site_budget: (d,raw)=>{const p=budgetPolicyInput.parse(raw);return d.store.traffic.configure(p.host,p.limit,p.hours);},
  remove_site_budget: (d,raw)=>{const {host}=z.object({host:z.string().min(1).max(253)}).strict().parse(raw);return d.store.traffic.retire(host);},
  run_budgeted_recipe: async(d,raw)=>{
    const a=z.object({id:z.string().min(1).max(100)}).strict().parse(raw);
    if(!d.store.traffic.active())throw Error("Configure a site budget first");
    const {recipe}=getRecipe(d,a);
    if(recipe.browser==="chrome")throw Error("Site budget: this recipe requires Chrome; no request sent.");
    const result=await launchRecipe(d,recipe,{browser:"headless"});return {run_id:result.runId};
  },
  daemon_info: daemonInfo,
  save_sink: saveSinkApi,
  test_sink: testSinkApi,
};
