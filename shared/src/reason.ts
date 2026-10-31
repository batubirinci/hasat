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
  "no_match",
  "error",
] as const;
export type Reason = (typeof REASONS)[number];
/** Who met it: the browser (chrome = the user's own already) and where — a run's mode (json fetches and opens no page; list, maps, text…), or detect / capture (detect_lists, capture_api). */
export type ReasonContext = { browser?: Instance; mode?: string };

const NOT_OK = new Set<RowStatus>(["partial", "empty", "http_error", "blocked", "robots_disallowed", "unsupported_format", "error"]);
const BOT_CHECKS = new Set(["waf_challenge", "cloudflare_turnstile"]); // bot checks that pass by themselves when they do
const OVERLAYS = new Set(["consent_banner", "age_verification", "newsletter_popup", "other_popup", "country_chooser"]); // the policy said error
const isReason = (x: string): x is Reason => (REASONS as readonly string[]).includes(x);

/** A crawl's start page says what failed after its own words ("could not load <url>: "): read from there, as the same failure anywhere else. */
const cause = (text: string) => text.replace(/^could not load \S+: /, "");
/** The status a failure's text starts with ("HTTP 404", "HTTP 429 after 3 tries, 6.0 s waited: …"), after a crawl's own words, else 0 — never further in: what follows is the site's text. */
const leadingHttp = (text: string) => Number(/^HTTP (\d{3})\b/.exec(cause(text))?.[1] ?? 0);
/** An error page's own words (frameCause): its status, then the page that answered it — a list's later page, a redirect's target: not always the row's or run's URL. */
const NAMED = /^HTTP \d{3}: https?:\/\/\S+$/;
/** json's own words for a Retry-After too long to wait, alone (the host's other URLs) or after the status of the response that sent it; [1] = the seconds. */
const ASKED = /^(?:HTTP (?:429|503)(?: after \d+ tries, [\d.]+ s waited)?: )?[\w.-]+(?::\d+)? asks to wait (\d+) s \(Retry-After\) — try again later$/;
/** Errors that ask for another call, not another try: a css that is no list item, an api / join / Shopify / Maps call the run cannot do. */
const FIX_CALL = /^list .+ not found on page: (?:.+ is not a valid css selector|that is the container of candidate \d+)|^no rows: |^join\[\d+\] |^\S+ is not a Shopify store as far as Hasat can tell|^this Maps search shows no results list|^This pagination mode needs a selected button/;
/** A page that loaded without the list asked for. */
const NO_LIST = /^No list #\d+ on |^list .+ not found on page|^the recipe's list was not found on |^no list in |^the list was found but gave no rows/;
/**
 * What a second try often gets past (anything else is told to the user): a dropped connection or a 5xx (Node's words); a fetch that failed
 * or ran out of time, an error page whose URL answers now (frameCause, json); a tab that closed, did not navigate, could not be edited (the
 * user dragging one) or whose page went away before it answered (into the back/forward cache too), a tab or frame removed or not live yet
 * while the content script was injected, a page that did not settle; the extension gone or busy, a daemon restart that cut the run, a
 * join's wait that ran out. A redirect, named or hidden, is not one.
 * ponytail: what does not say which gets the one retry too — Chrome's "Failed to fetch" for a DNS or TLS error (webNavigation.onErrorOccurred
 * would tell them apart, for one more permission), a tab lost to a download explainDownload could not name (it could name more than JSON, CSV, XML).
 */
const TRANSIENT = /ECONNRESET|ETIMEDOUT|socket hang up|temporarily unavailable|HTTP 502|HTTP 503|HTTP 504|Failed to fetch|signal timed out|the browser showed an error page|navigation did not start|No tab with id|tab was closed|Tabs cannot be edited right now|Receiving end does not exist|message channel (?:is )?closed|with ID \d+ (?:was removed|is not ready)|the page did not settle|extension disconnected|the browser stayed busy|too many concurrent runs|daemon restarted during the run|join it with a later call/;

/** By the HTTP status alone. */
const byStatus = (s: number): Reason => (s === 404 || s === 410 ? "not_found" : s === 401 ? "login_required" : s === 408 ? "timeout" : s === 429 ? "rate_limited" : "http_error");

/**
 * What Hasat itself says at the start of an error — never a site's text, which only ever comes after it (a json error's "HTTP nnn: <body>",
 * a list's "<url>: "): robots.txt, the site-down probe, blocked:<category>, the captcha solver, json's Retry-After and breaker, a 429 / 503
 * still answered after the retries, a Shopify store's 429, a page that did not load in time, a document instead of a page.
 */
function ownReason(text: string): Reason | undefined {
  const t = cause(text);
  if (/^\S+ did not answer \(robots\.txt: /.test(t) && t.includes(SITE_DOWN)) return "site_unreachable";
  if (t.startsWith("robots.txt unreachable")) return "robots_unreachable";
  if (/^(?:robots\.txt disallows |\S+'s robots\.txt disallows )/.test(t)) return "robots_disallowed";
  const blocked = /^blocked:(\w+)/.exec(t)?.[1];
  if (blocked) return blocked === "login_required" ? "login_required" : BOT_CHECKS.has(blocked) ? "waf_challenge" : OVERLAYS.has(blocked) ? "error" : "captcha";
  if (t.startsWith("captcha solver")) return "captcha";
  if (ASKED.test(t) || /^stopped: \S+ kept answering (?:429|503) — /.test(t) || /^HTTP (?:429|503) after \d+ tries/.test(t) || /^rate limited by \S+ \(HTTP 429\)/.test(t)) return "rate_limited";
  if (/^page load timeout|^network\b[^:]*: .*(?:timed out|due to timeout)/.test(t)) return "timeout";
  if (/^(?:\S+: )?this URL returns (?:JSON|CSV|XML)\b/.test(t)) return "unsupported_format";
  return undefined;
}

/**
 * The code of a failure's text — a row's _error, a run's error: Hasat's own words at its start (ownReason), else the HTTP status (the one
 * the text starts with, else the row's _http_status: a list URL's row carries its first page's, its error may be a later page's), else a
 * page that hung (timeout), a call to change (error) or a page without the list (empty), else the row's _status; anything else is error.
 * A site's text never picks it.
 */
export function failureReason(text: string, http?: number, status?: string): Reason {
  const own = ownReason(text);
  if (own) return own;
  const s = leadingHttp(text) || http || 0;
  if (s >= 400) return byStatus(s);
  if (/^page did not answer "/.test(cause(text))) return "timeout"; // a page that hung: after its status, an error page's is the cause
  if (/ matched nothing on /.test(text)) return "no_match"; // an explicit item css that selected no element
  if (FIX_CALL.test(text)) return "error";
  if (NO_LIST.test(text)) return "empty";
  if (status === "robots_disallowed" || status === "unsupported_format" || status === "empty" || status === "http_error") return status;
  return status === "blocked" ? "captcha" : "error";
}

/**
 * What the page itself showed beyond its status, for a row that is not ok: AWS WAF's check still there, or a whole title of a known challenge
 * or block page (pageBlocked) — undefined when the error already says why in Hasat's own words, or the page shows none of it. pageRow carries
 * it as the row's _reason (the daemon keeps it): the daemon sees the status, not the title.
 */
export function pageFactsReason(p: PageFacts, error = ""): Reason | undefined {
  if (ownReason(error) || !(p.challenge || (blockTitle(p.title) && pageBlocked(p)))) return undefined;
  return pageReason(p);
}

/**
 * A row's _reason and _next when it is ours and not ok: a _status other than ok (images: an _error, its failed pages have no _status), but
 * not json's first item of a CSV read with a caveat. The _reason the row carries (pageRow: what the page showed) is kept; else by its
 * _error; without one (empty, partial) a sign-in wall is login_required, little or no content empty, anything else error.
 */
export function rowReason(row: Row, ctx: ReasonContext = {}): { _reason: Reason; _next: string } | undefined {
  const status = cellText(row._status);
  const error = cellText(row._error);
  if (status ? !NOT_OK.has(status as RowStatus) : !(ctx.mode === "images" && error)) return undefined;
  if (ctx.mode === "json" && status === "partial" && !error) return undefined;
  const http = Number(row._http_status) || undefined;
  const text = error || cellText(row._warning);
  const given = cellText(row._reason);
  const reason: Reason = isReason(given)
    ? given
    : error
      ? failureReason(error, http, status)
      : /^pagination stopped at a sign-in wall/.test(text)
        ? "login_required"
        : status === "partial" && !/little text|main text is/.test(text)
          ? "error"
          : "empty";
  return { _reason: reason, _next: nextStep(reason, { ...ctx, http, text }) };
}

/**
 * What a page detect_lists or capture_api read was, when it is no content: a document, AWS WAF's check, a captcha still guarding it, then (pageBlocked)
 * as blockedAdvice reads it — a missing page and a rate limit by their status, then a challenge page, then the status; a block page's title with
 * no status (from the cache) is a refusal; a sign-in wall on a page that loaded. undefined when the page looks fine.
 */
export function pageReason(p: PageFacts): Reason | undefined {
  if (structuredNote(p.contentType, p.sniffed)) return "unsupported_format";
  if (p.challenge) return "waf_challenge";
  const s = p.status ?? 0;
  if (p.captcha && s !== 404 && s !== 410 && s !== 429) return BOT_CHECKS.has(p.captcha) ? "waf_challenge" : "captcha";
  if (!pageBlocked(p)) return p.wall ? "login_required" : undefined;
  const code = s >= 400 ? byStatus(s) : "http_error";
  return code !== "not_found" && code !== "rate_limited" && blockTitle(p.title)?.kind === "challenge" ? "waf_challenge" : code;
}

const CONSENT = "with the user's consent";
const CHROME = 'browser: "chrome" (their own Chrome)';
const ROBOTS = "respect_robots: false with robots_reason only if the user gives permission";

/** The safe next step for a code, at most 200 characters (a cell is never cut); http and text (the error or warning) make it concrete. */
export function nextStep(reason: Reason, c: ReasonContext & { http?: number; text?: string } = {}): string {
  const own = c.browser === "chrome";
  const text = c.text ?? "";
  const s = leadingHttp(text) || c.http || 0; // as failureReason reads it
  // the page that failed, when the error names it; json's "HTTP nnn: " is followed by the site's body
  const url = c.mode !== "json" && NAMED.test(cause(text)) ? "the page the error names" : "the URL";
  switch (reason) {
    case "robots_disallowed":
      return `robots.txt disallows this page: skip it; ${ROBOTS}`;
    case "robots_unreachable":
      return `robots.txt did not answer (often a short outage): retry in a minute; ${ROBOTS}`;
    case "site_unreachable":
      return "the site answered nothing (down, or blocking this network): retry later; if you know it is up, respect_robots: false with robots_reason, only with the user's permission";
    case "waf_challenge":
      if (c.mode === "json") return `a fetch cannot pass the bot check: open a page of the site first (scrape mode text on it), then retry; or, ${CONSENT}, browser: "chrome"`;
      return own ? "the bot check did not let the user's Chrome through either: ask the user to open the page there once, then retry later" : `a bot check did not let this browser through: retry later, or ${CONSENT} use ${CHROME}`;
    case "captcha":
      if (text.startsWith("captcha solver"))
        return own ? "the captcha solver failed (each try spends solver credit): tell the user; they can solve it in their Chrome" : `the captcha solver failed (each try spends solver credit): tell the user; ${CONSENT}, ${CHROME} lets them solve it`;
      return own ? "a captcha needs a person: ask the user to solve it in their Chrome, then retry" : `a captcha needs a person: ${CONSENT}, rerun with ${CHROME} and let them solve it`;
    case "login_required":
      return own ? "the site shows this only to a signed-in user: ask the user to sign in in their Chrome, then retry" : `the site shows this only to a signed-in user: ${CONSENT}, ${CHROME} or use_session: true`;
    case "rate_limited": {
      const wait = ASKED.exec(text)?.[1];
      return `the site rate limits: wait ${wait ? `${wait} s (its Retry-After)` : "a few minutes"}, then retry with a larger delay_ms or a lower concurrency`;
    }
    case "timeout":
      return "it did not load or answer in time: retry; a larger timeout_seconds (up to 120) helps a slow page";
    case "not_found":
      return `${url} does not exist (HTTP ${s === 410 ? 410 : 404}): check it`;
    case "http_error":
      if (s && s !== 403 && s !== 999) return s >= 500 ? `the server failed (HTTP ${s}): retry later` : `HTTP ${s}: check ${url} and its parameters`;
      return own ? `the site refused the user's Chrome too${s ? ` (HTTP ${s})` : ""}: ask the user to open the page there to see why` : `the site refused this browser${s ? ` (HTTP ${s})` : ""}: ${CONSENT}, try ${CHROME}`;
    case "empty":
      if (c.mode === "json") return "the response had no items to keep: check the URL's parameters, json.items_path and json.filter (_warning says which)";
      if (text.includes("scrape mode api")) return "the page embeds its data: run scrape mode api with the url_pattern and items_path given";
      if (c.mode === "capture") return `the page showed little: capture again with actions (scroll, click, wait); a sign-in page needs browser: "chrome", ${CONSENT}`;
      if (c.mode === "detect") return "the page loaded without a list: capture_api shows the data it loads as JSON; scrape mode text reads it as text";
      if (c.mode === "list") return "no list on the page: check the URL; detect_lists shows its lists, capture_api the data it loads as JSON";
      if (c.mode === "maps") return "the place did not load (or Google showed a captcha): wait a few minutes, then run the failed places again";
      return `the page loaded without the data: check the URL; a sign-in or paywall page needs ${CHROME}, ${CONSENT}`;
    case "unsupported_format":
      return c.mode === "json" ? "not a JSON, CSV or XML document (or too large for json mode): read the page with scrape mode text or details" : "the URL is a JSON, CSV or XML document: read it with scrape mode json";
    case "no_match":
      return "the item selector matched nothing on this page: check it; detect_lists shows the lists the page does have";
    case "error": {
      if (text.includes("list has other columns")) return "this page has another layout than the first page: scrape it on its own (detect_lists on it, then scrape with its item)";
      const overlay = /^blocked:(\w+)/.exec(text)?.[1];
      if (overlay && OVERLAYS.has(overlay)) return `the run's unblocker is set to fail pages showing the ${overlay} overlay: ask the user before setting unblocker {${overlay}: "warn"}`;
      if (FIX_CALL.test(text)) return "the call needs a change, not a retry: do what the error says";
      if (/https to http/i.test(text)) return "the page redirected from https to http, which Chromium will not show: open the http URL";
      if (TRANSIENT.test(text)) return "see the error: retry once; if it fails again, tell the user what it says";
      return "see the error and tell the user what it says";
    }
  }
}
