import { cellText, type Aggregate, type Cell, type Row } from "@hasat/shared";

const columnsOf = (rows: Row[]) => [...new Set(rows.flatMap((r) => Object.keys(r)))];
/** A failed or empty URL's row (json), a failed page (page modes): no data to group. */
const failed = (r: Row) => r._status != null && r._status !== "ok";

/** The numbers in a cell: a number, a number as text, or the number values of a JSON object / array cell (an id-keyed map). */
function numbers(v: Cell | undefined): number[] {
  if (typeof v === "number") return [v];
  if (typeof v !== "string" || !v.trim()) return [];
  if (/^\s*[[{]/.test(v)) {
    try {
      return Object.values(JSON.parse(v) as object).filter((x): x is number => typeof x === "number");
    } catch {
      return [];
    }
  }
  return Number.isNaN(Number(v)) ? [] : [Number(v)];
}
/** Whether column k is read by `of`: the cell itself, or a map whose keys are names, opened into of.<key> columns. */
const reads = (k: string, of: string) => k === of || k.startsWith(`${of}.`);
const valuesOf = (r: Row, of: string) => Object.keys(r).filter((k) => reads(k, of)).flatMap((k) => numbers(r[k]));

const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b);
const FN: Record<Aggregate["columns"][number]["fn"], (xs: number[]) => Cell> = {
  min: (xs) => (xs.length ? sorted(xs)[0] : null),
  max: (xs) => (xs.length ? sorted(xs)[xs.length - 1] : null),
  median: (xs) => {
    if (!xs.length) return null;
    const s = sorted(xs);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  },
  count: (xs) => xs.length,
};
/** a after b: numbers as numbers, anything else as text (ISO dates sort as text). */
const after = (a: Cell | undefined, b: Cell | undefined) => (typeof a === "number" && typeof b === "number" ? a > b : cellText(a) > cellText(b));

function groupRow(g: Row[], a: Aggregate): Row {
  const last = a.last;
  const top = last ? g.reduce<Cell | undefined>((x, r) => (after(r[last], x) ? r[last] : x), g[0][last]) : undefined;
  const counted = last ? g.filter((r) => cellText(r[last]) === cellText(top)) : g;
  const row: Row = {};
  for (const k of Object.keys(g[0]))
    if (!a.columns.some((c) => reads(k, c.of)) && g.every((r) => cellText(r[k]) === cellText(g[0][k]))) row[k] = g[0][k];
  if (last) row[last] = top ?? null;
  for (const c of a.columns) row[c.name] = FN[c.fn](counted.flatMap((r) => valuesOf(r, c.of)));
  return row;
}

/**
 * One row per value of a.by, in order of first appearance: the columns that hold one value across the group, the group's
 * greatest a.last, and per column fn over the numbers of `of` — in the rows at that greatest a.last only (the last day of a
 * series), else in every row of the group. A failed or empty URL's row (_status) and a row without a.by pass through as they are.
 */
export function aggregate(rows: Row[], a: Aggregate): Row[] {
  if (rows.length && !rows.some((r) => a.by in r)) throw new Error(`aggregate.by: no column ${a.by}; columns: ${columnsOf(rows).join(", ")}`);
  const order: (Row | string)[] = [];
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const k = cellText(r[a.by]);
    if (failed(r) || !k) {
      order.push(r);
      continue;
    }
    if (!groups.has(k)) {
      groups.set(k, []);
      order.push(k);
    }
    groups.get(k)!.push(r);
  }
  return order.map((x) => (typeof x === "string" ? groupRow(groups.get(x)!, a) : x));
}
