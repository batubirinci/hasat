/** A cell keeps its JSON type where the source has one (api and json modes); DOM modes give strings. */
export type Cell = string | number | boolean | null;

/** A cell as text: "" for null / missing, else String(v) — for CSV, comparisons and string-only consumers. */
export const cellText = (v: Cell | undefined): string => (v === null || v === undefined ? "" : String(v));

export const NUMERIC = /^-?\d+(?:\.\d+)?(?:e[-+]?\d+)?$/i;
/**
 * The same value across runs: equal text, or the same number written two ways ("100.00" from before cells were typed,
 * 100 now) — so an update does not show every typed cell as changed.
 */
export const sameCell = (a: Cell | undefined, b: Cell | undefined): boolean => {
  const x = cellText(a);
  const y = cellText(b);
  return x === y || (NUMERIC.test(x) && NUMERIC.test(y) && Number(x) === Number(y));
};
