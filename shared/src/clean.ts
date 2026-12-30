import { parseAmount, parseCurrency, parseInStock, PRICE } from "./amount";
import { cellText, type Cell } from "./cell";
import type { Row } from "./index";
import { redirectColumns } from "./redirects";

export type CleanOptions = {
  removeEmptyRows: boolean;
  removeEmptyColumns: boolean;
  removeDuplicateColumns: boolean;
  removeSparseColumns: boolean;
  removeRepeatingColumns: boolean;
  /** drop a number column that another column shows in every row as its only number, a word of its own ("2" next to "2 reviews", not "n2") */
  removeEchoColumns: boolean;
  sortColumnsByDensity: boolean;
  /** next to each price column (≥80% of its filled values look like "$1,299.99"), add <column>_amount holding the number ("1299.99") */
  addAmountColumns: boolean;
  /** opt-in: next to each price column, also add <column>_currency holding normalized ISO code ("TRY", "EUR", "USD") */
  addCurrencyColumns?: boolean;
  /** opt-in: normalize stock/availability columns into a boolean `in_stock` column */
  addStockColumns?: boolean;
  /** next to a column of tracking / redirect links, add where they lead: <column>_destination, _destination_host, _provider, _country (redirects.ts) */
  addDestinationColumns: boolean;
  /** drop a column when this share of rows is empty */
  sparseThreshold: number;
  /** drop a column when this share of rows holds the same value */
  repeatingThreshold: number;
  /** a cell a row lacks is null (api, json: typed cells), else "" */
  missingAsNull?: boolean;
  /** columns named by the caller (fields, json.fields, api.fields): no rule drops them */
  keep?: ReadonlySet<string>;
};

/** A column automatic cleaning removed, and which rule. */
export type CleaningDrop = { column: string; rule: string };

const defaults: CleanOptions = {
  removeEmptyRows: true,
  removeEmptyColumns: true,
  removeDuplicateColumns: true,
  // opt-in: a constant column (currency, type) or a rarely-filled optional field is real data
  removeSparseColumns: false,
  removeRepeatingColumns: false,
  removeEchoColumns: true,
  sortColumnsByDensity: true,
  addAmountColumns: true,
  addDestinationColumns: true,
  sparseThreshold: 0.7,
  repeatingThreshold: 0.999,
};

/** Columns starting with "_" (_url, _error) are bookkeeping and never removed. Named columns (o.keep) are not removed either; a column a rule does remove is listed in dropped. */
export function clean(input: Row[], o: CleanOptions = defaults, onOutput?: (input:Row, output:Row)=>void): { rows: Row[]; columns: string[]; dropped: CleaningDrop[] } {
  let columns = [...new Set(input.flatMap((r) => Object.keys(r)))];
  const rows = o.removeEmptyRows ? input.filter((r) => columns.some((c) => (r[c] ?? "") !== "")) : input;
  const n = rows.length;
  const derived = new Map<string, (r: Row) => Cell>();
  const missing = o.missingAsNull ? null : "";
  const val = (r: Row, c: string): Cell => derived.get(c)?.(r) ?? (r[c] === undefined ? missing : r[c]);
  const filled = (c: string) => rows.filter((r) => cellText(val(r, c)) !== "").length;
  const dropped: CleaningDrop[] = [];
  const protect = o.keep ?? new Set<string>();
  /** pred still runs for a protected column, so a later duplicate of it can be dropped; the protected column itself stays. */
  const apply = (rule: string, pred: (c: string) => boolean) => {
    columns = columns.filter((c) => {
      if (c.startsWith("_") || pred(c)) return true;
      if (protect.has(c)) return true;
      dropped.push({ column: c, rule });
      return false;
    });
  };

  if (o.removeEmptyColumns) apply("empty", (c) => filled(c) > 0);
  if (o.removeSparseColumns && n > 0) apply("sparse", (c) => 1 - filled(c) / n < o.sparseThreshold);
  if (o.removeRepeatingColumns && n >= 5) {
    apply("repeating", (c) => {
      const counts = new Map<string, number>();
      for (const r of rows) counts.set(cellText(r[c]), (counts.get(cellText(r[c])) ?? 0) + 1);
      let max = 0;
      for (const v of counts.values()) if (v > max) max = v;
      return max / n < o.repeatingThreshold;
    });
  }
  if (o.removeDuplicateColumns) {
    const seen = new Set<string>();
    apply("duplicate", (c) => {
      const sig = rows.map((r) => cellText(r[c])).join("\u0000");
      if (seen.has(sig)) return false;
      seen.add(sig);
      return true;
    });
  }
  // ponytail: needs 5 rows, so a short run cannot drop a column on a coincidence; the text column is kept, its number is not
  if (o.removeEchoColumns && n >= 5) {
    const NUM = /^[-+]?\d+(?:[.,]\d+)*$/;
    const echoes = (c: string, d: string) => rows.every((r) => {
      const v = cellText(r[c]);
      const w = cellText(r[d]);
      const at = w.indexOf(v);
      const word = at >= 0 && !/[\p{L}\d]/u.test(w[at - 1] ?? "") && !/[\p{L}\d]/u.test(w[at + v.length] ?? "");
      return !v || (word && !/\d/.test(w.replace(v, "")));
    });
    apply("echo", (c) => {
      if (c.endsWith("_amount") || !rows.every((r) => !cellText(r[c]) || NUM.test(cellText(r[c]))) || !rows.some((r) => cellText(r[c]))) return true;
      return !columns.some((d) => d !== c && !d.startsWith("_") && echoes(c, d));
    });
  }
  if (o.addAmountColumns) {
    for (const c of [...columns]) {
      const vs = rows.map((r) => cellText(r[c])).filter((v) => v.trim());
      const name = `${c}_amount`;
      if (c.startsWith("_") || columns.includes(name) || !vs.length || vs.filter((v) => PRICE.test(v.trim())).length / vs.length < 0.8) continue;
      derived.set(name, (r) => {
        const a = parseAmount(cellText(r[c]));
        return a === "" ? "" : Number(a); // a number cell: sums and sorts as one
      });
      columns.splice(columns.indexOf(c) + 1, 0, name);
      if (o.addCurrencyColumns) {
        const curName = `${c}_currency`;
        if (!columns.includes(curName) && vs.filter((v) => parseCurrency(v) !== "").length / vs.length >= 0.8) {
          derived.set(curName, (r) => parseCurrency(cellText(r[c])));
          columns.splice(columns.indexOf(name) + 1, 0, curName);
        }
      }
    }
  }
  if (o.addStockColumns && !columns.includes("in_stock")) {
    for (const c of [...columns]) {
      if (c.startsWith("_")) continue;
      const vs = rows.map((r) => cellText(r[c])).filter((v) => v.trim());
      if (!vs.length || vs.filter((v) => parseInStock(v) !== undefined).length / vs.length < 0.8) continue;
      derived.set("in_stock", (r) => {
        const b = parseInStock(cellText(r[c]));
        return b === undefined ? missing : b;
      });
      columns.splice(columns.indexOf(c) + 1, 0, "in_stock");
      break;
    }
  }
  if (o.addDestinationColumns) {
    for (const c of [...columns]) {
      if (c.startsWith("_") || columns.includes(`${c}_destination`)) continue;
      const add = redirectColumns(c, rows.map((r) => cellText(r[c]))).filter(([name]) => !columns.includes(name)); // a site's own column stays as it is
      add.forEach(([name, f], i) => {
        derived.set(name, (r) => ((r[c] ?? null) === null ? missing : f(cellText(r[c])))); // api / json: no link, null
        columns.splice(columns.indexOf(c) + 1 + i, 0, name);
      });
    }
  }
  if (o.sortColumnsByDensity) {
    const density = new Map(columns.map((c) => [c, filled(c)]));
    columns = [...columns].sort((a, b) => density.get(b)! - density.get(a)!);
  }
  return { rows: rows.map((r) => { const out=Object.fromEntries(columns.map((c) => [c, val(r, c)])); onOutput?.(r,out); return out; }), columns, dropped };
}
clean.defaults = defaults;
