import { cellText } from "./cell";
import type { Row } from "./index";

export type ShapeGroup = { key: string; count: number; columns: string[]; columns_more?: number };

// ponytail: hand-set thresholds — a field a third of the items lack keeps them one shape; a shape under 5% is noise
const SAME = 0.7;
const MIN_SHARE = 0.05;
const DOMINANT = 0.9;
const MAX_COLUMNS = 10; // per group in an answer

const filled = (r: Row) => Object.keys(r).filter((k) => !k.startsWith("_") && cellText(r[k]) !== "");
const jaccard = (a: Set<string>, b: Set<string>) => {
  let both = 0;
  for (const x of a) if (b.has(x)) both++;
  return both / (a.size + b.size - both || 1);
};

/**
 * Rows of different shapes (an API's LLM, image and video models in one list): a group per shape — its count and the
 * columns only it fills (the first 10) — named by the column that tells the groups apart ("model_type=llm", else by its own
 * columns), with a filter that keeps the largest; rows of shapes too small to name are counted as "other". Undefined when
 * the rows are one shape. Callers pass a sample (the first 5000 rows).
 */
export function shapeGroups(rows: Row[]): { groups: ShapeGroup[]; filter?: string } | undefined {
  const clusters: { rep: Set<string>; rows: Row[] }[] = [];
  for (const r of rows) {
    const sig = new Set(filled(r));
    const c = clusters.find((x) => jaccard(sig, x.rep) >= SAME);
    if (c) c.rows.push(r);
    else clusters.push({ rep: sig, rows: [r] });
  }
  const big = clusters.filter((c) => c.rows.length >= Math.max(2, rows.length * MIN_SHARE)).sort((a, b) => b.rows.length - a.rows.length);
  if (big.length < 2) return undefined;
  // the columns a group fills in at least half its rows, in the order they appear
  const colsOf = (c: (typeof big)[number]) => {
    const n = new Map<string, number>();
    for (const r of c.rows) for (const k of filled(r)) n.set(k, (n.get(k) ?? 0) + 1);
    return [...n].filter(([, v]) => v >= c.rows.length / 2).map(([k]) => k);
  };
  const cols = big.map(colsOf);
  const common = cols.reduce((a, b) => a.filter((k) => b.includes(k)));
  // a common column with one value in (nearly) every row of each group, different per group
  const dominant = (c: (typeof big)[number], k: string) => {
    const n = new Map<string, number>();
    for (const r of c.rows) n.set(cellText(r[k]), (n.get(cellText(r[k])) ?? 0) + 1);
    const [v, count] = [...n].sort((a, b) => b[1] - a[1])[0];
    return count >= c.rows.length * DOMINANT ? v : undefined;
  };
  const tell = common.find((k) => {
    const vs = big.map((c) => dominant(c, k));
    return vs.every((v) => v !== undefined) && new Set(vs).size === vs.length;
  });
  const groups: ShapeGroup[] = big.map((c, i) => {
    const own = cols[i].filter((k) => !common.includes(k));
    const key = tell ? `${tell}=${dominant(c, tell)}` : own.length ? `with ${own.slice(0, 3).join(", ")}${own.length > 3 ? ", …" : ""}` : "common columns only";
    return { key, count: c.rows.length, columns: own.slice(0, MAX_COLUMNS), ...(own.length > MAX_COLUMNS ? { columns_more: own.length - MAX_COLUMNS } : {}) };
  });
  // the rows of shapes under 5%: the counts add up to the rows
  const rest = rows.length - big.reduce((n, c) => n + c.rows.length, 0);
  if (rest) groups.push({ key: "other", count: rest, columns: [] });
  return tell ? { groups, filter: `$.${tell} == '${dominant(big[0], tell)!.replace(/'/g, "\\'")}'` } : { groups };
}
