import { keepSources } from "./cellSource";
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
export const reshapeRows = (rows: Row[], map: [string, string][]): Row[] => rows.map((r) => keepSources(r, Object.fromEntries(map.map(([from, to]) => [to, r[from] ?? ""]))));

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
    return keepSources(r,out);
  });
  return { columns: nextCols, rows: nextRows };
}

export type ColumnFilter = {
  col: string;
  nonEmpty?: boolean;
  contains?: string;
  min?: number;
  max?: number;
};

function parseFilterNum(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw !== "string") return undefined;
  const s = raw.trim();
  if (!s) return undefined;
  if (/^\D{0,3}-?[\d.,]+\D{0,4}$/.test(s)) {
    const n = parseFloat(s.replace(/[^\d.-]/g, ""));
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

/** Filters rows by column-level rules (non-empty, case-insensitive substring, and numeric min/max bounds). */
export function applyColumnFilters(rows: Row[], filters: ColumnFilter[]): Row[] {
  const active = filters.filter((f) => f.col && (f.nonEmpty || (f.contains && f.contains.trim() !== "") || f.min !== undefined || f.max !== undefined));
  if (!active.length) return rows;
  return rows.filter((row) =>
    active.every((f) => {
      const val = row[f.col];
      const text = val === undefined || val === null ? "" : String(val).trim();
      if (f.nonEmpty && text === "") return false;
      if (f.contains && f.contains.trim() !== "" && !text.toLowerCase().includes(f.contains.trim().toLowerCase())) return false;
      if (f.min !== undefined || f.max !== undefined) {
        const num = parseFilterNum(val);
        if (num === undefined) return false;
        if (f.min !== undefined && num < f.min) return false;
        if (f.max !== undefined && num > f.max) return false;
      }
      return true;
    }),
  );
}

