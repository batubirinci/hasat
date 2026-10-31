import { cellText, getPath, isObj, itemRow, parseFilter, structuredKind, XML_START, type PathField, type RemoteJob, type Row } from "@hasat/shared";
import { parseCsv } from "../core/csv";
import { unique } from "../core/fields";
import { findItemsPath } from "../core/netapi";
import { jitter, pool, sleep } from "../core/pool";
import { parseXml } from "../core/xml";
import type { Emit } from "../jobs";
import { politeOptions, respectsRobots, robotsCheck } from "./robots";
import { assertHttp } from "./tabs";

const MAX_WAIT = 60_000;
const BACKOFF = 2_000; // without Retry-After: 2 s, 4 s, 8 s… ±20% — a rate limit (Cloudflare 1015) outlasts a quarter second
// JSON first, no */*: a site that negotiates content (GitHub, Discourse) answers */* with its HTML page; every type here is named
const ACCEPT = "application/json, text/csv;q=0.9, application/xml;q=0.8, text/xml;q=0.8, application/rss+xml;q=0.8, application/atom+xml;q=0.8";
type Got = { body: unknown; status: number; warn?: string } | { unsupported: string; status: number } | { error: string; status?: number; robots?: boolean };

/**
 * The path of an empty list in a body of lists and objects only ({"data": []}): a response with no items, not an object
 * to keep as a row. ponytail: a body with a scalar beside it ({"total": 0, "tags": []}) stays a row.
 */
function emptyListPath(body: unknown): string | undefined {
  if (Array.isArray(body) && !body.length) return "$";
  if (!isObj(body) || !Object.values(body).every((v) => v !== null && typeof v === "object")) return undefined;
  const k = Object.keys(body).find((k) => Array.isArray(body[k]) && !(body[k] as unknown[]).length);
  return k === undefined ? undefined : `$.${k}`;
}

const FEED_ITEMS = ["$.rss.channel.item", "$.feed.entry", "$.rdf:RDF.item"]; // RSS 2.0, Atom, RSS 1.0 as parseXml writes them
/** A list of numbers, strings, booleans or null (HN topstories): each becomes a {value} row. A single scalar is not a list. */
const scalarList = (v: unknown): v is (string | number | boolean | null)[] => Array.isArray(v) && v.length > 0 && !v.some(isObj) && v.every((x) => x === null || typeof x === "string" || typeof x === "number" || typeof x === "boolean");

/**
 * A response as rows: the objects at itemsPath that pass filter (an array gives its objects; an object is ONE row, so
 * "$" reads the response object itself and fields are paths relative to it); itemsPath unset = the largest array of
 * objects, else the object itself. Each is its fields (else flattened) after base. A response with no item to keep is
 * one "empty" row saying why (0 items, filter kept none, nothing at itemsPath), so a fan-out shows which URLs came back empty.
 * A feed's items (RSS item, Atom entry, RDF item) come before the largest-array guess: a channel's three <category>
 * elements with attributes are objects too, and would beat two items.
 */
export function jsonRows(body: unknown, spec: { itemsPath?: string; fields?: PathField[]; filter?: string }, base: Row): Row[] {
  const { itemsPath, fields } = spec;
  const keep = spec.filter ? parseFilter(spec.filter) : () => true;
  // a url_template's {column} value keeps its name (the rows' key, a join's) when an item's own field of that name holds
  // something else (a series' readings called value): that field is <name>_2. A field equal to it stays as it is (typed:
  // {id} and id 7), and json.fields names are the caller's: they win, as always.
  const vars = new Set(Object.keys(base).filter((k) => !k.startsWith("_")));
  const row = (x: Record<string, unknown>): Row => {
    const r = itemRow(x, fields);
    if (!vars.size || fields?.length) return { ...base, ...r };
    const used = new Set([...Object.keys(base), ...Object.keys(r)]);
    return { ...base, ...Object.fromEntries(Object.entries(r).map(([k, v]) => [vars.has(k) && cellText(v) !== cellText(base[k]) ? unique(k, used) : k, v])) };
  };
  const empty = (why: string): Row[] => [{ ...base, _status: "empty", _warning: why }];
  const feed = FEED_ITEMS.find((p) => isObj(getPath(body, p)) || Array.isArray(getPath(body, p))); // one <item> is an object, several an array
  const path = itemsPath ?? feed ?? findItemsPath(body) ?? emptyListPath(body) ?? (scalarList(body) ? "$" : undefined);
  const items = path ? getPath(body, path) : undefined;
  if (Array.isArray(items)) {
    if (scalarList(items)) {
      const kept = items.filter((x) => keep({ value: x })).map((x) => row({ value: x }));
      return kept.length ? kept : empty(`filter ${spec.filter} kept none of the ${items.length} items at ${path}`);
    }
    const objs = items.filter(isObj);
    const kept = objs.filter(keep).map(row);
    if (kept.length) return kept;
    return empty(!items.length ? `0 items at ${path}` : objs.length ? `filter ${spec.filter} kept none of the ${objs.length} items at ${path}` : `no objects among the ${items.length} items at ${path}`);
  }
  if (isObj(items)) {
    if (!Object.keys(items).length) return empty(`the object at ${path} is empty`); // {data: {}}: a recipe whose shape drifted from {data: […]} must show it, not keep a bare row
    return keep(items) ? [row(items)] : empty(`filter ${spec.filter} did not keep the object at ${path}`); // an object comes from itemsPath or a feed with one item: the other paths are arrays
  }
  if (!itemsPath && isObj(body)) {
    if (!Object.keys(body).length) return empty("the response is an empty object");
    return keep(body) ? [row(body)] : empty(`filter ${spec.filter} did not keep the response object`);
  }
  const what = isObj(body) ? `top-level keys: ${Object.keys(body).join(", ")}` : `the response is ${body === null ? "null" : Array.isArray(body) ? "an array" : `a ${typeof body}`}`;
  return empty(itemsPath ? `no array of objects or object at ${itemsPath} — ${what}${isObj(body) ? ' (items_path "$" makes the response object one row)' : ""}` : `no array of objects at $ — ${what}`);
}

// ponytail: a CSV / XML body is held whole as text and parsed into an object per row (a 60 MB CSV cost +780 MB of heap in the
// service worker), so it is capped at 25 MB: a download that size needs a streaming reader. A JSON body keeps no cap.
const MAX_TEXT = 25e6;
const tooLarge = (bytes: number) => ({ unsupported: `response too large (${Math.round(bytes / 1e6)} MB) for json mode — the limit is ${MAX_TEXT / 1e6} MB` });
const XML_ENCODING = /^[\s\uFEFF]*<\?xml[^>]*?\sencoding\s*=\s*["']([^"']+)["']/i;
/** An HTML or SVG document, after its prolog (XML declaration, comments, a DOCTYPE that is not HTML's), or a binary file: not data, even served as text/plain or with an <?xml prolog. */
const isPage = (head: string) =>
  head.includes("\0") || /^\s*<(?:html|svg|!doctype\s+html)\b/i.test(head.replace(/^\uFEFF/, "").replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!doctype(?!\s+html)[^>]*>/gi, ""));

/** bytes as text in the charset (a label TextDecoder does not know too: UTF-8); a UTF-8 BOM is dropped. */
function decode(bytes: ArrayBuffer, charset = "utf-8"): string {
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

/** csv or xml by the content type, or for a download served as text/plain by the .csv / .tsv at the end of the path; else the body decides. */
function declared(contentType: string, path: string): "csv" | "xml" | undefined {
  const kind = structuredKind(contentType);
  if (kind === "XML") return "xml";
  return kind === "CSV" || (/\.(?:csv|tsv)$/.test(path) && !/html/i.test(contentType)) ? "csv" : undefined;
}

/**
 * A 200 body as data: JSON (always UTF-8); else CSV / TSV (items are rows of text) or XML (objects, see parseXml), read in the
 * charset of the content type, else the XML declaration, else UTF-8; else why it is none of them. warn: the file read, with a caveat.
 */
function readBody(bytes: ArrayBuffer, contentType: string, url: string): { body: unknown; warn?: string } | { unsupported: string } {
  try {
    return { body: JSON.parse(decode(bytes)) as unknown };
  } catch {
    // not JSON
  }
  const path = new URL(url).pathname.toLowerCase();
  const charset = /charset\s*=\s*"?([^\s;"]+)/i.exec(contentType)?.[1];
  const head = decode(bytes.slice(0, 2048), charset);
  const kind = declared(contentType, path) ?? (XML_START.test(head) ? "xml" : undefined);
  if (!kind || isPage(head)) return { unsupported: `not JSON, CSV or XML (${contentType || "no content type"}) — use mode text or details` };
  if (bytes.byteLength > MAX_TEXT) return tooLarge(bytes.byteLength);
  const text = decode(bytes, charset ?? (kind === "xml" ? XML_ENCODING.exec(head)?.[1] : undefined));
  if (kind === "csv") {
    let warn: string | undefined;
    return { body: parseCsv(text, /tab-separated/i.test(contentType) || path.endsWith(".tsv") ? "\t" : undefined, (w) => (warn = w)), warn };
  }
  try {
    return { body: parseXml(text) };
  } catch (e) {
    return { unsupported: e instanceof Error ? e.message : String(e) };
  }
}

/** A Retry-After header in ms: delta seconds or an HTTP date (from now); undefined when there is none or it is unreadable. */
export function retryAfterMs(v: string | null, now = Date.now()): number | undefined {
  if (!v?.trim()) return undefined;
  if (/^\s*\d+\s*$/.test(v)) return Number(v) * 1000;
  const at = /[a-z]/i.test(v) ? Date.parse(v) : NaN; // an HTTP date has a day or month name: "-1" or "1.5" is no date
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

/**
 * Per host, shared by the run's lanes: until when its requests wait (a 429 or 503 that is retried), how many URLs in a row ended still
 * rate limited, and why its remaining requests fail without being sent (a Retry-After over the cap, or the breaker).
 */
type Host = { until: number; limited: number; stop?: string };
const BREAKER = 3; // URLs in a row that ended 429 / 503 after their retries: the host's other requests are not sent

/** Waits out host's cooldown (another lane may extend it meanwhile), then lane w's turn (lanes resume one after another); the ms waited. */
async function cooledDown(h: Host, w: number, o: RemoteJob["options"], signal: AbortSignal): Promise<number> {
  let waited = 0;
  for (let ms: number; !signal.aborted && !h.stop && (ms = h.until - Date.now()) > 0; waited += ms) await sleep(ms, signal);
  const turn = waited ? w * Math.max(o.delayMs, 250) : 0;
  if (turn) await sleep(turn, signal);
  return waited + turn;
}

/**
 * GET url as JSON (or CSV or XML, read as JSON items) with the browser's cookies (as a page of the site would), retrying 429, 5xx and network errors:
 * Retry-After (seconds or an HTTP date), else 2 s × 2^attempt ±20%. A retried 429 or 503 puts its host in cooldown for that long, so every
 * pending request to it waits too (with retries 0 nothing waits: the row fails as it is). A Retry-After over 60 s is not waited for: this
 * request and the host's others fail at once; so do the host's others after BREAKER URLs in a row ended rate limited. A failure after
 * retries says the tries and the time waited.
 */
async function getJson(url: string, retries: number, o: RemoteJob["options"], signal: AbortSignal, h: Host, w: number): Promise<Got> {
  const host = new URL(url).host;
  let waited = 0;
  for (let attempt = 0; ; attempt++) {
    const backoff = () => Math.min(MAX_WAIT, jitter(BACKOFF * 2 ** attempt, 20));
    const tries = () => (attempt ? ` after ${attempt + 1} tries, ${(waited / 1000).toFixed(1)} s waited` : "");
    waited += await cooledDown(h, w, o, signal);
    signal.throwIfAborted(); // as fetch would: a stopped run requests nothing more
    if (h.stop) return { error: h.stop };
    let r: Response;
    try {
      r = await fetch(url, { credentials: "include", headers: { accept: ACCEPT }, signal: AbortSignal.any([signal, AbortSignal.timeout(o.timeoutMs)]) });
    } catch (e) {
      if (signal.aborted) throw e;
      if (attempt < retries) {
        const ms = backoff();
        waited += ms;
        await sleep(ms, signal);
        continue;
      }
      return { error: `network${tries()}: ${e instanceof Error ? e.message : String(e)}` };
    }
    const limited = r.status === 429 || r.status === 503;
    if (limited || r.status >= 500) {
      const asked = retryAfterMs(r.headers.get("retry-after"));
      if (asked !== undefined && asked > MAX_WAIT) {
        h.stop = `${host} asks to wait ${Math.round(asked / 1000)} s (Retry-After) — try again later`;
        return { status: r.status, error: `HTTP ${r.status}${tries()}: ${h.stop}` };
      }
      if (attempt < retries) {
        const ms = asked ?? backoff();
        if (limited) h.until = Math.max(h.until, Date.now() + ms); // the cooldown is this request's wait too
        else {
          waited += ms;
          await sleep(ms, signal);
        }
        continue;
      }
    }
    h.limited = limited ? h.limited + 1 : 0;
    if (h.limited >= BREAKER)
      h.stop ??= `stopped: ${host} kept answering ${r.status} — ${BREAKER} URLs in a row were still rate limited after their retries; try again later, with a lower concurrency or a higher delay_ms`;
    // AWS WAF's bot check answered (202 / 405): a fetch runs no script, so it never passes; a page of the site opened in the browser gets its token (a cookie)
    if (r.headers.get("x-amzn-waf-action") === "challenge") {
      void r.body?.cancel();
      return {
        status: r.status,
        error: `blocked:waf_challenge — the site's bot check (AWS WAF) answered instead of the data (HTTP ${r.status}); a fetch cannot pass it: open one of the site's pages first (detect_lists or scrape mode text on it, in the same browser) so the browser gets the check's token, then try again, or use browser: "chrome"; the token lasts a few minutes: open a page of the site again and rerun the blocked rows`,
      };
    }
    if (!r.ok) return { status: r.status, error: `HTTP ${r.status}${tries()}: ${(await r.text()).slice(0, 200)}` }; // the body often names the missing parameter
    const type = r.headers.get("content-type") ?? "";
    const length = Number(r.headers.get("content-length"));
    if (length > MAX_TEXT && declared(type, new URL(url).pathname.toLowerCase())) {
      void r.body?.cancel(); // a CSV / XML that says it is too large is not downloaded
      return { status: r.status, ...tooLarge(length) };
    }
    return { status: r.status, ...readBody(await r.arrayBuffer(), type, url) };
  }
}

/** A response that was read with a caveat (a CSV ending inside a quote): its first data row is "partial" and says so. */
const withWarning = (rows: Row[], warn?: string): Row[] => (warn && rows.length && !rows[0]._status ? [{ ...rows[0], _status: "partial", _warning: warn }, ...rows.slice(1)] : rows);

/**
 * mode "json": GETs every request (concurrency lanes, a polite delay ± jitter before each after the first) and emits its
 * items as rows in request order, each with the URL template's values and _source_url. A URL that fails is one row with
 * _status, _error and _http_status, so a run says which slugs failed and why.
 */
export async function runJson(job: Extract<RemoteJob, { mode: "json" }>, emit: Emit, signal: AbortSignal): Promise<void> {
  job.requests.forEach((q) => assertHttp(q.url));
  const hosts = new Map<string, Host>();
  const hostOf = (url: string) => {
    const name = new URL(url).host;
    return hosts.get(name) ?? hosts.set(name, { until: 0, limited: 0 }).get(name)!;
  };
  const respect = await respectsRobots(job.respectRobots);
  const o = await politeOptions(job.options, job.requests[0]?.url, respect, signal);
  const ready = new Map<number, Row[]>(); // answered out of order, emitted in order
  let next = 0;
  let count = 0;
  let done = 0;
  let first = true;
  const flush = async () => {
    while (ready.has(next)) {
      const rows = (ready.get(next) ?? []).slice(0, o.maxItems ? Math.max(0, o.maxItems - count) : undefined); // max_items counts rows, not URLs
      ready.delete(next++);
      if (rows.length) await emit.rows(rows, count);
      count += rows.length;
    }
  };
  await pool(
    job.requests,
    o.concurrency,
    async (q, i, w) => {
      if (!first) await sleep(jitter(Math.min(o.delayMs, 10_000), o.jitterPct));
      first = false;
      let rows: Row[] = [];
      if (!signal.aborted && !(o.maxItems && count >= o.maxItems)) {
        const base: Row = { ...q.vars, _source_url: q.url };
        const robots = respect ? await robotsCheck(q.url, signal) : { allowed: true };
        // a site that answered nothing is named as such (an error row), not as robots.txt's refusal (assertRobots does the same)
        const r: Got = robots.allowed ? await getJson(q.url, job.json.retries, o, signal, hostOf(q.url), w) : "down" in robots ? { error: robots.reason ?? "" } : { error: `${robots.reason} — pass respect_robots: false with robots_reason (the user's permission) to take responsibility`, robots: true };
        rows =
          "body" in r
            ? withWarning(jsonRows(r.body, job.json, base), r.warn)
            : "unsupported" in r
              ? [{ ...base, _status: "unsupported_format", _error: r.unsupported, _http_status: r.status }]
              : [{ ...base, _status: r.robots ? "robots_disallowed" : r.error.startsWith("blocked:") ? "blocked" : r.status ? "http_error" : "error", _error: r.error, ...(r.status ? { _http_status: r.status } : {}) }];
      }
      ready.set(i, rows); // skipped requests too: later answers must not wait for them
      await flush();
      emit.progress(++done, job.requests.length);
    },
    signal,
  );
}
