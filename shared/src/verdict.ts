import type { Endpoint, Instance } from "./protocol";
import type { Reason } from "./reason";
import type { RowStatus } from "./status";

export type Verdict = "api_has_content" | "embedded_has_content" | "page_blocked" | "response_skipped" | "endpoint_error" | "content_in_dom" | "no_content_seen";
/**
 * What the extension saw of a loaded document: its HTTP status (absent for a page served from cache), title and content type; challenge = it is
 * still a bot check that should have passed by itself (AWS WAF's); captcha = the category of a captcha still guarding it after the wait
 * (recaptcha_v2, hcaptcha, cloudflare_turnstile, datadome, custom_captcha…); wall = it shows a sign-in wall.
 */
export type PageFacts = { status?: number; title?: string; contentType?: string; sniffed?: "XML"; challenge?: "waf_challenge"; captcha?: string; wall?: true };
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
const VENDORS = "cloudflare|imperva|akamai|nginx|apache|incapsula|sucuri|datadome|perimeterx|ddos-guard|fastly|cloudfront|aws waf";
const BLOCK_TITLES: { re: RegExp; phrase: string; kind: "challenge" | "refused" }[] = (
  [
    // English challenges
    ["just a moment", "Just a moment", "challenge"],
    ["attention required", "Attention Required", "challenge"],
    ["robot check", "Robot Check", "challenge"],
    ["robot or human\\?", "Robot or human?", "challenge"],
    ["making sure you['’]re not a bot", "Making sure you're not a bot", "challenge"],
    ["please wait", "Please Wait", "challenge"],
    ["pardon our interruption", "Pardon Our Interruption", "challenge"],
    ["human verification", "Human Verification", "challenge"],
    ["verify you are human", "Verify you are human", "challenge"],
    ["verify you are a human", "Verify you are a human", "challenge"],
    ["confirm you are human", "Confirm you are human", "challenge"],
    ["it needs a human touch", "It needs a human touch", "challenge"],
    ["checking your browser", "Checking your browser", "challenge"],
    ["security check", "Security Check", "challenge"],
    ["security verification", "Security Verification", "challenge"],
    ["bot verification", "Bot Verification", "challenge"],
    ["bot check", "Bot Check", "challenge"],
    // Turkish challenges
    ["bir dakika(?:\\s+lütfen)?", "Bir dakika", "challenge"],
    ["bir saniye(?:\\s+lütfen)?", "Bir saniye", "challenge"],
    ["lütfen bekleyin(?:iz)?", "Lütfen bekleyin", "challenge"],
    ["güvenlik kontrolü", "Güvenlik kontrolü", "challenge"],
    ["güvenlik doğrulaması(?:\\s+gerekiyor)?", "Güvenlik doğrulaması", "challenge"],
    ["bot doğrulaması(?:\\s+gerekiyor)?", "Bot doğrulaması", "challenge"],
    ["robot doğrulaması(?:\\s+gerekiyor)?", "Robot doğrulaması", "challenge"],
    ["insan olduğunuzu doğrulayın", "İnsan olduğunuzu doğrulayın", "challenge"],
    // German challenges
    ["einen moment(?:,?\\s+bitte)?", "Einen Moment, bitte", "challenge"],
    ["einen augenblick(?:,?\\s+bitte)?", "Einen Augenblick, bitte", "challenge"],
    ["bitte warten", "Bitte warten", "challenge"],
    ["sicherheits(?:über)?prüfung", "Sicherheitsprüfung", "challenge"],
    ["bot[-\\s]?prüfung", "Bot-Prüfung", "challenge"],
    ["menschliche\\s+überprüfung", "Menschliche Überprüfung", "challenge"],
    // French challenges
    ["un instant(?:,?\\s+veuillez patienter)?", "Un instant", "challenge"],
    ["un moment", "Un moment", "challenge"],
    ["veuillez patienter", "Veuillez patienter", "challenge"],
    ["vérification de sécurité", "Vérification de sécurité", "challenge"],
    ["vérification (?:anti[-\\s]?bot|humaine)", "Vérification de sécurité", "challenge"],
    ["attention requise", "Attention requise", "challenge"],
    // Spanish challenges
    ["un momento(?:,?\\s+por favor)?", "Un momento", "challenge"],
    ["por favor,?\\s+espere", "Por favor espere", "challenge"],
    ["verificación de seguridad", "Verificación de seguridad", "challenge"],
    ["verificación (?:de bot|humana)", "Verificación de seguridad", "challenge"],
    ["atención requerida", "Atención requerida", "challenge"],
    // Japanese challenges
    ["しばらくお待ちください", "しばらくお待ちください", "challenge"],
    ["少々お待ちください", "少々お待ちください", "challenge"],
    ["セキュリティチェック", "セキュリティチェック", "challenge"],
    ["セキュリティ確認", "セキュリティ確認", "challenge"],
    ["ボット確認", "ボット確認", "challenge"],
    ["人間であることを確認しています", "人間であることを確認しています", "challenge"],
    // English refusals
    ["access denied(?:\\s*\\|\\s*[\\w.-]+ used cloudflare to restrict access)?", "Access Denied", "refused"],
    ["403 forbidden", "403 Forbidden", "refused"],
    ["request rejected", "Request Rejected", "refused"],
    ["access to this page has been denied", "Access to this page has been denied", "refused"],
    ["error: the request could not be satisfied", "ERROR: The request could not be satisfied", "refused"],
    ["request blocked", "Request blocked", "refused"],
    ["you have been blocked", "You have been blocked", "refused"],
    ["error 1020", "Error 1020", "refused"],
    // Turkish refusals
    ["erişim engellendi", "Erişim engellendi", "refused"],
    ["erişim reddedildi", "Erişim reddedildi", "refused"],
    ["istek reddedildi", "İstek reddedildi", "refused"],
    ["engellendiniz", "Engellendiniz", "refused"],
    // German refusals
    ["zugriff verweigert", "Zugriff verweigert", "refused"],
    ["zugang verweigert", "Zugang verweigert", "refused"],
    ["anfrage abgelehnt", "Anfrage abgelehnt", "refused"],
    ["sie wurden blockiert", "Sie wurden blockiert", "refused"],
    // French refusals
    ["accès refusé", "Accès refusé", "refused"],
    ["accès interdit", "Accès interdit", "refused"],
    ["requête rejetée", "Requête rejetée", "refused"],
    ["vous avez été bloqué", "Vous avez été bloqué", "refused"],
    // Spanish refusals
    ["acceso denegado", "Acceso denegado", "refused"],
    ["solicitud rechazada", "Solicitud rechazada", "refused"],
    ["has sido bloqueado", "Has sido bloqueado", "refused"],
    ["se ha denegado el acceso", "Se ha denegado el acceso", "refused"],
    // Japanese refusals
    ["アクセスが拒否されました", "アクセスが拒否されました", "refused"],
    ["アクセス拒否", "アクセス拒否", "refused"],
    ["アクセスがブロックされました", "アクセスがブロックされました", "refused"],
    ["リクエストが拒否されました", "リクエストが拒否されました", "refused"],
  ] as const
).map(([src, phrase, kind]) => ({ re: new RegExp(`^\\s*${src}\\s*(?:\\.{1,3}|…|!|。)?(?:\\s*[|\\-–—]\\s*(?:${VENDORS}))?\\s*$`, "i"), phrase, kind }));
const VENDOR_ONLY_RE = new RegExp(`^\\s*(?:${VENDORS})\\s*$`, "i");
const COMPOUND_TITLE_SPLIT_RE = /\s+(?:—|–|-|\||:|\/)\s+|\s*[—–]\s*/;

/**
 * The known block-page title a title is (its phrase as Hasat spells it, and its class), or undefined:
 * the page's own text is never passed on. Supports compound titles where every segment is a known
 * block/challenge phrase or protection vendor (e.g. "Bot doğrulaması gerekiyor — Erişim engellendi",
 * "Sicherheitsprüfung — Zugriff verweigert", "アクセスが拒否されました — ボット確認") without matching
 * articles like "Access denied - The Hindu".
 */
export function blockTitle(title = ""): { phrase: string; kind: "challenge" | "refused" } | undefined {
  const direct = BLOCK_TITLES.find((b) => b.re.test(title));
  if (direct) return direct;
  const parts = title
    .split(COMPOUND_TITLE_SPLIT_RE)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 2 || parts.length > 3) return undefined;
  const matched: { phrase: string; kind: "challenge" | "refused" }[] = [];
  for (const part of parts) {
    const hit = BLOCK_TITLES.find((b) => b.re.test(part));
    if (hit) {
      matched.push(hit);
    } else if (!VENDOR_ONLY_RE.test(part)) {
      return undefined;
    }
  }
  if (!matched.length) return undefined;
  return matched.find((m) => m.kind === "challenge") ?? matched[0];
}
/**
 * The document answered an error (HTTP ≥ 400), or its whole title is a known block page's: what Hasat read is not the page's content. On a page
 * that loaded (a 2xx / 3xx status) only a challenge title counts — "Access Denied" is then that page's own title; with no status (a cached page) any does.
 */
export function pageBlocked(p: PageFacts): boolean {
  if ((p.status ?? 0) >= 400 || p.challenge || p.captcha) return true;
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
  if (p.captcha && s !== 429)
    return `the page is guarded by a captcha (${/^[a-z0-9_]{1,40}$/.test(p.captcha) ? p.captcha : "unknown"}), not the content: it needs a person — ${browser === "chrome" ? "this was already the user's own Chrome: ask the user to solve it there, then try again" : 'with the user\'s consent, try browser "chrome" (the user\'s own Chrome), where they can solve it'}`;
  if (s === 429) return `${was}: the site rate limits this browser — wait (the Retry-After of its answer says how long) and try again, with a larger delay_ms`;
  if (t?.kind === "challenge") return `${was}: a bot-protection challenge, not the content — ${way}. ${status}`;
  if (s >= 500) return `${was}: the server is failing — try again later`;
  if (s === 401 || s === 403 || t) return `${was}: the site refused this browser, so what was read is its error page, not the content — ${way}. ${status}`;
  return `${was}: what was read is an error page, not the content — check the URL; if the site blocks this browser, ${way}. ${status}`;
}
/** A page's error when AWS WAF's bot check (it gets a token and reloads the page by itself) was still the page after s seconds. */
export const wafBlocked = (s: number) =>
  `blocked:waf_challenge — the site's bot check (AWS WAF) did not let the browser through in ${s} s; try browser: "chrome" (your own Chrome, which may already have passed it) or try again later`;
/** A page's error when it is AWS WAF's CAPTCHA page: never waited for, a person solves it. */
export const WAF_CAPTCHA = `blocked:custom_captcha — the site's bot check (an AWS WAF CAPTCHA) needs a person — browser: "chrome" lets the user solve it`;
const hasContent = (e: Endpoint) => e.item_count >= ITEMS || (e.page_text_match ?? 0) >= MATCH;

/**
 * What capture_api saw, in one word, and what to do next: the page's content came from an endpoint, is embedded in the
 * HTML as data, was in a response too big to keep (also when the lists kept match the page's text under 0.3: a 403 or 404 shell may still
 * have the real data in it), the document itself answered an error or is a block page (the content is not there: checked after the endpoints,
 * which a single-page app's catch-all 404 may still serve, and before the failing endpoint and the HTML text, which read the error page as
 * content), an endpoint failed (rate limited, 5xx), is in the HTML as text, or did not show at all. endpoints are the site's own (plumbing
 * hidden), best first; an endpoint wins over embedded data unless no endpoint shows the page (all under 0.3) and an embedded list that
 * does is also longer than every endpoint list (Dribbble: its JSON-LD list of 48, 0.61–0.66, over 6 sponsored shots, 0.15): the match is
 * over a whole response, so an embedded blob's nav and i18n text count too, and a short embedded list keeps losing to the API.
 */
export function captureVerdict(o: { endpoints: Endpoint[]; embedded: Endpoint[]; page_words: number; skipped: Skipped; page_status?: number; page_title?: string; page_challenge?: "waf_challenge"; page_captcha?: string; browser?: Instance }): { verdict: Verdict; suggestion: string } {
  const big = o.skipped.too_large ? o.skipped.largest : undefined;
  const strong = (e: Endpoint) => hasContent(e) && !(big && (e.page_text_match ?? 0) < WEAK);
  const match = (e: Endpoint) => e.page_text_match ?? 0;
  const api = o.endpoints.find(strong);
  const most = Math.max(0, ...o.endpoints.filter(strong).map((e) => e.item_count));
  const shown = api && o.endpoints.every((e) => match(e) < WEAK) ? o.embedded.find((e) => strong(e) && match(e) >= WEAK && e.item_count > most) : undefined;
  if (api && !shown) return { verdict: "api_has_content", suggestion: `${api.url_pattern} carries the content (${api.item_count} items at ${api.items_path}): run its next_call` };
  const emb = shown ?? o.embedded.find(strong);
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
  const facts = { status: o.page_status, title: o.page_title, challenge: o.page_challenge, captcha: o.page_captcha };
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

export type HttpClassificationInput = {
  status: number;
  headers?: Record<string, string | string[] | undefined>;
  title?: string;
  bodySample?: string;
  visibleWords?: number;
  contentType?: string;
};

export type HttpClassification = {
  blocked: boolean;
  status: RowStatus;
  reason?: Reason;
  kind?: "waf_challenge" | "captcha" | "rate_limited" | "login_required" | "tls_refusal" | "http_error" | "not_found";
  retryAfterSeconds?: number;
  vendor?: string;
  escalateToBrowser?: boolean;
};

function headerValue(headers: Record<string, string | string[] | undefined> | undefined, name: string): string {
  if (!headers) return "";
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() !== want || v === undefined) continue;
    return Array.isArray(v) ? v.join(", ") : v;
  }
  return "";
}

/** Parse Retry-After header value (delta-seconds or HTTP-date) into non-negative seconds. */
export function parseRetryAfterSeconds(raw: string, nowMs = Date.now()): number | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  if (/^\d+$/.test(s)) return Number(s);
  const ts = Date.parse(s);
  if (!Number.isNaN(ts)) return Math.max(0, Math.ceil((ts - nowMs) / 1000));
  return undefined;
}

const CAPTCHA_WIDGET_RE =
  /class=["'][^"']*\b(?:g-recaptcha|h-captcha|cf-turnstile|px-captcha)\b|id=["']px-captcha["']|data-sitekey=["']|recaptcha\/api\.js|js\.hcaptcha\.com\/1\/api\.js|challenges\.cloudflare\.com\/turnstile|geo\.captcha-delivery\.com|captcha\.px-cdn\.net|\/px\/captcha|datadome\.co\/captcha/i;
const INTERSTITIAL_CAPTCHA_RE =
  /id=["']px-captcha["']|class=["'][^"']*\bpx-captcha\b|captcha\.px-cdn\.net|\/px\/captcha|geo\.captcha-delivery\.com|datadome\.co\/captcha/i;
const PX_SENSOR_RE = /\b_pxAppId\b|client\.px-cdn\.net|perimeterx\.net|humansecurity\.com/i;
const CF_CHALLENGE_BODY_RE =
  /id=["']cf-wrapper["']|class=["'][^"']*\bcf-browser-verification\b|id=["']challenge-stage["']|\/cdn-cgi\/challenge-platform\//i;
const AWS_WAF_BODY_RE = /awsWafCookieDomainList|awswaf\.com\/.*\/challenge\.js|x-amzn-waf/i;
const INCAPSULA_BODY_RE = /_Incapsula_Resource|incapsula\s+incident\s+id/i;
const DATADOME_BODY_RE = /dd\.datadome\.co|ct\.captcha-delivery\.com/i;
const TLS_REFUSAL_BODY_RE = /\b(?:error\s+1020|ja3|tls\s+fingerprint|automated\s+tls)\b/i;
const LOGIN_TITLE_RE =
  /^\s*(?:sign\s*in|log\s*in|login|oturum\s+aç|giriş\s+yap|anmelden|einloggen|connexion|se\s+connecter|iniciar\s+sesión|ログイン)(?:\s*[|\-–—:].{0,60})?\s*$/i;
const LOGIN_FORM_RE = /<input\b[^>]*type=["']password["'][^>]*>/i;
const STRONG_CHALLENGE_PHRASE_RE =
  /(?:press\s*(?:&amp;|&|and)\s*hold|it\s+needs\s+a\s+human\s+touch|verify\s+you\s+are\s+(?:a\s+)?human|confirm\s+you\s+are\s+(?:a\s+)?human|checking\s+your\s+browser|access\s+to\s+this\s+page\s+has\s+been\s+denied|suspicious\s+activity\s+(?:has\s+been\s+)?detected|enable\s+javascript\s+and\s+cookies\s+to\s+continue|performing\s+security\s+verification|pardon\s+our\s+interruption)/i;
const SOFT_BLOCK_PHRASE_RE =
  /(?:bot\s+doğrulaması|erişim\s+engellendi|erişim\s+reddedildi|güvenlik\s+doğrulaması|sicherheits(?:über)?prüfung|zugriff\s+verweigert|bot[-\s]?prüfung|アクセスが拒否|ボット確認|セキュリティチェック|vérification\s+de\s+sécurité|accès\s+refusé|verificación\s+de\s+seguridad|acceso\s+denegado|access\s+denied|request\s+blocked|bot\s+verification|human\s+verification|security\s+check|human\s+touch)/i;
const SOFT_BLOCK_CHALLENGE_CUE_RE =
  /(?:bot\s+doğrulaması|güvenlik\s+(?:duvarı|doğrulaması|kontrolü)|sicherheits(?:über)?prüfung|sicherheitsgründen|bot[-\s]?prüfung|überprüfung\s+ab|ボット確認|セキュリティ|captcha|waf|challenge|verify\s+you\s+are\s+(?:a\s+)?human|robot\s+check|press\s*(?:&amp;|&|and)\s*hold|human\s+touch|suspicious\s+activity)/i;

/**
 * Multi-lingual HTTP response classifier for direct HTTP & fast-engine fetches.
 * Distinguishes WAF JS challenges, CAPTCHA gates, 429 rate limits (with Retry-After),
 * TLS/JA3 403 refusals, 401/soft login walls, and 404/5xx errors without false positives
 * on technical articles that merely discuss HTTP 403, WAF, or CAPTCHA.
 *
 * HARD INVARIANT: Any HTTP status >= 400 NEVER returns `blocked: false` / `status: "ok"`.
 */
export function classifyHttpResponse(input: HttpClassificationInput): HttpClassification {
  const s = input.status;
  const body = input.bodySample ?? "";
  const title = input.title ?? "";
  const ct = (input.contentType ?? headerValue(input.headers, "content-type")).toLowerCase();
  const isHtml = !ct || ct.includes("html") || ct.includes("xhtml");
  const visibleWords =
    input.visibleWords ??
    body
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean).length;
  const isShortPage = visibleWords < 250;
  const isChallengeLength = visibleWords <= 350;

  // 1. Explicit protocol headers first (authoritative, never fooled by article prose)
  const retryAfter = parseRetryAfterSeconds(headerValue(input.headers, "retry-after"));
  if (s === 429) {
    return { blocked: true, status: "http_error", reason: "rate_limited", kind: "rate_limited", retryAfterSeconds: retryAfter };
  }
  if (s === 401) {
    return { blocked: true, status: "http_error", reason: "login_required", kind: "login_required" };
  }
  if (s === 404 || s === 410) {
    return { blocked: true, status: "http_error", reason: "not_found", kind: "not_found" };
  }

  const awsWaf = headerValue(input.headers, "x-amzn-waf-action").toLowerCase();
  if (awsWaf === "captcha") {
    return { blocked: true, status: "blocked", reason: "captcha", kind: "captcha", vendor: "aws_waf" };
  }
  if (awsWaf === "challenge" || ((s === 202 || s === 206) && isHtml && isChallengeLength && AWS_WAF_BODY_RE.test(body))) {
    return { blocked: true, status: "blocked", reason: "waf_challenge", kind: "waf_challenge", vendor: "aws_waf", escalateToBrowser: true };
  }

  const cfMitigated = headerValue(input.headers, "cf-mitigated").toLowerCase();
  if (cfMitigated === "challenge") {
    if (isHtml && isChallengeLength && CAPTCHA_WIDGET_RE.test(body)) {
      return { blocked: true, status: "blocked", reason: "captcha", kind: "captcha", vendor: "cloudflare" };
    }
    return { blocked: true, status: "blocked", reason: "waf_challenge", kind: "waf_challenge", vendor: "cloudflare", escalateToBrowser: true };
  }

  const blockReasonHeader = headerValue(input.headers, "x-block-reason").toLowerCase();
  if (s === 403 && /tls|ja3|fingerprint/i.test(blockReasonHeader)) {
    return { blocked: true, status: "http_error", reason: "http_error", kind: "tls_refusal" };
  }

  // 2. Error statuses >= 400: HARD INVARIANT — NEVER return ok regardless of body word count!
  if (s >= 400) {
    const bt = blockTitle(title);
    const hasPxChallenge = PX_SENSOR_RE.test(body) && STRONG_CHALLENGE_PHRASE_RE.test(body);
    if (isHtml && isChallengeLength && (INTERSTITIAL_CAPTCHA_RE.test(body) || CAPTCHA_WIDGET_RE.test(body) || hasPxChallenge)) {
      return { blocked: true, status: "blocked", reason: "captcha", kind: "captcha" };
    }
    if (
      isHtml &&
      isChallengeLength &&
      (CF_CHALLENGE_BODY_RE.test(body) ||
        AWS_WAF_BODY_RE.test(body) ||
        INCAPSULA_BODY_RE.test(body) ||
        DATADOME_BODY_RE.test(body) ||
        bt?.kind === "challenge")
    ) {
      return { blocked: true, status: "blocked", reason: "waf_challenge", kind: "waf_challenge", escalateToBrowser: true };
    }
    if (s === 403 && isHtml && isShortPage && TLS_REFUSAL_BODY_RE.test(body)) {
      return { blocked: true, status: "http_error", reason: "http_error", kind: "tls_refusal" };
    }
    if (isHtml && isChallengeLength && STRONG_CHALLENGE_PHRASE_RE.test(body)) {
      return { blocked: true, status: "blocked", reason: "waf_challenge", kind: "waf_challenge" };
    }
    if (s === 503 && retryAfter !== undefined) {
      return { blocked: true, status: "http_error", reason: "rate_limited", kind: "rate_limited", retryAfterSeconds: retryAfter };
    }
    return { blocked: true, status: "http_error", reason: "http_error", kind: "http_error" };
  }

  // 3. Soft-block checks on 2xx/3xx responses (strictly gated to prevent 0% FP on legitimate articles!)
  if (isHtml && isChallengeLength) {
    const bt = blockTitle(title);
    const hasStrongPhrase = STRONG_CHALLENGE_PHRASE_RE.test(body);
    const hasPxChallenge = PX_SENSOR_RE.test(body) && hasStrongPhrase;

    // Dedicated anti-bot interstitial CAPTCHA DOM/scripts (PerimeterX px-captcha, DataDome) or sensor+challenge copy
    if (INTERSTITIAL_CAPTCHA_RE.test(body) || hasPxChallenge) {
      return { blocked: true, status: "blocked", reason: "captcha", kind: "captcha" };
    }
    // Generic CAPTCHA widget (reCAPTCHA/hCaptcha/Turnstile): require block title, strong challenge phrase, or short page (< 120 words)
    if (CAPTCHA_WIDGET_RE.test(body) && (bt || hasStrongPhrase || visibleWords < 120)) {
      return { blocked: true, status: "blocked", reason: "captcha", kind: "captcha" };
    }
    // Structural WAF JS challenge pages (Cloudflare / AWS WAF / Incapsula / DataDome)
    if (CF_CHALLENGE_BODY_RE.test(body) || AWS_WAF_BODY_RE.test(body) || INCAPSULA_BODY_RE.test(body) || DATADOME_BODY_RE.test(body)) {
      return { blocked: true, status: "blocked", reason: "waf_challenge", kind: "waf_challenge", escalateToBrowser: true };
    }
    // Challenge title on short/medium block interstitial (e.g. "It needs a human touch", "Just a moment...", "Verify you are human")
    if (bt?.kind === "challenge" && (isShortPage || hasStrongPhrase)) {
      return { blocked: true, status: "blocked", reason: "waf_challenge", kind: "waf_challenge", escalateToBrowser: true };
    }
    // Refused title paired with explicit anti-bot challenge copy (up to 350 words; never fires on articles because blockTitle rejects non-vendor article titles!)
    if (bt?.kind === "refused" && hasStrongPhrase) {
      return { blocked: true, status: "blocked", reason: "waf_challenge", kind: "waf_challenge" };
    }
    // Thin HTTP 200 multi-lingual WAF/soft-block pages (strictly gated to visibleWords < 80 to guarantee 0% FP on real articles!)
    if (visibleWords < 80) {
      if (bt?.kind === "refused") {
        const isChallengeBody = SOFT_BLOCK_CHALLENGE_CUE_RE.test(body);
        return {
          blocked: true,
          status: "blocked",
          reason: isChallengeBody ? "waf_challenge" : "http_error",
          kind: isChallengeBody ? "waf_challenge" : "http_error",
          ...(isChallengeBody ? { escalateToBrowser: true } : {}),
        };
      }
      if (title && SOFT_BLOCK_PHRASE_RE.test(title) && SOFT_BLOCK_CHALLENGE_CUE_RE.test(body)) {
        return { blocked: true, status: "blocked", reason: "waf_challenge", kind: "waf_challenge", escalateToBrowser: true };
      }
    }
    if (LOGIN_TITLE_RE.test(title) && LOGIN_FORM_RE.test(body) && visibleWords < 150) {
      return { blocked: true, status: "blocked", reason: "login_required", kind: "login_required" };
    }
  }

  return { blocked: false, status: "ok" };
}
