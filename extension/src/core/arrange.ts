import type { Row } from "@hasat/shared";

/** New array with the item at `from` moved so it ends up at index `to` (clamped). Bad indexes leave the order unchanged. */
export function moveItem<T>(arr: T[], from: number, to: number): T[] {
  const out = [...arr];
  if (from < 0 || from >= out.length) return out;
  const [x] = out.splice(from, 1);
  out.splice(Math.min(Math.max(to, 0), out.length), 0, x);
  return out;
}

/** New array with `item` inserted at `index` (clamped). */
export const insertAt = <T>(arr: T[], index: number, item: T): T[] => {
  const i = Math.min(Math.max(index, 0), arr.length);
  return [...arr.slice(0, i), item, ...arr.slice(i)];
};

/** Every key of the rows, in first-seen order. */
export const columnsOf = (rows: Row[]): string[] => [...new Set(rows.flatMap((r) => Object.keys(r)))];

/** Rebuilds rows from `[sourceKey, newKey]` pairs: output key order = pair order, unlisted keys are dropped. */
export const reshapeRows = (rows: Row[], map: [string, string][]): Row[] => rows.map((r) => Object.fromEntries(map.map(([from, to]) => [to, r[from] ?? ""])));

/**
 * Merges two or more columns into a new column joined by `separator` (skipping empty parts).
 * Appends the merged column after the last selected source column; source columns are kept unless `dropSources` is true.
 */
export function mergeColumns(
  columns: string[],
  rows: Row[],
  sourceCols: string[],
  targetName: string,
  separator = " ",
  dropSources = false,
): { columns: string[]; rows: Row[] } {
  const sources = sourceCols.filter((c) => columns.includes(c));
  const cleanTarget = targetName.trim();
  if (sources.length < 2 || !cleanTarget) return { columns, rows };
  const kept = dropSources ? columns.filter((c) => !sources.includes(c)) : [...columns];
  let name = cleanTarget;
  let n = 2;
  while (kept.includes(name)) name = `${cleanTarget}_${n++}`;
  const insertAtIdx = dropSources ? kept.length : Math.min(kept.length, Math.max(...sources.map((s) => kept.indexOf(s))) + 1);
  const nextCols = insertAt(kept, insertAtIdx, name);
  const nextRows = rows.map((r) => {
    const merged = sources
      .map((c) => String(r[c] ?? "").trim())
      .filter(Boolean)
      .join(separator);
    const out: Row = {};
    for (const c of nextCols) out[c] = c === name ? merged : (r[c] ?? "");
    return out;
  });
  return { columns: nextCols, rows: nextRows };
}
