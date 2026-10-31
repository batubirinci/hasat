import { cellText, NUMERIC, type Aggregate, type Cell, type JoinSpec, type Row } from "@hasat/shared";

const columnsOf = (rows: Row[]) => [...new Set(rows.flatMap((r) => Object.keys(r)))];
/** A failed or empty URL's row (json), a failed page (page modes): no data to group. "" is cleaning's filler of an ok row (a list over several pages). */
const failed = (r: Row) => !!r._status && r._status !== "ok";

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
  return NUMERIC.test(v.trim()) ? [Number(v)] : [];
}
/** Column names for an error message: the first 100, then how many more (the run's error is never cut). */
const listed = (cols: string[]) => cols.slice(0, 100).join(", ") + (cols.length > 100 ? ` …(+${cols.length - 100})` : "");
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
/** a after b: numbers (and numbers written as text) as numbers, anything else as text (ISO dates sort as text). */
const after = (a: Cell | undefined, b: Cell | undefined) => {
  const x = cellText(a);
  const y = cellText(b);
  return NUMERIC.test(x) && NUMERIC.test(y) ? Number(x) > Number(y) : x > y;
};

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
 * series), else in every row of the group. A failed or empty URL's row (_status) passes through without the of columns, a row without a.by as it is.
 * a.by, a.last and every `of` must be filled in some row that did not fail, else it throws.
 */
export function aggregate(rows: Row[], a: Aggregate): Row[] {
  const data = rows.filter((r) => !failed(r));
  for (const [what, c] of [["by", a.by], ["last", a.last]] as const) {
    if (c !== undefined && rows.length && !rows.some((r) => Object.hasOwn(r, c))) throw new Error(`aggregate.${what}: no column ${c}; columns: ${listed(columnsOf(rows))}`);
    // cleaning gives every row the column (a named one even when empty): by would group nothing, last would count every row
    if (c !== undefined && data.length && !data.some((r) => cellText(r[c]))) throw new Error(`aggregate.${what}: column ${c} is empty in every row`);
  }
  a.columns.forEach((c, i) => {
    if (rows.length && !rows.some((r) => Object.keys(r).some((k) => reads(k, c.of)))) throw new Error(`aggregate.columns[${i}].of: no column ${c.of}; columns: ${listed(columnsOf(rows))}`);
    if (data.length && !data.some((r) => Object.keys(r).some((k) => reads(k, c.of) && cellText(r[k])))) throw new Error(`aggregate.columns[${i}].of: column ${c.of} is empty in every row`);
  });
  const order: (Row | string)[] = [];
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const k = cellText(r[a.by]);
    if (failed(r) || !k) {
      order.push(failed(r) ? Object.fromEntries(Object.entries(r).filter(([key]) => !a.columns.some((c) => reads(key, c.of)))) : r); // the map a failed URL never had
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

/**
 * What a join did, on the run for every answer. duplicate_keys counts the extra rows of repeated keys, picked says how the
 * kept row was chosen (only when there were any); skipped_columns are the other run's column names.
 */
export type JoinCounts = { matched: number; unmatched: number; duplicate_keys: number; picked?: string; skipped_columns?: string[] };

function need(rows: Row[], cols: string[], which: string) {
  const have = columnsOf(rows);
  const missing = rows.length ? cols.filter((c) => !have.includes(c)) : [];
  if (missing.length) throw new Error(`${which} has no column ${missing.join(", ")}; columns: ${listed(have)}`);
}

/** A cell as a number (numbers written as text too), else undefined: such a row never wins a pick. */
const num = (v: Cell | undefined) => {
  const t = cellText(v).trim();
  return t && NUMERIC.test(t) ? Number(t) : undefined;
};

/**
 * A left join of `other` onto `base` by the on columns (base column → other's column; values compared as text): every base row
 * in order, plus `columns` (default: other's columns but its key and _ columns) of the other row with the same key — null
 * when none has it or the key is empty. A repeated key in other is counted (duplicate_keys) and never multiplies base rows:
 * the first row is used, or with pick the one whose pick column holds the greatest (max) / least (min) number (a tie keeps
 * the first; a row without a number never wins); picked says which ("first" when no row had a number). A column base already
 * has is never overwritten (skipped_columns lists the other run's column names; prefix renames the added ones). A failed /
 * empty row of the other run (_status) never matches.
 */
export function joinRows(base: Row[], other: Row[], j: JoinSpec): { rows: Row[]; stat: JoinCounts } {
  const left = Object.keys(j.on);
  const right = Object.values(j.on);
  const [sign, by]: [number, string] = !j.pick ? [0, ""] : "max" in j.pick ? [1, j.pick.max] : [-1, j.pick.min];
  need(base, left, "this run");
  need(other, right, "the other run");
  if (j.columns) need(other, j.columns, "the other run");
  if (by) need(other, [by], "the other run");
  const keyOf = (r: Row, cols: string[]) => {
    const v = cols.map((c) => cellText(r[c]));
    return v.some((x) => !x) ? undefined : JSON.stringify(v);
  };
  /** r beats the row kept so far: its pick number is greater (max) / less (min), or the kept one has none. */
  const beats = (r: Row, kept: Row) => {
    const x = num(r[by]);
    const y = num(kept[by]);
    return x !== undefined && (y === undefined || sign * (x - y) > 0);
  };
  const index = new Map<string, Row>();
  let duplicates = 0;
  for (const r of other) {
    const k = keyOf(r, right);
    if (k === undefined || failed(r)) continue;
    const kept = index.get(k);
    if (!kept) index.set(k, r);
    else {
      duplicates++;
      if (sign && beats(r, kept)) index.set(k, r);
    }
  }
  const have = new Set(columnsOf(base));
  const named = (j.columns ?? columnsOf(other).filter((c) => !c.startsWith("_") && !right.includes(c))).map((c) => [c, `${j.prefix ?? ""}${c}`] as const);
  const add = named.filter(([, n]) => !have.has(n));
  const skipped = named.filter(([, n]) => have.has(n)).map(([c]) => c).slice(0, 20); // ponytail: the first 20 names keep the answer in budget; the count of the rest is not kept
  let matched = 0;
  const rows = base.map((r) => {
    const k = keyOf(r, left);
    const m = k === undefined ? undefined : index.get(k);
    if (m) matched++;
    return { ...r, ...Object.fromEntries(add.map(([c, n]) => [n, m?.[c] ?? null])) };
  });
  const numbered = by && other.some((r) => !failed(r) && num(r[by]) !== undefined);
  const picked = duplicates ? { picked: numbered ? `${sign > 0 ? "max" : "min"}:${by}` : "first" } : {};
  return { rows, stat: { matched, unmatched: base.length - matched, duplicate_keys: duplicates, ...picked, ...(skipped.length ? { skipped_columns: skipped } : {}) } };
}
