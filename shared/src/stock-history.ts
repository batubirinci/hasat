/** UTC completion dates of scheduled recipe runs; a day is an observation, never a duration. */
export type ProductKey = string | number;
export type StockState = "in" | "out" | "unknown";
export type StockReason = "observed" | "no-run" | "missing" | "unreadable" | "conflict";
export interface StockDay { date: string; state: StockState; reason: StockReason }
export interface StockHistory {
  products: ProductKey[];
  days: StockDay[];
  summary: {in: number; out: number; unknown: number; observed: number};
}
