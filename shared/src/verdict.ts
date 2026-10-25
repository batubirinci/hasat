import type { Endpoint, Instance } from "./protocol";

export type Verdict = "api_has_content" | "embedded_has_content" | "page_blocked" | "response_skipped" | "endpoint_error" | "content_in_dom" | "no_content_seen";
/** What the extension saw of a loaded document: its HTTP status (absent for a page served from cache), title and content type; challenge = it is still a bot check that should have passed by itself (AWS WAF's). */
export type PageFacts = { status?: number; title?: string; contentType?: string; sniffed?: "XML"; challenge?: "waf_challenge" };
/** Responses the page got that capture_api did not keep; largest = the URL of the biggest one over 1 MB. */
export type Skipped = { too_large: number; not_json: number; largest?: string };

// ponytail: thresholds from the fixture site and one research session — tune them on real pages
const ITEMS = 3;
const MATCH = 0.5;
const DOM_WORDS = 150;
const WEAK = 0.3; // a list the page barely shows (a provider filter) loses to a response too big to keep
/**
 * The whole title of a block or challenge page, as the protection services write it, optionally ending in . ! … and ONE ` | vendor` / ` - vendor`
 * of the known vendors: a page that only starts with these words (an article, a story, "Access denied - The Hindu") is not one. challenge =
 * a page that asks to be passed (Cloudflare, Amazon, DataDome, Imperva, Anubis…); refused = a page that says no (Akamai, nginx, F5, HUMAN, CloudFront…).
 * Each phrase is printed as Hasat spells it, never as the page does. ponytail: the English titles only — Cloudflare translates its title, and
 * those pages answer 403 or 503, which the status check catches.
 */
const VENDORS = "cloudflare|imperva|akamai|nginx|apache|incapsula|sucuri|datadome|perimeterx";
const BLOCK_TITLES: { re: RegExp; phrase: string; kind: "challenge" | "refused" }[] = (
  [
    ["just a moment", "Just a moment", "challenge"],
    ["attention required", "Attention Required", "challenge"],
    ["robot check", "Robot Check", "challenge"],
    ["robot or human\\?", "Robot or human?", "challenge"],
    ["making sure you['’]re not a bot", "Making sure you're not a bot", "challenge"],
    ["please wait", "Please Wait", "challenge"],
    ["pardon our interruption", "Pardon Our Interruption", "challenge"],
    ["access denied(?:\\s*\\|\\s*[\\w.-]+ used cloudflare to restrict access)?", "Access Denied", "refused"],
    ["403 forbidden", "403 Forbidden", "refused"],
    ["request rejected", "Request Rejected", "refused"],
    ["access to this page has been denied", "Access to this page has been denied", "refused"],
    ["error: the request could not be satisfied", "ERROR: The request could not be satisfied", "refused"],
    ["request blocked", "Request blocked", "refused"],
    ["you have been blocked", "You have been blocked", "refused"],
    ["error 1020", "Error 1020", "refused"],
  ] as const
).map(([src, phrase, kind]) => ({ re: new RegExp(`^\\s*${src}\\s*(?:\\.{1,3}|…|!)?(?:\\s*[|\\-–—]\\s*(?:${VENDORS}))?\\s*$`, "i"), phrase, kind }));
/** The known block-page title a title is (its phrase as Hasat spells it, and its class), or undefined: the page's own text is never passed on. */
export const blockTitle = (title = ""): { phrase: string; kind: "challenge" | "refused" } | undefined => BLOCK_TITLES.find((b) => b.re.test(title));
/**
 * The document answered an error (HTTP ≥ 400), or its whole title is a known block page's: what Hasat read is not the page's content. On a page
 * that loaded (a 2xx / 3xx status) only a challenge title counts — "Access Denied" is then that page's own title; with no status (a cached page) any does.
 */
export function pageBlocked(p: PageFacts): boolean {
  if ((p.status ?? 0) >= 400 || p.challenge) return true;
  const b = blockTitle(p.title);
  return !!b && (p.status === undefined || b.kind === "challenge");
}

/**
 * What an error page means and the way out, for detect_lists (an error page's lists, or none) and capture_api (page_blocked): the status,
 * who answered (a refusal, a missing page, a rate limit, a failing server, a challenge page) and what to do; browser = the one that read
 * the page. Only the status and a known block page's phrase are printed — never the page's own title.
 */
export function blockedAdvice(p: PageFacts, browser?: Instance): string {
  const s = p.status ?? 0;
  const t = blockTitle(p.title);
  const titled = t ? ` (titled "${t.phrase}")` : "";
  const was = s >= 400 ? `the page answered HTTP ${s}${titled}` : `the page looks like a ${t?.kind === "refused" ? "block" : "block or challenge"} page${titled}`;
  const way =
    browser === "chrome"
      ? "this was already the user's own Chrome: open the page there to see whether it needs a login or a captcha"
      : 'try browser "chrome" (the user\'s own Chrome, which sites usually let in)';
  const status = "scrape mode text or details on the URL reports the status as _http_status; respect_robots is about robots.txt and does not change it";
  if (p.challenge)
    return `the page is still the site's bot check (AWS WAF), not the content: it did not let this browser through — ${browser === "chrome" ? "this was already the user's own Chrome: open the page there once (it passes the check) and try again later" : 'try browser "chrome" (the user\'s own Chrome, which may already have passed it) or try again later'}`;
  if (s === 404 || s === 410) return `${was}: the URL does not exist — check it`;
  if (s === 429) return `${was}: the site rate limits this browser — wait (the Retry-After of its answer says how long) and try again, with a larger delay_ms`;
  if (t?.kind === "challenge") return `${was}: a bot-protection challenge, not the content — ${way}. ${status}`;
  if (s >= 500) return `${was}: the server is failing — try again later`;
  if (s === 401 || s === 403 || t) return `${was}: the site refused this browser, so what was read is its error page, not the content — ${way}. ${status}`;
  return `${was}: what was read is an error page, not the content — check the URL; if the site blocks this browser, ${way}. ${status}`;
}
/** A page's error when AWS WAF's bot check (it gets a token and reloads the page by itself) was still the page after s seconds. */
export const wafBlocked = (s: number) =>
  `blocked:waf_challenge — the site's bot check (AWS WAF) did not let the browser through in ${s} s; try browser: "chrome" (your own Chrome, which may already have passed it) or try again later`;
const hasContent = (e: Endpoint) => e.item_count >= ITEMS || (e.page_text_match ?? 0) >= MATCH;
/**
 * How much a response looks like the page's content, for best-first order (capture_api's endpoints and its verdict alike): a list the page
 * shows (page_text_match ≥ 0.3) always comes before one it does not — a consent manager's rules or sponsored items with many entries never
 * beat the page's own list — then the match, a list of ≥ 3 items, the item count. ponytail: hand weights from Dribbble and the fixture site.
 */
export const contentRank = (e: Endpoint): number => {
  const m = e.page_text_match ?? 0;
  return (m >= WEAK ? 2 : 0) + m + (e.item_count >= ITEMS ? 0.5 : 0) + Math.min(e.item_count, 1000) / 10_000;
};

/**
 * What capture_api saw, in one word, and what to do next: the page's content came from an endpoint, is embedded in the
 * HTML as data, was in a response too big to keep (also when the lists kept match the page's text under 0.3: a 403 or 404 shell may still
 * have the real data in it), the document itself answered an error or is a block page (the content is not there: checked after the endpoints,
 * which a single-page app's catch-all 404 may still serve, and before the failing endpoint and the HTML text, which read the error page as
 * content), an endpoint failed (rate limited, 5xx), is in the HTML as text, or did not show at all. endpoints are the site's own (plumbing
 * hidden); endpoints and embedded data compete by contentRank (an endpoint wins a tie).
 */
export function captureVerdict(o: { endpoints: Endpoint[]; embedded: Endpoint[]; page_words: number; skipped: Skipped; page_status?: number; page_title?: string; page_challenge?: "waf_challenge"; browser?: Instance }): { verdict: Verdict; suggestion: string } {
  const big = o.skipped.too_large ? o.skipped.largest : undefined;
  const strong = (e: Endpoint) => hasContent(e) && !(big && (e.page_text_match ?? 0) < WEAK);
  const best = [...o.endpoints, ...o.embedded].filter(strong).sort((a, b) => contentRank(b) - contentRank(a))[0]; // a stable sort: endpoints first on a tie
  const api = best && !o.embedded.includes(best) ? best : undefined;
  if (api) return { verdict: "api_has_content", suggestion: `${api.url_pattern} carries the content (${api.item_count} items at ${api.items_path}): run its next_call` };
  const emb = best;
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
  const facts = { status: o.page_status, title: o.page_title, challenge: o.page_challenge };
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
