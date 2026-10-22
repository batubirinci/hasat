import { cellText, type Row } from "@hasat/shared";

const SLOT = /\{(\+?)([A-Za-z0-9_.:-]+)\}/g;
/** The columns a URL template uses: {col} (URL-encoded) or {+col} (as is, RFC 6570 reserved expansion). */
export const templateColumns = (t: string) => [...new Set([...t.matchAll(SLOT)].map((m) => m[2]))];

const columnsOf = (rows: Row[]) => [...new Set(rows.flatMap((r) => Object.keys(r)))];

/** One request per source row with every column the template needs; rows missing one are skipped, a URL is fetched once. */
export function templateRequests(template: string, rows: Row[]): { url: string; vars: Record<string, string> }[] {
  const cols = templateColumns(template);
  if (!cols.length) throw new Error(`url_template has no {column} slot: ${template}`);
  const have = new Set(columnsOf(rows));
  const missing = cols.filter((c) => !have.has(c));
  if (missing.length) throw new Error(`the source run has no column ${missing.join(", ")}; columns: ${[...have].join(", ")}`);
  const seen = new Set<string>();
  const out: { url: string; vars: Record<string, string> }[] = [];
  for (const r of rows) {
    if (cols.some((c) => !cellText(r[c]))) continue;
    const url = template.replace(SLOT, (_, raw: string, c: string) => (raw ? cellText(r[c]) : encodeURIComponent(cellText(r[c]))));
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({ url, vars: Object.fromEntries(cols.map((c) => [c, cellText(r[c])])) });
  }
  return out;
}

const MAX_URLS = 5000;

/** columnValues that must be http(s) URLs: pages or JSON to fetch. */
export function urlValues(rows: Row[], column: string): string[] {
  const v = columnValues(rows, column);
  const bad = v.find((u) => !/^https?:\/\//i.test(u));
  if (bad !== undefined) throw new Error(`column ${column} holds values that are not http(s) URLs, e.g. ${bad} — pick the URL column, or use json.url_template`);
  return v;
}

/** A json job's requests: a URL template over the source rows, or plain URLs (given, else the source's column). */
export function jsonRequests(o: { urls?: string[]; template?: string; source?: Row[]; column?: string }): { url: string; vars?: Record<string, string> }[] {
  if (o.template) {
    if (!/^https?:\/\//i.test(o.template)) throw new Error(`url_template must be an http(s) URL: ${o.template}`);
    if (!o.source) throw new Error("json.url_template needs urls_from (the run whose rows fill its {column} slots)");
    return capped(templateRequests(o.template, o.source));
  }
  const urls = o.urls?.length ? o.urls : o.source ? urlValues(o.source, o.column ?? "url") : [];
  if (!urls.length) throw new Error("json mode needs url, urls, or urls_from");
  return capped(urls.map((url) => ({ url })));
}

/** At most 5000 URLs per run, like scrape's urls. */
export function capped<T>(xs: T[]): T[] {
  if (xs.length > MAX_URLS) throw new Error(`${xs.length} URLs — at most ${MAX_URLS} per run; split the source run`);
  return xs;
}

/** A column's distinct non-empty values (urls_from without a template). */
export function columnValues(rows: Row[], column: string): string[] {
  if (rows.length && !rows.some((r) => column in r)) throw new Error(`the source run has no column ${column}; columns: ${columnsOf(rows).join(", ")}`);
  return [...new Set(rows.map((r) => cellText(r[column])).filter(Boolean))];
}
