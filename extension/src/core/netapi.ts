import { cellText, flatten, getPath, isObj, itemRow, parseFilter, type Endpoint, type PathField, type Row } from "@hasat/shared";
import { MAX_BODY } from "./nethook";

/** A JSON response recorded on a page by the MAIN-world hook; skipped = a response it did not keep (no body); jsonLike (too_large only) = its body starts with { or [, undefined when that could not be seen. */
export type NetRecord = { url: string; method: string; status: number; body: unknown; skipped?: "too_large" | "not_json"; bytes?: number; content_type?: string; jsonLike?: boolean };

const ID = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** origin + path with numeric/uuid segments as :id, without the query: /api/items?page=2 groups with ?page=1. */
export function pathTemplate(url: string): string {
  if (!/^https?:/i.test(url)) return url; // embedded:next_data and the like are their own pattern
  try {
    const u = new URL(url);
    return u.origin + u.pathname.split("/").map((s) => (ID.test(s) ? ":id" : s)).join("/");
  } catch {
    return url;
  }
}

/** A capture_api url_pattern, or any substring of the URL. */
export const urlMatches = (url: string, pattern: string) => pathTemplate(url) === pattern || url.includes(pattern);

const isElement = (v: unknown): boolean => Array.isArray(v) && v[0] === "$";
/**
 * The nodes of a JSON-LD @graph (the array under that key): objects that all have a @type, of two types or more (a graph of one type is
 * itself the list). Never another array of @type-tagged objects: an XML feed's type attributes and a Hydra collection's members are items.
 */
const graphNodes = (v: unknown[]): v is Record<string, unknown>[] => v.length > 1 && v.every((x) => isObj(x) && x["@type"] !== undefined) && new Set(v.map((x) => JSON.stringify((x as Record<string, unknown>)["@type"]))).size > 1;
/** A @graph node by its @type when no other node has it (a node added before it does not move it), else by its index. */
const nodeSeg = (v: Record<string, unknown>[], i: number) => {
  const t = v[i]["@type"];
  return typeof t === "string" && /^[\w:.-]+$/.test(t) && v.filter((x) => x["@type"] === t).length === 1 ? `[?(@['@type']=='${t}')]` : `[${i}]`;
};
/**
 * The path of the largest array of objects in body (≤ 5 levels deep, or null): through objects, through the nodes of a JSON-LD @graph
 * (Dribbble's ItemList: $.@graph[?(@['@type']=='ItemList')].itemListElement), and through RSC's React elements (["$", "$L1b", null, {props}])
 * and lists of them (children) — never into any other array, nor the items of a list.
 */
export function findItemsPath(body: unknown): string | null {
  const best = { path: null as string | null, n: 0 };
  const walk = (v: unknown, path: string, depth: number) => {
    if (Array.isArray(v)) {
      const n = v.filter(isObj).length;
      if (n > best.n && n >= v.length / 2) Object.assign(best, { path, n });
      else if (n < v.length / 2 && depth < 5 && (isElement(v) || v.every(isElement))) v.forEach((x, i) => (isObj(x) || Array.isArray(x)) && walk(x, `${path}[${i}]`, depth + 1));
      if (depth < 5 && path.endsWith(".@graph") && graphNodes(v)) v.forEach((x, i) => walk(x, path + nodeSeg(v, i), depth + 1));
    } else if (isObj(v) && depth < 5) for (const [k, x] of Object.entries(v)) if (!k.includes(".")) walk(x, `${path}.${k}`, depth + 1);
  };
  walk(body, "$", 0);
  return best.path;
}

const DOC_PATH = /(^|[/.])(docs?|developers?|reference)([/.]|$)|\/api\/?$|\/llms(-full)?\.txt$/i; // "api" only as the last segment: /api/auth/signin is the site's own
const DOC_HOST = /(^|\.)(docs?|developers?|reference|api)\./i;
/**
 * The page's links that point at the site's API documentation (docs, developers, reference, an api page or subdomain,
 * llms.txt) — on its own host or a subdomain of the same site — at most 5, each once (no #hash or ?query): where a public
 * API may be described. Links only; nothing is fetched.
 */
export function apiHints(links: string[], page: string): string[] {
  const labels = new URL(page).hostname.split(".");
  // ponytail: a guess at the public suffix list — a generic second level (co.uk, com.tr) makes the site three labels; add the list when a real site needs it
  const site = labels.slice(labels.length > 2 && /^(com?|org?|net|gov|edu|ac)$/.test(labels[labels.length - 2]) ? -3 : -2).join(".");
  const out = new Set<string>();
  for (const l of links) {
    if (!URL.canParse(l)) continue;
    const u = new URL(l);
    if (!/^https?:$/.test(u.protocol) || !(u.hostname === site || u.hostname.endsWith(`.${site}`))) continue;
    if (!DOC_HOST.test(u.hostname.slice(0, -site.length)) && !DOC_PATH.test(u.pathname)) continue;
    u.hash = "";
    u.search = "";
    out.add(u.href);
    if (out.size === 5) break;
  }
  return [...out];
}

/** mode "api": the items at itemsPath of the responses matching urlPattern that pass filter, as rows (fields, else flattened). */
export function apiRows(records: NetRecord[], api: { urlPattern: string; itemsPath: string; fields?: PathField[]; filter?: string }): Row[] {
  const keep = api.filter ? parseFilter(api.filter) : () => true;
  return records
    .filter((r) => urlMatches(r.url, api.urlPattern))
    .flatMap((r) => {
      const items = getPath(r.body, api.itemsPath);
      return Array.isArray(items) ? items.filter((x) => isObj(x) && keep(x)).map((x) => itemRow(x as Record<string, unknown>, api.fields)) : [];
    });
}

/** Why mode api made no rows, from the responses it saw: none matched (what the page called instead), no list at items_path (the candidates), or filter kept none. */
export function apiEmptyReason(recs: NetRecord[], api: { urlPattern: string; itemsPath: string; filter?: string }): string {
  const json = recs.filter((r) => !r.skipped);
  const hit = json.filter((r) => urlMatches(r.url, api.urlPattern));
  if (!hit.length)
    return `no rows: no JSON response matched url_pattern ${api.urlPattern} — the page called ${[...new Set(json.map((r) => pathTemplate(r.url)))].slice(0, 8).join(", ") || "no JSON endpoint"}; capture_api lists them`;
  if (api.filter && hit.some((r) => Array.isArray(getPath(r.body, api.itemsPath)))) return `no rows: filter ${api.filter} kept none of the items at ${api.itemsPath}`;
  const lists = [...new Set(hit.map((r) => findItemsPath(r.body)).filter((p): p is string => !!p))];
  const n = `${hit.length} response${hit.length > 1 ? "s" : ""}`;
  return `no rows: url_pattern matched ${n} but items_path ${api.itemsPath} holds no list of objects — ${lists.length ? `try items_path ${lists.join(" or ")}` : 'they hold no list (mode json reads an object as one row: items_path "$")'}`;
}

/** The relay's check on a posted hook record (the page can post anything): a JSON object or array of ≤ 1 MB, else null. */
export function netRecord(d: unknown): NetRecord | null {
  if (isObj(d) && (d.skipped === "too_large" || d.skipped === "not_json"))
    return { url: String(d.url), method: String(d.method), status: Number(d.status), body: undefined, skipped: d.skipped, bytes: Number(d.bytes) || 0, content_type: String(d.content_type ?? ""), ...(typeof d.json_like === "boolean" ? { jsonLike: d.json_like } : {}) };
  if (!isObj(d) || !d.body || typeof d.body !== "object") return null;
  try {
    if (JSON.stringify(d.body).length > MAX_BODY) return null;
  } catch {
    return null;
  }
  return { url: String(d.url), method: String(d.method), status: Number(d.status), body: d.body };
}

// A query value that is a credential is never shown (a next_call carries <masked>, the agent learns it is needed).
// ponytail: a name and JWT heuristic; a long random value under another name is shown (slugs look the same)
const SECRET = /^(?:.*[_-])?(?:api_?key|key|token|access_token|secret|sig|signature|auth|authorization|session(?:_?id)?|sid|password|passwd|pwd|code|nonce|jwt|hash)$/i;
const JWT = /^eyJ[\w-]+\.[\w-]+\./;
const MASK = "<masked>";
const hidden = (k: string, v: string) => SECRET.test(k) || JWT.test(v);

/** The page's distinctive words (5+ letters), lower case, at most 300. */
const pageWords = (text: string) => [...new Set(text.toLowerCase().match(/\p{L}{5,}/gu) ?? [])].slice(0, 300);
/** A JSON body's text values, lower case: what the page could have shown from it. */
function textOf(body: unknown): string {
  const out: string[] = [];
  const walk = (x: unknown): void => {
    if (typeof x === "string") out.push(x.toLowerCase());
    else if (Array.isArray(x)) x.forEach(walk);
    else if (isObj(x)) Object.values(x).forEach(walk);
  };
  walk(body);
  return out.join("\n");
}
const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** The query of the response shown, masked; the params whose values differ between the group's requests; those the page URL holds. */
function queryOf(url: string, urls: string[], pageUrl?: string) {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return {};
  }
  const params = [...u.searchParams];
  if (!params.length) return {};
  const example = new URL(url);
  for (const [k, v] of params) if (hidden(k, v)) example.searchParams.set(k, MASK);
  const valuesOf = (k: string) => new Set(urls.map((x) => (URL.canParse(x) ? new URL(x).searchParams.get(k) : null)));
  const varying = params.filter(([k]) => valuesOf(k).size > 1).map(([k]) => k);
  const page = pageUrl ? decode(pageUrl) : "";
  const onPage = params.filter(([k, v]) => !hidden(k, v) && v.length >= 3 && page.includes(v)).map(([k]) => k);
  return {
    query_params: Object.fromEntries(params.map(([k, v]) => [k, hidden(k, v) ? MASK : v])),
    example_url: example.href,
    varying_params: varying.length ? varying : undefined,
    page_params: onPage.length ? onPage : undefined,
  };
}

/** The share of the page's distinctive words found in the body's text values (rounded to 0.01). */
const textMatch = (words: string[], body: unknown) => {
  const text = textOf(body);
  return Math.round((words.filter((w) => text.includes(w)).length / words.length) * 100) / 100;
};
// ponytail: a hand-weighted rank — text the page shows first, then a list of ≥ 3 items, then the item count
const rank = (e: Endpoint) => (e.page_text_match ?? 0) + (e.item_count >= 3 ? 0.5 : 0) + Math.min(e.item_count, 1000) / 10_000;

type List = { e: Endpoint; rows: Row[] };
/**
 * For a query value the page URL does not hold (permaslug=lab/model-20260921 on /lab/model): the fields of other endpoints'
 * items that hold it, the one with the most distinct values first — where a fan-out over that param gets its values. A list
 * of only some models (benchmarked ones) has many rows but fewer values; alternatives names the next two. A list whose rows
 * all carry this one value (a sibling stats endpoint of this model) is no source.
 * ponytail: distinct counts one response per URL pattern (the one with most items), so a paginated list is judged by its first page.
 */
function valuesFrom(e: Endpoint, lists: List[]): Endpoint["values_from"] {
  for (const [k, v] of Object.entries(e.query_params ?? {})) {
    if (v.length < 3 || v === MASK || e.page_params?.includes(k)) continue;
    const found = lists
      .filter((l) => l.e !== e && l.e.items_path)
      .flatMap((l) => {
        const f = l.rows.map((r) => Object.keys(r).find((c) => cellText(r[c]) === v)).find(Boolean);
        return f ? [{ url_pattern: l.e.url_pattern, items_path: l.e.items_path!, path: `$.${f}`, distinct: new Set(l.rows.map((r) => cellText(r[f])).filter(Boolean)).size }] : [];
      })
      .filter((c) => c.distinct > 1)
      .sort((a, b) => b.distinct - a.distinct);
    if (found.length) return { param: k, ...found[0], ...(found.length > 1 ? { alternatives: found.slice(1, 3) } : {}) };
  }
  return undefined;
}

/**
 * capture_api: responses grouped by method + url pattern, each described by its response with the most items, best
 * first. page (the URL and visible text after the actions) adds page_params and page_text_match; values_from says which
 * other endpoint's items hold a query value the page URL does not.
 */
export function summarize(records: NetRecord[], page?: { url: string; text: string }): Endpoint[] {
  const groups = new Map<string, NetRecord[]>();
  for (const r of records.filter((x) => !x.skipped)) {
    const k = `${r.method} ${pathTemplate(r.url)}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const words = page ? pageWords(page.text) : [];
  const lists = [...groups.values()]
    .map((rs): List => {
      // the response with the most items: one GraphQL / ?action= endpoint answers many different queries
      const { r, items_path, items } = rs
        .map((r) => {
          const items_path = findItemsPath(r.body);
          return { r, items_path, items: items_path ? (getPath(r.body, items_path) as unknown[]).filter(isObj) : [] };
        })
        .reduce((a, b) => (b.items.length > a.items.length ? b : a));
      const item_shape = Object.fromEntries(Object.entries(items[0] ?? {}).map(([k, v]) => [k, Array.isArray(v) ? "array" : v === null ? "null" : typeof v]));
      const rows = items.map(flatten);
      const e: Endpoint = {
        url_pattern: pathTemplate(r.url),
        method: r.method,
        count: rs.length,
        status: r.status,
        items_path,
        item_count: items.length,
        item_shape,
        sample: rows.slice(0, 2),
        ...queryOf(
          r.url,
          rs.map((x) => x.url),
          page?.url,
        ),
        page_text_match: words.length ? textMatch(words, r.body) : undefined,
        ...(isObj(r.body) && Array.isArray(r.body["@graph"]) ? { graph_types: r.body["@graph"].map((n) => (isObj(n) ? String(n["@type"] ?? "") : typeof n)) } : {}),
      };
      return { e, rows };
    });
  return lists
    .map(({ e }) => {
      const from = valuesFrom(e, lists);
      return from ? { ...e, values_from: from } : e;
    })
    .sort((a, b) => rank(b) - rank(a));
}
