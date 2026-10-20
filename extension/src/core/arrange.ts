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
