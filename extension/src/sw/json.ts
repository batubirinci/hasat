import { getPath, isObj, itemRow, parseFilter, type PathField, type RemoteJob, type Row } from "@hasat/shared";
import { parseCsv } from "../core/csv";
import { findItemsPath } from "../core/netapi";
import { jitter, pool, sleep } from "../core/pool";
import { parseXml } from "../core/xml";
import type { Emit } from "../jobs";
import { politeOptions, respectsRobots, robotsCheck } from "./robots";
import { assertHttp } from "./tabs";

const MAX_WAIT = 30_000;
// JSON first, no */*: a site that negotiates content (GitHub, Discourse) answers */* with its HTML page; every type here is named
const ACCEPT = "application/json, text/csv;q=0.9, application/xml;q=0.8, text/xml;q=0.8, application/rss+xml;q=0.8, application/atom+xml;q=0.8";
type Got = { body: unknown; status: number } | { unsupported: string; status: number } | { error: string; status?: number; robots?: boolean };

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

/**
 * A response as rows: the objects at itemsPath that pass filter (an array gives its objects; an object is ONE row, so
 * "$" reads the response object itself and fields are paths relative to it); itemsPath unset = the largest array of
 * objects, else the object itself. Each is its fields (else flattened) after base. A response with no item to keep is
 * one "empty" row saying why (0 items, filter kept none, nothing at itemsPath), so a fan-out shows which URLs came back empty.
 */
export function jsonRows(body: unknown, spec: { itemsPath?: string; fields?: PathField[]; filter?: string }, base: Row): Row[] {
  const { itemsPath, fields } = spec;
  const keep = spec.filter ? parseFilter(spec.filter) : () => true;
  const row = (x: Record<string, unknown>) => ({ ...base, ...itemRow(x, fields) });
  const empty = (why: string): Row[] => [{ ...base, _status: "empty", _warning: why }];
  const path = itemsPath ?? findItemsPath(body) ?? emptyListPath(body);
  const items = path ? getPath(body, path) : undefined;
  if (Array.isArray(items)) {
    const objs = items.filter(isObj);
    const kept = objs.filter(keep).map(row);
    if (kept.length) return kept;
    return empty(!items.length ? `0 items at ${path}` : objs.length ? `filter ${spec.filter} kept none of the ${objs.length} items at ${path}` : `no objects among the ${items.length} items at ${path}`);
  }
  if (isObj(items)) {
    if (!Object.keys(items).length) return empty(`the object at ${path} is empty`); // {data: {}}: a recipe whose shape drifted from {data: […]} must show it, not keep a bare row
    return keep(items) ? [row(items)] : empty(`filter ${spec.filter} did not keep the object at ${path}`); // only with itemsPath: the others are arrays
  }
  if (!itemsPath && isObj(body)) {
    if (!Object.keys(body).length) return empty("the response is an empty object");
    return keep(body) ? [row(body)] : empty(`filter ${spec.filter} did not keep the response object`);
  }
  const keys = isObj(body) ? Object.keys(body).join(", ") : Array.isArray(body) ? "(an array)" : typeof body;
  return empty(itemsPath ? `no array of objects or object at ${itemsPath} — top-level keys: ${keys} (items_path "$" makes the response object one row)` : `no array of objects at $ — top-level keys: ${keys}`);
}

const CSV_TYPE = /^(?:text|application)\/(?:csv|tab-separated-values)/i;
const XML_TYPE = /^(?:application|text)\/(?!xhtml)[^;]*xml/i; // application/rss+xml, atom+xml, text/xml…; not XHTML or SVG
const XML_START = /^[\s\uFEFF]*<(?:\?xml|rss|feed)\b/;

/** A 200 body as data: JSON; else CSV / TSV (items are rows of text) or XML (objects, see parseXml); else why it is neither. */
function readBody(text: string, contentType: string, url: string): { body: unknown } | { unsupported: string } {
  try {
    return { body: JSON.parse(text) as unknown };
  } catch {
    // not JSON
  }
  const path = new URL(url).pathname.toLowerCase();
  const sheet = /\.(?:csv|tsv)$/.test(path) && !/html/i.test(contentType); // a download served as text/plain
  if (CSV_TYPE.test(contentType) || (!XML_TYPE.test(contentType) && sheet)) return { body: parseCsv(text, /tab-separated/i.test(contentType) || path.endsWith(".tsv") ? "\t" : ",") };
  if (XML_TYPE.test(contentType) || XML_START.test(text)) {
    try {
      return { body: parseXml(text) };
    } catch (e) {
      return { unsupported: e instanceof Error ? e.message : String(e) };
    }
  }
  return { unsupported: `not JSON, CSV or XML (${contentType || "no content type"}) — use mode text or details` };
}

/**
 * GET url as JSON (or CSV or XML, read as JSON items) with the browser's cookies (as a page of the site would), retrying 429, 5xx and network errors:
 * Retry-After, else delayMs × 2^attempt (at least 250 ms), at most 30 s.
 */
async function getJson(url: string, retries: number, o: RemoteJob["options"], signal: AbortSignal): Promise<Got> {
  for (let attempt = 0; ; attempt++) {
    const wait = (r?: Response) => Math.min(MAX_WAIT, r?.headers.has("retry-after") ? Number(r.headers.get("retry-after")) * 1000 || 0 : Math.max(o.delayMs, 250) * 2 ** attempt);
    let r: Response;
    try {
      r = await fetch(url, { credentials: "include", headers: { accept: ACCEPT }, signal: AbortSignal.any([signal, AbortSignal.timeout(o.timeoutMs)]) });
    } catch (e) {
      if (signal.aborted) throw e;
      if (attempt < retries) {
        await sleep(wait());
        continue;
      }
      return { error: `network: ${e instanceof Error ? e.message : String(e)}` };
    }
    if ((r.status === 429 || r.status >= 500) && attempt < retries) {
      await sleep(wait(r));
      continue;
    }
    const text = await r.text();
    if (!r.ok) return { status: r.status, error: `HTTP ${r.status}: ${text.slice(0, 200)}` }; // the body often names the missing parameter
    return { status: r.status, ...readBody(text, r.headers.get("content-type") ?? "", url) };
  }
}

/**
 * mode "json": GETs every request (concurrency lanes, a polite delay ± jitter before each after the first) and emits its
 * items as rows in request order, each with the URL template's values and _source_url. A URL that fails is one row with
 * _status, _error and _http_status, so a run says which slugs failed and why.
 */
export async function runJson(job: Extract<RemoteJob, { mode: "json" }>, emit: Emit, signal: AbortSignal): Promise<void> {
  job.requests.forEach((q) => assertHttp(q.url));
  const respect = await respectsRobots(job.respectRobots);
  const o = await politeOptions(job.options, job.requests[0]?.url, respect);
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
    async (q, i) => {
      if (!first) await sleep(jitter(Math.min(o.delayMs, 10_000), o.jitterPct));
      first = false;
      let rows: Row[] = [];
      if (!signal.aborted && !(o.maxItems && count >= o.maxItems)) {
        const base: Row = { ...q.vars, _source_url: q.url };
        const robots = respect ? await robotsCheck(q.url) : { allowed: true };
        const r: Got = robots.allowed ? await getJson(q.url, job.json.retries, o, signal) : { error: `${robots.reason} — pass respect_robots: false to take responsibility`, robots: true };
        rows =
          "body" in r
            ? jsonRows(r.body, job.json, base)
            : "unsupported" in r
              ? [{ ...base, _status: "unsupported_format", _error: r.unsupported, _http_status: r.status }]
              : [{ ...base, _status: r.robots ? "robots_disallowed" : r.status ? "http_error" : "error", _error: r.error, ...(r.status ? { _http_status: r.status } : {}) }];
      }
      ready.set(i, rows); // skipped requests too: later answers must not wait for them
      await flush();
      emit.progress(++done, job.requests.length);
    },
    signal,
  );
}
