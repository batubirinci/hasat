import type { TextOptions } from "./modes";

export type SelectorCandidate = { type: "css" | "xpath"; value: string };
/** Ordered fallbacks. byteSize = outerHTML length at pick time; text = normalised text (buttons only). */
export type SelectorSet = { candidates: SelectorCandidate[]; byteSize?: number; text?: string };

export type FieldType = "text" | "number" | "price" | "link" | "image" | "date" | "email" | "phone";
/** selector null = the item element itself. attr: "text" | "href" | "src" | any attribute name. */
export type Field = { name: string; selector: SelectorSet | null; attr: string; type: FieldType };

/**
 * item = signature "tag.class1.class2" of the repeating children of container.
 * deep = items are the descendants of container matching item that are not nested in another match (one list spread over groups, e.g. shelves).
 */
export type ListSpec = { container: SelectorSet; item: string; fields: Field[] | "auto"; deep?: boolean };

export type PaginationMethod = "none" | "scroll" | "navigate" | "click_button";
export type PaginationDelays = { navigationMs: number; pageLoadMs: number; contentLoadMs: number };
export type PaginationSpec = { method: PaginationMethod; next?: SelectorSet; maxPages?: number; delays?: Partial<PaginationDelays> };

/** google_maps = a Google Maps place page (mode "maps"). */
export type DetailsAction = "json_ld" | "page_metadata" | "phone" | "google_maps";
/** text = the page's main text (mode "text"). */
export type DetailsStep = { kind: "elements"; fields: Field[] } | { kind: "action"; action: DetailsAction } | { kind: "text"; options: TextOptions };
/** Safe pre-extraction steps (max 3 per page; click targets matching DESTRUCTIVE are always refused). */
export type PreAction =
  | { kind: "click"; css: string }
  | { kind: "wait_for"; css: string; timeoutMs?: number }
  | { kind: "scroll_to"; css: string };

import type { Cell } from "./cell";
export type RunOptions = { concurrency: number; delayMs: number; jitterPct: number; timeoutMs: number; maxItems?: number };
export type Row = Record<string, Cell>;

export const DEFAULT_OPTIONS: RunOptions = { concurrency: 3, delayMs: 1000, jitterPct: 50, timeoutMs: 30000 };
export const DEFAULT_DELAYS: PaginationDelays = { navigationMs: 1000, pageLoadMs: 1500, contentLoadMs: 1000 };

export * from "./amount";
export * from "./cell";
export * from "./clean";
export * from "./export";
export * from "./jsonpath";
export * from "./modes";
export * from "./noise";
export * from "./protocol";
export * from "./recipe";
export * from "./redirects";
export * from "./robots";
export * from "./shapes";
export * from "./status";
export * from "./verdict";
export * from "./reason";
export type { ProductKey, StockHistory, StockState, StockReason } from "./stock-history";

export * from "./workspace-policy";
