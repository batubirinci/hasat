import { cellText } from "./cell";
import type { DetailsStep, Row } from "./index";

/** What came out of one visited page (modes details, text, contacts, maps). */
export type RowStatus = "ok" | "partial" | "empty" | "http_error" | "blocked" | "robots_disallowed" | "unsupported_format" | "error";
/** What the content script saw of the page besides its row. */
export type PageInfo = {
  httpStatus?: number;
  finalUrl?: string;
  pageWords?: number;
  contentType?: string;
  /** the page's biggest embedded list (__NEXT_DATA__, JSON-LD…): an empty row says how to read it */
  embedded?: { url_pattern: string; items_path: string; count: number };
};
export type PageKind = "text" | "details" | "contacts" | "maps";

// ponytail: heuristic thresholds from one research session (a 27-word article); tune them on real pages
export const THIN_WORDS = 100;
const muchMore = (main: number, page: number) => page >= 3 * main + 200;

/** A Maps place step makes a maps row; a text step a text row; anything else is a details row. */
export function pageKind(steps: DetailsStep[]): PageKind {
  if (steps.some((s) => s.kind === "action" && s.action === "google_maps")) return "maps";
  return steps.some((s) => s.kind === "text") ? "text" : "details";
}

/** The way to an embedded list, for the warning of an empty row; "" when the page embeds none. */
const embeddedTip = (page: PageInfo) =>
  page.embedded
    ? `; the page embeds a list of ${page.embedded.count}: scrape mode api with url this page and api {url_pattern: "${page.embedded.url_pattern}", items_path: "${page.embedded.items_path}"}`
    : "";

/** _status of a page row, with _warning when content came but is suspect. A failed row keeps its _error. */
export function assessRow(row: Row, kind: PageKind, page: PageInfo = {}): { _status: RowStatus; _warning?: string; _error?: string } {
  const err = cellText(row._error);
  // Chrome shows a JSON response as a page: its "text" is the raw document, not content to read
  if (!err && /\bjson\b/.test(page.contentType ?? "")) return { _status: "unsupported_format", _error: `this URL returns JSON (${page.contentType}) — use scrape mode json` };
  if (err)
    return {
      _status: err.startsWith("blocked:") ? "blocked" : err.startsWith("robots.txt") ? "robots_disallowed" : /^HTTP \d{3}$/.test(err) || (page.httpStatus ?? 0) >= 400 ? "http_error" : "error",
    };
  if (kind === "text") {
    const words = Number(row.word_count) || 0;
    if (!words) return { _status: "empty", _warning: `no main text${embeddedTip(page)}` };
    if (words >= THIN_WORDS) return { _status: "ok" };
    const shown = page.pageWords ?? words;
    return {
      _status: "partial",
      _warning: muchMore(words, shown)
        ? `main text is ${words} words but the page shows ${shown} — the main block may be the wrong one: use mode details with CSS fields for the text you want`
        : "the page shows little text (paywall, consent wall or content loaded later?)",
    };
  }
  // ponytail: a place without a name is the only sure sign; a new place without rating or reviews is still ok
  if (kind === "maps" && !cellText(row.name).trim())
    return { _status: "empty", _warning: "the place page showed no name — it did not load, or Google showed a captcha: run Maps searches one at a time" };
  if (kind === "details" && !Object.entries(row).some(([k, v]) => !k.startsWith("_") && cellText(v).trim()))
    return { _status: "empty", _warning: `nothing found on the page — try actions json_ld, page_metadata, phone, or CSS fields${embeddedTip(page)}` };
  return { _status: "ok" };
}

/** The row stamped for the run: its data, then _status (+ _warning), _http_status and _final_url when known, _fetched_at. */
export function pageRow(row: Row, kind: PageKind, page: PageInfo, fetchedAt: string): Row {
  const out: Row = { ...row, ...assessRow(row, kind, page) };
  if (page.httpStatus) out._http_status = String(page.httpStatus);
  if (page.finalUrl) out._final_url = page.finalUrl;
  out._fetched_at = fetchedAt;
  return out;
}
