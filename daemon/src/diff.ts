import { cellText, sameCell, type Cell, type Row } from "@hasat/shared";

export type Change = { key: string; changes: Record<string, { from: Cell; to: Cell }> };

/** Columns that differ on every fetch without the page changing. */
const VOLATILE = new Set(["_fetched_at", "_warning", "_next", "_duplicate_of"]);

/**
 * Two runs' rows matched by their key column: added (only in b), removed (only in a), changed (field-level).
 * A column only one run has (a new <price>_amount, a field the site dropped) is reported once in columns, not as a change of every row.
 * Fetch-time columns (_fetched_at, _warning, _next, _duplicate_of) are never compared.
 * ponytail: a key that repeats within a run keeps its last row; rows without a key are only counted (unkeyed).
 */
export function diffRows(a: Row[], b: Row[], key: string) {
  const index = (rows: Row[]) => new Map(rows.filter((r) => cellText(r[key])).map((r) => [cellText(r[key]), r]));
  const A = index(a);
  const B = index(b);
  const colsOf = (rows: Row[]) => new Set(rows.flatMap((r) => Object.keys(r)).filter((c) => !VOLATILE.has(c)));
  const colsA = colsOf(a);
  const colsB = colsOf(b);
  const changed: Change[] = [];
  for (const [k, rb] of B) {
    const ra = A.get(k);
    if (!ra) continue;
    const changes: Change["changes"] = {};
    for (const c of new Set([...Object.keys(ra), ...Object.keys(rb)])) if (colsA.has(c) && colsB.has(c) && !sameCell(ra[c], rb[c])) changes[c] = { from: ra[c] ?? "", to: rb[c] ?? "" };
    if (Object.keys(changes).length) changed.push({ key: k, changes });
  }
  return {
    added: [...B.values()].filter((r) => !A.has(cellText(r[key]))),
    removed: [...A.values()].filter((r) => !B.has(cellText(r[key]))),
    changed,
    unkeyed: [...a, ...b].filter((r) => !cellText(r[key])).length,
    columns: { added: [...colsB].filter((c) => !colsA.has(c)), removed: [...colsA].filter((c) => !colsB.has(c)) },
  };
}

export type PriceChangeItem = {
  key: string;
  column: string;
  from: number;
  to: number;
  price_delta: number;
  price_pct_change: number | null;
  direction: "down" | "up";
};

export type DeltaFeed = {
  summary: {
    added: number;
    removed: number;
    changed: number;
    price_drops: number;
    price_increases: number;
    avg_price_pct_change: number | null;
  };
  price_changes: PriceChangeItem[];
};

const PRICE_COL_RE = /(?:^|_)(?:price|cost|amount|fiyat|tutar)(?:$|_)/i;
const round2 = (n: number) => Math.round(n * 100) / 100;

function parseNumericCell(v: Cell): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  if (!s) return undefined;
  // Plain number or simple currency-prefixed/suffixed price
  const cleaned = s.replace(/^[€$£₺¥\s]+|[€$£₺¥\s]+$/g, "").replace(/,/g, "");
  if (/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
    const n = Number(cleaned);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

/**
 * Builds an agent-friendly structured delta feed from `diffRows` output:
 * extracts `price_delta`, `price_pct_change`, `direction`, and aggregate drop/increase counts.
 */
export function summarizeDeltaFeed(r: ReturnType<typeof diffRows>): DeltaFeed {
  const price_changes: PriceChangeItem[] = [];
  for (const item of r.changed) {
    const entries = Object.entries(item.changes);
    // Prefer explicit *_amount or price-like columns first
    entries.sort(([a], [b]) => {
      const score = (c: string) => (c.endsWith("_amount") ? 3 : PRICE_COL_RE.test(c) ? 2 : 1);
      return score(b) - score(a);
    });
    for (const [col, ch] of entries) {
      if (!PRICE_COL_RE.test(col)) continue;
      const from = parseNumericCell(ch.from);
      const to = parseNumericCell(ch.to);
      if (from === undefined || to === undefined || from === to) continue;
      const price_delta = round2(to - from);
      const price_pct_change = from !== 0 ? round2(((to - from) / from) * 100) : null;
      price_changes.push({
        key: item.key,
        column: col,
        from,
        to,
        price_delta,
        price_pct_change,
        direction: to < from ? "down" : "up",
      });
      break; // one primary price change per item
    }
  }
  const price_drops = price_changes.filter((p) => p.direction === "down").length;
  const price_increases = price_changes.filter((p) => p.direction === "up").length;
  const pcts = price_changes.map((p) => p.price_pct_change).filter((x): x is number => x !== null);
  const avg_price_pct_change = pcts.length ? round2(pcts.reduce((a, b) => a + b, 0) / pcts.length) : null;
  return {
    summary: {
      added: r.added.length,
      removed: r.removed.length,
      changed: r.changed.length,
      price_drops,
      price_increases,
      avg_price_pct_change,
    },
    price_changes,
  };
}

