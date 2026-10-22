import type { Endpoint, Row } from "@hasat/shared";
import { MAX_BODY } from "./nethook";

/** A JSON response recorded on a page by the MAIN-world hook. */
export type NetRecord = { url: string; method: string; status: number; body: unknown };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const ID = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** origin + path with numeric/uuid segments as :id, without the query: /api/items?page=2 groups with ?page=1. */
export function pathTemplate(url: string): string {
  try {
    const u = new URL(url);
    return u.origin + u.pathname.split("/").map((s) => (ID.test(s) ? ":id" : s)).join("/");
  } catch {
    return url;
  }
}

/** A capture_api url_pattern, or any substring of the URL. */
export const urlMatches = (url: string, pattern: string) => pathTemplate(url) === pattern || url.includes(pattern);

/** "$" or "$.a.b" (object keys only). */
export function getPath(body: unknown, path: string): unknown {
  return path
    .replace(/^\$\.?/, "")
    .split(".")
    .filter(Boolean)
    .reduce<unknown>((v, k) => (isObj(v) ? v[k] : undefined), body);
}

/** The path of the largest array of objects in body (≤ 5 levels deep, through objects only), or null. */
export function findItemsPath(body: unknown): string | null {
  const best = { path: null as string | null, n: 0 };
  const walk = (v: unknown, path: string, depth: number) => {
    if (Array.isArray(v)) {
      const n = v.filter(isObj).length;
      if (n > best.n && n >= v.length / 2) Object.assign(best, { path, n });
    } else if (isObj(v) && depth < 5) for (const [k, x] of Object.entries(v)) if (!k.includes(".")) walk(x, `${path}.${k}`, depth + 1);
  };
  walk(body, "$", 0);
  return best.path;
}

// ponytail: four levels keep a typical API flat without a column per leaf of a deep tree; a deeper field comes as JSON text
const MAX_DEPTH = 4;

/**
 * An item as a row: nested objects open into "a.b.c" columns (four levels), arrays and deeper objects become JSON text;
 * strings, numbers, booleans and null keep their type. One argument: it is used as .map(flatten).
 */
export function flatten(item: Record<string, unknown>): Row {
  const row: Row = {};
  const walk = (o: Record<string, unknown>, prefix: string, depth: number) => {
    for (const [k, v] of Object.entries(o)) {
      if (isObj(v) && depth < MAX_DEPTH) walk(v, `${prefix}${k}.`, depth + 1);
      else row[prefix + k] = v === undefined ? null : v === null || typeof v !== "object" ? (v as string | number | boolean | null) : JSON.stringify(v);
    }
  };
  walk(item, "", 1);
  return row;
}

/** mode "api": the items at itemsPath of the responses matching urlPattern, flattened. */
export function apiRows(records: NetRecord[], api: { urlPattern: string; itemsPath: string }): Row[] {
  return records
    .filter((r) => urlMatches(r.url, api.urlPattern))
    .flatMap((r) => {
      const items = getPath(r.body, api.itemsPath);
      return Array.isArray(items) ? items.filter(isObj).map(flatten) : [];
    });
}

/** The relay's check on a posted hook record (the page can post anything): a JSON object or array of ≤ 1 MB, else null. */
export function netRecord(d: unknown): NetRecord | null {
  if (!isObj(d) || !d.body || typeof d.body !== "object") return null;
  try {
    if (JSON.stringify(d.body).length > MAX_BODY) return null;
  } catch {
    return null;
  }
  return { url: String(d.url), method: String(d.method), status: Number(d.status), body: d.body };
}

/** capture_api: responses grouped by method + url pattern, the endpoint with the most items first. */
export function summarize(records: NetRecord[]): Endpoint[] {
  const groups = new Map<string, NetRecord[]>();
  for (const r of records) {
    const k = `${r.method} ${pathTemplate(r.url)}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups.values()]
    .map((rs) => {
      // the response with the most items: one GraphQL / ?action= endpoint answers many different queries
      const { r, items_path, items } = rs
        .map((r) => {
          const items_path = findItemsPath(r.body);
          return { r, items_path, items: items_path ? (getPath(r.body, items_path) as unknown[]).filter(isObj) : [] };
        })
        .reduce((a, b) => (b.items.length > a.items.length ? b : a));
      const item_shape = Object.fromEntries(Object.entries(items[0] ?? {}).map(([k, v]) => [k, Array.isArray(v) ? "array" : v === null ? "null" : typeof v]));
      return { url_pattern: pathTemplate(r.url), method: r.method, count: rs.length, status: r.status, items_path, item_count: items.length, item_shape, sample: items.slice(0, 2).map(flatten) };
    })
    .sort((a, b) => b.item_count - a.item_count);
}
