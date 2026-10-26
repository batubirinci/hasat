import type { BlockerCategory, UnblockerPolicy } from "@hasat/shared";
import { isVisible } from "./autodetect";
import { DESTRUCTIVE, norm } from "./dom";
import { sleep } from "./pool";
import { visibleText } from "./structured";

export type CaptchaCategory = Extract<BlockerCategory, "cloudflare_turnstile" | "waf_challenge" | "recaptcha_v2" | "hcaptcha" | "recaptcha_v3" | "datadome" | "custom_captcha">;
/** A captcha that guards the page; the service worker decides (wait, solve or fail). vendor aws_waf: AWS WAF's CAPTCHA page (custom_captcha). */
export type Captcha = { category: CaptchaCategory; sitekey?: string; vendor?: "aws_waf" };
type Overlay = { category: Exclude<BlockerCategory, CaptchaCategory>; el: Element };

const CAPTCHAS: [CaptchaCategory, string][] = [
  ["datadome", 'iframe[src*="captcha-delivery.com"]'],
  ["cloudflare_turnstile", '.cf-turnstile, iframe[src*="challenges.cloudflare.com"], #challenge-form, #challenge-running, #cf-challenge-running'],
  ["hcaptcha", '.h-captcha, iframe[src*="hcaptcha.com"]'],
  ["recaptcha_v2", '.g-recaptcha, iframe[src*="recaptcha/api2/anchor"], iframe[src*="recaptcha/enterprise/anchor"]'],
];
// reCAPTCHA v3 and invisible v2 / hCaptcha only score or challenge on the site's own submit: never a blocker, never solved
const INVISIBLE = '.grecaptcha-badge, [data-size="invisible"]';
const CUSTOM = /verify (?:that )?you are (?:a )?human|are you a robot|unusual traffic|security check|enter the characters/i;
const CUSTOM_EL = 'img[src*="captcha" i], img[alt*="captcha" i], input[name*="captcha" i]'; // not the word: "protected by reCAPTCHA" footers
const OVERLAYS =
  '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open], #onetrust-banner-sdk, #CybotCookiebotDialog, #cookie-law-info-bar, .cc-window, #usercentrics-root, #didomi-host, .fc-consent-root, #qc-cmp2-container';
const TEXT: [Overlay["category"], RegExp][] = [
  ["consent_banner", /cookie|consent|gdpr|privacy (?:settings|preferences)|çerez|datenschutz/i],
  ["age_verification", /\b(?:1[89]|2[01]) ?\+|age (?:verification|gate)|are you (?:over|at least|of legal)|legal (?:drinking )?age|date of birth|years? old/i],
  ["country_chooser", /(?:choose|select) (?:your )?(?:country|region|location)|ship(?:ping)? to/i],
  ["newsletter_popup", /newsletter|subscribe|sign up for|join our (?:mailing )?list|off your first/i],
];
const CONTROLS = 'button, a, [role="button"], input[type="button"], input[type="submit"]';
const REJECT = /^(?:reject|decline|refuse|deny|disagree|ablehnen|refuser|rechazar|reddet)|\bonly (?:the )?(?:strictly )?(?:necessary|essential|required)|(?:necessary|essential|required) (?:cookies )?only|without (?:accepting|agreeing)/i;
const REJECT_LOOSE = /reject|decline|refuse|deny|disagree|necessary|essential|only required|ablehnen|notwendig|refuser|rechazar|reddet/i; // when no anchored phrase
const CONFIRM = /^(?:yes|enter|confirm|continue|ok|evet)\b|^(?:i am|i'm) (?:over|at least|\d\d)/i;
const UNSAFE = /\b(?:buy|pay|order|purchase|check ?out|subscribe|abonn)/i; // with DESTRUCTIVE: never clicked, whatever the overlay says
const CLOSE = /^(?:×|✕|✖|x|close|dismiss|no,? thanks|not now|maybe later|kapat)$/i;

const pageText = (doc: Document) => (doc.body ? visibleText(doc.body).replace(/\s+/g, " ") : ""); // scripts excluded
const textLength = (doc: Document) => pageText(doc).length;
const fixed = (el: Element) => el.ownerDocument.defaultView?.getComputedStyle(el).position === "fixed";
const inOverlay = (el: Element) => {
  for (let e: Element | null = el; e; e = e.parentElement) if (e.matches('[role="dialog"], [aria-modal="true"], dialog[open]') || fixed(e)) return true;
  return false;
};
// ponytail: a captcha guards the page when the page is short (a challenge page) or it sits in an overlay; a widget inside
// a contact form of a normal page is not a blocker. Tune the 1500 chars if challenge pages slip through.
const guards = (doc: Document, el: Element) => textLength(doc) < 1500 || inOverlay(el);

/** The document's HTTP status from its navigation entry (Chrome ≥ 109); undefined when unknown (a page from cache, jsdom). */
const statusOf = (doc: Document) => (doc.defaultView?.performance?.getEntriesByType?.("navigation")[0] as { responseStatus?: number } | undefined)?.responseStatus || undefined;
// AWS WAF: its script (token. / captcha. / edge.sdk.awswaf.com) or its integration call, on every page that uses it (AWS recommends the SDK on
// every page); only its own challenge and CAPTCHA pages also answer 202 / 405, set gokuProps / awsWafCookieDomainList or hold its container
const AWS_SCRIPT = 'script[src*=".awswaf.com/"]';
const AWS_CALL = /\b[aA]wsWafIntegration\b/;
const AWS_OWN = /\b(?:gokuProps|awsWafCookieDomainList)\b/;
/** Which of AWS WAF's own pages the document is: its challenge (gets a token and reloads by itself), its CAPTCHA (needs a person), or null. */
export function wafPage(doc: Document, status = statusOf(doc)): "challenge" | "captcha" | null {
  const inline = [...doc.querySelectorAll("script:not([src])")].map((s) => s.textContent ?? "");
  const aws = !!doc.querySelector(AWS_SCRIPT) || inline.some((t) => AWS_CALL.test(t));
  const own = status === 202 || status === 405 || inline.some((t) => AWS_OWN.test(t)) || !!doc.querySelector("#challenge-container, #captcha-container");
  if (!aws || !own || textLength(doc) >= 1500) return null;
  return doc.querySelector('#captcha-container, script[src*="captcha.awswaf.com/"]') ? "captcha" : "challenge";
}

function param(src: string, ...names: string[]): string | undefined {
  try {
    const u = new URL(src, "https://x.invalid");
    const all = new URLSearchParams(`${u.search.slice(1)}&${u.hash.slice(1)}`);
    for (const n of names) if (all.get(n)) return all.get(n)!;
  } catch {
    // not a URL
  }
  return undefined;
}

/** The first captcha that guards the page (reCAPTCHA / hCaptcha / Turnstile with its sitekey when found; AWS WAF's own pages). */
export function detectCaptcha(doc: Document, visible = isVisible, status = statusOf(doc)): Captcha | null {
  if (/^just a moment/i.test(doc.title)) return { category: "cloudflare_turnstile", sitekey: doc.querySelector(".cf-turnstile")?.getAttribute("data-sitekey") ?? undefined };
  const waf = wafPage(doc, status);
  if (waf) return waf === "challenge" ? { category: "waf_challenge" } : { category: "custom_captcha", vendor: "aws_waf" };
  for (const [category, sel] of CAPTCHAS) {
    const el = [...doc.querySelectorAll(sel)].find((e) => !e.closest(INVISIBLE) && param(e.getAttribute("src") ?? "", "size") !== "invisible" && visible(e) && guards(doc, e));
    if (!el) continue;
    const src = el.getAttribute("src") ?? "";
    const sitekey = el.getAttribute("data-sitekey") ?? doc.querySelector(`[data-sitekey]`)?.getAttribute("data-sitekey") ?? param(src, "k", "sitekey") ?? /\/(0x4[\w-]{10,})\//.exec(src)?.[1];
    return { category, ...(sitekey ? { sitekey } : {}) };
  }
  const text = pageText(doc);
  return text.length < 1500 && (CUSTOM.test(text) || [...doc.querySelectorAll(CUSTOM_EL)].some(visible)) ? { category: "custom_captcha" } : null;
}

/** Fixed boxes at the top of the body (a banner, a modal): not a sticky site header. */
const fixedOf = (doc: Document) => [...doc.querySelectorAll("body > *, body > * > *")].filter((e) => fixed(e) && !e.matches("header, nav") && !e.querySelector("nav"));

/** The first visible overlay not handled yet: dialogs, known consent tools and fixed boxes that read like a banner. */
export function detectOverlay(doc: Document, skip: Set<Element> = new Set(), visible = isVisible): Overlay | null {
  const fixedBoxes = fixedOf(doc);
  for (const el of new Set([...doc.querySelectorAll(OVERLAYS), ...fixedBoxes])) {
    if (skip.has(el) || !visible(el)) continue;
    const t = norm(el.textContent);
    if (!t || t.length > 3000) continue; // a long "dialog" is page content
    const category = TEXT.find(([, re]) => re.test(t))?.[0] ?? (fixedBoxes.includes(el) ? null : "other_popup");
    if (category) return { category, el };
  }
  return null;
}

// a sign-in wall's own words, anchored and English only: "Sign up to continue", "Please sign in to continue", "Log in or sign up to see more",
// "Login to continue", "Create a free account to continue", "Join Pinterest to keep browsing"
const ENTRY = "sign ?up|log ?in|sign ?in|join(?: [\\w.-]+)?|create an? (?:free )?account|register";
const WALL = new RegExp(`^(?:please )?(?:${ENTRY})(?: or (?:${ENTRY}))?(?: (?:now|for free|free))? to (?:continue|see more|view more|see all|keep (?:browsing|scrolling|reading|going))\\b`, "i");
const WALL_START = /^\s*(?:please\s+)?(?:sign|log|join|create|register)/i;
const PASSWORD = 'input[type="password"]';
const SIGN_IN = /^(?:sign ?in|log ?in|sign ?up)\b/i; // a control's own words, not its href (a cart's /account/login, a newsletter's /signup)
/** Seen by a person: laid out and not hidden by visibility or opacity (Chrome ≥ 121 names the options …Property, 105–120 check…: both are passed). */
export const seen = (el: Element) =>
  el.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true } as CheckVisibilityOptions) !== false && [...el.getClientRects()].some((r) => r.width > 0 && r.height > 0);
/**
 * Where a signed-out visitor's list ends: a block seen by a person whose text starts with a sign-in wall's words (WALL; the phrase may span a
 * link: "<a>Sign up</a> to continue"), a dialog with a password field or a control that reads sign in / log in / sign up, or a fixed box with a
 * password field (a fixed top bar's Log in link is no wall). A closed modal or drawer (aria-hidden, inert, invisible) is none. Asked only once a list ran out.
 */
export function signInWall(doc: Document, visible = seen): boolean {
  const shows = (el: Element) => !el.closest('[aria-hidden="true"], [inert]') && visible(el);
  const w = doc.createTreeWalker(doc.body ?? doc.documentElement, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    if (!WALL_START.test(n.textContent ?? "")) continue;
    for (let el = n.parentElement, up = 0; el && up < 3; el = el.parentElement, up++) {
      const t = norm(el.textContent);
      if (t.length > 200) break;
      if (WALL.test(t) && shows(el)) return true;
    }
  }
  const signs = (b: Element) => !!b.querySelector(PASSWORD) || [...b.querySelectorAll(CONTROLS)].some((c) => SIGN_IN.test(controlText(c)));
  return [...doc.querySelectorAll('[role="dialog"], [aria-modal="true"], dialog[open]')].some((b) => shows(b) && signs(b)) || fixedOf(doc).some((b) => shows(b) && !!b.querySelector(PASSWORD));
}

const controlText = (c: Element) => norm(c.textContent) || c.getAttribute("aria-label") || (c as HTMLInputElement).value || c.getAttribute("title") || "";
// a link that leaves the page, a hidden control or one that buys / deletes is never a candidate
const safe = (c: Element, visible: (el: Element) => boolean) =>
  visible(c) && !(c.matches("a[href]") && !/^\s*(?:#|javascript:)/i.test(c.getAttribute("href")!)) && !UNSAFE.test(controlText(c)) && !DESTRUCTIVE.test(controlText(c));
const control = (el: Element, re: RegExp, visible: (el: Element) => boolean) =>
  [...el.querySelectorAll(CONTROLS)].find((c) => safe(c, visible) && (re.test(controlText(c)) || (re === CLOSE && /close|dismiss/i.test(c.getAttribute("aria-label") ?? "")))) as HTMLElement | undefined;

/** Removes the overlay itself and the scroll lock it put on the page. */
function hide(el: Element) {
  el.remove();
  const doc = el.ownerDocument;
  for (const e of [doc.documentElement, doc.body]) if (e && (doc.defaultView?.getComputedStyle(e).overflow ?? e.style.overflow) === "hidden") e.style.overflow = "visible";
}

/**
 * The unblocker's page side (spec §3.2.2), before extraction: up to maxBlockersToProcess overlays are dismissed per
 * policy — handle: consent → its reject / necessary-only control, age gate → its confirm control, else a close control
 * (never on a consent banner: some count closing as consent), else the overlay is removed; warn: a close control only;
 * error: blocked. Links that leave the page and controls that buy, order or delete are never clicked. A captcha that guards the page is returned
 * for the service worker to decide. visible is injectable because jsdom has no layout.
 */
export async function unblockPage(doc: Document, p: UnblockerPolicy, visible = isVisible): Promise<{ blocked?: BlockerCategory; captcha?: Captcha }> {
  const seen = new Set<Element>();
  for (let n = 0; n < p.maxBlockersToProcess; n++) {
    const captcha = detectCaptcha(doc, visible);
    if (captcha) return { captcha };
    const o = detectOverlay(doc, seen, visible);
    if (!o) return {};
    seen.add(o.el);
    const act = p[o.category];
    if (act === "error") return { blocked: o.category };
    const btn =
      (act === "handle" && o.category === "consent_banner" && (control(o.el, REJECT, visible) || control(o.el, REJECT_LOOSE, visible))) ||
      (act === "handle" && o.category === "age_verification" && control(o.el, CONFIRM, visible)) ||
      (o.category !== "consent_banner" && control(o.el, CLOSE, visible));
    if (btn) {
      btn.click();
      await sleep(p.minDelayBetweenAttempts);
    }
    if (act === "handle" && o.el.isConnected && visible(o.el)) hide(o.el);
  }
  const captcha = detectCaptcha(doc, visible);
  return captcha ? { captcha } : {};
}
