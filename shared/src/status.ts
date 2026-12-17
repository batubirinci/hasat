import { cellText } from "./cell";
import type { DetailsStep, Row } from "./index";
import { pageFactsReason } from "./reason";

/** What came out of one visited page (modes details, text, contacts, maps). */
export type RowStatus = "ok" | "partial" | "empty" | "http_error" | "blocked" | "robots_disallowed" | "unsupported_format" | "error";
/** What the content script saw of the page besides its row. */
export type PageInfo = {
  httpStatus?: number;
  finalUrl?: string;
  pageWords?: number;
  contentType?: string;
  /** what the page's text says it is when the browser shows it as plain text: an RSS feed served so is shown as text/plain, with no XML viewer */
  sniffed?: "XML";
  title?: string;
  /** the page is AWS WAF's bot check (its challenge script and almost no text): it passes by itself and reloads into the page */
  challenge?: "waf_challenge";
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

/**
 * What a content type carries that mode json reads, else undefined: JSON; CSV (text/csv, x-csv, comma- or tab-separated-values, and
 * application/vnd.ms-excel, which servers use for a CSV download); XML (…/xml, …+xml: RSS, Atom, RDF). Not XHTML or SVG (pages
 * and images) nor Office files (…openxmlformats…, zips). The one predicate of the page modes (a pointer to mode json) and of mode json itself.
 */
export function structuredKind(contentType = ""): "JSON" | "CSV" | "XML" | undefined {
  const t = contentType.split(";")[0].trim().toLowerCase();
  if (/xhtml|svg|openxmlformats/.test(t)) return undefined;
  if (/\bjson\b/.test(t)) return "JSON";
  if (/(?:^|[/+-])(?:csv|tab-separated-values|comma-separated-values)$|^application\/vnd\.ms-excel$/.test(t)) return "CSV";
  return /(?:\/|\+)(?:x-)?xml$/.test(t) ? "XML" : undefined;
}

/** The start of an XML document (a declaration, or the root of an RSS 2.0, Atom or RSS 1.0 feed): json mode tells XML by it when the content type says text, and so do the page modes. */
export const XML_START = /^[\s\uFEFF]*<(?:\?xml|rss|feed|rdf:RDF)\b/;

/** PDF file header magic bytes (ISO 32000-1 allows up to 1024 leading bytes before %PDF-). */
export const PDF_MAGIC = "%PDF-";

/** Whether a Content-Type header designates a PDF document. */
export function isPdfContentType(contentType = ""): boolean {
  const t = contentType.split(";")[0].trim().toLowerCase();
  return t === "application/pdf" || t === "application/x-pdf" || t === "application/acrobat" || t === "applications/vnd.pdf" || t === "text/pdf";
}

/** Whether a raw byte buffer begins with a PDF signature (%PDF- within the first 1024 bytes). */
export function isPdfBytes(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 1024);
  for (let i = 0; i <= limit - 5; i++) {
    if (bytes[i] === 0x25 && bytes[i + 1] === 0x50 && bytes[i + 2] === 0x44 && bytes[i + 3] === 0x46 && bytes[i + 4] === 0x2d) return true;
  }
  return false;
}

/** Whether a Content-Type header designates protocol-native Markdown. */
export function isMarkdownContentType(contentType = ""): boolean {
  const t = contentType.split(";")[0].trim().toLowerCase();
  return t === "text/markdown" || t === "text/x-markdown";
}

/** Supported OOXML binary Office document formats. */
export type OfficeFormat = "docx" | "pptx" | "xlsx";

const OFFICE_MIME_TO_FORMAT: Record<string, OfficeFormat> = {
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.template": "docx",
  "application/vnd.ms-word.document.macroenabled.12": "docx",
  "application/vnd.ms-word.template.macroenabled.12": "docx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.openxmlformats-officedocument.presentationml.slideshow": "pptx",
  "application/vnd.openxmlformats-officedocument.presentationml.template": "pptx",
  "application/vnd.ms-powerpoint.presentation.macroenabled.12": "pptx",
  "application/vnd.ms-powerpoint.slideshow.macroenabled.12": "pptx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.template": "xlsx",
  "application/vnd.ms-excel.sheet.macroenabled.12": "xlsx",
  "application/vnd.ms-excel.template.macroenabled.12": "xlsx",
};

/** Whether raw bytes begin with a ZIP archive local-file / empty-archive / spanned signature (PK\x03\x04, PK\x05\x06, PK\x07\x08). */
export function isZipBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  return (
    (bytes[2] === 0x03 && bytes[3] === 0x04) ||
    (bytes[2] === 0x05 && bytes[3] === 0x06) ||
    (bytes[2] === 0x07 && bytes[3] === 0x08)
  );
}

/** Map an OOXML Content-Type header to "docx" | "pptx" | "xlsx", else undefined. Does not match legacy application/vnd.ms-excel (used for CSV). */
export function officeFormatFromContentType(contentType = ""): OfficeFormat | undefined {
  const t = contentType.split(";")[0].trim().toLowerCase();
  return OFFICE_MIME_TO_FORMAT[t];
}

/** Whether a Content-Type header designates an OOXML Office document (.docx, .pptx, .xlsx). */
export function isOfficeContentType(contentType = ""): boolean {
  return officeFormatFromContentType(contentType) !== undefined;
}

/** Infer an OOXML Office format from a URL or file path extension, else undefined. */
export function officeFormatFromUrl(url = ""): OfficeFormat | undefined {
  if (!url) return undefined;
  let pathname = url;
  try {
    pathname = new URL(url).pathname;
  } catch {
    pathname = url.split(/[?#]/, 1)[0] ?? "";
  }
  const lower = pathname.toLowerCase();
  if (/\.(?:docx|docm|dotx|dotm)$/.test(lower)) return "docx";
  if (/\.(?:pptx|pptm|ppsx|ppsm|potx|potm)$/.test(lower)) return "pptx";
  if (/\.(?:xlsx|xlsm|xltx|xltm)$/.test(lower)) return "xlsx";
  return undefined;
}

function asciiBytesIndexOf(haystack: Uint8Array, needle: string, start = 0, end = haystack.length): boolean {
  const nLen = needle.length;
  const hi = Math.min(end, haystack.length) - nLen;
  if (hi < start || nLen === 0) return false;
  const first = needle.charCodeAt(0);
  outer: for (let i = start; i <= hi; i++) {
    if (haystack[i] !== first) continue;
    for (let j = 1; j < nLen; j++) {
      if (haystack[i + j] !== needle.charCodeAt(j)) continue outer;
    }
    return true;
  }
  return false;
}

/**
 * Lightweight, bounded sniff of uncompressed ZIP filename headers (first 64 KiB + last 64 KiB)
 * to identify OOXML container entries without decompressing anything.
 */
export function sniffOfficeFormatFromZipBytes(bytes: Uint8Array): OfficeFormat | undefined {
  if (!isZipBytes(bytes)) return undefined;
  const windowSize = 65536;
  const headEnd = Math.min(bytes.length, windowSize);
  const tailStart = Math.max(0, bytes.length - windowSize);
  const hasMarker = (marker: string) =>
    asciiBytesIndexOf(bytes, marker, 0, headEnd) ||
    (tailStart > 0 && asciiBytesIndexOf(bytes, marker, tailStart, bytes.length));
  if (hasMarker("word/document.xml")) return "docx";
  if (hasMarker("ppt/presentation.xml") || hasMarker("ppt/slides/slide")) return "pptx";
  if (hasMarker("xl/workbook.xml") || hasMarker("xl/worksheets/sheet")) return "xlsx";
  return undefined;
}

/**
 * Detect an OOXML Office document format from Content-Type, URL extension, and/or raw bytes.
 * When raw bytes are provided without an OOXML Content-Type, requires ZIP magic bytes so HTML
 * error/login pages served at a `.docx`/`.pptx`/`.xlsx` URL are never misclassified as Office docs.
 */
export function detectOfficeFormat(opts: { contentType?: string; url?: string; bytes?: Uint8Array } = {}): OfficeFormat | undefined {
  const byCt = officeFormatFromContentType(opts.contentType);
  if (byCt) return byCt;
  if (opts.bytes !== undefined) {
    if (!isZipBytes(opts.bytes)) return undefined;
    return sniffOfficeFormatFromZipBytes(opts.bytes) ?? officeFormatFromUrl(opts.url);
  }
  return officeFormatFromUrl(opts.url);
}

/**
 * What to say of a document that is JSON, CSV or XML instead of a page ("this URL returns XML (…) — use scrape mode json"); undefined for anything else.
 * sniffed: the page's text says XML while the browser shows it as plain text (its content type is then text/plain): named as that, not as an XML type.
 */
export function structuredNote(contentType = "", sniffed?: "XML"): string | undefined {
  const kind = structuredKind(contentType);
  const type = contentType.split(";")[0].trim(); // the media type only: the header's parameters and anything else it says are the server's text
  const named = /^[\w.+-]{1,60}\/[\w.+-]{1,60}$/.test(type);
  if (kind) return `this URL returns ${kind}${named ? ` (${type})` : ""} — use scrape mode json`;
  return sniffed ? `this URL returns ${sniffed} (the browser shows it as ${named ? type : "plain text"}) — use scrape mode json` : undefined;
}

/** _status of a page row, with _warning when content came but is suspect. A failed row keeps its _error. */
export function assessRow(row: Row, kind: PageKind, page: PageInfo = {}): { _status: RowStatus; _warning?: string; _error?: string } {
  const err = cellText(row._error);
  // Chrome shows a JSON, CSV or XML response as a page (or a download): its "text" is the raw document, not content to read
  const note = structuredNote(page.contentType, page.sniffed);
  if (!err && note) return { _status: "unsupported_format", _error: note };
  if (err)
    return {
      // the status leads our own words: assertOk's "HTTP 404", an error page's "HTTP 404: <url>" (frameCause)
      _status: err.startsWith("blocked:") ? "blocked" : err.startsWith("robots.txt") ? "robots_disallowed" : err.startsWith("this URL returns") ? "unsupported_format" : /^HTTP \d{3}\b/.test(err) || (page.httpStatus ?? 0) >= 400 ? "http_error" : "error",
    };
  if (kind === "text") {
    const words = Number(row.word_count) || 0;
    if (!words) return { _status: "empty", _warning: `no main text${embeddedTip(page)}` };
    const text = cellText(row.text);
    const shown = page.pageWords ?? words;
    const structuredDoc = words >= 50 && !muchMore(words, shown) && (/(?:^|\n)```/.test(text) || /(?:^|\n)\|.+\|\n\|[\s:-]+\|/.test(text));
    if (words >= THIN_WORDS || structuredDoc || isOfficeContentType(page.contentType) || /^(?:text\/(?:plain|markdown|x-markdown)|application\/(?:x-)?pdf)\b/i.test(page.contentType ?? "")) return { _status: "ok" };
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

/**
 * The row stamped for the run: its data, then _status (+ _warning), _reason when the page showed why it is not ok (a bot check or block page:
 * pageFactsReason — the daemon reads the rest from the row), _http_status and _final_url when known, _fetched_at.
 */
export function pageRow(row: Row, kind: PageKind, page: PageInfo, fetchedAt: string): Row {
  const out: Row = { ...row, ...assessRow(row, kind, page) };
  const why = out._status === "ok" ? undefined : pageFactsReason({ status: page.httpStatus, title: page.title, challenge: page.challenge }, cellText(out._error));
  if (why) out._reason = why;
  if (page.httpStatus) out._http_status = page.httpStatus;
  if (page.finalUrl) out._final_url = page.finalUrl;
  out._fetched_at = fetchedAt;
  return out;
}
