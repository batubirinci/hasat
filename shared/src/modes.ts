import { cellText } from "./cell";
import type { Row } from "./index";

export const SOCIAL_PLATFORMS = ["linkedin", "twitter", "facebook", "instagram", "youtube", "tiktok", "github", "pinterest", "bluesky", "mastodon"] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

/**
 * mode "contacts": emails (5 patterns incl. obfuscations, plus mailto:) and social profile links of each start URL and of
 * its sub-pages (maxDepth link hops, maxLinksPerPage per page). platforms default to all 10 (and only run when social is
 * on); customPatterns are extra {name, regex} columns of the whole links matching, run with or without social;
 * domainFilters keep only emails at those domains.
 */
export type ContactsOptions = {
  emails: boolean;
  social: boolean;
  platforms?: SocialPlatform[];
  customPatterns?: { name: string; pattern: string }[];
  maxDepth: number;
  maxLinksPerPage: number;
  stayOnDomain: boolean;
  domainFilters?: string[];
};
/** mode "shopify": products.json (all, or these collection handles), optionally /products/{handle}.js per product. */
export type ShopifyOptions = { detailPass: boolean; inStockOnly: boolean; collections?: string[] };
/** mode "text": the page's main text (readability-style) plus its metadata. */
export type TextOptions = { cleanText: boolean; removeAds: boolean; removeNavigation: boolean; includeMetadata: boolean };

export const DEFAULT_CONTACTS: ContactsOptions = { emails: true, social: true, maxDepth: 1, maxLinksPerPage: 10, stayOnDomain: true };
export const DEFAULT_SHOPIFY: ShopifyOptions = { detailPass: false, inStockOnly: false };
export const DEFAULT_TEXT: TextOptions = { cleanText: true, removeAds: true, removeNavigation: true, includeMetadata: true };

export const BLOCKER_CATEGORIES = [
  "consent_banner",
  "age_verification",
  "newsletter_popup",
  "other_popup",
  "country_chooser",
  "cloudflare_turnstile",
  "waf_challenge",
  "recaptcha_v2",
  "hcaptcha",
  "recaptcha_v3",
  "datadome",
  "custom_captcha",
] as const;
export type BlockerCategory = (typeof BLOCKER_CATEGORIES)[number];
/** handle = remove it (or wait / solve), warn = close it if possible and go on, error = the page fails with _error "blocked:<category>". */
export type BlockerAction = "handle" | "warn" | "error";
export type UnblockerPolicy = Record<BlockerCategory, BlockerAction> & { maxBlockersToProcess: number; minDelayBetweenAttempts: number };
/** The original's defaults (spec §3.2.2). */
export const DEFAULT_UNBLOCKER: UnblockerPolicy = {
  consent_banner: "handle",
  age_verification: "handle",
  newsletter_popup: "warn",
  other_popup: "warn",
  country_chooser: "warn",
  cloudflare_turnstile: "handle",
  waf_challenge: "handle",
  recaptcha_v2: "error",
  hcaptcha: "error",
  recaptcha_v3: "error",
  datadome: "error",
  custom_captcha: "error",
  maxBlockersToProcess: 2,
  minDelayBetweenAttempts: 2000,
};

const IMAGE_EXT = /\.(jpe?g|png|gif|webp|avif|svg|bmp|ico|heic|heif)$/i;

/**
 * A download file name for image row `row` (1-based index) from a template: {column} is any row column (url, alt, width,
 * height, group, size, page…), plus {index}, {name} (the URL's file name without extension) and {host} (the page's host).
 * Unsafe characters become "_"; the extension is ext (what the downloaded bytes or their content-type say), else the URL's, else jpg.
 */
export function imageFileName(template: string, row: Row, index: number, ext?: string): string {
  let file = "";
  let host = "";
  try {
    file = decodeURIComponent(new URL(cellText(row.url)).pathname.split("/").pop() ?? "");
    host = new URL(cellText(row.page)).hostname;
  } catch {
    // a malformed url or page leaves {name} / {host} empty
  }
  const vars: Row = { ...row, index: String(index), i: String(index), name: file.replace(IMAGE_EXT, ""), host };
  const base = template
    .replace(/\{(\w+)\}/g, (_, k: string) => cellText(vars[k]))
    .replace(/[^\w.-]+/g, "_")
    .replace(/^[._]+|_+$/g, "")
    .slice(0, 120);
  return `${base || String(index)}.${(ext ?? IMAGE_EXT.exec(file)?.[1] ?? "jpg").toLowerCase()}`;
}
