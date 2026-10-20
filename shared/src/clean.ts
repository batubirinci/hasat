import { parseAmount, PRICE } from "./amount";
import type { Row } from "./index";

export type CleanOptions = {
  removeEmptyRows: boolean;
  removeEmptyColumns: boolean;
  removeDuplicateColumns: boolean;
  removeSparseColumns: boolean;
  removeRepeatingColumns: boolean;
  sortColumnsByDensity: boolean;
  /** next to each price column (≥80% of its filled values look like "$1,299.99"), add <column>_amount holding the number ("1299.99") */
  addAmountColumns: boolean;
  /** drop a column when this share of rows is empty */
  sparseThreshold: number;
  /** drop a column when this share of rows holds the same value */
  repeatingThreshold: number;
};

const defaults: CleanOptions = {
  removeEmptyRows: true,
  removeEmptyColumns: true,
  removeDuplicateColumns: true,
  // opt-in: a constant column (currency, type) or a rarely-filled optional field is real data
  removeSparseColumns: false,
  removeRepeatingColumns: false,
  sortColumnsByDensity: true,
  addAmountColumns: true,
  sparseThreshold: 0.7,
  repeatingThreshold: 0.999,
};

/** Columns starting with "_" (_url, _error) are bookkeeping and never removed. */
export function clean(input: Row[], o: CleanOptions = defaults): { rows: Row[]; columns: string[] } {
  let columns = [...new Set(input.flatMap((r) => Object.keys(r)))];
  const rows = o.removeEmptyRows ? input.filter((r) => columns.some((c) => (r[c] ?? "") !== "")) : input;
  const n = rows.length;
  const derived = new Map<string, (r: Row) => string>();
  const val = (r: Row, c: string) => derived.get(c)?.(r) ?? r[c] ?? "";
  const filled = (c: string) => rows.filter((r) => val(r, c) !== "").length;
  const keep = (pred: (c: string) => boolean) => (columns = columns.filter((c) => c.startsWith("_") || pred(c)));

  if (o.removeEmptyColumns) keep((c) => filled(c) > 0);
  if (o.removeSparseColumns && n > 0) keep((c) => 1 - filled(c) / n < o.sparseThreshold);
  if (o.removeRepeatingColumns && n >= 5) {
    keep((c) => {
      const counts = new Map<string, number>();
      for (const r of rows) counts.set(r[c] ?? "", (counts.get(r[c] ?? "") ?? 0) + 1);
      let max = 0;
      for (const v of counts.values()) if (v > max) max = v;
      return max / n < o.repeatingThreshold;
    });
  }
  if (o.removeDuplicateColumns) {
    const seen = new Set<string>();
    keep((c) => {
      const sig = rows.map((r) => r[c] ?? "").join("\u0000");
      if (seen.has(sig)) return false;
      seen.add(sig);
      return true;
    });
  }
  if (o.addAmountColumns) {
    for (const c of [...columns]) {
      const vs = rows.map((r) => r[c] ?? "").filter((v) => v.trim());
      const name = `${c}_amount`;
      if (c.startsWith("_") || columns.includes(name) || !vs.length || vs.filter((v) => PRICE.test(v.trim())).length / vs.length < 0.8) continue;
      derived.set(name, (r) => parseAmount(r[c] ?? ""));
      columns.splice(columns.indexOf(c) + 1, 0, name);
    }
  }
  if (o.sortColumnsByDensity) {
    const density = new Map(columns.map((c) => [c, filled(c)]));
    columns = [...columns].sort((a, b) => density.get(b)! - density.get(a)!);
  }
  return { rows: rows.map((r) => Object.fromEntries(columns.map((c) => [c, val(r, c)]))), columns };
}
clean.defaults = defaults;
