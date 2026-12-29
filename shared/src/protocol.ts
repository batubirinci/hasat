import type { DetailsAction, DetailsStep, PaginationDelays, PaginationMethod, PreAction, Row, RunOptions, SelectorSet } from "./index";
import type { PathField } from "./jsonpath";
import type { PageFacts, Skipped } from "./verdict";
import type { ContactsOptions, ShopifyOptions, UnblockerPolicy } from "./modes";
import type { RecipeList } from "./recipe";

/** Derived from the "key" in extension/static/manifest.json; the daemon accepts WebSocket connections only from this origin. */
export const EXTENSION_ID = "mmighnkhdbjchimcjjmadacfbkdkehlo";
export const DEFAULT_PORT = 7878;
/** Runs one browser connection takes at once: the daemon's hub queues the rest, the extension answers one past it "busy". */
export const MAX_CONCURRENT_RUNS = 3;
/** The longest robots.txt probe set of one origin (3 tries of 15 s, waiting 1 s and 3 s; extension/src/sw/robots.ts): a request that probes first needs this much more time. */
export const ROBOTS_WORST_MS = 50_000;
/** capture_api's actions stop this long after the call started (the extension's budget). */
export const CAPTURE_WINDOW_MS = 90_000;
/** What detect_lists still does once the page is loaded: finding the lists (at most 30 s) and reading the page's status (5 s), with slack. */
export const DETECT_WORK_MS = 40_000;
/** The longest the daemon's hub waits for the extension's answer to a detect or a capture, whatever timeout_seconds is. */
export const HUB_WAIT_CAP_MS = 330_000;
/** What mcp.ts lets its call to the daemon take: more than any hub wait, so undici's own 300 s headers timeout is not the silent ceiling. */
export const DAEMON_CALL_TIMEOUT_MS = 360_000;
/** How long the daemon waits for the extension's answer to detect: the probe, the page load (loadMs, default 30 s), the work; at least 60 s, at most HUB_WAIT_CAP_MS. */
export const detectTimeoutMs = (loadMs = 30_000) => Math.min(HUB_WAIT_CAP_MS, Math.max(60_000, ROBOTS_WORST_MS + loadMs + DETECT_WORK_MS));
/** …to capture: the probe, the page load and the reload after a redirect to another host, the action window; at least 120 s, at most HUB_WAIT_CAP_MS. */
export const captureTimeoutMs = (loadMs = 30_000) => Math.min(HUB_WAIT_CAP_MS, Math.max(120_000, ROBOTS_WORST_MS + 2 * loadMs + CAPTURE_WINDOW_MS));
/** Chrome native messaging host (`hasat install-native`): hands the extension the daemon token and port. */
export const NATIVE_HOST = "io.hasat.daemon";

export type Instance = "chrome" | "headless";
/** A field given as plain CSS (by an agent): relative to the list item in list mode, to the document in details mode. */
export type CssField = { name: string; css: string; attr?: string };
/** next = a picked SelectorSet (panel recipes, legacy imports); nextCss = an agent's CSS. */
export type RemotePagination = { method: PaginationMethod | "auto"; nextCss?: string; next?: SelectorSet; maxPages?: number; delays?: Partial<PaginationDelays> };
/**
 * Which images an images run keeps (each off when absent): minWidth = at least that many px wide (a width that is not known is left out);
 * largestOnly = one row per image, its size / format variants merged into the widest; exclude = avatars and / or icons.
 */
export type ImagesOptions = { minWidth?: number; largestOnly?: boolean; exclude?: ("avatar" | "icon")[] };
/** unblocker overrides the extension's policy (Settings) for this run's pages; respectRobots (the daemon always sets it) overrides the panel's robots.txt setting. */
export type RemoteJob = (
  /**
   * list (recipes) = use this list, no detection. Otherwise item (from detect_lists) picks the list by its item signature;
   * candidate (index) is the fallback and the tiebreak. fields replace every detected column; fieldsAdd come after them.
   * urls: a list over several pages, one after another (url = the first): each page's list read with the run's columns, its rows
   * stamped _source_url and _fetched_at, a page that gave none one row {_source_url, _status, _error}; maxItems counts the whole run.
   */
  | { mode: "list"; url: string; urls?: string[]; candidate: number; item?: string; list?: RecipeList; fields?: CssField[]; fieldsAdd?: CssField[]; pagination: RemotePagination; options: RunOptions }
  /** steps (recipes) come first, then fields, then actions. */
  | { mode: "details"; urls: string[]; fields?: CssField[]; actions: DetailsAction[]; steps?: DetailsStep[]; options: RunOptions }
  /** rows = the items at api.itemsPath of the page's JSON responses whose URL matches api.urlPattern (from capture_api) */
  | { mode: "api"; url: string; api: { urlPattern: string; itemsPath: string; fields?: PathField[]; filter?: string }; pagination: RemotePagination; options: RunOptions }
  /** direct JSON GETs (no tab): the items at json.itemsPath (else the largest array of objects) of each response, one row each; vars = the URL template's values for that request */
  | { mode: "json"; requests: { url: string; vars?: Record<string, string> }[]; json: { itemsPath?: string; fields?: PathField[]; filter?: string; retries: number }; options: RunOptions }
  /** discover_urls crawl: rows {url, depth} of same-origin links, breadth-first */
  | { mode: "crawl"; url: string; depth: number; max: number; pattern?: string; options: RunOptions }
  /** emails and social links of each url and its sub-pages: one row per url */
  | { mode: "contacts"; urls: string[]; contacts: ContactsOptions; options: RunOptions }
  /** every image of each url: one row per image (url, width, height, alt, page, group, size, source); images = which ones (all when absent) */
  | { mode: "images"; urls: string[]; images?: ImagesOptions; options: RunOptions }
  /** a Shopify store's products (fetched, not rendered) as Shopify import CSV rows, one per variant */
  | { mode: "shopify"; url: string; shopify: ShopifyOptions; options: RunOptions }
  /** a Google Maps search URL: every place of its results feed (or one place URL), extracted from its place page */
  | { mode: "maps"; url: string; options: RunOptions }
) & { unblocker?: Partial<UnblockerPolicy>; respectRobots?: boolean; preActions?: PreAction[] };
/**
 * One list found on a page by detect_lists, best first. item = item signature (stable across loads), container = its first css selector.
 * fields_rare = the leaves the auto fields left out; the extension names the 50 most frequent and counts the others in fields_rare_more.
 */
export type Candidate = { index: number; item: string; container: string; count: number; fields: string[]; sample: Row[]; fields_rare?: RareField[]; fields_rare_more?: number };
/**
 * A leaf of a list's items that fewer than 20% of the sampled items have, so the auto fields left it out. name = what the column would
 * be called, css = its selector relative to the item (a scrape `fields_add` entry as is; `:scope` alone is the item itself), attr left out for the element's text, items = how many items have it.
 */
export type RareField = { name: string; css: string; attr?: string; items: number };
export type RemoteStatus = "completed" | "failed" | "cancelled";
/**
 * What a run hands the daemon with its end. A list run's rareLater = the leaves of its later pages that never became columns (≤ 50);
 * grown = the names of the columns it added on later pages (an automatic list grows by design: no change of the recipe's columns); stopReason =
 * why its pagination ended (StopReason), when the page says.
 */
export type RunEnd = { rareLater?: RareField[]; grown?: string[]; stopReason?: StopReason };
/** Why a list's pagination ended early: login_required = the list ran out at a sign-in wall (the site shows more only to a signed-in user). */
export type StopReason = "login_required";
/** capture_api: page interactions before the endpoints are summarised. */
export type CaptureAction = { type: "scroll" } | { type: "click"; css: string } | { type: "wait"; ms: number };
/** One JSON endpoint a page called (capture_api). url_pattern = origin + path with numeric/uuid segments as :id, no query. */
export type Endpoint = {
  url_pattern: string;
  method: string;
  count: number;
  status: number;
  items_path: string | null;
  item_count: number;
  item_shape: Record<string, string>;
  sample: Row[];
  /** the query of the response described, credentials as <masked> */
  query_params?: Record<string, string>;
  /** its URL with credentials masked: a direct GET for mode json */
  example_url?: string;
  /** params whose value differs between this endpoint's requests (a page, a slug…) */
  varying_params?: string[];
  /** params whose value is in the page's own URL: they change with the page (one model's stats per model page) */
  page_params?: string[];
  /** 0–1: the share of the page's distinctive words in the response's text values */
  page_text_match?: number;
  /** a JSON-LD body's @graph: each node's @type, in order (which index or @type filter holds the list) */
  graph_types?: string[];
  /**
   * a query param whose value other responses' items hold (permaslug from the model list): where its values come from — the
   * field with the most distinct values first (a list of some models only would cover only those), the next two as
   * alternatives. distinct is missing from an extension built before it.
   */
  values_from?: { param: string; url_pattern: string; items_path: string; path: string; distinct?: number; alternatives?: { url_pattern: string; items_path: string; path: string; distinct: number }[] };
};
/** What the extension answers a capture: endpoints (embedded data as "embedded:…" patterns), the page's word count, the responses not kept, links to the site's API docs; window_cut = the actions did not all run in the time the capture had (the robots.txt check and the page loads used it). */
export type CaptureResult = { endpoints: Endpoint[]; page_words: number; skipped: Skipped; public_api_hints?: string[]; page_status?: number; page_title?: string; page_challenge?: "waf_challenge"; page_captcha?: string; page_wall?: true; window_cut?: true };
/**
 * What the extension answers a detect: the candidates, as a plain array — except a page with none that answered an error or is a
 * block page, which answers its status and title too (detect_lists then says why there is no list).
 */
export type DetectReply = Candidate[] | { candidates: Candidate[]; page: PageFacts };
/** A cookie of the user's Chrome handed to one headless run (use_session); the daemon keeps it in memory only. */
export type SessionCookie = { name: string; value: string; domain: string; path: string; secure: boolean; httpOnly: boolean; sameSite: "no_restriction" | "lax" | "strict" | "unspecified" };

/**
 * Handshake (the token never crosses the wire): daemon → challenge{nonce}; extension → hello{mac = HMAC(token, "ext|"+nonce)};
 * daemon → welcome{mac = HMAC(token, "daemon|"+nonce)}. The extension acts on nothing until the welcome mac checks out.
 */
/** extension → daemon */
export type ToDaemon =
  | { type: "hello"; mac: string; instance: Instance; version: string }
  | { type: "ping" }
  | { type: "reply"; reqId: string; ok: boolean; result?: unknown; error?: string }
  | { type: "rows"; runId: string; startIdx: number; rows: Row[] }
  | { type: "progress"; runId: string; done: number; total?: number; message?: string }
  | ({ type: "done"; runId: string; status: RemoteStatus; error?: string } & RunEnd);

/** daemon → extension */
export type ToExtension =
  | { type: "challenge"; nonce: string }
  | { type: "welcome"; instanceId: string; mac: string }
  | { type: "pong" }
  | { type: "detect"; reqId: string; url: string; respectRobots?: boolean; timeoutMs?: number }
  | { type: "capture"; reqId: string; url: string; actions: CaptureAction[]; respectRobots?: boolean; timeoutMs?: number }
  | { type: "cookies"; reqId: string; url: string }
  | { type: "run"; runId: string; job: RemoteJob }
  | { type: "cancel"; runId: string };
