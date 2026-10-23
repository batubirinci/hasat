import { cellText } from "./cell";
import type { Row } from "./index";

export type ShapeGroup = { key: string; count: number; columns: string[]; columns_more?: number };

// ponytail: hand-set thresholds — a field a third of the items lack keeps them one shape; a shape under 5% is noise
const SAME = 0.7;
const MIN_SHARE = 0.05;
const DOMINANT = 0.9;
const MAX_COLUMNS = 10; // per group in an answer
const MAX_KINDS = 10; // a column with more values than this is an id or a name, not a kind

const filled = (r: Row) => Object.keys(r).filter((k) => !k.startsWith("_") && cellText(r[k]) !== "");
const jaccard = (a: Set<string>, b: Set<string>) => {
  let both = 0;
  for (const x of a) if (b.has(x)) both++;
  return both / (a.size + b.size - both || 1);
};

type Cluster = { rows: Row[] };

/**
 * Rows of different shapes (an API's LLM, image and video models in one list): a group per shape — its count and the
 * columns only it fills (the first 10) — and a filter that keeps the largest. A column with one value per shape, the same
 * for several shapes of one kind (AA's five LLM shapes, all model_type=llm), groups the rows by its value instead (by):
 * every value of 2+ rows is a group. Without one, groups are the shapes, named by the columns only they fill. Rows of
 * groups too small to name are counted as "other". Undefined when the rows are one shape. Callers pass a sample (the
 * first 5000 rows).
 */
export function shapeGroups(rows: Row[]): { groups: ShapeGroup[]; filter?: string; by?: string } | undefined {
  const clusters: (Cluster & { rep: Set<string> })[] = [];
  for (const r of rows) {
    const sig = new Set(filled(r));
    const c = clusters.find((x) => jaccard(sig, x.rep) >= SAME);
    if (c) c.rows.push(r);
    else clusters.push({ rep: sig, rows: [r] });
  }
  // the columns a group fills in at least half its rows, in the order they appear
  const colsOf = (c: Cluster) => {
    const n = new Map<string, number>();
    for (const r of c.rows) for (const k of filled(r)) n.set(k, (n.get(k) ?? 0) + 1);
    return [...n].filter(([, v]) => v >= c.rows.length / 2).map(([k]) => k);
  };
  const commonOf = (cs: Cluster[]) => cs.map(colsOf).reduce((a, b) => a.filter((k) => b.includes(k)));
  // the value (nearly) every row of c holds in k
  const dominant = (c: Cluster, k: string) => {
    const n = new Map<string, number>();
    for (const r of c.rows) n.set(cellText(r[k]), (n.get(cellText(r[k])) ?? 0) + 1);
    const [v, count] = [...n].sort((a, b) => b[1] - a[1])[0];
    return count >= c.rows.length * DOMINANT ? v : undefined;
  };
  const bySize = (a: Cluster, b: Cluster) => b.rows.length - a.rows.length;
  // a kind: a column every shape (of the 5% that count) fills; a shape holds one value of its own, or a mix of values no
  // other shape holds as its own (image, video and speech models fill the same columns); 2 to MAX_KINDS values over the rows
  const shaped = clusters.filter((c) => c.rows.length >= Math.max(2, rows.length * MIN_SHARE));
  const kinds =
    shaped.length >= 2
      ? commonOf(shaped)
          .map((k) => {
            const ds = shaped.map((c) => dominant(c, k));
            const ok = ds.some((x) => x !== undefined) && new Set(ds).size >= 2 && shaped.every((c, i) => ds[i] !== undefined || !c.rows.some((r) => ds.includes(cellText(r[k]))));
            return { k, ok, vs: new Set(rows.map((r) => cellText(r[k])).filter(Boolean)) };
          })
          .filter(({ ok, vs }) => ok && vs.size >= 2 && vs.size <= MAX_KINDS)
      : [];
  const by = kinds.sort((a, b) => b.vs.size - a.vs.size)[0]?.k;
  let big: Cluster[];
  if (by) {
    const byValue = new Map<string, Row[]>();
    for (const r of rows) {
      const v = cellText(r[by]);
      if (!byValue.has(v)) byValue.set(v, []);
      byValue.get(v)!.push(r);
    }
    big = [...byValue].filter(([v, rs]) => v && rs.length >= 2).map(([, rs]) => ({ rows: rs })).sort(bySize); // at most MAX_KINDS: the kind has no more values
  } else big = clusters.filter((c) => c.rows.length >= Math.max(2, rows.length * MIN_SHARE)).sort(bySize);
  if (big.length < 2) return undefined;
  const cols = big.map(colsOf);
  const common = cols.reduce((a, b) => a.filter((k) => b.includes(k)));
  // without a kind: a common column with one value in (nearly) every row of each group, different per group
  const tell =
    by ??
    common.find((k) => {
      const vs = big.map((c) => dominant(c, k));
      return vs.every((v) => v !== undefined) && new Set(vs).size === vs.length;
    });
  const owns = cols.map((c) => c.filter((k) => !common.includes(k)));
  const groups: ShapeGroup[] = big.map((c, i) => {
    const own = owns[i];
    // name a group by the columns only it has (two catalog shapes start with the same three), else by its own
    const only = own.filter((k) => !owns.some((o, j) => j !== i && o.includes(k)));
    const name = only.length ? only : own;
    const key = tell ? `${tell}=${dominant(c, tell)}` : name.length ? `with ${name.slice(0, 3).join(", ")}${name.length > 3 ? ", …" : ""}` : "common columns only";
    return { key, count: c.rows.length, columns: own.slice(0, MAX_COLUMNS), ...(own.length > MAX_COLUMNS ? { columns_more: own.length - MAX_COLUMNS } : {}) };
  });
  // the rows of groups too small to name: the counts add up to the rows
  const rest = rows.length - big.reduce((n, c) => n + c.rows.length, 0);
  if (rest) groups.push({ key: "other", count: rest, columns: [] });
  return tell ? { groups, filter: `$.${tell} == '${dominant(big[0], tell)!.replace(/'/g, "\\'")}'`, by: tell } : { groups };
}
