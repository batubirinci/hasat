import type { Row } from "@hasat/shared";

/** An answer to an agent: ~8k tokens, string cells cut at 200 characters. 0 turns either off (the masa reads whole runs). */
export const BUDGET = { responseChars: 24_000, cellChars: 200 };
/** What an agent asked for. cellChars undefined = not asked: the default (200), which a contacts run's data columns are spared. */
export type Budget = { responseChars: number; cellChars?: number };

/** s cut to n characters, "…(+k)" saying how many were left out; n = 0 keeps it whole. */
export const cutCell = (s: string, n: number) => (n && s.length > n ? `${s.slice(0, n)}…(+${s.length - n})` : s);

/** The row with its string cells cut to n characters (the columns keep accepts are left whole); cut.n counts the cells that were cut. */
export function cutRow(row: Row, n: number, cut = { n: 0 }, keep?: (column: string) => boolean): Row {
  if (!n) return row;
  return Object.fromEntries(
    Object.entries(row).map(([k, v]) => {
      const c = typeof v === "string" && !keep?.(k) ? cutCell(v, n) : v; // numbers and booleans are short
      if (c !== v) cut.n++;
      return [k, c];
    }),
  );
}

/**
 * Drops items from the end of obj's lists, the one with the most characters first, until JSON.stringify(obj) is at most
 * max characters (0 = no limit). Each list keeps at least `keep` items (a page of rows always advances). Mutates obj;
 * returns how many items each list lost.
 */
export function fit<T extends object>(obj: T, keys: (keyof T & string)[], max: number, keep = 0): Record<string, number> {
  const dropped: Record<string, number> = Object.fromEntries(keys.map((k) => [k, 0]));
  if (!max) return dropped;
  const lists = keys.map((k) => obj[k] as unknown[]);
  const sizes = lists.map((l) => l.map((x) => JSON.stringify(x).length));
  const totals = sizes.map((s) => s.reduce((a, b) => a + b, 0));
  let total = JSON.stringify(obj).length;
  while (total > max) {
    let i = -1;
    for (let j = 0; j < lists.length; j++) if (lists[j].length > keep && (i < 0 || totals[j] > totals[i])) i = j;
    if (i < 0) break;
    const size = sizes[i].pop() ?? 0;
    lists[i].pop();
    total -= size + (lists[i].length ? 1 : 0); // and its comma, unless it was the only item
    totals[i] -= size;
    dropped[keys[i]]++;
  }
  return dropped;
}
