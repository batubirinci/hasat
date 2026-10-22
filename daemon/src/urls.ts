import type { Row } from "@hasat/shared";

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
    if (cols.some((c) => !r[c])) continue;
    const url = template.replace(SLOT, (_, raw: string, c: string) => (raw ? r[c] : encodeURIComponent(r[c])));
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({ url, vars: Object.fromEntries(cols.map((c) => [c, r[c]])) });
  }
  return out;
}

/** A column's distinct non-empty values (urls_from without a template). */
export function columnValues(rows: Row[], column: string): string[] {
  if (rows.length && !rows.some((r) => column in r)) throw new Error(`the source run has no column ${column}; columns: ${columnsOf(rows).join(", ")}`);
  return [...new Set(rows.map((r) => r[column]).filter(Boolean))];
}
