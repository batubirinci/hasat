import { SOCIAL_PLATFORMS, type ContactsOptions, type Row, type SocialPlatform } from "@scraper61/shared";
import { visibleText } from "./structured";

// The original's 5 patterns: plain, "(at)", "[at]", "at … dot", "AT … DOT"; dots may be "(dot)", "[dot]" or ".".
const EMAIL_PATTERNS = [
  /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi,
  /[a-z0-9._%+-]+\s*\(\s*at\s*\)\s*[a-z0-9-]+(?:\s*(?:\(\s*dot\s*\)|\.)\s*[a-z0-9-]+)+/gi,
  /[a-z0-9._%+-]+\s*\[\s*at\s*\]\s*[a-z0-9-]+(?:\s*(?:\[\s*dot\s*\]|\.)\s*[a-z0-9-]+)+/gi,
  // ponytail: the bare-word forms also match prose like "look at example dot com"; validation keeps only email-shaped results
  /[a-z0-9._%+-]+\s+at\s+[a-z0-9-]+(?:\s+dot\s+[a-z0-9-]+)+/g,
  /[A-Za-z0-9._%+-]+\s+AT\s+[A-Za-z0-9-]+(?:\s+DOT\s+[A-Za-z0-9-]+)+/g,
];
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
    for (const m of text.matchAll(re)) {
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
};

/** Links of the enabled platforms (plus custom {name, pattern} columns): column → profile URLs. */
export function socialLinks(hrefs: string[], o: Pick<ContactsOptions, "platforms" | "customPatterns">): Record<string, string[]> {
  const res: [string, RegExp][] = [
    ...(o.platforms ?? SOCIAL_PLATFORMS).map((p): [string, RegExp] => [p, SOCIAL[p]]),
    ...(o.customPatterns ?? []).map((c): [string, RegExp] => [c.name, new RegExp(c.pattern, "i")]),
  ];
  const out: Record<string, string[]> = {};
  for (const [name, re] of res) {
    const found = new Set<string>();
    for (const h of hrefs) {
      const m = re.exec(h);
      if (m) found.add(m[0].replace(/\/$/, ""));
    }
    out[name] = [...found];
  }
  return out;
}

export type PageContacts = { emails: string[]; social: Record<string, string[]>; links: string[] };

/** One page: its emails (text + mailto:), its social links and every http(s) link (for the sub-page scan). */
export function pageContacts(doc: Document, o: ContactsOptions): PageContacts {
  const links = [...doc.querySelectorAll("a[href]")].map((a) => (a as HTMLAnchorElement).href).filter((h) => /^https?:/i.test(h));
  const mailto = [...doc.querySelectorAll('a[href^="mailto:" i]')].map((a) => {
    try {
      return decodeURIComponent(a.getAttribute("href")!.slice(7).split("?")[0]);
    } catch {
      return "";
    }
  });
  return {
    emails: o.emails ? findEmails(`${visibleText(doc.body ?? doc.documentElement)}\n${mailto.join("\n")}`, o.domainFilters) : [],
    social: o.social ? socialLinks(links, o) : {},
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
export function contactsRow(url: string, pages: PageContacts[], o: ContactsOptions): Row {
  const row: Row = { _url: url };
  if (o.emails) row.emails = [...new Set(pages.flatMap((p) => p.emails))].join("; ");
  if (o.social)
    for (const name of [...(o.platforms ?? SOCIAL_PLATFORMS), ...(o.customPatterns ?? []).map((c) => c.name)])
      row[name] = [...new Set(pages.flatMap((p) => p.social[name] ?? []))].join("; ");
  row.pages_scanned = String(pages.length);
  return row;
}
