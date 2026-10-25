import { SOCIAL_PLATFORMS, type ContactsOptions, type Row, type SocialPlatform } from "@hasat/shared";
import { visibleText } from "./structured";

// The original's 5 patterns: plain, "(at)", "[at]", "at … dot", "AT … DOT"; dots may be "(dot)", "[dot]" or ".".
// Parts are bounded and a local part starts only where its run starts (lookbehind): linear time on long texts, where
// unbounded runs backtrack quadratically.
const EMAIL_PATTERNS = [
  /(?<![a-z0-9._%+-])[a-z0-9._%+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})+/gi,
  /(?<![a-z0-9._%+-])[a-z0-9._%+-]{1,64}\s*\(\s*at\s*\)\s*[a-z0-9-]{1,63}(?:\s*(?:\(\s*dot\s*\)|\.)\s*[a-z0-9-]{1,63})+/gi,
  /(?<![a-z0-9._%+-])[a-z0-9._%+-]{1,64}\s*\[\s*at\s*\]\s*[a-z0-9-]{1,63}(?:\s*(?:\[\s*dot\s*\]|\.)\s*[a-z0-9-]{1,63})+/gi,
  // ponytail: the bare-word forms also match prose like "look at example dot com"; validation keeps only email-shaped results
  /(?<![a-z0-9._%+-])[a-z0-9._%+-]{1,64}\s+at\s+[a-z0-9-]{1,63}(?:\s+dot\s+[a-z0-9-]{1,63})+/g,
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}\s+AT\s+[A-Za-z0-9-]{1,63}(?:\s+DOT\s+[A-Za-z0-9-]{1,63})+/g,
];
const MAX_TEXT = 2_000_000; // a second guard: the text scanned per page
const VALID = /^[a-z0-9_%+-]+(?:\.[a-z0-9_%+-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}$/;
const FILE_TLD = /\.(png|jpe?g|gif|webp|svg|css|js)$/; // "logo@2x.png" is a file, not an address

const deobfuscate = (m: string) =>
  m
    .replace(/\s*[[(]\s*at\s*[\])]\s*|\s+at\s+/i, "@")
    .replace(/\s*[[(]\s*dot\s*[\])]\s*|\s+dot\s+/gi, ".")
    .replace(/\s+/g, "")
    .toLowerCase();

/** Emails in text (plain and obfuscated), lowercased, validated, deduplicated; domains (when given) keeps only those domains. */
export function findEmails(text: string, domains: string[] = []): string[] {
  const out = new Set<string>();
  for (const re of EMAIL_PATTERNS)
    for (const m of text.slice(0, MAX_TEXT).matchAll(re)) {
      const e = deobfuscate(m[0]);
      if (!VALID.test(e) || FILE_TLD.test(e) || e.split("@")[0].length > 64) continue;
      const host = e.split("@")[1];
      if (domains.length && !domains.some((d) => host === d || host.endsWith(`.${d}`))) continue;
      out.add(e);
    }
  return [...out];
}

// profile links only: share/intent/login pages of the platforms are skipped
export const SOCIAL: Record<SocialPlatform, RegExp> = {
  linkedin: /^https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/(?:in|company|school)\/[^/?#]+/i,
  twitter: /^https?:\/\/(?:www\.|mobile\.)?(?:twitter|x)\.com\/(?!(?:intent|share|home|hashtag|search|i|login)(?:[/?#]|$))[a-z0-9_]{1,15}(?=[/?#]|$)/i,
  facebook: /^https?:\/\/(?:[a-z-]+\.)?facebook\.com\/(?!(?:sharer|share|dialog|plugins|tr|login)(?:[/.?#]|$))[^/?#]+/i,
  instagram: /^https?:\/\/(?:www\.)?instagram\.com\/(?!(?:p|explore|accounts|reel)(?:[/?#]|$))[a-z0-9_.]+(?=[/?#]|$)/i,
  youtube: /^https?:\/\/(?:www\.|m\.)?youtube\.com\/(?:channel\/|c\/|user\/|@)[^/?#]+/i,
  tiktok: /^https?:\/\/(?:www\.)?tiktok\.com\/@[^/?#]+/i,
  github: /^https?:\/\/(?:www\.)?github\.com\/(?!(?:login|features|about|sponsors|orgs)(?:[/?#]|$))[a-z0-9-]+(?=[/?#]|$)/i,
  pinterest: /^https?:\/\/(?:[a-z]{2,3}\.)?pinterest\.[a-z.]+\/(?!(?:pin)(?:[/?#]|$))[^/?#]+(?=\/?(?:[?#]|$))/i,
  bluesky: /^https?:\/\/(?:www\.)?bsky\.app\/profile\/[^/?#]+/i,
  // by host: any instance can serve /@user, so a name must be a known instance or (MASTODON_HINTED) the link must say so
  mastodon: /^https?:\/\/(?:www\.)?(?:mastodon\.[a-z0-9.-]+|mstdn\.[a-z0-9.-]+|social\.[a-z0-9.-]+|[a-z0-9-]+\.social|fosstodon\.org|hachyderm\.io|infosec\.exchange|mas\.to|masto\.ai|universeodon\.com|toot\.community)\/@[\w.-]+(?:@[\w.-]+)?/i,
};
// a /@user link on another host is Mastodon when it carries rel="me" or its text / label / alt says Mastodon; sites with their own /@
// profiles (any subdomain of them: user.medium.com, m.youtube.com, vm.tiktok.com) are not
const OWN_PROFILES = "medium|tiktok|youtube|threads|substack|flipboard|odysee|hashnode|observablehq|hackmd|steemit";
const MASTODON_HINTED = new RegExp(`^https?://(?!(?:[a-z0-9-]+\\.)*(?:${OWN_PROFILES})\\.[a-z]{2,}(?:\\.[a-z]{2})?(?::\\d+)?/)[a-z0-9.-]+/@[\\w.-]+(?:@[\\w.-]+)?`, "i");
/** The href is checked first: the text and label are only read for a link that has the /@user shape on a host that may be an instance. */
const mastodonHint = (a: HTMLAnchorElement) =>
  MASTODON_HINTED.test(a.href) &&
  (!!a.getAttribute("rel")?.toLowerCase().split(/\s+/).includes("me") ||
    /mastodon|fosstodon/i.test([a.textContent, a.getAttribute("aria-label"), a.getAttribute("title"), ...[...a.querySelectorAll("img[alt]")].map((i) => i.getAttribute("alt"))].join(" ")));

/**
 * Links of the given platforms (plus custom {name, pattern} columns): column → profile URLs. A platform's match is its profile
 * part of the link (a repo link is its owner's profile); a custom pattern only picks links and the column holds each whole link.
 * hinted = links that said they are Mastodon (see mastodonHint), whatever their host.
 */
export function socialLinks(hrefs: string[], o: Pick<ContactsOptions, "platforms" | "customPatterns">, hinted: Set<string> = new Set()): Record<string, string[]> {
  const res: [string, (h: string) => string | undefined][] = [
    ...(o.platforms ?? SOCIAL_PLATFORMS).map((p): [string, (h: string) => string | undefined] => [
      p,
      (h) => (SOCIAL[p].exec(h) ?? (p === "mastodon" && hinted.has(h) ? MASTODON_HINTED.exec(h) : null))?.[0],
    ]),
    ...(o.customPatterns ?? []).map((c): [string, (h: string) => string | undefined] => {
      const re = new RegExp(c.pattern, "i");
      return [c.name, (h) => (re.test(h) ? h : undefined)];
    }),
  ];
  const out: Record<string, string[]> = {};
  for (const [name, hit] of res) {
    const found = new Set<string>();
    for (const h of hrefs) {
      const m = hit(h);
      if (m) found.add(m); // built-in matches never end in "/"; a custom pattern's link is kept as it is
    }
    out[name] = [...found];
  }
  return out;
}

/**
 * Inline text is joined without a space, so "<a>info@x.com</a><span>Call</span>" reads "info@x.comCall": the addresses
 * found with text nodes kept apart win over glued ones containing them; glued-only ones ("info<b>@</b>x.com") stay.
 */
function pageEmails(root: Element, mailto: string[], domains?: string[]): string[] {
  const apart = findEmails(`${visibleText(root, " ")}\n${mailto.join("\n")}`, domains);
  const glued = findEmails(visibleText(root), domains).filter((e) => !apart.some((a) => a !== e && e.includes(a)));
  return [...new Set([...apart, ...glued])];
}

export type PageEmails = { emails: string[]; social: Record<string, string[]> };
export type PageContacts = PageEmails & { links: string[] };

/** One page: its emails (text + mailto:), its social links and every http(s) link (for the sub-page scan). */
export function pageContacts(doc: Document, o: ContactsOptions): PageContacts {
  const anchors = [...doc.querySelectorAll<HTMLAnchorElement>("a[href]")].filter((a) => /^https?:/i.test(a.href));
  const links = anchors.map((a) => a.href);
  const mailto = [...doc.querySelectorAll('a[href^="mailto:" i]')].map((a) => {
    try {
      return decodeURIComponent(a.getAttribute("href")!.slice(7).split("?")[0]);
    } catch {
      return "";
    }
  });
  const hinted = o.social && (o.platforms ?? SOCIAL_PLATFORMS).includes("mastodon") ? anchors.filter(mastodonHint).map((a) => a.href) : [];
  return {
    emails: o.emails ? pageEmails(doc.body ?? doc.documentElement, mailto, o.domainFilters) : [],
    // social switches the built-in platforms; custom patterns run whenever they are given
    social: socialLinks(links, { platforms: o.social ? o.platforms : [], customPatterns: o.customPatterns }, new Set(hinted)),
    links,
  };
}

// contact-like pages are scanned first: the links per page are capped
const CONTACTISH = /contact|about|impressum|imprint|team|kontakt|legal|iletisim/i;

/**
 * The sub-pages worth opening from one page: http(s), not seen yet, not an asset, never a logout/delete-like link
 * (`skip`), on the start's site when stayOnDomain; contact-like first, at most maxLinksPerPage.
 */
export function subPages(links: string[], start: string, o: ContactsOptions, seen: Set<string>, skip: (u: URL) => boolean): string[] {
  const site = new URL(start).hostname.replace(/^www\./, "");
  const fresh = new Set<string>();
  for (const l of links) {
    let u: URL;
    try {
      u = new URL(l);
    } catch {
      continue;
    }
    u.hash = "";
    if (!/^https?:$/.test(u.protocol) || seen.has(u.href) || skip(u)) continue;
    if (o.stayOnDomain && u.hostname.replace(/^www\./, "") !== site) continue;
    fresh.add(u.href);
  }
  const out = [...fresh].sort((a, b) => Number(CONTACTISH.test(b)) - Number(CONTACTISH.test(a))).slice(0, o.maxLinksPerPage);
  for (const u of out) seen.add(u);
  return out;
}

/** The row of one start URL: its emails and each platform's links joined with "; ", and how many pages were scanned. */
export function contactsRow(url: string, pages: PageEmails[], o: ContactsOptions): Row {
  const row: Row = { _url: url };
  if (o.emails) row.emails = [...new Set(pages.flatMap((p) => p.emails))].join("; ");
  for (const name of [...(o.social ? (o.platforms ?? SOCIAL_PLATFORMS) : []), ...(o.customPatterns ?? []).map((c) => c.name)])
    row[name] = [...new Set(pages.flatMap((p) => p.social[name] ?? []))].join("; ");
  row.pages_scanned = String(pages.length);
  return row;
}
