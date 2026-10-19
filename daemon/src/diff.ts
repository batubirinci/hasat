import type { Row } from "@scraper61/shared";

export type Change = { key: string; changes: Record<string, { from: string; to: string }> };

/**
 * Two runs' rows matched by their key column: added (only in b), removed (only in a), changed (field-level).
 * ponytail: a key that repeats within a run keeps its last row; rows without a key are only counted (unkeyed).
 */
export function diffRows(a: Row[], b: Row[], key: string) {
  const index = (rows: Row[]) => new Map(rows.filter((r) => r[key]).map((r) => [r[key], r]));
  const A = index(a);
  const B = index(b);
  const changed: Change[] = [];
  for (const [k, rb] of B) {
    const ra = A.get(k);
    if (!ra) continue;
    const changes: Change["changes"] = {};
    for (const c of new Set([...Object.keys(ra), ...Object.keys(rb)])) if ((ra[c] ?? "") !== (rb[c] ?? "")) changes[c] = { from: ra[c] ?? "", to: rb[c] ?? "" };
    if (Object.keys(changes).length) changed.push({ key: k, changes });
  }
  return {
    added: [...B.values()].filter((r) => !A.has(r[key])),
    removed: [...A.values()].filter((r) => !B.has(r[key])),
    changed,
    unkeyed: [...a, ...b].filter((r) => !r[key]).length,
  };
}
