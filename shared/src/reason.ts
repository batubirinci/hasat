import { cellText } from "./cell";
import type { Row } from "./index";
import type { Instance } from "./protocol";
import { SITE_DOWN } from "./robots";
import { structuredNote, type RowStatus } from "./status";
import { blockTitle, pageBlocked, type PageFacts } from "./verdict";

/**
 * Why something did not come out ok, in one word — the same set in a row (_reason), a run (run_reason), detect_lists and capture_api
 * (reason). _status stays as it was: this says what met the page, _status what came out of it.
 */
export const REASONS = [
  "robots_disallowed",
  "robots_unreachable",
  "site_unreachable",
  "waf_challenge",
  "captcha",
  "login_required",
  "rate_limited",
  "timeout",
  "http_error",
  "not_found",
  "empty",
  "unsupported_format",
  "error",
] as const;
export type Reason = (typeof REASONS)[number];
/** Who met it: the browser (chrome = the user's own already) and the mode (json fetches and opens no page; capture = capture_api). */
export type ReasonContext = { browser?: Instance; mode?: string };

const NOT_OK = new Set<RowStatus>(["partial", "empty", "http_error", "blocked", "robots_disallowed", "unsupported_format", "error"]);
const BOT_CHECKS = new Set(["waf_challenge", "cloudflare_turnstile"]); // bot checks that pass by themselves when they do
const OVERLAYS = new Set(["consent_banner", "age_verification", "newsletter_popup", "other_popup", "country_chooser"]); // the policy said error

/** The HTTP status known, else the one a text starts with ("HTTP 404", "HTTP 429 after 3 tries: …", "url: HTTP 500"); 0 when none. */
const httpOf = (text: string, status?: number) => status || Number(/(?:^|: )HTTP (\d{3})\b/.exec(text)?.[1] ?? 0);

/**
 * The code of a failure's text — a row's _error, a run's error — by Hasat's own wording (robots.txt, blocked:<category>, a Retry-After,
 * a page load timeout, a document instead of a page), then by the HTTP status (the row's _http_status, else the text's), then by the
 * row's _status; anything else is error.
 */
export function failureReason(text: string, http?: number, status?: string): Reason {
  if (text.includes(SITE_DOWN)) return "site_unreachable";
  if (text.includes("robots.txt unreachable")) return "robots_unreachable";
  if (text.includes("robots.txt disallows")) return "robots_disallowed";
  const blocked = /(?:^|: )blocked:(\w+)/.exec(text)?.[1];
  if (blocked) return blocked === "login_required" ? "login_required" : BOT_CHECKS.has(blocked) ? "waf_challenge" : OVERLAYS.has(blocked) ? "error" : "captcha";
  if (/\(Retry-After\)|kept answering \d{3}/.test(text)) return "rate_limited";
  if (/(?:^|: )page load timeout|^network\b.*(?:timed out|due to timeout)/.test(text)) return "timeout";
  if (text.includes("this URL returns")) return "unsupported_format";
  const s = httpOf(text, http);
  if (s === 404 || s === 410) return "not_found";
  if (s === 401) return "login_required";
  if (s === 429) return "rate_limited";
  if (s >= 400) return "http_error";
  // a list's start page that loaded without the list (or a Maps search without results)
  if (/^No list #|not found on page|^the recipe's list was not found|^no list in |shows no results list/.test(text)) return "empty";
  if (status === "robots_disallowed" || status === "unsupported_format" || status === "empty" || status === "http_error") return status;
  return status === "blocked" ? "captcha" : "error";
}

/**
 * A row's _reason and _next when it is ours and not ok: a _status other than ok (images: an _error, its failed pages have no _status).
 * By its _error; without one (empty, partial) a sign-in wall is login_required, little or no content empty, anything else (a CSV read
 * with a caveat) error.
 */
export function rowReason(row: Row, ctx: ReasonContext = {}): { _reason: Reason; _next: string } | undefined {
  const status = cellText(row._status);
  const error = cellText(row._error);
  if (status ? !NOT_OK.has(status as RowStatus) : !(ctx.mode === "images" && error)) return undefined;
  const http = Number(row._http_status) || undefined;
  const text = error || cellText(row._warning);
  const reason = error ? failureReason(error, http, status) : /sign-in wall/.test(text) ? "login_required" : status === "partial" && !/little text|main text is/.test(text) ? "error" : "empty";
  return { _reason: reason, _next: nextStep(reason, { ...ctx, http, text }) };
}

/**
 * What a page detect_lists or capture_api read was, when it is no content (pageBlocked, or a document): as blockedAdvice reads it — a
 * missing page and a rate limit by their status, then a challenge page, then the status; a block page's title with no status (from the
 * cache) is a refusal. undefined when the page looks fine.
 */
export function pageReason(p: PageFacts): Reason | undefined {
  if (structuredNote(p.contentType, p.sniffed)) return "unsupported_format";
  if (!pageBlocked(p)) return undefined;
  if (p.challenge) return "waf_challenge";
  const byStatus = (p.status ?? 0) >= 400 ? failureReason(`HTTP ${p.status}`) : "http_error";
  return byStatus !== "not_found" && byStatus !== "rate_limited" && blockTitle(p.title)?.kind === "challenge" ? "waf_challenge" : byStatus;
}

const CHROME = 'browser: "chrome" (the user\'s own Chrome)';
const ROBOTS = "respect_robots: false with robots_reason only if the user gives permission";

/** The safe next step for a code, at most 200 characters (a cell is never cut); http and text (the error or warning) make it concrete. */
export function nextStep(reason: Reason, c: ReasonContext & { http?: number; text?: string } = {}): string {
  const own = c.browser === "chrome";
  const text = c.text ?? "";
  const s = httpOf(text, c.http);
  switch (reason) {
    case "robots_disallowed":
      return `robots.txt disallows this page: skip it; ${ROBOTS}`;
    case "robots_unreachable":
      return `robots.txt did not answer (often a short outage): retry in a minute; ${ROBOTS}`;
    case "site_unreachable":
      return `the site answered nothing (down, or blocking this network): retry later; ${ROBOTS}`;
    case "waf_challenge":
      if (c.mode === "json") return `a fetch cannot pass the bot check: open a page of the site first (scrape mode text on it), then retry; or ${CHROME}`;
      return own ? "the bot check did not let the user's Chrome through either: ask the user to open the page there once, then retry later" : `a bot check did not let this browser through: try ${CHROME} or retry later`;
    case "captcha":
      return own ? "a captcha needs a person: ask the user to solve it in their Chrome, then retry" : `a captcha needs a person: with the user's consent, rerun with ${CHROME} and let them solve it`;
    case "login_required":
      return own ? "the site shows this only to a signed-in user: ask the user to sign in in their Chrome, then retry" : `the site shows this only to a signed-in user: with the user's consent, ${CHROME} or use_session: true`;
    case "rate_limited": {
      const wait = /wait (\d+) s \(Retry-After\)/.exec(text)?.[1];
      return `the site rate limits: wait ${wait ? `${wait} s (its Retry-After)` : "a few minutes"}, then retry with a larger delay_ms or a lower concurrency`;
    }
    case "timeout":
      return "it did not load in time: retry with a larger timeout_seconds (up to 120)";
    case "not_found":
      return `the URL does not exist (HTTP ${s || 404}): check it`;
    case "http_error":
      if (s >= 500) return `the server failed (HTTP ${s}): retry later`;
      if (s && s !== 403) return `HTTP ${s}: check the URL and its parameters`;
      return own ? `the site refused the user's Chrome too${s ? ` (HTTP ${s})` : ""}: ask the user to open the page there to see why` : `the site refused this browser${s ? ` (HTTP ${s})` : ""}: try ${CHROME}`;
    case "empty":
      if (c.mode === "json") return "the response had no items to keep: check the URL's parameters, json.items_path and json.filter (_warning says which)";
      if (text.includes("scrape mode api")) return "the page embeds its data: run scrape mode api with the url_pattern and items_path given";
      if (c.mode === "capture") return 'the page showed little: capture again with actions (scroll, click, wait); a sign-in page needs browser: "chrome", with the user\'s consent';
      return 'the page loaded without the data: check the URL; detect_lists and capture_api show where it is; a sign-in page needs browser: "chrome", with the user\'s consent';
    case "unsupported_format":
      return c.mode === "json" ? "not a JSON, CSV or XML document (or too large for json mode): read the page with scrape mode text or details" : "the URL is a JSON, CSV or XML document: read it with scrape mode json";
    case "error": {
      if (text.includes("list has other columns")) return "this page has another layout than the first page: scrape it on its own (detect_lists on it, then scrape with its item)";
      const overlay = /(?:^|: )blocked:(\w+)/.exec(text)?.[1];
      if (overlay && OVERLAYS.has(overlay)) return `the run's unblocker fails pages showing a ${overlay}: pass unblocker {${overlay}: "warn"} to go on past it`;
      return "see the error: retry once; if it fails again, tell the user what it says";
    }
  }
}
