import { cellText, literal, type Cell, type Row } from "@hasat/shared";
import { cutCell } from "./budget";
import type { Store } from "./store";

/** where / columns / sort as an agent gives them (get_run, scrape, run_recipe, export_run): a view of a run, which stays as it is. */
export type ViewArgs = { where?: string; columns?: string[]; sort?: { by: string; desc?: boolean }[] };
/** lit: a quoted value is text, an unquoted number a number (a bigint past 2^53, so long ids compare exactly). */
type Test = { column: string; op: string; lit: string | number | bigint | boolean | null };
export type View = { where?: Test[]; columns?: string[]; sort?: ViewArgs["sort"]; args: ViewArgs };

/** A plain numeral (-12, 6.5, .5, 1e3) after trimming: what counts as a number; "$6.50", "1,234", "6,5", "12%" do not. */
const NUMERAL = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?$/;
/** A numeral's value: an integer of 16 digits or more as a bigint (exact), else a number; undefined for anything else. */
const numeric = (s: string): number | bigint | undefined => {
  const t = s.trim();
  if (!NUMERAL.test(t)) return undefined;
  return /^-?\d{16,}$/.test(t) ? BigInt(t) : Number(t);
};
const isNumber = (x: unknown): x is number | bigint => typeof x === "number" || typeof x === "bigint";
/** Text in natural order (2 before 10), case ignored: sort and < > on text; == and != stay exact. */
const TEXT = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

// a column (a bare name, or ['any name'] / ["any name"]), an operator, a literal, then && or the end; && inside quotes stays in them
const COND = /\s*(?:\[\s*(['"])((?:\\.|(?!\1)[^\\])*)\1\s*\]|([^\s'"[\]=!<>&|]+))\s*(==|!=|>=|<=|>|<)\s*('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?|true|false|null)\s*(&&|$)/y;
const BAD_WHERE = "use column > 6.5, column == 'text' (== != > >= < <=; text in quotes, numbers, true, false, null) joined with &&, and ['a name'] for a name with spaces or quotes";

/** "rating > 6.5 && ['item name'] == 'x'" → its tests. ponytail: && only (no ||, no parentheses), like json.filter. */
export function parseWhere(expr: string): Test[] {
  const tests: Test[] = [];
  for (let i = 0; ; ) {
    COND.lastIndex = i;
    const m = COND.exec(expr);
    if (!m) throw new Error(`bad where "${expr.trim()}" at "${expr.slice(i).trim()}": ${BAD_WHERE}`);
    const lit = /^['"]/.test(m[5]) ? literal(m[5]) : (numeric(m[5]) ?? literal(m[5]));
    if ((lit === null || typeof lit === "boolean") && m[4] !== "==" && m[4] !== "!=") throw new Error(`bad where "${expr.trim()}": null, true and false take == and != only`);
    tests.push({ column: m[3] ?? m[2].replace(/\\(.)/g, "$1"), op: m[4], lit });
    i = COND.lastIndex;
    if (m[6] !== "&&") return tests;
  }
}

/** The view of these args (a column named twice once); undefined when none is given (the run as it is). */
export function viewOf(a: ViewArgs): View | undefined {
  if (!a.where && !a.columns && !a.sort) return undefined;
  const columns = a.columns && [...new Set(a.columns)];
  return { where: a.where ? parseWhere(a.where) : undefined, columns, sort: a.sort, args: { where: a.where, columns, sort: a.sort } };
}
/** The args out of a run's spec: it says how the run was made, not how it was read. */
export const withoutView = <T extends ViewArgs>({ where: _w, columns: _c, sort: _s, ...rest }: T) => rest;

/** == / != of null or '': a test for an empty cell (empty text and null are the same). */
const emptyTest = ({ op, lit }: Test) => lit === null || (lit === "" && (op === "==" || op === "!="));

const listed = (cols: string[]) => cols.slice(0, 30).join(", ") + (cols.length > 30 ? ` …(+${cols.length - 30})` : "");
/**
 * The columns the view names that the run (all = its columns) does not have. An ended run with rows: an error listing its columns, unless
 * only tests == / != of null or '' name them — every row is empty there (as in a column cleaning dropped for being empty), and the hint
 * says so; a run still running (they may come on later pages) or with no rows: the words for the answer's hint. undefined when every name
 * is there.
 */
export function checkColumns(v: View, all: string[], running: boolean): string | undefined {
  const have = new Set(all);
  const named: [string, string[] | undefined][] = [
    ["where", v.where?.map((t) => t.column)],
    ["columns", v.columns],
    ["sort", v.sort?.map((s) => s.by)],
  ];
  const said = named.flatMap(([what, names]) => {
    const missing = [...new Set(names ?? [])].filter((c) => !have.has(c));
    return missing.length ? [`${what}: no column ${missing.join(", ")}`] : [];
  });
  if (!said.length) return undefined;
  const text = said.join("; ");
  if (running) return `${text} — not yet: the run is still running and they may come on later pages${all.length ? ` (columns so far: ${listed(all)})` : ""}`;
  if (!all.length) return `${text} — the run has no rows`;
  // ponytail: a wrong name in == / != of null or '' gets this hint, not an error — the run's columns cannot tell it from a column cleaning
  // dropped as empty; refuse it once a run records which columns were empty in every row (retry and join runs too)
  const needed = [...(v.where ?? []).filter((t) => !emptyTest(t)).map((t) => t.column), ...(v.columns ?? []), ...(v.sort ?? []).map((s) => s.by)];
  if (needed.every((c) => have.has(c))) return `${text} — read as empty in every row; get_run's cleaning_dropped says whether cleaning dropped it and why (a duplicate or echo column had data) (columns: ${listed(all)})`;
  throw new Error(`${text} — columns: ${listed(all)}`);
}

const blank = (v: Cell | undefined) => !cellText(v).trim();
const sign = (x: number | bigint, y: number | bigint) => (x < y ? -1 : x > y ? 1 : 0);
const passes = (op: string, c: number) => (op === "==" ? c === 0 : op === "!=" ? c !== 0 : op === ">" ? c > 0 : op === ">=" ? c >= 0 : op === "<" ? c < 0 : c <= 0);
/**
 * == null and == '' hold for an empty or missing cell (empty text and null are the same); != null and != '' for a filled one.
 * An empty cell passes no other test but != of a non-empty literal. A number compares with numerals only (text that is no numeral passes != only);
 * quoted text and true / false compare as text — == and != exactly, < > in natural order.
 */
function holds(v: Cell | undefined, t: Test): boolean {
  const { op, lit } = t;
  if (emptyTest(t) || blank(v)) {
    const same = emptyTest(t) && blank(v);
    return op === "==" ? same : op === "!=" ? !same : false;
  }
  const a = cellText(v);
  if (isNumber(lit)) {
    const x = numeric(a);
    return x === undefined ? op === "!=" : passes(op, sign(x, lit));
  }
  const b = String(lit);
  return op === "==" ? a === b : op === "!=" ? a !== b : passes(op, TEXT.compare(a, b));
}

type Key = number | bigint | string | undefined;
const keyOf = (v: Cell | undefined): Key => (blank(v) ? undefined : (numeric(cellText(v)) ?? cellText(v)));
/** Per sort column: numerals first (as numbers), then text (natural order, case ignored), empty last — desc turns the numbers and the text around, never the empty. */
function order(a: Key[], b: Key[], sort: NonNullable<View["sort"]>): number {
  for (let i = 0; i < sort.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x === undefined || y === undefined) {
      if (x !== y) return x === undefined ? 1 : -1;
      continue;
    }
    if (isNumber(x) !== isNumber(y)) return isNumber(x) ? -1 : 1;
    const c = isNumber(x) ? sign(x, y as number | bigint) : TEXT.compare(x as string, y as string);
    if (c) return sort[i].desc ? -c : c;
  }
  return 0;
}

/** Per column of a number test: its filled cells that are no numeral, and the first of them. */
export type NotNumbers = Map<string, { n: number; example: string }>;

/**
 * The view's rows of a run: those passing where, sorted (stable), [offset, offset + limit) of them (limit -1: all) — not yet
 * projected — and how many passed. The rows are read one at a time: without sort only the page is kept; a sort keeps each matched
 * row's place and sort keys only and reads the page's rows afterwards (limit 0: no sort at all).
 */
export function viewRows(store: Store, runId: string, v: View, offset: number, limit: number): { rows: Row[]; matched: number; notNumbers: NotNumbers } {
  const notNumbers: NotNumbers = new Map();
  if (!v.where && !v.sort) return { rows: store.rows(runId, offset, limit), matched: store.countRows(runId), notNumbers };
  const end = limit < 0 ? Infinity : offset + limit;
  const numberColumns = [...new Set((v.where ?? []).filter((t) => isNumber(t.lit)).map((t) => t.column))];
  const pass = (r: Row) => {
    for (const c of numberColumns) {
      const x = r[c];
      if (blank(x) || numeric(cellText(x)) !== undefined) continue;
      const seen = notNumbers.get(c);
      if (seen) seen.n++;
      else notNumbers.set(c, { n: 1, example: cellText(x) });
    }
    return !v.where || v.where.every((t) => holds(r[t.column], t));
  };
  let matched = 0;
  if (!v.sort || limit === 0) {
    const rows: Row[] = [];
    for (const { row } of store.eachRow(runId)) if (pass(row) && matched++ >= offset && matched <= end) rows.push(row);
    return { rows, matched, notNumbers };
  }
  const sort = v.sort;
  const kept: { idx: number; keys: Key[] }[] = [];
  for (const { idx, row } of store.eachRow(runId)) if (pass(row)) kept.push({ idx, keys: sort.map((s) => keyOf(row[s.by])) });
  kept.sort((a, b) => order(a.keys, b.keys, sort));
  return { rows: store.rowsAt(runId, kept.slice(offset, end).map((k) => k.idx)), matched: kept.length, notNumbers };
}

/** "price: 6 cells are not numbers ("£51.77") — compare price_amount, which holds the number": a number test met text; <column>_amount only when the run has it. */
export const notNumbersHint = (seen: NotNumbers, all: string[]) =>
  [...seen]
    .map(
      ([c, { n, example }]) =>
        `${c}: ${n} ${n === 1 ? "cell is not a number" : "cells are not numbers"} (${JSON.stringify(cutCell(example, 40))})${all.includes(`${c}_amount`) ? ` — compare ${c}_amount, which holds the number` : ""}`,
    )
    .join("; ") || undefined;

/** A row with only the view's columns, in their order (a missing cell is null); the row itself without them. */
export const project = (row: Row, columns?: string[]): Row => (columns ? Object.fromEntries(columns.map((c) => [c, row[c] ?? null])) : row);
