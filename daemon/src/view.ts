import { cellText, literal, type Cell, type Row } from "@hasat/shared";
import { num } from "./combine";
import type { Store } from "./store";

/** where / columns / sort as an agent gives them (get_run, scrape, run_recipe, export_run): a view of a run, which stays as it is. */
export type ViewArgs = { where?: string; columns?: string[]; sort?: { by: string; desc?: boolean }[] };
type Test = { column: string; op: string; lit: string | number | boolean | null };
export type View = { where?: Test[]; columns?: string[]; sort?: ViewArgs["sort"]; args: ViewArgs };

// a column (a bare name, or ['any name'] / ["any name"]), an operator, a literal, then && or the end; && inside quotes stays in them
const COND = /\s*(?:\[\s*(['"])((?:\\.|(?!\1)[^\\])*)\1\s*\]|([^\s'"[\]=!<>&|]+))\s*(==|!=|>=|<=|>|<)\s*('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?|true|false|null)\s*(&&|$)/y;
const BAD_WHERE = "use column > 6.5, column == 'text' (== != > >= < <=; text in quotes, numbers, true, false, null) joined with &&, and ['a name'] for a name with spaces or quotes";

/** "rating > 6.5 && ['item name'] == 'x'" → its tests. ponytail: && only (no ||, no parentheses), like json.filter. */
export function parseWhere(expr: string): Test[] {
  const tests: Test[] = [];
  for (let i = 0; ; ) {
    COND.lastIndex = i;
    const m = COND.exec(expr);
    if (!m) throw new Error(`bad where "${expr.trim()}" at "${expr.slice(i).trim()}": ${BAD_WHERE}`);
    tests.push({ column: m[3] ?? m[2].replace(/\\(.)/g, "$1"), op: m[4], lit: literal(m[5]) });
    i = COND.lastIndex;
    if (m[6] !== "&&") return tests;
  }
}

/** The view of these args; undefined when none is given (the run as it is). */
export const viewOf = (a: ViewArgs): View | undefined =>
  a.where || a.columns || a.sort ? { where: a.where ? parseWhere(a.where) : undefined, columns: a.columns, sort: a.sort, args: { where: a.where, columns: a.columns, sort: a.sort } } : undefined;

const listed = (cols: string[]) => cols.slice(0, 30).join(", ") + (cols.length > 30 ? ` …(+${cols.length - 30})` : "");
/** Every column the view names is one of the run's (all); a run with no rows has none to check. */
export function checkColumns(v: View, all: string[]) {
  if (!all.length) return;
  const have = new Set(all);
  for (const [what, names] of [["where", v.where?.map((t) => t.column)], ["columns", v.columns], ["sort", v.sort?.map((s) => s.by)]] as const) {
    const missing = [...new Set(names ?? [])].filter((c) => !have.has(c));
    if (missing.length) throw new Error(`${what}: no column ${missing.join(", ")} — columns: ${listed(all)}`);
  }
}

const blank = (v: Cell | undefined) => !cellText(v).trim();
/** A filled cell against a literal: as numbers when both are (numbers written as text too, as aggregate reads them), else as text; undefined = a number test on text. */
function compare(v: Cell | undefined, lit: string | number | boolean): number | undefined {
  const x = num(v);
  const y = typeof lit === "number" ? lit : typeof lit === "string" ? num(lit) : undefined;
  if (x !== undefined && y !== undefined) return Math.sign(x - y);
  if (typeof lit === "number") return undefined;
  const a = cellText(v);
  const b = String(lit);
  return a < b ? -1 : a > b ? 1 : 0;
}
/** == null holds for an empty or missing cell, != null for a filled one; an empty cell passes no other test but !=. */
function holds(v: Cell | undefined, { op, lit }: Test): boolean {
  if (lit === null || blank(v)) {
    const same = lit === null && blank(v);
    return op === "==" ? same : op === "!=" ? !same : false;
  }
  const c = compare(v, lit);
  if (c === undefined) return op === "!=";
  return op === "==" ? c === 0 : op === "!=" ? c !== 0 : op === ">" ? c > 0 : op === ">=" ? c >= 0 : op === "<" ? c < 0 : c <= 0;
}

type Key = number | string | undefined;
const keyOf = (v: Cell | undefined): Key => (blank(v) ? undefined : (num(v) ?? cellText(v)));
/** Per sort column: numbers first (as numbers), then text, empty last — desc turns the numbers and the text around, never the empty. */
function order(a: Key[], b: Key[], sort: NonNullable<View["sort"]>): number {
  for (let i = 0; i < sort.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? 1 : -1;
    if (typeof x !== typeof y) return typeof x === "number" ? -1 : 1;
    return (x < y ? -1 : 1) * (sort[i].desc ? -1 : 1);
  }
  return 0;
}

/**
 * The view's rows of a run: those passing where, sorted (stable), [offset, offset + limit) of them (limit -1: all) — not yet
 * projected — and how many passed. The rows are read one at a time: without sort only the page is kept.
 * ponytail: a sort holds every matched row; a top-k heap if runs grow far past 100k rows
 */
export function viewRows(store: Store, runId: string, v: View, offset: number, limit: number): { rows: Row[]; matched: number } {
  const end = limit < 0 ? Infinity : offset + limit;
  if (!v.where && !v.sort) return { rows: store.rows(runId, offset, limit), matched: store.countRows(runId) };
  const pass = (r: Row) => !v.where || v.where.every((t) => holds(r[t.column], t));
  if (!v.sort) {
    const rows: Row[] = [];
    let matched = 0;
    for (const r of store.eachRow(runId)) if (pass(r) && matched++ >= offset && matched <= end) rows.push(r);
    return { rows, matched };
  }
  const sort = v.sort;
  const kept: { r: Row; k: Key[] }[] = [];
  for (const r of store.eachRow(runId)) if (pass(r)) kept.push({ r, k: sort.map((s) => keyOf(r[s.by])) });
  kept.sort((a, b) => order(a.k, b.k, sort));
  return { rows: kept.slice(offset, end).map((x) => x.r), matched: kept.length };
}

/** A row with only the view's columns, in their order (a missing cell is null); the row itself without them. */
export const project = (row: Row, columns?: string[]): Row => (columns ? Object.fromEntries(columns.map((c) => [c, row[c] ?? null])) : row);
