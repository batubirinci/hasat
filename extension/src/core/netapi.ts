import type { Endpoint, Row } from "@scraper61/shared";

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

/** One level flat: nested object keys become "parent.child"; deeper values and arrays become JSON. */
export function flatten(item: Record<string, unknown>): Row {
  const str = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
  const row: Row = {};
  for (const [k, v] of Object.entries(item)) {
    if (isObj(v)) for (const [k2, v2] of Object.entries(v)) row[`${k}.${k2}`] = str(v2);
    else row[k] = str(v);
  }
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

/** capture_api: responses grouped by method + url pattern, the endpoint with the most items first. */
export function summarize(records: NetRecord[]): Endpoint[] {
  const groups = new Map<string, NetRecord[]>();
  for (const r of records) {
    const k = `${r.method} ${pathTemplate(r.url)}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups.values()]
    .map((rs) => {
      const first = rs[0];
      const items_path = findItemsPath(first.body);
      const items = items_path ? (getPath(first.body, items_path) as unknown[]).filter(isObj) : [];
      const item_shape = Object.fromEntries(Object.entries(items[0] ?? {}).map(([k, v]) => [k, Array.isArray(v) ? "array" : v === null ? "null" : typeof v]));
      return { url_pattern: pathTemplate(first.url), method: first.method, count: rs.length, status: first.status, items_path, item_count: items.length, item_shape, sample: items.slice(0, 2).map(flatten) };
    })
    .sort((a, b) => b.item_count - a.item_count);
}
