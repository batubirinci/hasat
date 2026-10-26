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
