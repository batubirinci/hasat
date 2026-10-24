import type { Endpoint, Instance } from "./protocol";

export type Verdict = "api_has_content" | "embedded_has_content" | "page_blocked" | "response_skipped" | "endpoint_error" | "content_in_dom" | "no_content_seen";
/** What the extension saw of a loaded document: its HTTP status (absent for a page served from cache), title and content type. */
export type PageFacts = { status?: number; title?: string; contentType?: string };
/** Responses the page got that capture_api did not keep; largest = the URL of the biggest one over 1 MB. */
export type Skipped = { too_large: number; not_json: number; largest?: string };

// ponytail: thresholds from the fixture site and one research session — tune them on real pages
const ITEMS = 3;
const MATCH = 0.5;
const DOM_WORDS = 150;
const WEAK = 0.3; // a list the page barely shows (a provider filter) loses to a response too big to keep
// The whole title of a block or challenge page (Cloudflare, Akamai, Imperva, DataDome…), optionally ending in . ! … : a page that only starts
// with these words (an article, a story, "Access denied - The Hindu") is not one. Each phrase is printed as Hasat spells it, never as the page does.
const BLOCK_TITLES: [RegExp, string][] = [
  [/access denied(?:\s*\|\s*[\w.-]+ used cloudflare to restrict access)?/, "Access Denied"],
  [/just a moment/, "Just a moment"],
  [/attention required(?:!?\s*\|\s*cloudflare)?/, "Attention Required"],
  [/you have been blocked/, "You have been blocked"],
  [/request blocked/, "Request blocked"],
  [/pardon our interruption/, "Pardon Our Interruption"],
  [/403 forbidden/, "403 Forbidden"],
  [/error 1020/, "Error 1020"],
];
/** The known block-page phrase a title is, or undefined: the page's own text is never passed on. */
export const blockPhrase = (title = ""): string | undefined => BLOCK_TITLES.find(([re]) => new RegExp(`^\\s*${re.source}\\s*(?:\\.{1,3}|…|!)?\\s*$`, "i").test(title))?.[1];
/** The document answered an error (HTTP ≥ 400), or its whole title is a known block page's: what Hasat read is not the page's content. */
export const pageBlocked = (p: PageFacts) => (p.status ?? 0) >= 400 || !!blockPhrase(p.title);

/**
 * What an error page means and the way out, for detect_lists (an error page's lists, or none) and capture_api (page_blocked): the status,
 * who answered (a refusal, a missing page, a rate limit, a failing server, a challenge page) and what to do; browser = the one that read
 * the page. Only the status and a known block page's phrase are printed — never the page's own title.
 */
export function blockedAdvice(p: PageFacts, browser?: Instance): string {
  const s = p.status ?? 0;
  const phrase = blockPhrase(p.title);
  const titled = phrase ? ` (titled "${phrase}")` : "";
  const was = s >= 400 ? `the page answered HTTP ${s}${titled}` : `the page looks like a block or challenge page${titled}`;
  const way =
    browser === "chrome"
      ? "this was already the user's own Chrome: open the page there to see whether it needs a login or a captcha"
      : 'try browser "chrome" (the user\'s own Chrome, which sites usually let in)';
  const status = "scrape mode text or details on the URL reports the status as _http_status; respect_robots is about robots.txt and does not change it";
  if (s === 404 || s === 410) return `${was}: the URL does not exist — check it`;
  if (s === 429) return `${was}: the site rate limits this browser — wait (the Retry-After of its answer says how long) and try again, with a larger delay_ms`;
  if (s >= 500 && !phrase) return `${was}: the server is failing — try again later`;
  if (phrase) return `${was}: a bot-protection challenge, not the content — ${way}. ${status}`;
  if (s === 401 || s === 403) return `${was}: the site refused this browser, so what was read is its error page, not the content — ${way}. ${status}`;
  return `${was}: what was read is an error page, not the content — check the URL; if the site blocks this browser, ${way}. ${status}`;
}
const hasContent = (e: Endpoint) => e.item_count >= ITEMS || (e.page_text_match ?? 0) >= MATCH;

/**
 * What capture_api saw, in one word, and what to do next: the page's content came from an endpoint, is embedded in the
 * HTML as data, was in a response too big to keep (also when the lists kept match the page's text under 0.3: a 403 or 404 shell may still
 * have the real data in it), the document itself answered an error or is a block page (the content is not there: checked after the endpoints,
 * which a single-page app's catch-all 404 may still serve, and before the failing endpoint and the HTML text, which read the error page as
 * content), an endpoint failed (rate limited, 5xx), is in the HTML as text, or did not show at all. endpoints are the site's own (plumbing
 * hidden), best first.
 */
export function captureVerdict(o: { endpoints: Endpoint[]; embedded: Endpoint[]; page_words: number; skipped: Skipped; page_status?: number; page_title?: string; browser?: Instance }): { verdict: Verdict; suggestion: string } {
  const big = o.skipped.too_large ? o.skipped.largest : undefined;
  const strong = (e: Endpoint) => hasContent(e) && !(big && (e.page_text_match ?? 0) < WEAK);
  const api = o.endpoints.find(strong);
  if (api) return { verdict: "api_has_content", suggestion: `${api.url_pattern} carries the content (${api.item_count} items at ${api.items_path}): run its next_call` };
  const emb = o.embedded.find(strong);
  if (emb)
    return {
      verdict: "embedded_has_content",
      suggestion: `the data is embedded in the page: ${emb.url_pattern} holds ${emb.item_count} items at ${emb.items_path} — run its next_call (scrape mode api with that url_pattern)`,
    };
  if (big) {
    const weak = [...o.endpoints, ...o.embedded].find(hasContent);
    return {
      verdict: "response_skipped",
      suggestion: `a response over 1 MB was not kept (${o.skipped.too_large}); the page's content is likely there — run skipped.next_call (scrape mode json with url "${big}", max_items 20)${weak ? `; ${weak.url_pattern} (${weak.item_count} items) matches the page's text only ${weak.page_text_match ?? 0}` : ""}`,
    };
  }
  const facts = { status: o.page_status, title: o.page_title };
  if (pageBlocked(facts)) return { verdict: "page_blocked", suggestion: blockedAdvice(facts, o.browser) };
  const failing = o.endpoints.find((e) => e.status === 429 || e.status >= 500);
  if (failing)
    return {
      verdict: "endpoint_error",
      suggestion: `${failing.url_pattern} answered HTTP ${failing.status}${failing.status === 429 ? " (rate limited)" : ""} on this load — capture again after a wait, or read it with mode json (it retries 429 / 5xx, honouring Retry-After)`,
    };
  if (o.page_words >= DOM_WORDS) return { verdict: "content_in_dom", suggestion: "the content is in the HTML, not in a JSON response: use detect_lists and scrape mode list, text or details" };
  return { verdict: "no_content_seen", suggestion: "the page showed little: try actions scroll / click / wait, or browser chrome if it needs a login" };
}
