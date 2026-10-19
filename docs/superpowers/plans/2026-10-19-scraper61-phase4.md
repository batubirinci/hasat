# scraper61 Phase 4 — Specialised Tools Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Five new tools, in the side panel and for agents (`scrape`, recipes): **contacts** (emails, including obfuscated ones, and social profiles of pages and their sub-pages), **shopify** (a store's products as a Shopify import CSV), **maps** (Google Maps search results), **images** (every image of a page, grouped by size, downloadable; an `images_dir` sink for the daemon) and **text** (readability-style main text). An **unblocker** runs before every extraction: it handles cookie banners, age gates and popups by policy, and stops on captchas. An opt-in **captcha solver** (the user's 2Captcha / CapSolver key, kept in the extension) gets past reCAPTCHA v2, hCaptcha and Turnstile. A ⚙ Settings view holds both.

**Architecture:** DOM work stays in the extension; the daemon still never touches a page.
- **Jobs.** `contacts`, `images`, `shopify` and `maps` are new `RemoteJob` modes. `text` is a `details` job with a `{kind: "text"}` step. A Maps place page is the details action `google_maps`: mode `maps` collects place URLs from the results feed, then runs `details` over them. The side panel's tools build the same job shapes (`ModeJob`) and run them through one dispatcher, `runMode` (sw/remote.ts).
- **Page logic** lives in `extension/src/core/*` (pure DOM functions, unit-tested in jsdom). **Runners** live in `extension/src/sw/*`: one background tab per pool lane (`laneTabs`, now shared with `runDetails`), rows streamed as before.
- **Shopify** is fetched by the service worker (host permissions, no cookies, polite delay), never rendered.
- **Images:** a daemon run returns rows only. The `images_dir` sink downloads them through the sitemap fetch guard (`fetchBody` + `privateHost`, sitemap.ts). The side panel downloads with `chrome.downloads` (an optional permission, requested on click).
- **Unblocker:** the content script detects overlays (text + known selectors + iframe sources) and dismisses them per policy. Captchas go back to the service worker (`clearBlockers`), which waits (Turnstile), solves (opt-in) or throws `blocked:<category>`. That error becomes the page's `_error`. It runs after every `inject` of an extraction, and before every page of list and api runs.
- **Solver:** runs in the service worker (createTask / getTaskResult). The key lives only in `chrome.storage.local`. The token is injected in the page's MAIN world.

**Tech Stack:** the Phase 3 stack; no new dependencies. `chrome.downloads` (optional permission), `chrome.scripting.executeScript({world: "MAIN", func})`, `node:net` BlockList (already used by sitemap.ts), Playwright (e2e: a second Chromium paired as the user's "chrome" instance for the solver test).

**Spec:** `docs/superpowers/specs/2026-10-19-scraper61-design.md` §3.2 (contacts, shopify, maps, images, text, unblocker, solver, settings), §3.2.2, §3.3 (`images_dir`), §4, §6, §7, §8, §11 phase 4. Research: `docs/research/2026-10-19-ultimate-web-scraper-re.md` (EXTRACT_PAGES_EMAIL, Shopify, pageUnblocker defaults).

**Deviations from spec, decided here:**
- (a) Module layout follows the existing code (`core/` + `sw/`), not the spec's `extract/`, `unblocker/`, `solver/` folders. `text` is a details step and `maps` a feed scan plus details over `google_maps`: no extra runners.
- (b) `contacts` gives **one row per start URL**: `_url`, `emails`, one column per platform (and per custom pattern), `pages_scanned`. That is the email-extractor shape. Sub-pages are same-site (www-insensitive) by default and contact-like first; assets and the crawl's `DESTRUCTIVE` links are never opened. `domainFilters` (whose meaning the research doc leaves open) **keeps only emails at those domains**. `customPatterns` = `{name, pattern}` regexes over links. The Cloudflare `data-cfemail` decoding is not included.
- (c) The new option objects (`contacts`, `shopify`, `text`, `unblocker`) keep the recipe's camelCase names in `scrape` as well, so an agent can copy them into `save_recipe` unchanged. Top-level scrape arguments stay snake_case.
- (d) The fixed-column modes (`contacts`, `text`, `images`, `shopify`, `maps`) are **not cleaned by default**. Cleaning would drop Shopify's constant import columns and an image's `height` when it equals `width`. `clean: true` / recipe `cleaning` turn it on.
- (e) Shopify: detection is `/meta.json`, then a `products.json?limit=1` probe. `window.Shopify` is a MAIN-world global that the isolated world cannot read. There is no `/sitemap.xml` fallback. Rows follow Shopify's own export: product fields on the first variant row, then image-only rows for images beyond the variant count. HTTP 429 fails the run with "raise delayMs".
- (f) Images: the panel's IMAGES tool scans the **current tab** directly (groups, checkboxes, template, Download). "Extract to table" and recipes run the `images` job. Filename templates take `{any column}`, `{index}`, `{name}`, `{host}`. Auto-scroll and "import URLs" are not included.
- (g) Unblocker: a captcha counts as a blocker only on a short page (< 1500 chars of visible text) or inside an overlay. Otherwise every contact form with reCAPTCHA would fail as `blocked:recaptcha_v2`. `warn` closes a popup through its close control and goes on; it is not reported. Country choosers are closed, not answered (no country setting). `minDelayBetweenAttempts` is waited after each click.
- (h) Solver: an optional "API URL" setting accepts any 2Captcha/CapSolver-compatible service. The e2e fake provider uses it; there is no hidden test hook. One solve per page, polled every 5 s, ≤ 120 s. Headless runs have no solver: the key lives only in the user's Chrome.
- (i) Settings holds the unblocker policy and the solver only. Concurrency and delay stay per tool, as today.
- (j) Legacy import: `EXTRACT_PAGES_EMAIL` → `contacts`, `EXTRACT_PAGES_TEXT` → `text`, `EXTRACT_PAGES_GOOGLE_MAPS` → `details` with `google_maps` (URLs at run time). Custom social patterns are not imported: their format is undocumented, so a warning says so.

---

## File structure

```
shared/src/modes.ts               ContactsOptions, ShopifyOptions, TextOptions, UnblockerPolicy (+ defaults), SOCIAL_PLATFORMS, imageFileName
shared/src/index.ts, protocol.ts, recipe.ts   text step, google_maps action, RemoteJob modes + unblocker, Recipe fields, images_dir SinkRef
extension/src/core/contacts.ts    findEmails, socialLinks, pageContacts, subPages, contactsRow
extension/src/core/text.ts        mainText
extension/src/core/images.ts      collectImages, largestSrc, sizeGroup, sizeCategory, imageRow
extension/src/core/shopify.ts     SHOPIFY_COLUMNS, getJson, shopifyInfo, productRows
extension/src/core/maps.ts        MAPS selectors (isolated), coordinates, mapsFeed, mapsPlace
extension/src/core/unblock.ts     detectCaptcha, detectOverlay, unblockPage
extension/src/core/structured.ts  visibleText exported (root element)
extension/src/sw/tabs.ts          laneTabs
extension/src/sw/contacts.ts, images.ts, shopify.ts, maps.ts   runners
extension/src/sw/unblock.ts       unblockerPolicy, clearBlockers
extension/src/sw/solver.ts        solverConfig, solveCaptcha, injectToken
extension/src/sw/remote.ts        runMode (daemon + panel dispatcher)
extension/src/sw/details.ts, list.ts, capture.ts, crawl.ts, job.ts, index.ts   laneTabs, unblocker, ModeJob, exported guards
extension/src/content/index.ts, messages.ts   contacts, images, mapsFeed, unblock commands; text step, google_maps action
extension/src/jobs.ts, db.ts      ModeJob, unblocker on jobs, table kind
extension/src/ui/sidepanel/ModeTools.tsx    EMAIL & SOCIAL, TEXT, IMAGES, SHOPIFY, MAPS tools
extension/src/ui/sidepanel/SettingsView.tsx unblocker policy + solver
extension/src/ui/sidepanel/App.tsx, PageTool.tsx   menu cards, ⚙, parseUrls export
extension/static/manifest.json    optional "downloads", version 0.4.0
daemon/src/schemas.ts             contactsOptions, shopifyOptions, textOptions, unblockerOptions; scrape modes; export images_dir
daemon/src/api.ts, recipe.ts, legacy.ts, mcp.ts   modes, cleaning defaults, export_run images_dir, unblocker, legacy tools
daemon/src/sitemap.ts, sinks.ts, config.ts        fetchBody + privateHost export; images_dir sink
daemon/test/*, extension/test/*  unit tests; daemon/e2e/fixtures.ts + mcp.e2e.test.ts   offline e2e
README.md, docs/superpowers/specs/2026-10-19-scraper61-design.md, daemon/package.json
```

Every commit ends with `-m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`. Run commands from the repo root. Tasks edit text that earlier tasks leave behind, so run them in order.

---

# Milestone A — Contacts, text, images (+ `images_dir`)

### Task 1: Phase-4 option types in `shared`

**Files:**
- Create: `shared/src/modes.ts`
- Modify: `shared/src/index.ts`, `shared/src/recipe.ts`

The types only. `imageFileName` is tested with the images in Task 5. For the rest, the compiler is the test.

- [ ] **Step 1: The option types, defaults and the image file-name template**

**Create `shared/src/modes.ts`:**
```ts
import type { Row } from "./index";

export const SOCIAL_PLATFORMS = ["linkedin", "twitter", "facebook", "instagram", "youtube", "tiktok", "github", "pinterest"] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

/**
 * mode "contacts": emails (5 patterns incl. obfuscations, plus mailto:) and social profile links of each start URL and of
 * its sub-pages (maxDepth link hops, maxLinksPerPage per page). platforms default to all 8; customPatterns are extra
 * {name, regex} columns matched against links; domainFilters keep only emails at those domains.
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
  recaptcha_v2: "error",
  hcaptcha: "error",
  recaptcha_v3: "error",
  datadome: "error",
  custom_captcha: "error",
  maxBlockersToProcess: 2,
  minDelayBetweenAttempts: 2000,
};

const IMAGE_EXT = /\.(jpe?g|png|gif|webp|avif|svg|bmp|ico)$/i;

/**
 * A download file name for image row `row` (1-based index) from a template: {column} is any row column (url, alt, width,
 * height, group, size, page…), plus {index}, {name} (the URL's file name without extension) and {host} (the page's host).
 * Unsafe characters become "_"; the extension comes from the URL, else ext.
 */
export function imageFileName(template: string, row: Row, index: number, ext = "jpg"): string {
  let file = "";
  let host = "";
  try {
    file = decodeURIComponent(new URL(row.url).pathname.split("/").pop() ?? "");
    host = new URL(row.page).hostname;
  } catch {
    // a malformed url or page leaves {name} / {host} empty
  }
  const vars: Row = { ...row, index: String(index), name: file.replace(IMAGE_EXT, ""), host };
  const base = template
    .replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? "")
    .replace(/[^\w.-]+/g, "_")
    .replace(/^[._]+|_+$/g, "")
    .slice(0, 120);
  return `${base || String(index)}.${(IMAGE_EXT.exec(file)?.[1] ?? ext).toLowerCase()}`;
}
```

- [ ] **Step 2: Export them; the recipe carries them**

In `shared/src/index.ts` replace
```ts
export * from "./export";

```
with
```ts
export * from "./export";
export * from "./modes";

```

In `shared/src/recipe.ts` replace
```ts
import type { DetailsStep, Field, RunOptions, SelectorSet } from "./index";
```
with
```ts
import type { DetailsStep, Field, RunOptions, SelectorSet } from "./index";
import type { ContactsOptions, ShopifyOptions, TextOptions, UnblockerPolicy } from "./modes";
```
and replace
```ts
export type RecipeMode = "list" | "details" | "api";
```
with
```ts
export type RecipeMode = "list" | "details" | "api" | "contacts" | "images" | "shopify" | "maps" | "text";
```
and replace
```ts
  api?: { urlPattern: string; itemsPath: string };
  options: RunOptions;
```
with
```ts
  api?: { urlPattern: string; itemsPath: string };
  contacts?: ContactsOptions;
  shopify?: ShopifyOptions;
  text?: TextOptions;
  options: RunOptions;
```
and replace
```ts
  cleaning?: Partial<CleanOptions> | false;
```
with
```ts
  cleaning?: Partial<CleanOptions> | false;
  unblocker?: Partial<UnblockerPolicy>;
```

- [ ] **Step 3: Verify**

Run: `npm test && npm run typecheck`
Expected: every test passes (the new ones included); typecheck exits 0.

- [ ] **Step 4: Commit**

```bash
git add shared/src
git commit -m "feat(shared): phase-4 option types (contacts, shopify, text, unblocker) and the image file-name template" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Emails and social links of a page

**Files:**
- Create: `extension/src/core/contacts.ts`, `extension/test/contacts.test.ts`
- Modify: `extension/src/core/structured.ts` (export `visibleText`, rooted at an element), `extension/src/sw/crawl.ts` (export its guards)

- [ ] **Step 1: Write the failing tests**

**Create `extension/test/contacts.test.ts`:**
```ts
import { describe, expect, it } from "vitest";
import { DEFAULT_CONTACTS } from "@scraper61/shared";
import { contactsRow, findEmails, pageContacts, socialLinks, subPages } from "../src/core/contacts";
import { DESTRUCTIVE } from "../src/sw/crawl";

const parse = (h: string) => new DOMParser().parseFromString(h, "text/html");
const skip = (u: URL) => DESTRUCTIVE.test(u.pathname + u.search);

describe("findEmails", () => {
  it("finds the 5 patterns, lowercased and deduplicated", () => {
    const text = "Ada@Example.com, ada@example.com · bob (at) example (dot) org · cy[at]example[dot]net · dee at example dot io · EVE AT EXAMPLE DOT CO";
    expect(findEmails(text)).toEqual(["ada@example.com", "bob@example.org", "cy@example.net", "dee@example.io", "eve@example.co"]);
  });

  it("skips retina file names and non-addresses; domainFilters keeps those domains and their subdomains", () => {
    expect(findEmails("logo@2x.png icon@3x.webp me@localhost x@y.c")).toEqual([]);
    expect(findEmails("a@shop.test b@mail.shop.test c@other.test", ["shop.test"])).toEqual(["a@shop.test", "b@mail.shop.test"]);
  });
});

describe("socialLinks", () => {
  it("keeps profile links of the 8 platforms, never share / intent links", () => {
    const hrefs = [
      "https://www.linkedin.com/company/acme/",
      "https://twitter.com/intent/tweet?text=x",
      "https://x.com/acme",
      "https://www.facebook.com/sharer/sharer.php?u=x",
      "https://www.facebook.com/acme",
      "https://www.instagram.com/p/abc/",
      "https://instagram.com/acme/",
      "https://www.youtube.com/@acme",
      "https://www.tiktok.com/@acme",
      "https://github.com/acme",
      "https://github.com/login",
      "https://www.pinterest.com/acme/",
    ];
    expect(socialLinks(hrefs, {})).toEqual({
      linkedin: ["https://www.linkedin.com/company/acme"],
      twitter: ["https://x.com/acme"],
      facebook: ["https://www.facebook.com/acme"],
      instagram: ["https://instagram.com/acme"],
      youtube: ["https://www.youtube.com/@acme"],
      tiktok: ["https://www.tiktok.com/@acme"],
      github: ["https://github.com/acme"],
      pinterest: ["https://www.pinterest.com/acme"],
    });
  });

  it("only the chosen platforms, plus custom patterns as their own columns", () => {
    expect(socialLinks(["https://x.com/acme", "https://mastodon.social/@acme"], { platforms: ["twitter"], customPatterns: [{ name: "mastodon", pattern: "^https://mastodon\\.social/@\\w+" }] })).toEqual({
      twitter: ["https://x.com/acme"],
      mastodon: ["https://mastodon.social/@acme"],
    });
  });
});

describe("pageContacts / subPages / contactsRow", () => {
  it("reads text, mailto: and links of a page", () => {
    const doc = parse(`<body><p>Write to sales [at] shop [dot] test</p><a href="mailto:Info@Shop.test?subject=hi">mail</a><a href="https://x.com/shop">x</a><a href="/about">About</a></body>`);
    const r = pageContacts(doc, DEFAULT_CONTACTS);
    expect(r.emails.sort()).toEqual(["info@shop.test", "sales@shop.test"]);
    expect(r.social.twitter).toEqual(["https://x.com/shop"]);
    expect(r.links).toContain("https://shop.test/about");
  });

  it("sub-pages: same site, no logout/assets, contact-like first, capped, each once", () => {
    const seen = new Set<string>();
    const links = ["https://shop.test/a", "https://www.shop.test/contact#top", "https://other.test/x", "https://shop.test/logout", "https://shop.test/account?action=delete", "https://shop.test/a"];
    const o = { ...DEFAULT_CONTACTS, maxLinksPerPage: 2 };
    expect(subPages(links, "https://shop.test/", o, seen, skip)).toEqual(["https://www.shop.test/contact", "https://shop.test/a"]);
    expect(subPages(links, "https://shop.test/", o, seen, skip)).toEqual([]);
    expect(subPages(links, "https://shop.test/", { ...DEFAULT_CONTACTS, stayOnDomain: false }, new Set(), skip)).toContain("https://other.test/x");
  });

  it("one row per start URL", () => {
    const pages = [
      { emails: ["a@s.test"], social: { linkedin: ["https://linkedin.com/in/a"] }, links: [] },
      { emails: ["a@s.test", "b@s.test"], social: { linkedin: [] }, links: [] },
    ];
    expect(contactsRow("https://s.test", pages, { ...DEFAULT_CONTACTS, platforms: ["linkedin"] })).toEqual({ _url: "https://s.test", emails: "a@s.test; b@s.test", linkedin: "https://linkedin.com/in/a", pages_scanned: "2" });
  });
});
```

Run: `npx vitest run extension/test/contacts.test.ts`
Expected: FAIL — `../src/core/contacts` does not exist.

- [ ] **Step 2: `visibleText` for any element; the crawl's guards exported**

In `extension/src/core/structured.ts` replace
```ts
/** Visible text; a newline only at block / cell / <br> boundaries, so inline pieces ("+90" + " 212 555") stay together. */
function visibleText(doc: Document): string {
  const root = doc.body ?? doc;
  let out = "";
  let prev: Element | null = null;
  const w = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
```
with
```ts
/** Visible text under root; a newline only at block / cell / <br> boundaries, so inline pieces ("+90" + " 212 555") stay together. */
export function visibleText(root: Element): string {
  let out = "";
  let prev: Element | null = null;
  const w = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
```
and replace
```ts
    if (prev && block !== prev) out += "\n";
    prev = block as Element;
```
with
```ts
    if (prev && block !== prev) out += "\n";
    prev = block;
```
and replace
```ts
  for (const m of visibleText(doc).matchAll(PHONE_RE)) {
```
with
```ts
  for (const m of visibleText(doc.body ?? doc.documentElement).matchAll(PHONE_RE)) {
```

In `extension/src/sw/crawl.ts` replace
```ts
// discovered, never opened
const ASSET = 
```
with
```ts
// discovered, never opened
export const ASSET = 
```
and replace
```ts
const DESTRUCTIVE = 
```
with
```ts
export const DESTRUCTIVE = 
```

- [ ] **Step 3: The contacts core**

**Create `extension/src/core/contacts.ts`:**
```ts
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
```

- [ ] **Step 4: Verify**

Run: `npm test && npm run typecheck`
Expected: every test passes (the new ones included); typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add extension/src/core extension/src/sw/crawl.ts extension/test/contacts.test.ts
git commit -m "feat(ext): emails (5 patterns incl. obfuscations, mailto), social profile links, sub-page choice for contacts" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: The contacts runner (deep scan) and `runMode`

**Files:**
- Create: `extension/src/sw/contacts.ts`
- Modify: `shared/src/protocol.ts`, `extension/src/messages.ts`, `extension/src/content/index.ts`, `extension/src/sw/tabs.ts`, `extension/src/sw/details.ts`, `extension/src/sw/remote.ts`, `daemon/src/api.ts`
- Test: `extension/test/contacts.test.ts`

- [ ] **Step 1: Write the failing test**

In `extension/test/contacts.test.ts` replace
```ts
import { describe, expect, it } from "vitest";
import { DEFAULT_CONTACTS } from "@scraper61/shared";
import { contactsRow, findEmails, pageContacts, socialLinks, subPages } from "../src/core/contacts";

```
with
```ts
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CONTACTS, DEFAULT_OPTIONS, type Row } from "@scraper61/shared";
import { contactsRow, findEmails, pageContacts, socialLinks, subPages } from "../src/core/contacts";
import { runContacts } from "../src/sw/contacts";

```

Append to `extension/test/contacts.test.ts`:
```ts

describe("runContacts", () => {
  const B = "https://s.test";
  const site: Record<string, string> = {
    [`${B}/`]: `<p>hello</p><a href="/contact">Contact</a><a href="/logout">Log out</a><a href="/team">Team</a>`,
    [`${B}/contact`]: `<p>mail: hi (at) s (dot) test</p><a href="https://github.com/s-test">gh</a><a href="/deep">deeper</a>`,
    [`${B}/team`]: `<p>ceo AT s DOT test</p>`,
  };
  let url = "";
  const opened: string[] = [];
  vi.stubGlobal("chrome", {
    tabs: {
      create: async (p: { url: string }) => ((url = p.url), opened.push(p.url), { id: 3 }),
      get: async () => ({ status: "complete", url }),
      update: async (_id: number, p: { url: string }) => void ((url = p.url), opened.push(p.url)),
      remove: async () => {},
      sendMessage: async (_t: number, m: { cmd: string; options?: typeof DEFAULT_CONTACTS }) => {
        if (m.cmd !== "contacts") return {}; // unblock: nothing to clear
        if (!site[url]) return { error: "page load failed" };
        const doc = parse(`<body>${site[url]}</body>`);
        const r = pageContacts(doc, m.options!);
        return { ...r, links: r.links.map((l) => new URL(new URL(l).pathname, B).href) }; // DOMParser documents resolve links against the test page
      },
    },
    scripting: { executeScript: async () => [] },
    storage: { session: { set: async () => {}, remove: async () => {} }, local: { get: async () => ({}) } },
  });

  async function run(urls: string[], maxDepth: number): Promise<Row[]> {
    const rows: Row[] = [];
    opened.length = 0;
    const job = { mode: "contacts" as const, urls, contacts: { ...DEFAULT_CONTACTS, maxDepth }, options: { ...DEFAULT_OPTIONS, delayMs: 0, concurrency: 1 } };
    await runContacts(job, { rows: async (r) => void rows.push(...r), progress: () => {} }, new AbortController().signal);
    return rows;
  }

  it("scans sub-pages (depth 1), never opens the logout link, one row per start URL", async () => {
    const [row] = await run([`${B}/`], 1);
    expect(row).toMatchObject({ _url: `${B}/`, emails: "hi@s.test; ceo@s.test", github: "https://github.com/s-test", pages_scanned: "3" });
    expect(opened).toEqual([`${B}/`, `${B}/contact`, `${B}/team`]);
  });

  it("depth 0 = the start page only; a failing start page is an _error row", async () => {
    expect((await run([`${B}/`], 0))[0]).toMatchObject({ emails: "", pages_scanned: "1" });
    expect((await run([`${B}/gone`], 1))[0]).toEqual({ _url: `${B}/gone`, _error: "page load failed" });
  });
});
```

Run: `npx vitest run extension/test/contacts.test.ts`
Expected: FAIL — `../src/sw/contacts` does not exist.

- [ ] **Step 2: The job, the content command**

In `shared/src/protocol.ts` replace
```ts
import type { RecipeList } from "./recipe";
```
with
```ts
import type { ContactsOptions } from "./modes";
import type { RecipeList } from "./recipe";
```
and replace
```ts
  | { mode: "crawl"; url: string; depth: number; max: number; pattern?: string; options: RunOptions };
```
with
```ts
  | { mode: "crawl"; url: string; depth: number; max: number; pattern?: string; options: RunOptions }
  /** emails and social links of each url and its sub-pages: one row per url */
  | { mode: "contacts"; urls: string[]; contacts: ContactsOptions; options: RunOptions };
```

In `extension/src/messages.ts` replace
```ts
import type { DetailsStep, Field, RecipeList, Row, SelectorSet } from "@scraper61/shared";
```
with
```ts
import type { ContactsOptions, DetailsStep, Field, RecipeList, Row, SelectorSet } from "@scraper61/shared";
```
and replace
```ts
  | { cmd: "links" };
```
with
```ts
  | { cmd: "links" }
  | { cmd: "contacts"; options: ContactsOptions };
```

In `extension/src/content/index.ts` replace
```ts
import { norm } from "../core/dom";
```
with
```ts
import { pageContacts } from "../core/contacts";
import { norm } from "../core/dom";
```
and replace
```ts
    case "extractPage":
      return { row: await extractPage(m.steps) };
```
with
```ts
    case "extractPage":
      return { row: await extractPage(m.steps) };
    case "contacts":
      await waitForContent(document, 8000, 400, 2);
      return pageContacts(document, m.options);
```

- [ ] **Step 3: One tab per pool lane, shared with `runDetails`**

In `extension/src/sw/tabs.ts` replace
```ts
/** Agent-supplied URLs are opened
```
with
```ts
/**
 * One background tab per pool lane: load(w, url) opens lane w's tab or navigates it; after a failure, reset(w) forgets a
 * tab that got closed, so the lane's next URL opens a new one; close() closes them all.
 */
export function laneTabs(timeoutMs: number) {
  const tabs: (number | undefined)[] = [];
  return {
    async load(w: number, url: string): Promise<number> {
      const t = tabs[w];
      if (t !== undefined) {
        await navigateTo(t, url, timeoutMs);
        return t;
      }
      const id = (tabs[w] = await openTab(url));
      await waitLoaded(id, timeoutMs);
      return id;
    },
    async reset(w: number): Promise<void> {
      const t = tabs[w];
      if (t !== undefined && !(await chrome.tabs.get(t).catch(() => null))) tabs[w] = undefined;
    },
    close: () => Promise.all(tabs.map((t) => (t === undefined ? undefined : closeTab(t)))),
  };
}

/** Agent-supplied URLs are opened
```

Replace the whole of `extension/src/sw/details.ts` with:
```ts
import type { Row } from "@scraper61/shared";
import { jitter, pool, sleep } from "../core/pool";
import type { DetailsJob, Emit } from "../jobs";
import { inject, laneTabs, send } from "./tabs";

/** One background tab per worker; a failed URL becomes a row with _error instead of failing the run. */
export async function runDetails(job: DetailsJob, emit: Emit, signal: AbortSignal): Promise<void> {
  const o = job.options;
  const tabs = laneTabs(o.timeoutMs);
  let done = 0;
  try {
    await pool(
      job.urls,
      o.concurrency,
      async (url, i, w) => {
        let row: Row;
        try {
          const tabId = await tabs.load(w, url);
          await inject(tabId);
          row = { _url: url, ...(await send<{ row: Row }>(tabId, { cmd: "extractPage", steps: job.steps })).row };
        } catch (e) {
          await tabs.reset(w); // whatever the error was, a closed tab must be recreated for the next URL in this lane
          row = { _url: url, _error: e instanceof Error ? e.message : String(e) };
        }
        await emit.rows([row], i);
        emit.progress(++done, job.urls.length, url);
        if (!signal.aborted) await sleep(jitter(Math.min(o.delayMs, 10000), o.jitterPct));
      },
      signal,
    );
  } finally {
    await tabs.close();
  }
}
```

- [ ] **Step 4: The runner**

**Create `extension/src/sw/contacts.ts`:**
```ts
import type { RemoteJob, Row } from "@scraper61/shared";
import { contactsRow, subPages, type PageContacts } from "../core/contacts";
import { jitter, pool, sleep } from "../core/pool";
import type { Emit } from "../jobs";
import { ASSET, DESTRUCTIVE } from "./crawl";
import { assertHttp, inject, laneTabs, send } from "./tabs";

// the crawl's guard: assets and logout/delete-like links are never opened (the scan may run in a logged-in Chrome)
const skip = (u: URL) => ASSET.test(u.pathname) || DESTRUCTIVE.test(u.pathname + u.search);

/**
 * mode "contacts": each start URL and its sub-pages (breadth-first, maxDepth hops, ≤ maxLinksPerPage per page) in one
 * background tab per lane; one row per start URL with all its emails and social links. A start page that fails becomes
 * {_url, _error}; a failing sub-page is skipped.
 */
export async function runContacts(job: Extract<RemoteJob, { mode: "contacts" }>, emit: Emit, signal: AbortSignal): Promise<void> {
  job.urls.forEach(assertHttp);
  const o = job.options;
  const c = job.contacts;
  const tabs = laneTabs(o.timeoutMs);
  const pause = () => (signal.aborted ? undefined : sleep(jitter(Math.min(o.delayMs, 10000), o.jitterPct)));
  let done = 0;
  try {
    await pool(
      job.urls,
      o.concurrency,
      async (start, i, w) => {
        const pages: PageContacts[] = [];
        const visit = async (url: string) => {
          const tabId = await tabs.load(w, url);
          await inject(tabId);
          pages.push(await send<PageContacts>(tabId, { cmd: "contacts", options: c }));
        };
        let row: Row;
        try {
          await visit(start);
          const seen = new Set([new URL(start).href.replace(/#.*$/, "")]);
          let frontier = subPages(pages[0].links, start, c, seen, skip);
          for (let depth = 1; depth <= c.maxDepth && frontier.length && !signal.aborted; depth++) {
            const next: string[] = [];
            for (const url of frontier) {
              if (signal.aborted) break;
              await pause();
              const before = pages.length;
              await visit(url).catch(() => tabs.reset(w));
              if (depth < c.maxDepth && pages.length > before) next.push(...subPages(pages.at(-1)!.links, start, c, seen, skip));
            }
            frontier = next;
          }
          row = contactsRow(start, pages, c);
        } catch (e) {
          await tabs.reset(w);
          row = { _url: start, _error: e instanceof Error ? e.message : String(e) };
        }
        await emit.rows([row], i);
        emit.progress(++done, job.urls.length, start);
        await pause();
      },
      signal,
    );
  } finally {
    await tabs.close();
  }
}
```

- [ ] **Step 5: `runMode` — one dispatcher for the daemon and the side panel**

In `extension/src/sw/remote.ts` replace
```ts
import { runApi } from "./capture";
import { runCrawl } from "./crawl";
```
with
```ts
import { runApi } from "./capture";
import { runContacts } from "./contacts";
import { runCrawl } from "./crawl";
```
and replace
```ts
  progress(done, total, message) {
      out({ type: "progress", runId, done, total, message });
    },
  };
  if (job.mode === "api") return runApi(job, emit, signal);
```
with
```ts
  progress(done, total, message) {
      out({ type: "progress", runId, done, total, message });
    },
  };
  await runMode(job, emit, signal);
}

/** A job of any mode, for the daemon and for the side panel's tools (tabId = the user's tab, used by maps). */
export async function runMode(job: RemoteJob, emit: Emit, signal: AbortSignal, tabId?: number): Promise<void> {
  if (job.mode === "contacts") return runContacts(job, emit, signal);
  if (job.mode === "api") return runApi(job, emit, signal);
```

A daemon job may now hold `urls` in more modes than details:

In `daemon/src/api.ts` replace
```ts
const jobUrl = (job: RemoteJob) => (job.mode === "details" ? job.urls[0] : job.url);
```
with
```ts
const jobUrl = (job: RemoteJob) => ("urls" in job ? job.urls[0] : job.url);
```
and replace
```ts
  const spec = { mode: r.mode, recipe: r.name, ...(job.mode === "details" ? { urls: job.urls } : { url: job.url }) };
```
with
```ts
  const spec = { mode: r.mode, recipe: r.name, ...("urls" in job ? { urls: job.urls } : { url: job.url }) };
```

The daemon has no contacts mode yet (Task 6). `tabId` is unused until Task 11.

- [ ] **Step 6: Verify**

Run: `npm test && npm run typecheck`
Expected: every test passes (the new ones included); typecheck exits 0.

- [ ] **Step 7: Commit**

```bash
git add shared/src extension/src extension/test/contacts.test.ts daemon/src/api.ts
git commit -m "feat(ext): contacts deep scan (sub-pages, never logout-like links), one row per start URL; runMode dispatcher; laneTabs" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Main text of a page

**Files:**
- Create: `extension/src/core/text.ts`, `extension/test/text.test.ts`
- Modify: `shared/src/index.ts` (the `text` details step), `extension/src/content/index.ts`

- [ ] **Step 1: Write the failing test**

**Create `extension/test/text.test.ts`:**
```ts
import { describe, expect, it } from "vitest";
import { DEFAULT_TEXT } from "@scraper61/shared";
import { mainText } from "../src/core/text";

const parse = (h: string) => new DOMParser().parseFromString(h, "text/html");
const article = `<html lang="en"><head><title>Post</title><meta name="description" content="About things"></head><body>
  <header><nav><a href="/">Home</a> <a href="/blog">Blog</a></nav></header>
  <div class="layout"><aside>Related: other posts and more links here</aside>
    <div class="content"><h1>The post</h1>
      <p>First paragraph of the article with enough words to count as content.</p>
      <div class="ad-slot">Buy now! Sponsored offer of the day.</div>
      <p>Second   paragraph,
         spread over lines, still part of the article body.</p>
    </div>
  </div>
  <footer>© 2026 Blog Inc · Imprint</footer><script>var x = 1</script></body></html>`;

describe("mainText", () => {
  it("the main content without navigation, ads and scripts; word count; metadata", () => {
    const r = mainText(parse(article), DEFAULT_TEXT);
    expect(r.text).toBe("The post\nFirst paragraph of the article with enough words to count as content.\nSecond paragraph, spread over lines, still part of the article body.");
    expect(r.word_count).toBe("25");
    expect(r).toMatchObject({ title: "Post", description: "About things", language: "en" });
  });

  it("keeps navigation and ads when told; without metadata only the title", () => {
    const r = mainText(parse(article), { cleanText: true, removeAds: false, removeNavigation: false, includeMetadata: false });
    expect(r.text).toContain("Sponsored offer");
    expect(Object.keys(r)).toEqual(["title", "text", "word_count"]);
  });
});
```

Run: `npx vitest run extension/test/text.test.ts`
Expected: FAIL — `../src/core/text` does not exist.

- [ ] **Step 2: The text step**

In `shared/src/index.ts` replace
```ts
export type SelectorCandidate = { type: "css" | "xpath"; value: string };
```
with
```ts
import type { TextOptions } from "./modes";

export type SelectorCandidate = { type: "css" | "xpath"; value: string };
```
and replace
```ts
export type DetailsStep = { kind: "elements"; fields: Field[] } | { kind: "action"; action: DetailsAction };
```
with
```ts
/** text = the page's main text (mode "text"). */
export type DetailsStep = { kind: "elements"; fields: Field[] } | { kind: "action"; action: DetailsAction } | { kind: "text"; options: TextOptions };
```

**Create `extension/src/core/text.ts`:**
```ts
import type { Row, TextOptions } from "@scraper61/shared";
import { pageMetadata, visibleText } from "./structured";

const NOISE = "script,style,noscript,template,iframe,svg,canvas,form,button,select";
const NAV = 'nav,header,footer,aside,menu,[role="navigation"],[role="banner"],[role="contentinfo"],[role="complementary"],[aria-hidden="true"]';
const AD = /(?:^|[\s_-])(?:ads?|advert\w*|sponsor\w*|promo\w*|banner|cookie\w*|newsletter|popup|share|social)(?:$|[\s_-])/i;

/** The element holding the most paragraph text: article / main when present, else the best-scoring container. */
function mainElement(root: Element): Element {
  const marked = root.querySelector("article, main, [role='main']");
  if (marked && (marked.textContent ?? "").trim().length > 200) return marked;
  const score = new Map<Element, number>();
  for (const p of root.querySelectorAll("p, pre, blockquote, li")) {
    const n = (p.textContent ?? "").trim().length;
    if (n < 25 || !p.parentElement) continue;
    score.set(p.parentElement, (score.get(p.parentElement) ?? 0) + n);
    const gp = p.parentElement.parentElement;
    if (gp) score.set(gp, (score.get(gp) ?? 0) + n / 2);
  }
  let best: Element = root;
  let top = 0;
  for (const [el, n] of score) if (n > top) [best, top] = [el, n];
  return best;
}

/**
 * mode "text": the page's main content as text (readability-style: the densest paragraph container of the page with
 * scripts, navigation and ad-like blocks removed), its word count and (includeMetadata) the page metadata.
 * ponytail: a scoring heuristic, not Mozilla Readability; set removeNavigation false when a page keeps its text in <header>/<aside>.
 */
export function mainText(doc: Document, o: TextOptions): Row {
  const body = (doc.body ?? doc.documentElement).cloneNode(true) as Element;
  body.querySelectorAll(NOISE).forEach((e) => e.remove());
  if (o.removeNavigation) body.querySelectorAll(NAV).forEach((e) => e.remove());
  if (o.removeAds) body.querySelectorAll("[class], [id]").forEach((e) => (AD.test(`${e.getAttribute("class") ?? ""} ${e.id}`) ? e.remove() : undefined));
  const main = mainElement(body);
  if (o.cleanText) {
    // a line per block: whitespace inside a text node (source line breaks) is just a space
    const w = doc.createTreeWalker(main, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) if (!n.parentElement?.closest("pre")) n.textContent = (n.textContent ?? "").replace(/\s+/g, " ");
  }
  let text = visibleText(main);
  if (o.cleanText)
    text = [...new Set(text.split("\n").map((l) => l.replace(/\s+/g, " ").trim()))] // ponytail: repeated lines (cards, footers) are kept once
      .filter(Boolean)
      .join("\n");
  const words = text.split(/\s+/).filter(Boolean).length;
  return { ...(o.includeMetadata ? pageMetadata(doc) : { title: doc.title.trim() }), text, word_count: String(words) };
}
```

In `extension/src/content/index.ts` replace
```ts
import { automaticExtract, pageMetadata, phones } from "../core/structured";
```
with
```ts
import { automaticExtract, pageMetadata, phones } from "../core/structured";
import { mainText } from "../core/text";
```
and replace
```ts
    if (s.kind === "elements") Object.assign(row, extractRow(document, s.fields));
    else if (s.action === "json_ld")
```
with
```ts
    if (s.kind === "elements") Object.assign(row, extractRow(document, s.fields));
    else if (s.kind === "text") Object.assign(row, mainText(document, s.options));
    else if (s.action === "json_ld")
```

- [ ] **Step 3: Verify**

Run: `npm test && npm run typecheck`
Expected: every test passes (the new ones included); typecheck exits 0.

- [ ] **Step 4: Commit**

```bash
git add shared/src extension/src extension/test/text.test.ts
git commit -m "feat(ext): readability-style main text (cleanText, removeAds, removeNavigation, metadata, word count)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Images of a page and the images runner

**Files:**
- Create: `extension/src/core/images.ts`, `extension/src/sw/images.ts`, `extension/test/images.test.ts`
- Modify: `shared/src/protocol.ts`, `extension/src/messages.ts`, `extension/src/content/index.ts`, `extension/src/sw/remote.ts`

- [ ] **Step 1: Write the failing test**

**Create `extension/test/images.test.ts`:**
```ts
import { describe, expect, it } from "vitest";
import { imageFileName } from "@scraper61/shared";
import { collectImages, imageRow, largestSrc, sizeCategory, sizeGroup } from "../src/core/images";

const parse = (h: string) => new DOMParser().parseFromString(h, "text/html");

describe("collectImages", () => {
  it("img, lazy data-src, the largest srcset candidate, picture sources, CSS backgrounds and og:image — once each, http(s) only", async () => {
    const doc = parse(`<head><base href="https://shop.test/p/"><meta property="og:image" content="https://cdn.test/og.jpg"></head><body>
      <img src="a.png" width="300" height="200" alt=" A  photo ">
      <img src="data:image/gif;base64,R0lGOD" data-src="/lazy.jpg" width="100" height="100">
      <img srcset="s-1x.jpg 1x, s-2x.jpg 2x" src="s-1x.jpg">
      <picture><source srcset="/w400.webp 400w, /w800.webp 800w"><img src="a.png"></picture>
      <div style="background-image: url('/bg.jpg')"></div></body>`);
    const urls = (await collectImages(doc, 0)).map((i) => [i.url, i.source, i.width, i.height, i.alt]);
    expect(urls).toEqual([
      ["https://shop.test/p/a.png", "img", 300, 200, "A photo"],
      ["https://shop.test/lazy.jpg", "img", 100, 100, ""],
      ["https://shop.test/p/s-2x.jpg", "img", 0, 0, ""],
      ["https://shop.test/p/s-1x.jpg", "img", 0, 0, ""],
      ["https://shop.test/w800.webp", "img", 0, 0, ""],
      ["https://shop.test/bg.jpg", "background", 0, 0, ""],
      ["https://cdn.test/og.jpg", "meta", 0, 0, ""],
    ]);
  });

  it("largestSrc picks by descriptor", () => {
    expect(largestSrc("a.jpg 320w, b.jpg 1024w, c.jpg 640w")).toBe("b.jpg");
    expect(largestSrc("a.jpg")).toBe("a.jpg");
    expect(largestSrc(null)).toBe("");
  });
});

describe("groups and names", () => {
  it("groups sizes within ±15% under the group's first size; size categories", () => {
    const reps: [number, number][] = [];
    expect([sizeGroup(reps, 300, 200), sizeGroup(reps, 320, 210), sizeGroup(reps, 400, 200), sizeGroup(reps, 0, 0)]).toEqual(["300x200", "300x200", "400x200", "unknown"]);
    expect([sizeCategory(32, 32), sizeCategory(200, 100), sizeCategory(500, 300), sizeCategory(1200, 800), sizeCategory(0, 0)]).toEqual(["icon", "small", "medium", "large", "unknown"]);
    expect(imageRow({ url: "https://s.test/a.png", width: 300, height: 200, alt: "x", source: "img" }, "https://s.test/", [])).toEqual({
      url: "https://s.test/a.png", width: "300", height: "200", alt: "x", page: "https://s.test/", group: "300x200", size: "medium", source: "img",
    });
  });

  it("file names from a multi-column template: safe characters, the URL's extension", () => {
    const row = { url: "https://cdn.test/img/Red%20Shoe.PNG?v=2", page: "https://shop.test/p/1", alt: "Red shoe / side", width: "300", height: "200" };
    expect(imageFileName("{index}-{name}", row, 3)).toBe("3-Red_Shoe.png");
    expect(imageFileName("{host}_{alt}_{width}x{height}", row, 1)).toBe("shop.test_Red_shoe_side_300x200.png");
    expect(imageFileName("../{missing}", { url: "https://cdn.test/x", page: "" }, 7, "webp")).toBe("7.webp");
  });
});
```

Run: `npx vitest run extension/test/images.test.ts`
Expected: FAIL — `../src/core/images` does not exist.

- [ ] **Step 2: Collecting, grouping, rows**

**Create `extension/src/core/images.ts`:**
```ts
import type { Row } from "@scraper61/shared";
import { abs, norm } from "./dom";

export type FoundImage = { url: string; width: number; height: number; alt: string; source: "img" | "background" | "meta" };

/** The largest candidate of a srcset (by its w or x descriptor; the first when there are none). */
export function largestSrc(srcset: string | null): string {
  let best = "";
  let size = -1;
  for (const part of (srcset ?? "").split(/,\s+/)) {
    const [url, d = ""] = part.trim().split(/\s+/);
    const n = parseFloat(d) || 0;
    if (url && n > size) [best, size] = [url, n];
  }
  return best;
}

/**
 * Every image of the page: img (src, srcset, lazy data-src / data-lazy-src / data-original / data-srcset), picture sources,
 * inline or computed CSS backgrounds and og:image / twitter:image. http(s) only (no data: placeholders), once per URL.
 * Sizes come from the loaded image, else the width/height attributes; unknown sizes are measured by loading the image
 * (≤ 200 of them, ≤ measureMs in total; 0 skips measuring).
 */
export async function collectImages(doc: Document, measureMs = 3000): Promise<FoundImage[]> {
  const found = new Map<string, FoundImage>();
  const add = (raw: string | null | undefined, source: FoundImage["source"], alt = "", width = 0, height = 0) => {
    const v = raw?.trim();
    if (!v || v.startsWith("data:")) return;
    const url = abs(doc, v);
    if (!/^https?:\/\//i.test(url)) return;
    const cur = found.get(url);
    if (!cur) found.set(url, { url, width, height, alt, source });
    else if (!cur.width && width) Object.assign(cur, { width, height });
  };
  for (const img of doc.querySelectorAll("img")) {
    const alt = norm(img.getAttribute("alt"));
    const w = Number(img.getAttribute("width")) || 0;
    const h = Number(img.getAttribute("height")) || 0;
    for (const a of ["data-src", "data-lazy-src", "data-original"]) add(img.getAttribute(a), "img", alt, w, h);
    add(largestSrc(img.getAttribute("data-srcset")), "img", alt);
    add(largestSrc(img.getAttribute("srcset")), "img", alt);
    add(img.currentSrc || img.getAttribute("src"), "img", alt, img.naturalWidth || w, img.naturalHeight || h);
  }
  for (const s of doc.querySelectorAll("picture source[srcset]")) add(largestSrc(s.getAttribute("srcset")), "img");
  for (const el of [...doc.querySelectorAll("body *")].slice(0, 5000)) {
    const bg = (el as HTMLElement).style?.backgroundImage || doc.defaultView?.getComputedStyle(el).backgroundImage || "";
    for (const m of bg.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) add(m[1], "background");
  }
  for (const m of doc.querySelectorAll('meta[property="og:image"], meta[name="og:image"], meta[name="twitter:image"], meta[property="twitter:image"]')) add(m.getAttribute("content"), "meta");
  const all = [...found.values()];
  if (measureMs > 0) await measure(all.filter((i) => !i.width).slice(0, 200), measureMs);
  return all;
}

function measure(images: FoundImage[], ms: number): Promise<unknown> {
  const loads = images.map(
    (i) =>
      new Promise<void>((done) => {
        const im = new Image();
        im.onload = () => {
          Object.assign(i, { width: im.naturalWidth, height: im.naturalHeight });
          done();
        };
        im.onerror = () => done();
        im.src = i.url;
      }),
  );
  return Promise.race([Promise.all(loads), new Promise((r) => setTimeout(r, ms))]);
}

/** icon ≤ 64 px, small < 300, medium < 800, large; unknown without a size. */
export function sizeCategory(w: number, h: number): string {
  const m = Math.max(w, h);
  return !m ? "unknown" : m <= 64 ? "icon" : m < 300 ? "small" : m < 800 ? "medium" : "large";
}

/**
 * Groups images by size: an image joins the first group whose first image is within ±15% in width and height, else starts
 * a group named by its size ("300x200"). reps is the run's list of groups, extended in place (streaming-friendly).
 */
export function sizeGroup(reps: [number, number][], w: number, h: number): string {
  if (!w || !h) return "unknown";
  const near = (a: number, b: number) => Math.abs(a - b) <= 0.15 * b;
  const g = reps.find(([gw, gh]) => near(w, gw) && near(h, gh)) ?? (reps.push([w, h]), [w, h]);
  return `${g[0]}x${g[1]}`;
}

/** An image as a row: url, width, height, alt, page, group, size, source. */
export const imageRow = (i: FoundImage, page: string, reps: [number, number][]): Row => ({
  url: i.url,
  width: i.width ? String(i.width) : "",
  height: i.height ? String(i.height) : "",
  alt: i.alt,
  page,
  group: sizeGroup(reps, i.width, i.height),
  size: sizeCategory(i.width, i.height),
  source: i.source,
});
```

- [ ] **Step 3: The job, the content command, the runner**

In `shared/src/protocol.ts` replace
```ts
  | { mode: "contacts"; urls: string[]; contacts: ContactsOptions; options: RunOptions };
```
with
```ts
  | { mode: "contacts"; urls: string[]; contacts: ContactsOptions; options: RunOptions }
  /** every image of each url: one row per image (url, width, height, alt, page, group, size, source) */
  | { mode: "images"; urls: string[]; options: RunOptions };
```

In `extension/src/messages.ts` replace
```ts
  | { cmd: "contacts"; options: ContactsOptions };
```
with
```ts
  | { cmd: "contacts"; options: ContactsOptions }
  | { cmd: "images" };
```

In `extension/src/content/index.ts` replace
```ts
import { autoFields, checkCss, fieldsForElement } from "../core/fields";
```
with
```ts
import { autoFields, checkCss, fieldsForElement } from "../core/fields";
import { collectImages } from "../core/images";
```
and replace
```ts
      return pageContacts(document, m.options);
```
with
```ts
      return pageContacts(document, m.options);
    case "images":
      await waitForContent(document, 8000, 400, 2);
      return { images: await collectImages(document) };
```

**Create `extension/src/sw/images.ts`:**
```ts
import type { RemoteJob, Row } from "@scraper61/shared";
import { imageRow, type FoundImage } from "../core/images";
import { jitter, pool, sleep } from "../core/pool";
import type { Emit } from "../jobs";
import { assertHttp, inject, laneTabs, send } from "./tabs";

/**
 * mode "images": every image of each URL, one row each (url, width, height, alt, page, group, size, source), each image
 * URL once per run. Groups (±15% in width and height) span the whole run. Downloading is the panel's or the images_dir sink's job.
 */
export async function runImages(job: Extract<RemoteJob, { mode: "images" }>, emit: Emit, signal: AbortSignal): Promise<void> {
  job.urls.forEach(assertHttp);
  const o = job.options;
  const tabs = laneTabs(o.timeoutMs);
  const reps: [number, number][] = [];
  const seen = new Set<string>();
  let count = 0;
  let done = 0;
  try {
    await pool(
      job.urls,
      o.concurrency,
      async (url, _i, w) => {
        let rows: Row[];
        try {
          const tabId = await tabs.load(w, url);
          await inject(tabId);
          const { images } = await send<{ images: FoundImage[] }>(tabId, { cmd: "images" });
          rows = images.filter((i) => !seen.has(i.url) && seen.add(i.url)).map((i) => imageRow(i, url, reps));
        } catch (e) {
          await tabs.reset(w);
          rows = [{ _url: url, _error: e instanceof Error ? e.message : String(e) }];
        }
        rows = rows.slice(0, (o.maxItems ?? Infinity) - count);
        const at = count;
        count += rows.length; // reserved before the await: lanes emit concurrently
        if (rows.length) await emit.rows(rows, at);
        emit.progress(++done, job.urls.length, url);
        if (!signal.aborted) await sleep(jitter(Math.min(o.delayMs, 10000), o.jitterPct));
      },
      signal,
    );
  } finally {
    await tabs.close();
  }
}
```

In `extension/src/sw/remote.ts` replace
```ts
import { runDetails } from "./details";
```
with
```ts
import { runDetails } from "./details";
import { runImages } from "./images";
```
and replace
```ts
  if (job.mode === "contacts") return runContacts(job, emit, signal);
```
with
```ts
  if (job.mode === "contacts") return runContacts(job, emit, signal);
  if (job.mode === "images") return runImages(job, emit, signal);
```

- [ ] **Step 4: Verify**

Run: `npm test && npm run typecheck`
Expected: every test passes (the new ones included); typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add shared/src extension/src extension/test/images.test.ts
git commit -m "feat(ext): images mode — img/srcset/lazy/CSS/og:image, size groups (±15%), size categories" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: `scrape`, recipes and legacy import for contacts, text and images

**Files:**
- Modify: `daemon/src/schemas.ts`, `daemon/src/api.ts`, `daemon/src/recipe.ts`, `daemon/src/legacy.ts`, `daemon/src/mcp.ts`
- Test: `daemon/test/api.test.ts`, `daemon/test/recipe.test.ts`, `daemon/test/legacy.test.ts`

- [ ] **Step 1: Write the failing tests**

In `daemon/test/api.test.ts` replace
```ts
import { DEFAULT_OPTIONS, type RemoteJob } from "@scraper61/shared";
```
with
```ts
import { DEFAULT_CONTACTS, DEFAULT_OPTIONS, DEFAULT_TEXT, type RemoteJob } from "@scraper61/shared";
```

Append to `daemon/test/api.test.ts`:
```ts

describe("contacts, images and text", () => {
  const u = ["https://a.test/1"];
  it("take urls (or url); their options get the defaults", () => {
    expect(toRemoteJob(scrapeArgs.parse({ mode: "contacts", urls: u }))).toEqual({ mode: "contacts", urls: u, contacts: DEFAULT_CONTACTS, options: DEFAULT_OPTIONS });
    expect(toRemoteJob(scrapeArgs.parse({ mode: "contacts", url: u[0], contacts: { maxDepth: 0 } }))).toMatchObject({ urls: u, contacts: { ...DEFAULT_CONTACTS, maxDepth: 0 } });
    expect(toRemoteJob(scrapeArgs.parse({ mode: "images", urls: u }))).toEqual({ mode: "images", urls: u, options: DEFAULT_OPTIONS });
    expect(toRemoteJob(scrapeArgs.parse({ mode: "text", urls: u }))).toEqual({ mode: "details", urls: u, actions: [], steps: [{ kind: "text", options: DEFAULT_TEXT }], options: DEFAULT_OPTIONS });
    expect(() => toRemoteJob(scrapeArgs.parse({ mode: "contacts" }))).toThrow(/contacts mode needs urls/);
    expect(() => scrapeArgs.parse({ mode: "contacts", urls: u, contacts: { customPatterns: [{ name: "x", pattern: "(" }] } })).toThrow(/regular expression/);
    expect(() => scrapeArgs.parse({ mode: "contacts", urls: u, contacts: { maxDepth: 9 } })).toThrow();
  });

  it("the fixed-column modes keep their columns unless clean is true", async () => {
    const events: RunEvent[] = [{ type: "rows", startIdx: 0, rows: [{ _url: "https://a.test/1", emails: "", linkedin: "" }] }, { type: "done", status: "completed" }];
    expect((await scrape(deps(events), { mode: "contacts", urls: u })).columns).toEqual(["_url", "emails", "linkedin"]);
    expect((await scrape(deps(events), { mode: "contacts", urls: u, clean: true })).columns).toEqual(["_url"]);
  });
});
```

In `daemon/test/recipe.test.ts` replace
```ts
import { DEFAULT_OPTIONS, type Recipe } from "@scraper61/shared";
```
with
```ts
import { DEFAULT_CONTACTS, DEFAULT_OPTIONS, DEFAULT_SHOPIFY, DEFAULT_TEXT, type Recipe } from "@scraper61/shared";
```

Append to `daemon/test/recipe.test.ts`:
```ts

describe("contacts, images and text recipes", () => {
  const urls = ["https://a.test/1", "https://a.test/2"];
  it("many urls (or urls at run time) and their options", () => {
    expect(recipeToJob(parse({ mode: "contacts", start: { urls }, contacts: { maxDepth: 2 } }))).toEqual({ mode: "contacts", urls, contacts: { ...DEFAULT_CONTACTS, maxDepth: 2 }, options: DEFAULT_OPTIONS });
    expect(recipeToJob(parse({ mode: "images", start: {} }), urls)).toEqual({ mode: "images", urls, options: DEFAULT_OPTIONS });
    expect(recipeToJob(parse({ mode: "text", start: { urls } }))).toEqual({ mode: "details", urls, actions: [], steps: [{ kind: "text", options: DEFAULT_TEXT }], options: DEFAULT_OPTIONS });
    expect(issues({ mode: "text", start: { urls }, item: "div.x" })).toMatch(/text recipes take no list/);
  });
});
```

`DEFAULT_SHOPIFY` is used by Task 12's tests.

In `daemon/test/legacy.test.ts` replace
```ts
      importLegacy(legacy([LIST, { type: "LOAD_MORE", method: "event" }, { type: "LOAD_MORE", method: "bulk_extraction" }, { type: "EXTRACT_PAGES_EMAIL" }])),
    ).toThrow(/unsupported: LOAD_MORE method "event"; LOAD_MORE method "bulk_extraction"; EXTRACT_PAGES_EMAIL \(arrives in phase 4\)/);
```
with
```ts
      importLegacy(legacy([LIST, { type: "LOAD_MORE", method: "event" }, { type: "LOAD_MORE", method: "bulk_extraction" }, { type: "EXTRACT_PAGES_PHONE" }])),
    ).toThrow(/unsupported: LOAD_MORE method "event"; LOAD_MORE method "bulk_extraction"; EXTRACT_PAGES_PHONE/);
```

Append to `daemon/test/legacy.test.ts`:
```ts

describe("importLegacy (email and text extractors)", () => {
  const email = {
    type: "EXTRACT_PAGES_EMAIL",
    config: { maxConcurrentTabs: 2, maxDepth: 2, maxLinksPerPage: 5, stayOnDomain: false, domainFilters: ["shop.test"], enableSocialMediaDetection: true, socialMediaPlatforms: { linkedin: true, github: true, twitter: false } },
  };

  it("email extractor → contacts; text extractor → text; urls at run time", () => {
    const { raw, warnings } = importLegacy(legacy([email]));
    expect(recipeSchema.parse(raw)).toMatchObject({
      mode: "contacts",
      contacts: { emails: true, social: true, platforms: ["linkedin", "github"], maxDepth: 2, maxLinksPerPage: 5, stayOnDomain: false, domainFilters: ["shop.test"] },
      options: { concurrency: 2 },
    });
    expect(warnings).toEqual([expect.stringMatching(/run_recipe/)]);
    expect(importLegacy(legacy([{ ...email, config: { enableSubPageScanning: false } }])).raw.contacts).toEqual({ maxDepth: 0 });
    expect(recipeSchema.parse(importLegacy(legacy([{ type: "EXTRACT_PAGES_TEXT", config: { removeAds: false } }])).raw)).toMatchObject({ mode: "text", text: { removeAds: false, cleanText: true } });
  });

  it("a list feeding one of them, or two page extractors, are refused", () => {
    expect(() => importLegacy(legacy([LIST, email]))).toThrow(/EXTRACT_LIST together with EXTRACT_PAGES_EMAIL/);
    expect(() => importLegacy(legacy([email, { type: "EXTRACT_PAGES_TEXT" }]))).toThrow(/more than one page extractor/);
  });
});
```

Run: `npx vitest run daemon/test`
Expected: FAIL — contacts/images/text are not scrape modes, the recipe schema rejects them, the legacy importer still refuses EXTRACT_PAGES_EMAIL.

- [ ] **Step 2: Option schemas and the scrape arguments**

In `daemon/src/schemas.ts` replace
```ts
import { z } from "zod";

```
with
```ts
import { z } from "zod";
import { SOCIAL_PLATFORMS } from "@scraper61/shared";

```
and replace
```ts
export const detectShape = { url: httpUrl, browser };
```
with
```ts
const isRegex = (s: string) => {
  try {
    new RegExp(s);
    return true;
  } catch {
    return false;
  }
};
const domain = z.string().regex(/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i, "a domain like example.com");

// Phase-4 option objects use the recipe's own (camelCase) names in scrape too, so they copy into save_recipe as is.
export const contactsOptions = z
  .object({
    emails: z.boolean().default(true),
    social: z.boolean().default(true),
    platforms: z.array(z.enum(SOCIAL_PLATFORMS)).min(1).optional().describe("default all: linkedin, twitter (x.com too), facebook, instagram, youtube, tiktok, github, pinterest"),
    customPatterns: z
      .array(z.object({ name: z.string().regex(/^[a-z][a-z0-9_]{0,30}$/, "a lowercase column name"), pattern: z.string().min(1).max(500).refine(isRegex, "must be a valid regular expression") }))
      .max(20)
      .optional()
      .describe('extra columns {name, pattern}: the links matching a regex, e.g. {name: "mastodon", pattern: "^https://mastodon\\.social/@"}'),
    maxDepth: z.number().int().min(0).max(3).default(1).describe("sub-page link hops from each url (0 = the url only)"),
    maxLinksPerPage: z.number().int().min(1).max(50).default(10).describe("sub-pages opened per page (contact/about-like first)"),
    stayOnDomain: z.boolean().default(true),
    domainFilters: z.array(domain).max(50).optional().describe("keep only emails at these domains (and their subdomains)"),
  })
  .strict();
export const textOptions = z
  .object({ cleanText: z.boolean().default(true), removeAds: z.boolean().default(true), removeNavigation: z.boolean().default(true), includeMetadata: z.boolean().default(true) })
  .strict();

export const detectShape = { url: httpUrl, browser };
```
and replace
```ts
  mode: z.enum(["list", "details", "api"]).default("list"),
  url: httpUrl.optional().describe("list mode: the page with the list"),
  urls: z.array(httpUrl).max(5000).optional().describe("details mode: pages to visit"),
```
with
```ts
  mode: z.enum(["list", "details", "api", "contacts", "images", "text"]).default("list"),
  url: httpUrl.optional().describe("list/api: the page"),
  urls: z.array(httpUrl).max(5000).optional().describe("details, contacts, images, text: pages to visit"),
```
and replace
```ts
  api: z.object({ url_pattern: z.string().min(1), items_path: z.string().min(1) }).optional().describe("api mode: url_pattern and items_path of an endpoint from capture_api"),
```
with
```ts
  api: z.object({ url_pattern: z.string().min(1), items_path: z.string().min(1) }).optional().describe("api mode: url_pattern and items_path of an endpoint from capture_api"),
  contacts: contactsOptions.optional().describe("contacts mode options"),
  text: textOptions.optional().describe("text mode options"),
```
and replace
```ts
  clean: z.boolean().optional().describe("drop empty and duplicate columns (default true)"),
```
with
```ts
  clean: z.boolean().optional().describe("drop empty and duplicate columns (default true for list, details, api; false for the fixed-column modes)"),
```
and replace
```ts
const isRegex = (s: string) => {
  try {
    new RegExp(s);
    return true;
  } catch {
    return false;
  }
};
export const discoverShape
```
with
```ts
export const discoverShape
```

- [ ] **Step 3: Jobs and cleaning defaults**

In `daemon/src/api.ts` replace
```ts
import { clean, DEFAULT_OPTIONS, type CleanOptions,
```
with
```ts
import { clean, DEFAULT_CONTACTS, DEFAULT_OPTIONS, DEFAULT_TEXT, type CleanOptions,
```
and replace
```ts
  api: "No rows — call capture_api to see the JSON endpoints this page calls and pass their url_pattern and items_path",
};
```
with
```ts
  api: "No rows — call capture_api to see the JSON endpoints this page calls and pass their url_pattern and items_path",
};
/** Modes with fixed columns (Shopify's import template, image and contact columns): cleaning would drop or reorder them. */
const FIXED_COLUMNS = new Set(["contacts", "images", "text", "shopify", "maps"]);
export const defaultCleaning = (mode: string, given?: Partial<CleanOptions> | false) => given ?? (FIXED_COLUMNS.has(mode) ? false : undefined);
```
and replace
```ts
  if (a.mode === "details") {
    const urls = a.urls ?? (a.url ? [a.url] : []);
    if (!urls.length) throw new Error("details mode needs urls (or url)");
    const actions
```
with
```ts
  if (a.mode === "details" || a.mode === "contacts" || a.mode === "images" || a.mode === "text") {
    const urls = a.urls ?? (a.url ? [a.url] : []);
    if (!urls.length) throw new Error(`${a.mode} mode needs urls (or url)`);
    if (a.mode === "contacts") return { mode: "contacts", urls, contacts: a.contacts ?? DEFAULT_CONTACTS, options };
    if (a.mode === "images") return { mode: "images", urls, options };
    if (a.mode === "text") return { mode: "details", urls, actions: [], steps: [{ kind: "text", options: a.text ?? DEFAULT_TEXT }], options };
    const actions
```
and replace
```ts
  return waitView(d, await startWithSession(d, conn, job, a, { cleaning: a.clean === false ? false : undefined }, cleanup), a.wait_seconds);
```
with
```ts
  const cleaning = defaultCleaning(a.mode, a.clean === undefined ? undefined : a.clean ? {} : false);
  return waitView(d, await startWithSession(d, conn, job, a, { cleaning }, cleanup), a.wait_seconds);
```
and replace
```ts
  return startWithSession(d, conn, job, spec, { cleaning: r.cleaning, recipeId: r.id, after: (runId) => deliverSinks(d, runId, r) }, cleanup);
```
with
```ts
  return startWithSession(d, conn, job, spec, { cleaning: defaultCleaning(r.mode, r.cleaning), recipeId: r.id, after: (runId) => deliverSinks(d, runId, r) }, cleanup);
```

- [ ] **Step 4: Recipes**

In `daemon/src/recipe.ts` replace
```ts
import { DEFAULT_OPTIONS, type DetailsAction, type Recipe, type RemoteJob } from "@scraper61/shared";
import { field as cssField, httpUrl } from "./schemas";
```
with
```ts
import { DEFAULT_CONTACTS, DEFAULT_OPTIONS, DEFAULT_TEXT, type DetailsAction, type Recipe, type RemoteJob } from "@scraper61/shared";
import { contactsOptions, field as cssField, httpUrl, textOptions } from "./schemas";
```
and replace
```ts
  mode: z.enum(["list", "details", "api"]),
  start: z.object({ urls: z.array(httpUrl).min(1).max(5000).optional() }).default({}).describe("list: [the page]; details: the pages (or pass urls to run_recipe)"),
```
with
```ts
  mode: z.enum(["list", "details", "api", "contacts", "images", "text"]),
  start: z
    .object({ urls: z.array(httpUrl).min(1).max(5000).optional() })
    .default({})
    .describe("list, api: [the page]; details, contacts, images, text: the pages (or pass urls to run_recipe)"),
```
and replace
```ts
    .describe("api mode: an endpoint from capture_api (urlPattern = its url_pattern, itemsPath = its items_path)"),
```
with
```ts
    .describe("api mode: an endpoint from capture_api (urlPattern = its url_pattern, itemsPath = its items_path)"),
  contacts: contactsOptions.optional().describe("contacts mode options"),
  text: textOptions.optional().describe("text mode options"),
```
and replace
```ts
    .describe("false keeps rows as scraped; default drops empty rows/columns and duplicate columns"),
```
with
```ts
    .describe("false keeps rows as scraped; default drops empty rows/columns and duplicate columns (list, details, api) — the fixed-column modes default to false"),
```
and replace
```ts
  if (r.mode === "details" && (r.list || r.item !== undefined || r.candidate !== undefined || p)) bad("details recipes take no list, item, candidate or pagination");
```
with
```ts
  if (r.mode !== "list" && r.mode !== "api" && (r.list || r.item !== undefined || r.candidate !== undefined || p)) bad(`${r.mode} recipes take no list, item, candidate or pagination`);
```
and replace
```ts
    return { mode: "details", urls: u, fields: r.fields, actions, steps: r.details?.steps, options: r.options };
  }
```
with
```ts
    return { mode: "details", urls: u, fields: r.fields, actions, steps: r.details?.steps, options: r.options };
  }
  if (r.mode === "text") return { mode: "details", urls: u, actions: [], steps: [{ kind: "text", options: r.text ?? DEFAULT_TEXT }], options: r.options };
  if (r.mode === "contacts") return { mode: "contacts", urls: u, contacts: r.contacts ?? DEFAULT_CONTACTS, options: r.options };
  if (r.mode === "images") return { mode: "images", urls: u, options: r.options };
```

- [ ] **Step 5: Legacy email and text extractors**

In `daemon/src/legacy.ts` replace
```ts
import type { SelectorCandidate, SelectorSet } from "@scraper61/shared";
```
with
```ts
import { SOCIAL_PLATFORMS, type SelectorCandidate, type SelectorSet } from "@scraper61/shared";
```
and replace
```ts
const PHASE4 = ["EXTRACT_PAGES_EMAIL", "EXTRACT_PAGES_TEXT", "EXTRACT_PAGES_GOOGLE_MAPS"];
```
with
```ts
const PAGES = ["EXTRACT_PAGES", "EXTRACT_PAGES_EMAIL", "EXTRACT_PAGES_TEXT", "EXTRACT_PAGES_GOOGLE_MAPS"];
```
and replace
```ts
const defined = (o: Json): Json => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
```
with
```ts
const defined = (o: Json): Json => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const flag = (v: unknown) => (typeof v === "boolean" ? v : undefined);

/** A page extractor's config → run options (the page tools share it). */
const pageOptions = (c: Json): Json =>
  defined({
    concurrency: clamp(c.maxConcurrentTabs, 1, 10),
    delayMs: clamp(c.delayBetweenRequests, 0, 60_000),
    jitterPct: c.randomizeDelays === false ? 0 : clamp(c.delayRandomizationRange, 0, 100),
    timeoutMs: clamp(c.timeoutPerPage, 1000, 120_000),
  });
```
and replace
```ts
      if (steps.length) raw.details = { steps };
      const c: Json = a.config ?? {};
      raw.options = defined({
        concurrency: clamp(c.maxConcurrentTabs, 1, 10),
        delayMs: clamp(c.delayBetweenRequests, 0, 60_000),
        jitterPct: c.randomizeDelays === false ? 0 : clamp(c.delayRandomizationRange, 0, 100),
        timeoutMs: clamp(c.timeoutPerPage, 1000, 120_000),
      });
      warnings.push("page extractor recipes carry no URLs: pass urls to run_recipe");
    } else unsupported.push(PHASE4.includes(type) ? `${type} (arrives in phase 4)` : type);
  }
  const types = new Set(actions.map((a) => a?.type));
  if (types.has("EXTRACT_LIST") && types.has("EXTRACT_PAGES")) unsupported.push("EXTRACT_LIST together with EXTRACT_PAGES (a list feeding a page extractor: import them as two recipes)");
```
with
```ts
      if (steps.length) raw.details = { steps };
      raw.options = pageOptions(a.config ?? {});
      warnings.push("page extractor recipes carry no URLs: pass urls to run_recipe");
    } else if (type === "EXTRACT_PAGES_EMAIL") {
      // ponytail: the settings may sit on the action or in its config; both are read (the config wins)
      const c: Json = { ...a, ...(a.config ?? {}) };
      raw.mode = "contacts";
      const platforms = c.socialMediaPlatforms && typeof c.socialMediaPlatforms === "object" ? SOCIAL_PLATFORMS.filter((p) => c.socialMediaPlatforms[p] === true) : undefined;
      raw.contacts = defined({
        social: flag(c.enableSocialMediaDetection),
        platforms: platforms?.length ? platforms : undefined,
        maxDepth: c.enableSubPageScanning === false ? 0 : clamp(c.maxDepth, 0, 3),
        maxLinksPerPage: clamp(c.maxLinksPerPage, 1, 50),
        stayOnDomain: flag(c.stayOnDomain),
        domainFilters: Array.isArray(c.domainFilters) && c.domainFilters.length ? c.domainFilters.filter((d: unknown) => typeof d === "string") : undefined,
      });
      raw.options = pageOptions(c);
      if (Array.isArray(c.customSocialMediaPatterns) && c.customSocialMediaPatterns.length) warnings.push("custom social media patterns are not imported: add them as contacts.customPatterns");
      warnings.push("email extractor recipes carry no URLs: pass urls to run_recipe");
    } else if (type === "EXTRACT_PAGES_TEXT") {
      const c: Json = { ...a, ...(a.config ?? {}) };
      raw.mode = "text";
      raw.text = defined({ cleanText: flag(c.cleanText), removeAds: flag(c.removeAds), removeNavigation: flag(c.removeNavigation), includeMetadata: flag(c.includeMetadata) });
      raw.options = pageOptions(c);
      warnings.push("text extractor recipes carry no URLs: pass urls to run_recipe");
    } else unsupported.push(type);
  }
  const types = new Set(actions.map((a) => a?.type));
  const pages = PAGES.filter((t) => types.has(t));
  if (types.has("EXTRACT_LIST") && pages.length) unsupported.push(`EXTRACT_LIST together with ${pages[0]} (a list feeding a page extractor: import them as two recipes)`);
  if (pages.length > 1) unsupported.push(`more than one page extractor (${pages.join(", ")})`);
```

`EXTRACT_PAGES_GOOGLE_MAPS` stays unsupported until Task 12.

- [ ] **Step 6: Tell agents**

In `daemon/src/mcp.ts` replace
```ts
pagination (e.g. "scroll") triggers more requests. Returns the run_id quickly:
```
with
```ts
pagination (e.g. "scroll") triggers more requests. mode "contacts": emails (plain, obfuscated, mailto) and social profile links of urls and their sub-pages (contacts {maxDepth, maxLinksPerPage, stayOnDomain, platforms, customPatterns, domainFilters}), one row per url. mode "text": the main text, word count and metadata of urls (text {cleanText, removeAds, removeNavigation, includeMetadata}). mode "images": every image of urls, one row each (url, width, height, alt, page, group, size, source). Returns the run_id quickly:
```
and replace
```ts
mode "details": details.steps or fields; the urls may also be given to run_recipe.
```
with
```ts
mode "details": details.steps or fields; the urls may also be given to run_recipe. modes "contacts", "images", "text" take start.urls (or urls at run time) and their options object like scrape.
```
and replace
```ts
page extractor with json_ld / page_metadata / phone).
```
with
```ts
page extractor with json_ld / page_metadata / phone, email & social and text extractors).
```

- [ ] **Step 7: Verify**

Run: `npm test && npm run typecheck`
Expected: every test passes (the new ones included); typecheck exits 0.

- [ ] **Step 8: Commit**

```bash
git add daemon/src daemon/test
git commit -m "feat(daemon): scrape, recipes and legacy import for contacts, text and images; fixed-column modes keep their columns" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: The `images_dir` sink

**Files:**
- Modify: `daemon/src/sitemap.ts` (`fetchBody`, exported `privateHost`), `daemon/src/sinks.ts`, `daemon/src/config.ts`, `shared/src/recipe.ts`, `daemon/src/recipe.ts`, `daemon/src/schemas.ts`, `daemon/src/api.ts`, `daemon/src/mcp.ts`
- Test: `daemon/test/sinks.test.ts`, `daemon/test/api.test.ts`, `daemon/test/recipe.test.ts`

It downloads the `url` column of an images run into a new folder `<base>-images-<time>` in the exports dir. Each fetch goes through the sitemap guard, the one `discover_urls` uses: http(s) only, redirects (≤ 3) re-checked, and no private address unless the image's page is on one (local development). Limits: ≤ 2000 images, 20 MB and 30 s each. Files are created with `"wx"`.

- [ ] **Step 1: Write the failing tests**

In `daemon/test/sinks.test.ts` replace
```ts
import { deliver, deliverAll, slug, toPostgres, toSheets, type SinkTarget } from "../src/sinks";
```
with
```ts
import { deliver, deliverAll, slug, toImagesDir, toPostgres, toSheets, type SinkTarget } from "../src/sinks";
```

Append to `daemon/test/sinks.test.ts`:
```ts

describe("images_dir sink", () => {
  const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const hits: string[] = [];
  const images = createServer((req, res) => {
    hits.push(req.url ?? "");
    if (req.url === "/moved") return void res.writeHead(302, { location: "/img/a.png" }).end();
    if (req.url?.startsWith("/img/")) return void res.writeHead(200, { "content-type": "image/png" }).end(PNG);
    res.writeHead(404).end();
  });
  let base = "";
  beforeAll(async () => {
    await new Promise<void>((r) => images.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(images.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => images.close(() => r())));

  it("downloads the url column into a new folder, named by the template; redirects followed", async () => {
    const t = { ...target(), rows: [{ url: `${base}/img/a.png`, page: `${base}/p`, alt: "Red shoe" }, { url: `${base}/moved`, page: `${base}/p`, alt: "again" }, { url: "javascript:x", page: "", alt: "" }] };
    const r = await deliver({ type: "images_dir", template: "{index}-{alt}" }, t);
    const dir = r.split(" → ")[1];
    expect(r).toBe(`2 images → ${dir}`);
    expect(dir).toMatch(/laptops-images-[\d-TZ]+$/);
    expect(readdirSync(dir).sort()).toEqual(["1-Red_shoe.png", "2-again.png"]);
    expect(readFileSync(join(dir, "1-Red_shoe.png"))).toEqual(PNG);
  });

  it("never fetches a private address for a public page; reports failures, fails when nothing was saved", async () => {
    hits.length = 0;
    const rows = [{ url: `${base}/img/a.png`, page: "https://public.example/p" }];
    await expect(toImagesDir({}, { ...target(), rows })).rejects.toThrow(/no image could be saved \(skipped: private address\)/);
    expect(hits).toEqual([]);
    const some = await toImagesDir({}, { ...target(), rows: [{ url: `${base}/img/b.png`, page: `${base}/` }, { url: `${base}/gone.png`, page: `${base}/` }] });
    expect(some).toMatch(/^1 images → .* \(1 failed, e\.g\. .*HTTP 404\)$/);
  });

  it("is a config sink without secrets", () => {
    expect(sinkDef.parse({ type: "images_dir", template: "{index}" })).toEqual({ type: "images_dir", template: "{index}" });
    expect(() => sinkDef.parse({ type: "images_dir", path: "/etc" })).toThrow();
  });
});
```

Append to `daemon/test/api.test.ts`:
```ts

describe("export_run images_dir", () => {
  it("fails clearly when no image of the run could be saved", async () => {
    const d = deps([{ type: "rows", startIdx: 0, rows: [{ url: "http://127.0.0.1:1/a.png", page: "http://127.0.0.1:1/" }] }, { type: "done", status: "completed" }]);
    const r = await scrape(d, { mode: "images", urls: ["http://127.0.0.1:1/"] });
    await expect(exportRun(d, { run_id: r.run_id, format: "images_dir" })).rejects.toThrow(/no image could be saved/);
  });
});
```

Append to `daemon/test/recipe.test.ts`:
```ts

describe("images_dir inline sink", () => {
  it("a recipe may name it with a template, never a path", () => {
    expect(parse({ mode: "images", sinks: [{ type: "images_dir", template: "{index}" }] }).sinks).toEqual([{ type: "images_dir", template: "{index}" }]);
    expect(issues({ sinks: [{ type: "images_dir", path: "/etc" }] })).toMatch(/^sinks/);
  });
});
```

Run: `npx vitest run daemon/test`
Expected: FAIL — `toImagesDir` is not exported; images_dir is not a format or a sink.

- [ ] **Step 2: A binary fetch with the sitemap guard**

In `daemon/src/sitemap.ts` replace
```ts
/** Whether host is, or resolves to (any of its addresses), a private address. */
async function privateHost(
```
with
```ts
/** Whether host is, or resolves to (any of its addresses), a private address. */
export async function privateHost(
```
and replace
```ts
/**
 * GET with a 10 s timeout and a 10 MB cap; http(s) only. Redirects (≤ 3) are followed by hand, each hop passing check first.
 */
export async function fetchText(url: string, check: (u: URL) => Promise<void> = async () => {}): Promise<string> {
  let r: Response;
  for (let hops = 0; ; hops++) {
    if (!/^https?:\/\//i.test(url)) throw new Error(`${url}: not http(s)`);
    await check(new URL(url));
    r = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
```
with
```ts
/** GET as text: fetchBody with its 10 s / 10 MB limits. */
export const fetchText = async (url: string, check?: (u: URL) => Promise<void>): Promise<string> => (await fetchBody(url, check)).body.toString("utf8");

/**
 * GET with a timeout (whole request) and a size cap; http(s) only. Redirects (≤ 3) are followed by hand, each hop passing
 * check first. type = the response's content-type.
 */
export async function fetchBody(url: string, check: (u: URL) => Promise<void> = async () => {}, maxBytes = MAX_BYTES, timeoutMs = 10_000): Promise<{ body: Buffer; type: string }> {
  const signal = AbortSignal.timeout(timeoutMs);
  let r: Response;
  for (let hops = 0; ; hops++) {
    if (!/^https?:\/\//i.test(url)) throw new Error(`${url}: not http(s)`);
    await check(new URL(url));
    r = await fetch(url, { redirect: "manual", signal });
```
and replace
```ts
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new Error(`${url}: larger than 10 MB`);
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}
```
with
```ts
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error(`${url}: larger than ${maxBytes / 1024 / 1024} MB`);
    }
    parts.push(value);
  }
  return { body: Buffer.concat(parts), type: r.headers.get("content-type") ?? "" };
}
```

- [ ] **Step 3: The sink**

In `daemon/src/sinks.ts` replace
```ts
import { lstatSync, mkdirSync, readFileSync } from "node:fs";
```
with
```ts
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
```
and replace
```ts
import type { Row, SinkRef } from "@scraper61/shared";
```
with
```ts
import { imageFileName, type Row, type SinkRef } from "@scraper61/shared";
```
and replace
```ts
import { writeExport } from "./exportfile";
```
with
```ts
import { writeExport } from "./exportfile";
import { fetchBody, privateHost } from "./sitemap";
```
and replace
```ts
    case "sqlite":
      return toSqlite(t);
```
with
```ts
    case "sqlite":
      return toSqlite(t);
    case "images_dir":
      return toImagesDir(def, t);
```
and replace
```ts
/** One <recipe>.db per recipe in the exports dir;
```
with
```ts
/** The exports dir itself: created 0700, never a symlink. */
function exportsRoot(dir: string): string {
  const root = resolve(dir);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!lstatSync(root).isDirectory()) throw new Error(`${root} must be a directory, not a symlink`);
  return root;
}

const MAX_IMAGES = 2000;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const TYPE_EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif", "image/svg+xml": "svg" };

/**
 * images_dir: downloads the url column of an images run (≤ 2000 images, ≤ 20 MB and 30 s each) into a new folder
 * <base>-images-<time> in the exports dir, named by template (default "{index}-{name}"). http(s) only; a private address
 * (redirect hops included) only when the image's page is on one too (local development, like discover_urls sitemap).
 * Files are created with "wx". A failed image is skipped; the delivery fails only when no image could be saved.
 */
export async function toImagesDir(def: { template?: string }, t: SinkTarget): Promise<string> {
  const dir = join(exportsRoot(t.exportsDir), `${t.base}-images-${stamp()}`);
  mkdirSync(dir, { mode: 0o700 }); // fails if it exists
  const local = new Map<string, Promise<boolean>>();
  const pageIsLocal = (page: string) => {
    const host = URL.canParse(page) ? new URL(page).hostname : "";
    if (!local.has(host)) local.set(host, host ? privateHost(host).catch(() => false) : Promise.resolve(false));
    return local.get(host)!;
  };
  const rows = t.rows.filter((r) => /^https?:\/\//i.test(r.url ?? "")).slice(0, MAX_IMAGES);
  let saved = 0;
  const errors: string[] = [];
  for (const [k, r] of rows.entries()) {
    try {
      const allowPrivate = await pageIsLocal(r.page ?? "");
      const check = async (u: URL) => {
        if (!allowPrivate && (await privateHost(u.hostname))) throw new Error("skipped: private address");
      };
      const { body, type } = await fetchBody(r.url, check, MAX_IMAGE_BYTES, 30_000);
      let name = imageFileName(def.template ?? "{index}-{name}", r, k + 1, TYPE_EXT[type.split(";")[0].trim()]);
      try {
        writeFileSync(join(dir, name), body, { flag: "wx", mode: 0o600 });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        name = imageFileName(`${def.template ?? "{index}-{name}"}-{index}`, r, k + 1, TYPE_EXT[type.split(";")[0].trim()]); // a template without {index} repeats
        writeFileSync(join(dir, name), body, { flag: "wx", mode: 0o600 });
      }
      saved++;
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  if (!saved && rows.length) throw new Error(`no image could be saved (${errors[0]})`);
  return `${saved} images → ${dir}${errors.length ? ` (${errors.length} failed, e.g. ${errors[0]})` : ""}`;
}

/** One <recipe>.db per recipe in the exports dir;
```
and replace
```ts
  const root = resolve(t.exportsDir);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!lstatSync(root).isDirectory()) throw new Error(`${root} must be a directory, not a symlink`);
  const file = join(root, `${t.base}.db`);
```
with
```ts
  const file = join(exportsRoot(t.exportsDir), `${t.base}.db`);
```

In `daemon/src/config.ts` replace
```ts
  z.object({ type: z.enum(["csv", "json", "jsonl", "xlsx", "sqlite"]) }).strict(),
```
with
```ts
  z.object({ type: z.enum(["csv", "json", "jsonl", "xlsx", "sqlite"]) }).strict(),
  z.object({ type: z.literal("images_dir"), template: z.string().min(1).max(200).optional() }).strict(),
```

In `shared/src/recipe.ts` replace
```ts
export type SinkRef = string | { type: FileSinkType };
```
with
```ts
export type SinkRef = string | { type: FileSinkType } | { type: "images_dir"; template?: string };
```

In `daemon/src/recipe.ts` replace
```ts
    .array(z.union([z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), z.object({ type: z.enum(["csv", "json", "jsonl", "xlsx", "sqlite"]) }).strict()]))
    .max(10)
    .optional()
    .describe('sink names from ~/.scraper61/config.json, or {type: "csv"|"json"|"jsonl"|"xlsx"|"sqlite"} written to ~/.scraper61/exports'),
```
with
```ts
    .array(
      z.union([
        z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
        z.object({ type: z.enum(["csv", "json", "jsonl", "xlsx", "sqlite"]) }).strict(),
        z.object({ type: z.literal("images_dir"), template: z.string().min(1).max(200).optional() }).strict(),
      ]),
    )
    .max(10)
    .optional()
    .describe('sink names from ~/.scraper61/config.json, or {type: "csv"|"json"|"jsonl"|"xlsx"|"sqlite"} written to ~/.scraper61/exports, or {type: "images_dir", template?} (images runs: the image files)'),
```

- [ ] **Step 4: `export_run format: "images_dir"`**

In `daemon/src/schemas.ts` replace
```ts
  format: z.enum(["csv", "json", "jsonl", "xlsx"]).default("csv"),
```
with
```ts
  format: z.enum(["csv", "json", "jsonl", "xlsx", "images_dir"]).default("csv").describe('"images_dir": download the url column of an images run into a new folder in ~/.scraper61/exports/'),
```
and replace
```ts
  sink: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional().describe("instead of a file: deliver to this sink from ~/.scraper61/config.json (retry after sink_errors)"),
```
with
```ts
  sink: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional().describe("instead of a file: deliver to this sink from ~/.scraper61/config.json (retry after sink_errors)"),
  template: z.string().min(1).max(200).optional().describe('images_dir: file names, e.g. "{index}-{alt}" — {any column}, {index}, {name} (the URL\'s file name), {host}'),
```

In `daemon/src/api.ts` replace
```ts
    return { run_id: a.run_id, sink: a.sink, result, rows: rows.length };
  }
```
with
```ts
    return { run_id: a.run_id, sink: a.sink, result, rows: rows.length };
  }
  if (a.format === "images_dir") {
    const result = await deliver({ type: "images_dir", template: a.template }, { runId: a.run_id, rows, exportsDir: join(d.cfg.home, "exports"), base: slug(a.run_id) });
    return { run_id: a.run_id, format: a.format, result, rows: rows.length };
  }
```

In `daemon/src/mcp.ts` replace
```ts
an existing file is never overwritten. Or pass sink
```
with
```ts
an existing file is never overwritten. format images_dir (an images run): downloads its images into a new folder there, named by template (default {index}-{name}). Or pass sink
```
and replace
```ts
every image of urls, one row each (url, width, height, alt, page, group, size, source).
```
with
```ts
every image of urls, one row each (url, width, height, alt, page, group, size, source) — export_run format "images_dir" downloads them.
```

- [ ] **Step 5: Verify**

Run: `npm test && npm run typecheck`
Expected: every test passes (the new ones included); typecheck exits 0.

- [ ] **Step 6: Commit**

```bash
git add shared/src daemon/src daemon/test
git commit -m "feat(daemon): images_dir sink and export_run format — guarded fetches (no private addresses, redirects re-checked), size/time caps, wx" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Side panel — EMAIL & SOCIAL, TEXT and IMAGES

**Files:**
- Create: `extension/src/ui/sidepanel/ModeTools.tsx`
- Modify: `extension/src/jobs.ts`, `extension/src/db.ts`, `extension/src/sw/job.ts`, `extension/src/sw/index.ts`, `extension/src/ui/sidepanel/App.tsx`, `extension/src/ui/sidepanel/PageTool.tsx`, `extension/static/manifest.json`
- Test: `extension/test/identity.test.ts`

The tools build the daemon's job shapes. The panel runs them with the existing job port: `ModeJob` → `runMode`, and rows land in IndexedDB as usual. TEXT is a details job with the text step. IMAGES scans the current tab directly: groups, a file-name template, and **Download**, which asks for the optional `downloads` permission on that click. Each tool can **Save as recipe** (Phase 3's `SaveRecipe`). UI code has no unit tests in this repo, so the compiler, the build and Task 9's e2e check it. Step 5 is the manual check.

- [ ] **Step 1: Write the failing test (the new optional permission)**

In `extension/test/identity.test.ts` replace
```ts
  it("cookies only as an optional permission, asked when the user allows a session", () => {
    expect(manifest.permissions).not.toContain("cookies");
    expect(manifest.optional_permissions).toEqual(["cookies"]);
```
with
```ts
  it("cookies and downloads only as optional permissions, asked when the user allows a session / downloads images", () => {
    expect(manifest.permissions).not.toContain("cookies");
    expect(manifest.permissions).not.toContain("downloads");
    expect(manifest.optional_permissions).toEqual(["cookies", "downloads"]);
```

In `extension/static/manifest.json` replace
```json
  "optional_permissions": ["cookies"],
```
with
```json
  "optional_permissions": ["cookies", "downloads"],
```

- [ ] **Step 2: `ModeJob` in the panel's job runner**

In `extension/src/jobs.ts` replace
```ts
import type { DetailsStep, PaginationSpec, Row, RunOptions } from "@scraper61/shared";
```
with
```ts
import type { DetailsStep, PaginationSpec, RemoteJob, Row, RunOptions } from "@scraper61/shared";
```
and replace
```ts
export type Job = ListJob | DetailsJob;
```
with
```ts
/** A side-panel run of a Phase-4 mode (contacts, images, shopify, maps): the daemon's job shape; tabId = the user's tab (maps). */
export type ModeJob = { kind: "mode"; title: string; url: string; job: RemoteJob; clean: boolean; tabId?: number };
export type Job = ListJob | DetailsJob | ModeJob;
```

In `extension/src/db.ts` replace
```ts
  kind: "list" | "details";
```
with
```ts
  /** list, details or the mode of a Phase-4 tool */
  kind: string;
```

In `extension/src/sw/job.ts` replace
```ts
import { runList } from "./list";
```
with
```ts
import { runList } from "./list";
import { runMode } from "./remote";
```
and replace
```ts
  const tableId = await createTable({ name: job.title, url: job.url, kind: job.kind, createdAt: t0, columns: [], rowCount: 0, status: "running" });
```
with
```ts
  const kind = job.kind === "mode" ? job.job.mode : job.kind;
  const tableId = await createTable({ name: job.title, url: job.url, kind, createdAt: t0, columns: [], rowCount: 0, status: "running" });
```
and replace
```ts
    if (job.kind === "list") await runList(job, emit, signal);
    else await runDetails(job, emit, signal);
```
with
```ts
    if (job.kind === "list") await runList(job, emit, signal);
    else if (job.kind === "mode") await runMode(job.job, emit, signal, job.tabId);
    else await runDetails(job, emit, signal);
```
and replace
```ts
    if (status !== "cancelled" && job.kind === "details" && raw.length && raw.every((r) => r._error)) {
```
with
```ts
    if (status !== "cancelled" && job.kind !== "list" && raw.length && raw.every((r) => r._error)) {
```

In `extension/src/sw/index.ts` replace
```ts
      const tabId = m.start.kind === "list" ? m.start.tabId : undefined;
```
with
```ts
      const tabId = m.start.kind === "details" ? undefined : m.start.tabId; // the user's tab (list, maps): one run at a time
```

- [ ] **Step 3: The tools**

In `extension/src/ui/sidepanel/PageTool.tsx` replace
```tsx
const parseUrls = (s: string) =>
```
with
```tsx
export const parseUrls = (s: string) =>
```

**Create `extension/src/ui/sidepanel/ModeTools.tsx`:**
```tsx
import { useEffect, useState, type ReactNode } from "react";
import { DEFAULT_CONTACTS, DEFAULT_OPTIONS, DEFAULT_TEXT, imageFileName, type ContactsOptions, type RemoteJob, type Row, type TextOptions } from "@scraper61/shared";
import { imageRow, type FoundImage } from "../../core/images";
import type { DetailsJob, ModeJob } from "../../jobs";
import { activeTab, errMsg, toContent } from "../shared";
import { parseUrls } from "./PageTool";
import { SaveRecipe } from "./SaveRecipe";

type Run = (job: ModeJob | DetailsJob) => void;
const host = (u: string) => (URL.canParse(u) ? new URL(u).hostname : "");
const modeJob = (title: string, url: string, job: RemoteJob, tabId?: number): ModeJob => ({ kind: "mode", title, url, job, clean: false, tabId });

function Check({ label, checked, onChange }: { label: ReactNode; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="row">
      <input type="checkbox" style={{ width: "auto" }} checked={checked} onChange={(e) => onChange(e.target.checked)} /> {label}
    </label>
  );
}

function Num({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <label className="row">
      <span style={{ whiteSpace: "nowrap" }}>{label}</span>
      <input type="number" min={min} max={max} value={value} onChange={(e) => onChange(Math.min(max, Math.max(min, Math.floor(Number(e.target.value)) || min)))} />
    </label>
  );
}

/** A URL list, prefilled with the current tab. */
function useUrls(): [string, (s: string) => void, string[]] {
  const [text, setText] = useState("");
  useEffect(() => void activeTab().then((t) => setText((s) => s || (t.url ?? "")), () => {}), []);
  return [text, setText, parseUrls(text)];
}

export function ContactsTool({ onRun }: { onRun: Run }) {
  const [text, setText, urls] = useUrls();
  const [o, setO] = useState<ContactsOptions>(DEFAULT_CONTACTS);
  const set = (p: Partial<ContactsOptions>) => setO({ ...o, ...p });
  return (
    <div className="card">
      <h3>Email & social extractor</h3>
      <textarea rows={4} placeholder="One URL per line" value={text} onChange={(e) => setText(e.target.value)} />
      <Check label="Emails (plain, obfuscated like “name [at] site [dot] com”, mailto)" checked={o.emails} onChange={(emails) => set({ emails })} />
      <Check label="Social links (LinkedIn, X, Facebook, Instagram, YouTube, TikTok, GitHub, Pinterest)" checked={o.social} onChange={(social) => set({ social })} />
      <Num label="Sub-page depth" value={o.maxDepth} min={0} max={3} onChange={(maxDepth) => set({ maxDepth })} />
      <Num label="Sub-pages per page" value={o.maxLinksPerPage} min={1} max={50} onChange={(maxLinksPerPage) => set({ maxLinksPerPage })} />
      <Check label="Stay on the same domain" checked={o.stayOnDomain} onChange={(stayOnDomain) => set({ stayOnDomain })} />
      <button className="primary" disabled={!urls.length} onClick={() => onRun(modeJob(`Contacts · ${host(urls[0])}`, urls[0], { mode: "contacts", urls, contacts: o, options: DEFAULT_OPTIONS }))}>
        Start · {urls.length} URLs
      </button>
      {urls.length > 0 && <SaveRecipe draft={() => ({ mode: "contacts", start: { urls }, contacts: o, options: DEFAULT_OPTIONS })} columns={["_url", "emails"]} defaultName="Contacts" />}
    </div>
  );
}

export function TextTool({ onRun }: { onRun: Run }) {
  const [text, setText, urls] = useUrls();
  const [o, setO] = useState<TextOptions>(DEFAULT_TEXT);
  const set = (p: Partial<TextOptions>) => setO({ ...o, ...p });
  const start = () => onRun({ kind: "details", title: `Text · ${host(urls[0])}`, url: urls[0], urls, steps: [{ kind: "text", options: o }], options: DEFAULT_OPTIONS, clean: false });
  return (
    <div className="card">
      <h3>Page text extractor</h3>
      <textarea rows={4} placeholder="One URL per line" value={text} onChange={(e) => setText(e.target.value)} />
      <Check label="Clean text (whitespace, repeated lines)" checked={o.cleanText} onChange={(cleanText) => set({ cleanText })} />
      <Check label="Remove ads and share / cookie blocks" checked={o.removeAds} onChange={(removeAds) => set({ removeAds })} />
      <Check label="Remove navigation, header and footer" checked={o.removeNavigation} onChange={(removeNavigation) => set({ removeNavigation })} />
      <Check label="Include page metadata" checked={o.includeMetadata} onChange={(includeMetadata) => set({ includeMetadata })} />
      <button className="primary" disabled={!urls.length} onClick={start}>
        Start · {urls.length} URLs
      </button>
      {urls.length > 0 && <SaveRecipe draft={() => ({ mode: "text", start: { urls }, text: o, options: DEFAULT_OPTIONS })} columns={["_url", "title"]} defaultName="Text" />}
    </div>
  );
}

export function ImagesTool({ onRun }: { onRun: Run }) {
  const [page, setPage] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [off, setOff] = useState<Set<string>>(new Set()); // unchecked groups
  const [template, setTemplate] = useState("{index}-{name}");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const byGroup = new Map<string, Row[]>();
  for (const r of rows) byGroup.set(r.group, [...(byGroup.get(r.group) ?? []), r]);
  const groups = [...byGroup].sort((a, b) => b[1].length - a[1].length);
  const chosen = rows.filter((r) => !off.has(r.group));

  async function scan() {
    setErr("");
    try {
      const t = await activeTab();
      const { images } = await toContent<{ images: FoundImage[] }>(t.id, { cmd: "images" });
      const reps: [number, number][] = [];
      setPage(t.url ?? "");
      setRows(images.map((i) => imageRow(i, t.url ?? "", reps)));
      setOff(new Set());
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  async function download() {
    setErr("");
    try {
      // first: the click is the gesture permissions.request needs
      if (!(await chrome.permissions.request({ permissions: ["downloads"] }))) throw new Error("Downloading needs the downloads permission.");
      const folder = `scraper61-${host(page) || "images"}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}`;
      for (const [k, r] of chosen.entries()) await chrome.downloads.download({ url: r.url, filename: `${folder}/${imageFileName(template, r, k + 1)}`, conflictAction: "uniquify" });
      setMsg(`${chosen.length} downloads started → Downloads/${folder}`);
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  return (
    <div className="card">
      <h3>Image downloader</h3>
      <button onClick={() => void scan()}>{rows.length ? "Scan again" : "Scan this page"}</button>
      {groups.map(([g, items]) => (
        <label key={g} className="row">
          <input type="checkbox" style={{ width: "auto" }} checked={!off.has(g)} onChange={(e) => setOff((s) => (e.target.checked ? new Set([...s].filter((x) => x !== g)) : new Set([...s, g])))} />
          <span style={{ flex: 1 }}>
            {g} · {items.length} · {items[0].size}
          </span>
          {items.slice(0, 3).map((i) => (
            <img key={i.url} src={i.url} alt="" style={{ width: 28, height: 28, objectFit: "cover", borderRadius: 4 }} />
          ))}
        </label>
      ))}
      {rows.length > 0 && (
        <>
          <input value={template} onChange={(e) => setTemplate(e.target.value)} title="{index}, {name}, {alt}, {width}, {height}, {group}, {size}, {host} or any column" />
          <div className="muted">File names: {chosen[0] ? imageFileName(template, chosen[0], 1) : "—"}</div>
          <button className="primary" disabled={!chosen.length} onClick={() => void download()}>
            Download {chosen.length} images
          </button>
          <button onClick={() => onRun(modeJob(`Images · ${host(page)}`, page, { mode: "images", urls: [page], options: DEFAULT_OPTIONS }))}>Extract to table</button>
          <SaveRecipe draft={() => ({ mode: "images", start: { urls: [page] }, options: DEFAULT_OPTIONS, sinks: [{ type: "images_dir", template }] })} columns={["url"]} defaultName="Images" />
        </>
      )}
      {msg && <div className="muted">{msg}</div>}
      {err && <div className="error">{err}</div>}
    </div>
  );
}
```

- [ ] **Step 4: Menu cards**

In `extension/src/ui/sidepanel/App.tsx` replace
```tsx
import { ListTool } from "./ListTool";
```
with
```tsx
import { ListTool } from "./ListTool";
import { ContactsTool, ImagesTool, TextTool } from "./ModeTools";
```
and replace
```tsx
type View = "menu" | "list" | "page" | "running" | "result" | "recipes" | "daemon";
```
with
```tsx
type View = "menu" | "list" | "page" | "contacts" | "images" | "text" | "running" | "result" | "recipes" | "daemon";
const TOOLS: [View, string, string][] = [
  ["contacts", "EMAIL & SOCIAL", "Emails and social profiles of pages and their sub-pages."],
  ["images", "IMAGES", "Every image of the page, grouped by size; download them."],
  ["text", "TEXT", "The main text of pages, with word count and metadata."],
];
```
and replace
```tsx
            <span>Extract the same fields from many similar pages.</span>
          </button>
        </>
```
with
```tsx
            <span>Extract the same fields from many similar pages.</span>
          </button>
          {TOOLS.map(([v, title, text]) => (
            <button key={v} className="tool card" onClick={() => setView(v)}>
              <b>{title}</b>
              <span>{text}</span>
            </button>
          ))}
        </>
```
and replace
```tsx
      {view === "page" && <PageTool onRun={run} />}
```
with
```tsx
      {view === "page" && <PageTool onRun={run} />}
      {view === "contacts" && <ContactsTool onRun={run} />}
      {view === "images" && <ImagesTool onRun={run} />}
      {view === "text" && <TextTool onRun={run} />}
```

- [ ] **Step 5: Verify**

Run: `npm test && npm run typecheck && npm run build`
Expected: all green; `extension/dist` rebuilt.

Manual check (reload the unpacked extension):
1. EMAIL & SOCIAL on a company site with depth 1 → one row with its emails and profile links.
2. IMAGES → Scan this page shows size groups; Download asks for the downloads permission once and saves to `Downloads/scraper61-<host>-<time>/`.
3. TEXT on an article → a row with `text` and `word_count`.

- [ ] **Step 6: Commit**

```bash
git add extension
git commit -m "feat(ext): side panel tools EMAIL & SOCIAL, IMAGES (scan, size groups, downloads), TEXT; panel runs any mode via runMode" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: End-to-end — contacts, text, images (Milestone A checkpoint)

**Files:**
- Modify: `daemon/e2e/fixtures.ts`, `daemon/e2e/mcp.e2e.test.ts`

- [ ] **Step 1: Fixtures — a company site with a logout link, an article, a gallery with real PNGs; a request log**

In `daemon/e2e/fixtures.ts` replace
```ts
  const m = /^\/product\/(\d+)$/.exec(path);
```
with
```ts
  // contacts: a site whose emails and profiles sit on sub-pages, obfuscated; its logout link must never be opened
  if (path === "/company") return page("Company", `<p>Welcome to Company.</p><a href="/company/contact">Contact us</a><a href="/company/logout">Log out</a><a href="/company/team">Team</a>`);
  if (path === "/company/contact")
    return page("Contact", `<p>Write to sales (at) company (dot) test</p><a href="mailto:Info@Company.test">mail us</a><a href="https://www.linkedin.com/company/acme-co">LinkedIn</a>`);
  if (path === "/company/team") return page("Team", `<p>CEO: ceo AT company DOT test</p><a href="https://twitter.com/intent/tweet?text=hi">share</a><a href="https://x.com/acme_co">X</a>`);
  if (path === "/company/logout") return page("Bye", "<p>logged out</p>");
  if (path === "/article")
    return page(
      "An article",
      `<header><a href="/">Home</a> <a href="/blog">Blog</a></header><article><h1>Readable text</h1><p>The first paragraph has exactly ten words in it, see.</p>` +
        `<div class="share-buttons">Share on social</div><p>The second paragraph is short.</p></article><footer>© Footer text</footer>`,
      '<meta name="description" content="An article about text">',
    );
  if (path === "/gallery")
    return page(
      "Gallery",
      `<img src="/img/a.png" alt="Red shoe"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="/img/b.png" alt="lazy"><div style="width:50px;height:50px;background-image:url('/img/bg.png')"></div>`,
      '<meta property="og:image" content="/img/og.png">',
    );
  const m = /^\/product\/(\d+)$/.exec(path);
```
and replace
```ts
/** Non-HTML routes as [content-type, body]: the SPA's JSON API, robots.txt and sitemaps. */
function data(path: string, query: URLSearchParams, base: string): [string, string] | null {
```
with
```ts
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

/** Non-HTML routes as [content-type, body]: the SPA's JSON API, robots.txt, sitemaps and images. */
function data(path: string, query: URLSearchParams, base: string): [string, string | Buffer] | null {
  if (/^\/img\/\w+\.png$/.test(path)) return ["image/png", PNG];
```
and replace
```ts
  const hooks: Hook[] = [];
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
```
with
```ts
  const hooks: Hook[] = [];
  const hits: string[] = []; // every path requested
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    hits.push(u.pathname);
```
and replace
```ts
    hooks,
    setVersion
```
with
```ts
    hooks,
    hits,
    setVersion
```

- [ ] **Step 2: Tests**

Append to `daemon/e2e/mcp.e2e.test.ts`:
```ts

describe("phase-4 tools over MCP (headless)", () => {
  it("contacts: obfuscated emails and profiles from sub-pages, the logout link never opened", async () => {
    const r = await call("scrape", { mode: "contacts", urls: [`${base}/company`], browser: "headless", wait_seconds: 120 });
    expect(r).toMatchObject({ status: "completed", row_count: 1 });
    const row = r.rows[0];
    expect(row.emails.split("; ").sort()).toEqual(["ceo@company.test", "info@company.test", "sales@company.test"]);
    expect(row).toMatchObject({ _url: `${base}/company`, linkedin: "https://www.linkedin.com/company/acme-co", twitter: "https://x.com/acme_co", facebook: "", pages_scanned: "6" }); // + the fixture's nav: /, /a, /b
    expect(fx!.hits).toContain("/company/team");
    expect(fx!.hits).not.toContain("/company/logout");
  });

  it("text: the article without navigation and share blocks, with word count and metadata", async () => {
    const r = await call("scrape", { mode: "text", urls: [`${base}/article`], browser: "headless" });
    expect(r.rows[0]).toMatchObject({ _url: `${base}/article`, title: "An article", description: "An article about text", word_count: "17" });
    expect(r.rows[0].text).toBe("Readable text\nThe first paragraph has exactly ten words in it, see.\nThe second paragraph is short.");
  });

  it("images: rows for img, lazy data-src, CSS background and og:image; export_run images_dir downloads them", async () => {
    const r = await call("scrape", { mode: "images", urls: [`${base}/gallery`], browser: "headless" });
    expect(r.rows.map((x: Record<string, string>) => x.url).sort()).toEqual(["a", "b", "bg", "og"].map((n) => `${base}/img/${n}.png`));
    expect(r.rows[0]).toMatchObject({ page: `${base}/gallery`, width: "1", height: "1", group: "1x1", size: "icon" });
    const e = await call("export_run", { run_id: r.run_id, format: "images_dir", template: "{index}-{name}" });
    const dir = e.result.split(" → ")[1];
    expect(e.result).toBe(`4 images → ${dir}`);
    expect(readdirSync(dir).sort()).toEqual(["1-a.png", "2-b.png", "3-bg.png", "4-og.png"]);
  });
});
```

The `/company` page is wrapped in the fixture's nav (`/`, `/a`, `/b`), so the scan opens 6 pages: `/company`, its contact and team pages, and the nav targets. It never opens the logout page.

- [ ] **Step 3: Milestone A checkpoint — everything green**

Run: `npm test && npm run typecheck && npm run build && npm run test:e2e`
Expected: every unit test passes, typecheck exits 0, both builds succeed, every e2e test passes.

- [ ] **Step 4: Commit**

```bash
git add daemon/e2e
git commit -m "test(e2e): contacts deep scan (obfuscated emails, profiles on sub-pages, logout never opened), text, images + images_dir" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

**Checkpoint A:** contacts, text and images work in the side panel and over MCP.

---

# Milestone B — Shopify, Google Maps

### Task 10: Shopify — store detection, import rows, the fetch runner

**Files:**
- Create: `extension/src/core/shopify.ts`, `extension/src/sw/shopify.ts`, `extension/test/shopify.test.ts`
- Modify: `shared/src/protocol.ts`, `extension/src/sw/remote.ts`

The service worker fetches the store's JSON (its host permissions; `credentials: "omit"`). It waits a polite delay (`delayMs` ± `jitterPct`) before every request after the first. Pages are 250 products; a page shorter than that is the last.

- [ ] **Step 1: Write the failing test**

**Create `extension/test/shopify.test.ts`:**
```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, DEFAULT_SHOPIFY, type Row } from "@scraper61/shared";
import { productRows, SHOPIFY_COLUMNS, shopifyInfo } from "../src/core/shopify";
import { runShopify } from "../src/sw/shopify";

const S = "https://shop.test";
const product = (id: number, extra: object = {}) => ({
  id,
  handle: `shoe-${id}`,
  title: `Shoe ${id}`,
  body_html: "<p>Nice</p>",
  vendor: "Acme",
  product_type: "Shoes",
  tags: ["red", "sale"],
  published_at: "2026-01-01T00:00:00Z",
  options: [{ name: "Size", values: ["40", "41"] }],
  variants: [
    { id: id * 10 + 1, option1: "40", option2: null, option3: null, sku: `S${id}-40`, grams: 500, price: "59.00", compare_at_price: null, requires_shipping: true, taxable: true, available: true, featured_image: null },
    { id: id * 10 + 2, option1: "41", option2: null, option3: null, sku: `S${id}-41`, grams: 500, price: "59.00", compare_at_price: "79.00", requires_shipping: true, taxable: true, available: false, featured_image: { src: "//cdn.test/41.jpg" } },
  ],
  images: [{ src: "https://cdn.test/a.jpg" }, { src: "https://cdn.test/b.jpg" }, { src: "https://cdn.test/c.jpg", alt: "side" }],
  ...extra,
});

describe("productRows", () => {
  it("Shopify import rows: product fields once, a row per variant, then extra image rows", () => {
    const rows = productRows(product(1), null, false);
    expect(rows).toHaveLength(3);
    expect(Object.keys(rows[0])).toEqual([...SHOPIFY_COLUMNS]);
    expect(rows[0]).toMatchObject({ Handle: "shoe-1", Title: "Shoe 1", Vendor: "Acme", Type: "Shoes", Tags: "red, sale", Published: "TRUE", "Option1 Name": "Size", "Option1 Value": "40", "Variant SKU": "S1-40", "Variant Price": "59.00", "Variant Requires Shipping": "TRUE", "Image Src": "https://cdn.test/a.jpg", "Image Position": "1", Status: "active" });
    expect(rows[1]).toMatchObject({ Handle: "shoe-1", Title: "", "Option1 Name": "", "Option1 Value": "41", "Variant Compare At Price": "79.00", "Variant Image": "https://cdn.test/41.jpg", "Image Position": "2" });
    expect(rows[2]).toMatchObject({ Handle: "shoe-1", "Variant SKU": "", "Image Src": "https://cdn.test/c.jpg", "Image Position": "3", "Image Alt Text": "side" });
  });

  it("detail pass adds barcodes and inventory; inStockOnly drops unavailable variants", () => {
    const detail = { variants: [{ id: 11, barcode: "400123", inventory_quantity: 7, inventory_management: "shopify", available: true }] };
    const rows = productRows(product(1), detail, true);
    expect(rows.filter((r) => r["Variant SKU"])).toEqual([expect.objectContaining({ "Variant SKU": "S1-40", "Variant Barcode": "400123", "Variant Inventory Qty": "7", "Variant Inventory Tracker": "shopify" })]);
    expect(productRows(product(2, { variants: [{ id: 1, available: false }] }), null, true)).toEqual([]);
  });
});

describe("shopify fetches", () => {
  const requests: string[] = [];
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  const all = Array.from({ length: 251 }, (_, k) => product(k + 1));
  beforeEach(() => {
    requests.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string) => {
        requests.push(u.replace(S, ""));
        const url = new URL(u);
        if (url.host !== "shop.test") return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
        if (url.pathname === "/meta.json") return json({ name: "Shoe Shop", myshopify_domain: "shoes.myshopify.com", published_products_count: 251, published_collections_count: 2, currency: "EUR", city: "Berlin", country: "DE" });
        if (url.pathname === "/products.json") {
          const page = Number(url.searchParams.get("page"));
          return json({ products: all.slice((page - 1) * 250, page * 250) });
        }
        if (url.pathname === "/collections/sale/products.json") return json({ products: url.searchParams.get("page") === "1" ? [all[0], all[1]] : [] });
        if (url.pathname === "/collections/new/products.json") return json({ products: url.searchParams.get("page") === "1" ? [all[1]] : [] });
        if (url.pathname.endsWith(".js")) return json({ variants: [{ id: 11, barcode: "B11" }] });
        return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
      }),
    );
  });
  const run = async (shopify = DEFAULT_SHOPIFY, maxItems?: number) => {
    const rows: Row[] = [];
    await runShopify({ mode: "shopify", url: `${S}/collections/all`, shopify, options: { ...DEFAULT_OPTIONS, delayMs: 0, maxItems } }, { rows: async (r) => void rows.push(...r), progress: () => {} }, new AbortController().signal);
    return rows;
  };

  it("shopifyInfo reads /meta.json; null for another site", async () => {
    expect(await shopifyInfo(S)).toEqual({ name: "Shoe Shop", domain: "shoes.myshopify.com", products: 251, collections: 2, currency: "EUR", location: "Berlin, DE" });
    expect(await shopifyInfo("https://other.test")).toBeNull();
  });

  it("pages products.json by 250 until a short page", async () => {
    const rows = await run();
    expect(new Set(rows.map((r) => r.Handle)).size).toBe(251);
    expect(requests).toEqual(["/meta.json", "/products.json?limit=250&page=1", "/products.json?limit=250&page=2"]);
  });

  it("collections (a product in two is listed once), detail pass, maxItems", async () => {
    const rows = await run({ detailPass: true, inStockOnly: false, collections: ["sale", "new"] });
    expect(rows.map((r) => r.Handle)).toEqual(["shoe-1", "shoe-1", "shoe-1", "shoe-2", "shoe-2", "shoe-2"]);
    expect(rows[0]["Variant Barcode"]).toBe("B11");
    expect(requests).toEqual(["/meta.json", "/collections/sale/products.json?limit=250&page=1", "/products/shoe-1.js", "/products/shoe-2.js", "/collections/new/products.json?limit=250&page=1"]);
    expect(await run(DEFAULT_SHOPIFY, 2)).toHaveLength(2);
  });

  it("refuses a site that is not a Shopify store", async () => {
    await expect(runShopify({ mode: "shopify", url: "https://other.test", shopify: DEFAULT_SHOPIFY, options: DEFAULT_OPTIONS }, { rows: async () => {}, progress: () => {} }, new AbortController().signal)).rejects.toThrow(/not a Shopify store/);
  });
});
```

Run: `npx vitest run extension/test/shopify.test.ts`
Expected: FAIL — `../src/core/shopify` does not exist.

- [ ] **Step 2: Detection and Shopify import rows**

**Create `extension/src/core/shopify.ts`:**
```ts
import type { Row } from "@scraper61/shared";

/** Shopify's product-import CSV columns, in its template's order. */
export const SHOPIFY_COLUMNS = [
  "Handle",
  "Title",
  "Body (HTML)",
  "Vendor",
  "Product Category",
  "Type",
  "Tags",
  "Published",
  "Option1 Name",
  "Option1 Value",
  "Option2 Name",
  "Option2 Value",
  "Option3 Name",
  "Option3 Value",
  "Variant SKU",
  "Variant Grams",
  "Variant Inventory Tracker",
  "Variant Inventory Qty",
  "Variant Inventory Policy",
  "Variant Fulfillment Service",
  "Variant Price",
  "Variant Compare At Price",
  "Variant Requires Shipping",
  "Variant Taxable",
  "Variant Barcode",
  "Image Src",
  "Image Position",
  "Image Alt Text",
  "Gift Card",
  "SEO Title",
  "SEO Description",
  "Variant Image",
  "Variant Weight Unit",
  "Variant Tax Code",
  "Cost per item",
  "Status",
] as const;

type Json = Record<string, any>; // products.json is untyped
export type ShopInfo = { name: string; domain: string; products: number | null; collections: number | null; currency: string; location: string };

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const bool = (v: unknown) => (v === undefined || v === null ? "" : v ? "TRUE" : "FALSE");
const https = (u: string) => (u.startsWith("//") ? `https:${u}` : u);

/** GET JSON (no cookies) or null when the URL is not JSON / not 2xx. */
export async function getJson(url: string, signal?: AbortSignal): Promise<Json | null> {
  const r = await fetch(url, { credentials: "omit", signal });
  if (r.status === 429) throw new Error(`rate limited by ${new URL(url).host} (HTTP 429) — raise delayMs`);
  if (!r.ok || !/json|javascript/.test(r.headers.get("content-type") ?? "")) return null;
  return r.json().catch(() => null);
}

/** The store behind origin: /meta.json, or a products.json probe for stores that hide it. Null = not a Shopify store. */
export async function shopifyInfo(origin: string, signal?: AbortSignal): Promise<ShopInfo | null> {
  const meta = await getJson(`${origin}/meta.json`, signal).catch(() => null);
  if (meta?.myshopify_domain)
    return {
      name: str(meta.name),
      domain: str(meta.myshopify_domain),
      products: typeof meta.published_products_count === "number" ? meta.published_products_count : null,
      collections: typeof meta.published_collections_count === "number" ? meta.published_collections_count : null,
      currency: str(meta.currency),
      location: [meta.city, meta.country].filter(Boolean).join(", "),
    };
  const probe = await getJson(`${origin}/products.json?limit=1`, signal).catch(() => null);
  return Array.isArray(probe?.products) ? { name: new URL(origin).hostname, domain: "", products: null, collections: null, currency: "", location: "" } : null;
}

/**
 * One product as Shopify import rows: one row per variant (product fields on the first, options and variant fields on
 * each), then image-only rows for images beyond the variant count — the shape of Shopify's own export. detail is the
 * product's /products/{handle}.js (barcodes, inventory). inStockOnly drops unavailable variants; no variant left = no rows.
 */
export function productRows(p: Json, detail: Json | null, inStockOnly: boolean): Row[] {
  const extra = new Map<unknown, Json>((detail?.variants ?? []).map((v: Json) => [v.id, v]));
  const variants = ((p.variants ?? []) as Json[]).map((v) => ({ ...v, ...pick(extra.get(v.id)) })).filter((v) => !inStockOnly || v.available !== false);
  if (!variants.length) return [];
  const options = (p.options ?? []) as Json[];
  const images = ((p.images ?? []) as Json[]).map((i) => ({ src: https(str(i.src)), alt: str(i.alt) }));
  const empty = () => Object.fromEntries(SHOPIFY_COLUMNS.map((c) => [c, ""])) as Row;
  const rows = variants.map((v, k) => {
    const r = empty();
    r.Handle = str(p.handle);
    if (k === 0)
      Object.assign(r, {
        Title: str(p.title),
        "Body (HTML)": str(p.body_html ?? detail?.description),
        Vendor: str(p.vendor),
        Type: str(p.product_type),
        Tags: Array.isArray(p.tags) ? p.tags.join(", ") : str(p.tags),
        Published: bool(!!p.published_at),
        "Gift Card": "FALSE",
        Status: "active",
      });
    [1, 2, 3].forEach((n) => {
      if (k === 0) r[`Option${n} Name`] = str(options[n - 1]?.name);
      r[`Option${n} Value`] = str(v[`option${n}`]);
    });
    Object.assign(r, {
      "Variant SKU": str(v.sku),
      "Variant Grams": str(v.grams ?? v.weight),
      "Variant Inventory Tracker": v.inventory_management === "shopify" ? "shopify" : "",
      "Variant Inventory Qty": str(v.inventory_quantity),
      "Variant Inventory Policy": "deny",
      "Variant Fulfillment Service": "manual",
      "Variant Price": str(v.price),
      "Variant Compare At Price": str(v.compare_at_price),
      "Variant Requires Shipping": bool(v.requires_shipping),
      "Variant Taxable": bool(v.taxable),
      "Variant Barcode": str(v.barcode),
      "Variant Image": v.featured_image?.src ? https(str(v.featured_image.src)) : "",
    });
    if (images[k]) Object.assign(r, { "Image Src": images[k].src, "Image Position": String(k + 1), "Image Alt Text": images[k].alt });
    return r;
  });
  images.slice(variants.length).forEach((i, k) => rows.push({ ...empty(), Handle: str(p.handle), "Image Src": i.src, "Image Position": String(variants.length + k + 1), "Image Alt Text": i.alt }));
  return rows;
}

/** The /products/{handle}.js fields products.json lacks. */
const pick = (v: Json | undefined): Json =>
  v ? Object.fromEntries(Object.entries({ barcode: v.barcode, inventory_quantity: v.inventory_quantity, inventory_management: v.inventory_management, available: v.available }).filter(([, x]) => x !== undefined)) : {};
```

- [ ] **Step 3: The job and the runner**

In `shared/src/protocol.ts` replace
```ts
import type { ContactsOptions } from "./modes";
```
with
```ts
import type { ContactsOptions, ShopifyOptions } from "./modes";
```
and replace
```ts
  | { mode: "images"; urls: string[]; options: RunOptions };
```
with
```ts
  | { mode: "images"; urls: string[]; options: RunOptions }
  /** a Shopify store's products (fetched, not rendered) as Shopify import CSV rows, one per variant */
  | { mode: "shopify"; url: string; shopify: ShopifyOptions; options: RunOptions };
```

**Create `extension/src/sw/shopify.ts`:**
```ts
import type { RemoteJob, Row } from "@scraper61/shared";
import { jitter, sleep } from "../core/pool";
import { getJson, productRows, shopifyInfo } from "../core/shopify";
import type { Emit } from "../jobs";
import { assertHttp } from "./tabs";

const MAX_PAGES = 100; // 25,000 products per source

/**
 * mode "shopify": fetched by the service worker (host permissions, no cookies), never in a tab. products.json pages of
 * 250 (the store, or each collection), then (detailPass) /products/{handle}.js per product; a polite delay (delayMs ±
 * jitterPct) before every request after the first. Rows: Shopify import CSV, one per variant (core/shopify.ts).
 */
export async function runShopify(job: Extract<RemoteJob, { mode: "shopify" }>, emit: Emit, signal: AbortSignal): Promise<void> {
  assertHttp(job.url);
  const origin = new URL(job.url).origin;
  const o = job.options;
  const max = o.maxItems ?? Infinity;
  const timeout = () => AbortSignal.timeout(o.timeoutMs); // cancel is checked between requests
  let first = true;
  const get = async (url: string) => {
    if (!first) await sleep(jitter(Math.min(o.delayMs, 10000), o.jitterPct));
    first = false;
    return getJson(url, timeout());
  };
  if (!(await shopifyInfo(origin, timeout()))) throw new Error(`${origin} is not a Shopify store (no /meta.json or /products.json)`);
  const sources = job.shopify.collections?.length ? job.shopify.collections.map((h) => `${origin}/collections/${encodeURIComponent(h)}/products.json`) : [`${origin}/products.json`];
  const done = new Set<unknown>(); // a product in two collections is listed once
  let count = 0;
  for (const src of sources)
    for (let page = 1; page <= MAX_PAGES && count < max && !signal.aborted; page++) {
      const products = (await get(`${src}?limit=250&page=${page}`))?.products;
      if (!Array.isArray(products) || !products.length) break;
      for (const p of products) {
        if (signal.aborted || count >= max || done.has(p.id)) continue;
        done.add(p.id);
        const detail = job.shopify.detailPass ? await get(`${origin}/products/${encodeURIComponent(p.handle)}.js`).catch(() => null) : null;
        const rows: Row[] = productRows(p, detail, job.shopify.inStockOnly).slice(0, max - count);
        if (rows.length) await emit.rows(rows, count);
        count += rows.length;
        emit.progress(count, undefined, `${done.size} products`);
      }
      if (products.length < 250) break;
    }
}
```

In `extension/src/sw/remote.ts` replace
```ts
import { pagingFor } from "./paging";
```
with
```ts
import { pagingFor } from "./paging";
import { runShopify } from "./shopify";
```
and replace
```ts
  if (job.mode === "images") return runImages(job, emit, signal);
```
with
```ts
  if (job.mode === "images") return runImages(job, emit, signal);
  if (job.mode === "shopify") return runShopify(job, emit, signal);
```

- [ ] **Step 4: Verify**

Run: `npm test && npm run typecheck`
Expected: every test passes (the new ones included); typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add shared/src extension/src extension/test/shopify.test.ts
git commit -m "feat(ext): shopify mode — meta.json detection, products.json pages / collections, detail pass, in-stock only, import CSV rows" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 11: Google Maps — feed scan and place pages

**Files:**
- Create: `extension/src/core/maps.ts`, `extension/src/sw/maps.ts`, `extension/test/maps.test.ts`
- Modify: `shared/src/index.ts` (action `google_maps`), `shared/src/protocol.ts`, `extension/src/messages.ts`, `extension/src/content/index.ts`, `extension/src/sw/remote.ts`

All Maps selectors are in one object (`MAPS`) with a ponytail note: they follow Google's 2025 DOM. CI only tests a static look-alike.

- [ ] **Step 1: Write the failing test**

**Create `extension/test/maps.test.ts`:**
```ts
import { describe, expect, it } from "vitest";
import { coordinates, mapsFeed, mapsPlace } from "../src/core/maps";

const parse = (h: string) => new DOMParser().parseFromString(h, "text/html");

describe("Google Maps", () => {
  it("coordinates: the place pin first, else the map centre", () => {
    expect(coordinates("https://www.google.com/maps/place/Cafe/@52.5,13.4,17z/data=!3d52.5200066!4d13.404954")).toEqual({ lat: "52.5200066", lng: "13.404954" });
    expect(coordinates("https://www.google.com/maps/search/cafe/@-33.86,151.2,14z")).toEqual({ lat: "-33.86", lng: "151.2" });
    expect(coordinates("https://www.google.com/maps")).toEqual({ lat: "", lng: "" });
  });

  it("the feed: place links (once each), scrolled; end when Maps says so", () => {
    document.body.innerHTML = `<div role="feed"><a href="/maps/place/A/data=!3d1!4d2">A</a><a href="/maps/place/A/data=!3d1!4d2">A</a><a href="/maps/place/B">B</a></div>`;
    expect(mapsFeed(document)).toEqual({ links: ["https://shop.test/maps/place/A/data=!3d1!4d2", "https://shop.test/maps/place/B"], end: false });
    document.querySelector('[role="feed"]')!.insertAdjacentHTML("beforeend", `<span class="HlvSq">You've reached the end of the list.</span>`);
    expect(mapsFeed(document).end).toBe(true);
  });

  it("a place page", () => {
    const doc = parse(`<body><h1 class="DUwDvf">Café Blau</h1>
      <div class="F7nice"><span><span aria-hidden="true">4.6</span></span><span><span>(1,234)</span></span></div>
      <button class="DkEaL">Coffee shop</button>
      <button data-item-id="address" aria-label="Address: Torstraße 1, 10119 Berlin">Torstraße 1</button>
      <a data-item-id="authority" href="https://blau.test/">blau.test</a>
      <button data-item-id="phone:tel:+493012345">030 12345</button>
      <div class="t39EBf" aria-label="Monday, 8 AM to 6 PM; Tuesday, 8 AM to 6 PM"></div>
      <button jsaction="pane.heroHeaderImage.click"><img src="https://lh5.googleusercontent.com/p/abc=w400"></button></body>`);
    expect(mapsPlace(doc, "https://www.google.com/maps/place/Cafe+Blau/data=!3d52.53!4d13.4")).toEqual({
      name: "Café Blau",
      rating: "4.6",
      review_count: "1234",
      category: "Coffee shop",
      address: "Torstraße 1, 10119 Berlin",
      latitude: "52.53",
      longitude: "13.4",
      phone: "+493012345",
      website: "https://blau.test/",
      hours: "Monday, 8 AM to 6 PM; Tuesday, 8 AM to 6 PM",
      images: "https://lh5.googleusercontent.com/p/abc=w400",
      place_url: "https://www.google.com/maps/place/Cafe+Blau/data=!3d52.53!4d13.4",
    });
  });
});
```

Run: `npx vitest run extension/test/maps.test.ts`
Expected: FAIL — `../src/core/maps` does not exist.

- [ ] **Step 2: Selectors, feed and place page**

**Create `extension/src/core/maps.ts`:**
```ts
import type { Row } from "@scraper61/shared";
import { norm } from "./dom";

/**
 * Google Maps DOM, isolated here because it changes often. Data attributes (data-item-id) are language-independent; the
 * class names are Google's generated ones.
 * ponytail: verified against the Maps DOM of 2025 only, and CI tests a static look-alike (daemon/e2e/fixtures.ts), never
 * live Google Maps — when Maps changes, update these selectors (and the fixture) together.
 */
export const MAPS = {
  feed: 'div[role="feed"]',
  placeLink: 'a[href*="/maps/place/"]',
  feedEnd: "span.HlvSq", // "You've reached the end of the list."
  name: "h1.DUwDvf, h1",
  rating: 'div.F7nice span[aria-hidden="true"]',
  reviews: "div.F7nice span", // the one whose text is "(1,234)"
  category: "button.DkEaL",
  address: 'button[data-item-id="address"]',
  website: 'a[data-item-id="authority"]',
  phone: 'button[data-item-id^="phone:tel:"]',
  hours: "div.t39EBf[aria-label], table.eK4R0e",
  images: 'button[jsaction*="heroHeaderImage"] img, img[src*="googleusercontent.com"]',
};

/** Coordinates from a place URL: the place's own !3d…!4d… pin, else the map's @lat,lng centre. */
export function coordinates(href: string): { lat: string; lng: string } {
  const m = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/.exec(href) ?? /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(href);
  return { lat: m?.[1] ?? "", lng: m?.[2] ?? "" };
}

/** The search results feed: its place links so far, then it is scrolled to load more; end = Maps says the list is complete. */
export function mapsFeed(doc: Document): { links: string[]; end: boolean } {
  const feed = doc.querySelector(MAPS.feed);
  const links = [...new Set([...(feed ?? doc).querySelectorAll(MAPS.placeLink)].map((a) => (a as HTMLAnchorElement).href))];
  const end = !feed || !!doc.querySelector(MAPS.feedEnd); // before scrolling: what the scroll loads is read next time
  if (feed) {
    feed.scrollTop = feed.scrollHeight;
    feed.dispatchEvent(new Event("scroll")); // background tabs do not fire it themselves
  }
  return { links, end };
}

const text = (doc: Document, sel: string) => norm(doc.querySelector(sel)?.textContent);
const label = (el: Element | null) => norm(el?.getAttribute("aria-label")?.replace(/^[^:]{1,20}:\s*/, "") || el?.textContent); // "Address: …" → "…"

/** A place page (action google_maps): name, rating, review_count, category, address, coordinates, phone, website, hours, image URLs. */
export function mapsPlace(doc: Document, href = doc.location?.href ?? ""): Row {
  const phone = doc.querySelector(MAPS.phone)?.getAttribute("data-item-id")?.slice("phone:tel:".length) ?? "";
  const hours = doc.querySelector(MAPS.hours);
  const { lat, lng } = coordinates(href);
  return {
    name: text(doc, MAPS.name),
    rating: text(doc, MAPS.rating),
    review_count: ([...doc.querySelectorAll(MAPS.reviews)].map((s) => norm(s.textContent)).find((t) => /^\([\d.,\s]+\)$/.test(t)) ?? "").replace(/\D/g, ""),
    category: text(doc, MAPS.category),
    address: label(doc.querySelector(MAPS.address)),
    latitude: lat,
    longitude: lng,
    phone,
    website: (doc.querySelector(MAPS.website) as HTMLAnchorElement | null)?.href ?? "",
    hours: hours?.tagName === "TABLE" ? [...hours.querySelectorAll("tr")].map((r) => norm(r.textContent)).join("; ") : norm(hours?.getAttribute("aria-label")),
    images: [...new Set([...doc.querySelectorAll(MAPS.images)].map((i) => (i as HTMLImageElement).src).filter((s) => /^https?:/.test(s)))].slice(0, 5).join("; "),
    place_url: href,
  };
}
```

- [ ] **Step 3: The `google_maps` action, the feed command, the job, the runner**

In `shared/src/index.ts` replace
```ts
export type DetailsAction = "json_ld" | "page_metadata" | "phone";
```
with
```ts
/** google_maps = a Google Maps place page (mode "maps"). */
export type DetailsAction = "json_ld" | "page_metadata" | "phone" | "google_maps";
```

In `shared/src/protocol.ts` replace
```ts
  | { mode: "shopify"; url: string; shopify: ShopifyOptions; options: RunOptions };
```
with
```ts
  | { mode: "shopify"; url: string; shopify: ShopifyOptions; options: RunOptions }
  /** a Google Maps search URL: every place of its results feed (or one place URL), extracted from its place page */
  | { mode: "maps"; url: string; options: RunOptions };
```

In `extension/src/messages.ts` replace
```ts
  | { cmd: "images" };
```
with
```ts
  | { cmd: "images" }
  | { cmd: "mapsFeed" };
```

In `extension/src/content/index.ts` replace
```ts
import { collectImages } from "../core/images";
```
with
```ts
import { collectImages } from "../core/images";
import { mapsFeed, mapsPlace } from "../core/maps";
```
and replace
```ts
    else if (s.action === "page_metadata") Object.assign(row, pageMetadata(document));
```
with
```ts
    else if (s.action === "page_metadata") Object.assign(row, pageMetadata(document));
    else if (s.action === "google_maps") Object.assign(row, mapsPlace(document));
```
and replace
```ts
      return { images: await collectImages(document) };
```
with
```ts
      return { images: await collectImages(document) };
    case "mapsFeed":
      await waitForContent(document, 8000, 400, 2); // the feed renders after load
      return mapsFeed(document);
```

**Create `extension/src/sw/maps.ts`:**
```ts
import { DEFAULT_DELAYS, type RemoteJob } from "@scraper61/shared";
import { sleep } from "../core/pool";
import type { Emit } from "../jobs";
import { runDetails } from "./details";
import { assertHttp, closeTab, inject, openTab, send, waitLoaded } from "./tabs";

/**
 * mode "maps": a Google Maps search. Its results feed is scrolled until Maps says the list ended, three scrolls add no
 * place or maxItems places are found; then every place page is extracted like a details run (action google_maps).
 * tabId = the user's own tab (side panel: Maps only loads more results in a rendered tab); otherwise a background tab.
 * A place URL is extracted directly.
 */
export async function runMaps(job: Extract<RemoteJob, { mode: "maps" }>, emit: Emit, signal: AbortSignal, tabId?: number): Promise<void> {
  assertHttp(job.url);
  const max = job.options.maxItems ?? Infinity;
  const places = new Set<string>();
  if (/\/maps\/place\//.test(job.url)) places.add(job.url);
  else {
    const t = tabId ?? (await openTab(job.url));
    try {
      if (tabId === undefined) await waitLoaded(t, job.options.timeoutMs);
      await inject(t);
      for (let idle = 0; idle < 3 && places.size < max && !signal.aborted; ) {
        const before = places.size;
        const r = await send<{ links: string[]; end: boolean }>(t, { cmd: "mapsFeed" });
        for (const l of r.links) if (places.size < max) places.add(l);
        emit.progress(0, undefined, `${places.size} places found`);
        if (r.end) break;
        idle = places.size === before ? idle + 1 : 0;
        await sleep(DEFAULT_DELAYS.pageLoadMs);
      }
    } finally {
      if (tabId === undefined) await closeTab(t);
    }
  }
  if (signal.aborted) return;
  const urls = [...places];
  await runDetails({ kind: "details", title: "", url: job.url, urls, steps: [{ kind: "action", action: "google_maps" }], options: job.options, clean: false }, emit, signal);
}
```

In `extension/src/sw/remote.ts` replace
```ts
import { runList } from "./list";
```
with
```ts
import { runList } from "./list";
import { runMaps } from "./maps";
```
and replace
```ts
  if (job.mode === "shopify") return runShopify(job, emit, signal);
```
with
```ts
  if (job.mode === "shopify") return runShopify(job, emit, signal);
  if (job.mode === "maps") return runMaps(job, emit, signal, tabId);
```

- [ ] **Step 4: Verify**

Run: `npm test && npm run typecheck`
Expected: every test passes (the new ones included); typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add shared/src extension/src extension/test/maps.test.ts
git commit -m "feat(ext): maps mode — scroll the results feed to its end, extract each place page (google_maps action); selectors isolated" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 12: `scrape`, recipes and legacy import for Shopify and Maps

**Files:**
- Modify: `daemon/src/schemas.ts`, `daemon/src/api.ts`, `daemon/src/recipe.ts`, `daemon/src/legacy.ts`, `daemon/src/mcp.ts`
- Test: `daemon/test/api.test.ts`, `daemon/test/recipe.test.ts`, `daemon/test/legacy.test.ts`

- [ ] **Step 1: Write the failing tests**

Append to `daemon/test/api.test.ts`:
```ts

describe("shopify and maps", () => {
  it("take one url; shopify options get their defaults", () => {
    expect(toRemoteJob(scrapeArgs.parse({ mode: "shopify", url: "https://s.test", shopify: { detailPass: true } }))).toEqual({ mode: "shopify", url: "https://s.test", shopify: { detailPass: true, inStockOnly: false }, options: DEFAULT_OPTIONS });
    expect(toRemoteJob(scrapeArgs.parse({ mode: "maps", url: "https://www.google.com/maps/search/cafe", max_items: 20 }))).toEqual({ mode: "maps", url: "https://www.google.com/maps/search/cafe", options: { ...DEFAULT_OPTIONS, maxItems: 20 } });
    expect(() => toRemoteJob(scrapeArgs.parse({ mode: "maps" }))).toThrow(/maps mode needs url/);
    expect(() => scrapeArgs.parse({ mode: "shopify", url: "https://s.test", shopify: { collections: ["../x"] } })).toThrow(/collection handle/);
  });

  it("an empty maps run hints at the search URL", async () => {
    expect((await scrape(deps([{ type: "done", status: "completed" }]), { mode: "maps", url: "https://www.google.com/maps" })).hint).toMatch(/maps\/search/);
  });
});
```

Append to `daemon/test/recipe.test.ts`:
```ts

describe("shopify and maps recipes", () => {
  it("exactly one start url; no list options", () => {
    expect(issues({ mode: "shopify", start: { urls: ["https://a.test/1", "https://a.test/2"] } })).toMatch(/exactly one/);
    expect(issues({ mode: "maps", item: "div.x" })).toMatch(/maps recipes take no list/);
    expect(recipeToJob(parse({ mode: "shopify" }))).toEqual({ mode: "shopify", url: "https://a.test/list", shopify: DEFAULT_SHOPIFY, options: DEFAULT_OPTIONS });
    expect(recipeToJob(parse({ mode: "maps" }))).toEqual({ mode: "maps", url: "https://a.test/list", options: DEFAULT_OPTIONS });
    expect(parse({ mode: "details", start: {}, details: { steps: [{ kind: "action", action: "google_maps" }] } }).details).toEqual({ steps: [{ kind: "action", action: "google_maps" }] });
  });
});
```

Append to `daemon/test/legacy.test.ts`:
```ts

describe("importLegacy (Google Maps extractor)", () => {
  it("→ details with the google_maps action; urls at run time", () => {
    const { raw, warnings } = importLegacy(legacy([{ type: "EXTRACT_PAGES_GOOGLE_MAPS", config: { maxConcurrentTabs: 2 } }]));
    expect(recipeSchema.parse(raw)).toMatchObject({ mode: "details", details: { steps: [{ kind: "action", action: "google_maps" }] }, options: { concurrency: 2 } });
    expect(warnings).toEqual([expect.stringMatching(/run_recipe/)]);
  });
});
```

Run: `npx vitest run daemon/test`
Expected: FAIL — shopify and maps are not scrape or recipe modes; EXTRACT_PAGES_GOOGLE_MAPS is unsupported.

- [ ] **Step 2: Schemas and jobs**

In `daemon/src/schemas.ts` replace
```ts
export const textOptions = z
```
with
```ts
export const shopifyOptions = z
  .object({
    detailPass: z.boolean().default(false).describe("also fetch /products/{handle}.js per product (barcodes, inventory): one more request per product"),
    inStockOnly: z.boolean().default(false),
    collections: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,254}$/, "a collection handle")).max(50).optional().describe("only these collection handles (default: the whole store)"),
  })
  .strict();
export const textOptions = z
```
and replace
```ts
  mode: z.enum(["list", "details", "api", "contacts", "images", "text"]).default("list"),
  url: httpUrl.optional().describe("list/api: the page"),
```
with
```ts
  mode: z.enum(["list", "details", "api", "contacts", "images", "text", "shopify", "maps"]).default("list"),
  url: httpUrl.optional().describe("list/api: the page; shopify: the store; maps: a Google Maps search URL"),
```
and replace
```ts
  contacts: contactsOptions.optional().describe("contacts mode options"),
  text: textOptions.optional().describe("text mode options"),
```
with
```ts
  contacts: contactsOptions.optional().describe("contacts mode options"),
  shopify: shopifyOptions.optional().describe("shopify mode options"),
  text: textOptions.optional().describe("text mode options"),
```

In `daemon/src/api.ts` replace
```ts
import { clean, DEFAULT_CONTACTS, DEFAULT_OPTIONS, DEFAULT_TEXT, type CleanOptions,
```
with
```ts
import { clean, DEFAULT_CONTACTS, DEFAULT_OPTIONS, DEFAULT_SHOPIFY, DEFAULT_TEXT, type CleanOptions,
```
and replace
```ts
  api: "No rows — call capture_api to see the JSON endpoints this page calls and pass their url_pattern and items_path",
};
```
with
```ts
  api: "No rows — call capture_api to see the JSON endpoints this page calls and pass their url_pattern and items_path",
  maps: "No places — pass a Google Maps search URL (https://www.google.com/maps/search/…)",
};
```
and replace
```ts
  if (!a.url) throw new Error(`${a.mode} mode needs url`);
```
with
```ts
  if (!a.url) throw new Error(`${a.mode} mode needs url`);
  if (a.mode === "shopify") return { mode: "shopify", url: a.url, shopify: a.shopify ?? DEFAULT_SHOPIFY, options };
  if (a.mode === "maps") return { mode: "maps", url: a.url, options };
```

- [ ] **Step 3: Recipes and the legacy Maps extractor**

In `daemon/src/recipe.ts` replace
```ts
import { DEFAULT_CONTACTS, DEFAULT_OPTIONS, DEFAULT_TEXT, type DetailsAction, type Recipe, type RemoteJob } from "@scraper61/shared";
import { contactsOptions, field as cssField, httpUrl, textOptions } from "./schemas";
```
with
```ts
import { DEFAULT_CONTACTS, DEFAULT_OPTIONS, DEFAULT_SHOPIFY, DEFAULT_TEXT, type DetailsAction, type Recipe, type RemoteJob } from "@scraper61/shared";
import { contactsOptions, field as cssField, httpUrl, shopifyOptions, textOptions } from "./schemas";
```
and replace
```ts
  mode: z.enum(["list", "details", "api", "contacts", "images", "text"]),
```
with
```ts
  mode: z.enum(["list", "details", "api", "contacts", "images", "text", "shopify", "maps"]),
```
and replace
```ts
    .describe("list, api: [the page]; details, contacts, images, text: the pages (or pass urls to run_recipe)"),
```
with
```ts
    .describe("list, api, shopify, maps: [the page / store / search]; details, contacts, images, text: the pages (or pass urls to run_recipe)"),
```
and replace
```ts
action: z.enum(["json_ld", "page_metadata", "phone"]) })]))
```
with
```ts
action: z.enum(["json_ld", "page_metadata", "phone", "google_maps"]) })]))
```
and replace
```ts
  contacts: contactsOptions.optional().describe("contacts mode options"),
  text: textOptions.optional().describe("text mode options"),
```
with
```ts
  contacts: contactsOptions.optional().describe("contacts mode options"),
  shopify: shopifyOptions.optional().describe("shopify mode options"),
  text: textOptions.optional().describe("text mode options"),
```
and replace
```ts
  if ((r.mode === "list" || r.mode === "api") && r.start.urls?.length !== 1) bad(`${r.mode} recipes need exactly one start url (start.urls)`);
```
with
```ts
  const single = r.mode === "list" || r.mode === "api" || r.mode === "shopify" || r.mode === "maps";
  if (single && r.start.urls?.length !== 1) bad(`${r.mode} recipes need exactly one start url (start.urls)`);
```
and replace
```ts
  if (u.length !== 1) throw new Error(`${r.mode} recipes run on one url (got ${u.length})`);
```
with
```ts
  if (u.length !== 1) throw new Error(`${r.mode} recipes run on one url (got ${u.length})`);
  if (r.mode === "shopify") return { mode: "shopify", url: u[0], shopify: r.shopify ?? DEFAULT_SHOPIFY, options: r.options };
  if (r.mode === "maps") return { mode: "maps", url: u[0], options: r.options };
```

In `daemon/src/legacy.ts` replace
```ts
const ACTIONS = ["json_ld", "page_metadata", "phone"];
```
with
```ts
const ACTIONS = ["json_ld", "page_metadata", "phone", "google_maps"];
```
and replace
```ts
    } else if (type === "EXTRACT_PAGES") {
      raw.mode = "details";
      const steps: Json[] = [];
```
with
```ts
    } else if (type === "EXTRACT_PAGES" || type === "EXTRACT_PAGES_GOOGLE_MAPS") {
      raw.mode = "details";
      const steps: Json[] = type === "EXTRACT_PAGES_GOOGLE_MAPS" ? [{ kind: "action", action: "google_maps" }] : [];
```

In `daemon/src/mcp.ts` replace
```ts
— export_run format "images_dir" downloads them. Returns the run_id quickly:
```
with
```ts
— export_run format "images_dir" downloads them. mode "shopify": url = a Shopify store; its products as Shopify product-import CSV rows, one per variant (shopify {detailPass, inStockOnly, collections}). mode "maps": url = a Google Maps search URL; one row per place (name, rating, review_count, category, address, latitude, longitude, phone, website, hours, images). Returns the run_id quickly:
```
and replace
```ts
modes "contacts", "images", "text" take start.urls (or urls at run time) and their options object like scrape.
```
with
```ts
modes "contacts", "images", "text" take start.urls (or urls at run time) and their options object like scrape; "shopify" and "maps" take one start url.
```
and replace
```ts
page extractor with json_ld / page_metadata / phone, email & social and text extractors).
```
with
```ts
page extractor with json_ld / page_metadata / phone / google_maps, email & social, text and Google Maps extractors).
```

- [ ] **Step 4: Verify**

Run: `npm test && npm run typecheck`
Expected: every test passes (the new ones included); typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add daemon/src daemon/test
git commit -m "feat(daemon): scrape, recipes and legacy import for shopify and maps" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 13: Side panel — SHOPIFY and MAPS

**Files:**
- Modify: `extension/src/ui/sidepanel/ModeTools.tsx`, `extension/src/ui/sidepanel/App.tsx`

SHOPIFY detects the store from the panel (`shopifyInfo`, which the panel's host permissions allow) and shows its name, myshopify domain, counts, currency and location. MAPS runs in the user's own tab: Google Maps only loads more results in a rendered tab. Each place is opened in a background tab.

- [ ] **Step 1: The tools**

In `extension/src/ui/sidepanel/ModeTools.tsx` replace
```tsx
import { DEFAULT_CONTACTS, DEFAULT_OPTIONS, DEFAULT_TEXT, imageFileName, type ContactsOptions, type RemoteJob, type Row, type TextOptions } from "@scraper61/shared";
```
with
```tsx
import { DEFAULT_CONTACTS, DEFAULT_OPTIONS, DEFAULT_SHOPIFY, DEFAULT_TEXT, imageFileName, type ContactsOptions, type RemoteJob, type Row, type ShopifyOptions, type TextOptions } from "@scraper61/shared";
```
and replace
```tsx
import { imageRow, type FoundImage } from "../../core/images";
```
with
```tsx
import { imageRow, type FoundImage } from "../../core/images";
import { shopifyInfo, type ShopInfo } from "../../core/shopify";
```
and replace
```tsx
export function ImagesTool
```
with
```tsx
export function ShopifyTool({ onRun }: { onRun: Run }) {
  const [url, setUrl] = useState("");
  const [info, setInfo] = useState<ShopInfo | null>(null);
  const [o, setO] = useState<ShopifyOptions>(DEFAULT_SHOPIFY);
  const [collections, setCollections] = useState("");
  const [err, setErr] = useState("");
  useEffect(() => void activeTab().then((t) => setUrl((s) => s || (t.url ? new URL(t.url).origin : "")), () => {}), []);
  const opts: ShopifyOptions = { ...o, ...(collections.trim() ? { collections: collections.split(/[\s,]+/).filter(Boolean) } : {}) };
  async function detect() {
    setErr("");
    setInfo(null);
    try {
      const i = await shopifyInfo(new URL(url).origin);
      if (!i) throw new Error("Not a Shopify store (no /meta.json or /products.json).");
      setInfo(i);
    } catch (e) {
      setErr(errMsg(e));
    }
  }
  return (
    <div className="card">
      <h3>Shopify extractor</h3>
      <input placeholder="Store URL, e.g. https://shop.example.com" value={url} onChange={(e) => setUrl(e.target.value)} />
      <button onClick={() => void detect()}>Detect store</button>
      {info && (
        <div className="muted">
          <b>{info.name}</b> {info.domain && `· ${info.domain}`} · {info.products ?? "?"} products · {info.collections ?? "?"} collections {info.currency && `· ${info.currency}`} {info.location && `· ${info.location}`}
        </div>
      )}
      <Check label="Detail pass (barcodes, inventory: one request per product)" checked={o.detailPass} onChange={(detailPass) => setO({ ...o, detailPass })} />
      <Check label="In-stock variants only" checked={o.inStockOnly} onChange={(inStockOnly) => setO({ ...o, inStockOnly })} />
      <input placeholder="Collection handles (optional, comma-separated)" value={collections} onChange={(e) => setCollections(e.target.value)} />
      {err && <div className="error">{err}</div>}
      <button className="primary" disabled={!info} onClick={() => onRun(modeJob(`Shopify · ${host(url)}`, url, { mode: "shopify", url, shopify: opts, options: DEFAULT_OPTIONS }))}>
        Start extraction
      </button>
      {info && <SaveRecipe draft={() => ({ mode: "shopify", start: { urls: [url] }, shopify: opts, options: DEFAULT_OPTIONS })} columns={["Handle", "Variant SKU"]} defaultName={info.name || "Shopify"} />}
    </div>
  );
}

export function MapsTool({ onRun }: { onRun: Run }) {
  const [max, setMax] = useState(100);
  const [err, setErr] = useState("");
  async function start() {
    setErr("");
    try {
      const t = await activeTab();
      if (!/^https:\/\/(www\.)?google\.[a-z.]+\/maps\//.test(t.url ?? "")) throw new Error("Open Google Maps in this tab and search for places first.");
      onRun(modeJob(`Maps · ${t.title ?? "places"}`, t.url!, { mode: "maps", url: t.url!, options: { ...DEFAULT_OPTIONS, maxItems: max } }, t.id));
    } catch (e) {
      setErr(errMsg(e));
    }
  }
  return (
    <div className="card">
      <h3>Google Maps extractor</h3>
      <p className="muted">Search Google Maps in this tab (e.g. “coffee in Berlin”), then start. The results list is scrolled in this tab; each place is opened in a background tab.</p>
      <Num label="Max places" value={max} min={1} max={1000} onChange={setMax} />
      {err && <div className="error">{err}</div>}
      <button className="primary" onClick={() => void start()}>
        Start extraction
      </button>
    </div>
  );
}

export function ImagesTool
```

- [ ] **Step 2: Menu cards**

In `extension/src/ui/sidepanel/App.tsx` replace
```tsx
import { ContactsTool, ImagesTool, TextTool } from "./ModeTools";
```
with
```tsx
import { ContactsTool, ImagesTool, MapsTool, ShopifyTool, TextTool } from "./ModeTools";
```
and replace
```tsx
type View = "menu" | "list" | "page" | "contacts" | "images" | "text" | "running" | "result" | "recipes" | "daemon";
```
with
```tsx
type View = "menu" | "list" | "page" | "contacts" | "shopify" | "maps" | "images" | "text" | "running" | "result" | "recipes" | "daemon";
```
and replace
```tsx
  ["contacts", "EMAIL & SOCIAL", "Emails and social profiles of pages and their sub-pages."],
```
with
```tsx
  ["contacts", "EMAIL & SOCIAL", "Emails and social profiles of pages and their sub-pages."],
  ["shopify", "SHOPIFY", "A Shopify store's products as an import-ready CSV."],
  ["maps", "MAPS", "Places from a Google Maps search: rating, address, phone…"],
```
and replace
```tsx
      {view === "contacts" && <ContactsTool onRun={run} />}
```
with
```tsx
      {view === "contacts" && <ContactsTool onRun={run} />}
      {view === "shopify" && <ShopifyTool onRun={run} />}
      {view === "maps" && <MapsTool onRun={run} />}
```

- [ ] **Step 3: Verify**

Run: `npm test && npm run typecheck && npm run build`
Expected: all green.

Manual check (reload the extension):
1. SHOPIFY on a Shopify store (e.g. a public `*.myshopify.com` shop) → Detect shows the store card; Start gives Shopify import rows (one per variant); export CSV and import it into a test store.
2. MAPS: search Google Maps for "coffee in Berlin" in the tab, Max places 10 → 10 rows with name, rating, address, coordinates, phone, website.

- [ ] **Step 4: Commit**

```bash
git add extension/src/ui
git commit -m "feat(ext): side panel tools SHOPIFY (store card, detail pass, in-stock only, collections) and MAPS (in the user's tab)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 14: End-to-end — Shopify and Maps (Milestone B checkpoint)

**Files:**
- Modify: `daemon/e2e/fixtures.ts`, `daemon/e2e/mcp.e2e.test.ts`

The Maps fixture mimics the feed and place-page structure the selectors expect. **Live Google Maps is not tested in CI.**

- [ ] **Step 1: Fixtures — a Shopify store at the fixture's origin, a Maps look-alike**

In `daemon/e2e/fixtures.ts` replace
```ts
  const m = /^\/product\/(\d+)$/.exec(path);
```
with
```ts
  // maps: a static look-alike of the Google Maps DOM the selectors in extension/src/core/maps.ts expect (live Maps is not tested in CI)
  if (path === "/maps/search/cafes") {
    const place = (i: number) => `<div><a class="hfpxzc" href="/maps/place/Cafe+${i}/@52.5,13.4,17z/data=!3d52.5${i}!4d13.4${i}">Cafe ${i}</a></div>`;
    return page(
      "cafes - Google Maps",
      `<div role="feed" style="height:200px;overflow:auto">${range(1, 3).map((i) => `<div style="height:120px">${place(i)}</div>`).join("")}</div>` +
        `<script>const feed=document.querySelector('[role="feed"]');let more=${js(range(4, 5).map(place))};` +
        `feed.addEventListener("scroll",()=>{if(!more.length)return;for(const h of more)feed.insertAdjacentHTML("beforeend",h);more=[];` +
        `feed.insertAdjacentHTML("beforeend",'<span class="HlvSq">You\\'ve reached the end of the list.</span>')})</script>`,
    );
  }
  const place = /^\/maps\/place\/Cafe\+(\d+)\//.exec(path);
  if (place) {
    const i = place[1];
    return page(
      `Cafe ${i} - Google Maps`,
      `<h1 class="DUwDvf">Cafe ${i}</h1><div class="F7nice"><span><span aria-hidden="true">4.${i}</span></span><span><span>(1${i}0)</span></span></div>` +
        `<button class="DkEaL">Coffee shop</button><button data-item-id="address" aria-label="Address: Street ${i}, Berlin">Street ${i}</button>` +
        `<a data-item-id="authority" href="https://cafe${i}.test/">cafe${i}.test</a><button data-item-id="phone:tel:+49301234${i}">030 1234${i}</button>` +
        `<div class="t39EBf" aria-label="Monday, 8 AM to 6 PM"></div>`,
    );
  }
  const m = /^\/product\/(\d+)$/.exec(path);
```
and replace
```ts
const PNG = Buffer.from(
```
with
```ts
// Shopify: 3 products (p2 has an unavailable variant, p1 a third image), served at the fixture's origin
const variant = (p: number, v: number, available = true) => ({ id: p * 10 + v, option1: `Size ${v}`, option2: null, option3: null, sku: `P${p}-${v}`, grams: 300, price: `${p}9.00`, compare_at_price: null, requires_shipping: true, taxable: true, available, featured_image: null });
const products = [1, 2, 3].map((p) => ({
  id: p,
  handle: `shoe-${p}`,
  title: `Shoe ${p}`,
  body_html: `<p>Shoe number ${p}</p>`,
  vendor: "Acme",
  product_type: "Shoes",
  tags: ["e2e"],
  published_at: "2026-01-01T00:00:00Z",
  options: [{ name: "Size", position: 1, values: ["Size 1", "Size 2"] }],
  variants: p === 3 ? [variant(3, 1)] : [variant(p, 1), variant(p, 2, p !== 2)],
  images: (p === 1 ? ["a", "b", "c"] : ["a"]).map((n) => ({ src: `//cdn.shop.test/${p}${n}.jpg` })),
}));
const PNG = Buffer.from(
```
and replace
```ts
/** Non-HTML routes as [content-type, body]: the SPA's JSON API, robots.txt, sitemaps and images. */
function data(path: string, query: URLSearchParams, base: string): [string, string | Buffer] | null {
```
with
```ts
/** Non-HTML routes as [content-type, body]: the SPA's JSON API, robots.txt, sitemaps, the Shopify store and images. */
function data(path: string, query: URLSearchParams, base: string): [string, string | Buffer] | null {
  if (path === "/meta.json") return ["application/json", JSON.stringify({ name: "E2E Shoes", myshopify_domain: "e2e-shoes.myshopify.com", published_products_count: 3, currency: "EUR" })];
  if (path === "/products.json") return ["application/json", JSON.stringify({ products: query.get("page") === "1" ? products : [] })];
  const pj = /^\/products\/shoe-(\d)\.js$/.exec(path);
  if (pj) return ["application/javascript", JSON.stringify({ variants: products[Number(pj[1]) - 1].variants.map((v) => ({ id: v.id, barcode: `400${v.id}`, available: v.available })) })];
```

- [ ] **Step 2: Tests**

Append to `daemon/e2e/mcp.e2e.test.ts`:
```ts

describe("shopify and maps over MCP (headless)", () => {
  it("shopify: products.json + detail pass as Shopify import rows, in-stock variants only", async () => {
    const r = await call("scrape", { mode: "shopify", url: `${base}/`, shopify: { detailPass: true, inStockOnly: true }, browser: "headless" });
    expect(r).toMatchObject({ status: "completed", row_count: 5 });
    expect(r.columns.slice(0, 3)).toEqual(["Handle", "Title", "Body (HTML)"]);
    // shoe-1: two variants and its third image; shoe-2's second variant is out of stock
    expect(r.rows.map((x: Record<string, string>) => `${x.Handle}|${x["Variant SKU"]}|${x["Image Position"]}`)).toEqual(["shoe-1|P1-1|1", "shoe-1|P1-2|2", "shoe-1||3", "shoe-2|P2-1|1", "shoe-3|P3-1|1"]);
    expect(r.rows[0]).toMatchObject({ Title: "Shoe 1", "Variant Barcode": "40011", "Image Src": "https://cdn.shop.test/1a.jpg", "Variant Price": "19.00" });
  });

  it("maps: scrolls the results feed to its end and extracts every place (a static look-alike — live Google Maps is not tested)", async () => {
    const r = await call("scrape", { mode: "maps", url: `${base}/maps/search/cafes`, browser: "headless", wait_seconds: 120 });
    expect(r).toMatchObject({ status: "completed", row_count: 5 });
    expect(r.rows[0]).toMatchObject({ name: "Cafe 1", rating: "4.1", review_count: "110", category: "Coffee shop", address: "Street 1, Berlin", latitude: "52.51", longitude: "13.41", phone: "+493012341", website: "https://cafe1.test/" });
  });
});
```

- [ ] **Step 3: Milestone B checkpoint — everything green**

Run: `npm test && npm run typecheck && npm run build && npm run test:e2e`
Expected: every unit test passes, typecheck exits 0, both builds succeed, every e2e test passes.

- [ ] **Step 4: Commit**

```bash
git add daemon/e2e
git commit -m "test(e2e): shopify (pages, detail pass, in-stock, import rows) and maps (feed scroll to its end, place pages) on fixtures" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

**Checkpoint B:** Shopify and Maps work in the side panel and over MCP.

---

# Milestone C — Unblocker, captcha solver, settings, docs

### Task 15: The unblocker's page side — detect and dismiss

**Files:**
- Create: `extension/src/core/unblock.ts`, `extension/test/unblock.test.ts`
- Modify: `extension/src/messages.ts`, `extension/src/content/index.ts`

Detection uses text, known selectors and iframe sources (`recaptcha/api2`, `hcaptcha.com`, `challenges.cloudflare.com`, `captcha-delivery.com`). Overlays are dismissed here. Captchas are only reported: the service worker decides (Task 16).

- [ ] **Step 1: Write the failing test**

**Create `extension/test/unblock.test.ts`:**
```ts
import { describe, expect, it } from "vitest";
import { DEFAULT_UNBLOCKER } from "@scraper61/shared";
import { detectCaptcha, detectOverlay, unblockPage } from "../src/core/unblock";

const parse = (h: string) => new DOMParser().parseFromString(h, "text/html");
const visible = () => true; // jsdom has no layout
const fast = { ...DEFAULT_UNBLOCKER, minDelayBetweenAttempts: 0 };
const long = `<main>${"<p>Real page content with many words in it.</p>".repeat(60)}</main>`;

describe("detectCaptcha", () => {
  it("a challenge page: the widget with its sitekey", () => {
    expect(detectCaptcha(parse(`<body><p>Please verify</p><div class="g-recaptcha" data-sitekey="6Lc-key" data-size="invisible"></div></body>`))).toEqual({ category: "recaptcha_v2", sitekey: "6Lc-key", invisible: true });
    expect(detectCaptcha(parse(`<body><iframe src="https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html#frame=checkbox&sitekey=hc-key"></iframe></body>`))).toEqual({ category: "hcaptcha", sitekey: "hc-key" });
    expect(detectCaptcha(parse(`<head><title>Just a moment...</title></head><body></body>`))).toEqual({ category: "cloudflare_turnstile" });
    expect(detectCaptcha(parse(`<body><iframe src="https://geo.captcha-delivery.com/captcha/?initialCid=x"></iframe></body>`))).toEqual({ category: "datadome" });
    expect(detectCaptcha(parse(`<body><h1>Are you a robot?</h1><img src="/captcha.png"><input name="code"></body>`))).toEqual({ category: "custom_captcha" });
  });

  it("not a blocker: a widget in a form of a normal page, or reCAPTCHA v3's script on it", () => {
    expect(detectCaptcha(parse(`<body>${long}<form><div class="g-recaptcha" data-sitekey="k"></div></form></body>`))).toBeNull();
    expect(detectCaptcha(parse(`<head><script src="https://www.google.com/recaptcha/api.js?render=k3"></script></head><body>${long}</body>`))).toBeNull();
  });

  it("a widget in an overlay over a normal page is a blocker", () => {
    expect(detectCaptcha(parse(`<body>${long}<div role="dialog"><div class="h-captcha" data-sitekey="hk"></div></div></body>`))).toEqual({ category: "hcaptcha", sitekey: "hk" });
  });
});

describe("detectOverlay / unblockPage", () => {
  it("categorises overlays by their text; a long dialog is content", () => {
    const doc = parse(`<body>${long}<div role="dialog">Subscribe to our newsletter <button>×</button></div></body>`);
    expect(detectOverlay(doc, new Set(), visible)?.category).toBe("newsletter_popup");
    expect(detectOverlay(parse(`<body><div role="dialog">${"text ".repeat(800)}</div></body>`), new Set(), visible)).toBeNull();
  });

  it("consent: clicks reject; age gate: confirms — the page's own handlers remove them", async () => {
    const doc = parse(`<body>${long}
      <div id="onetrust-banner-sdk">We use cookies. <button id="acc">Accept all</button><button id="rej">Reject all</button></div>
      <div role="dialog">Are you over 18? <button id="yes">Yes, I am 18+</button><a href="/leave">No</a></div></body>`);
    const clicked: string[] = [];
    for (const id of ["acc", "rej", "yes"])
      doc.getElementById(id)!.addEventListener("click", (e) => {
        clicked.push(id);
        (e.target as Element).parentElement!.remove();
      });
    expect(await unblockPage(doc, fast, visible)).toEqual({});
    expect(clicked).toEqual(["rej", "yes"]);
  });

  it("handle without a control removes the overlay and the scroll lock; warn only uses a close control", async () => {
    const doc = parse(`<body style="overflow:hidden">${long}<div class="cc-window">This site uses cookies.</div><div role="dialog">Join our mailing list<button aria-label="Close">x</button></div></body>`);
    let closed = 0;
    doc.querySelector('[aria-label="Close"]')!.addEventListener("click", () => closed++);
    expect(await unblockPage(doc, fast, visible)).toEqual({});
    expect(doc.querySelector(".cc-window")).toBeNull();
    expect(doc.body.style.overflow).toBe("visible");
    expect(closed).toBe(1);
    expect(doc.querySelector('[role="dialog"]')).not.toBeNull(); // warn: still there when the page ignores the click
  });

  it("error categories block; captchas go to the service worker", async () => {
    expect(await unblockPage(parse(`<body>${long}<div role="dialog">Choose your country</div></body>`), { ...fast, country_chooser: "error" }, visible)).toEqual({ blocked: "country_chooser" });
    expect(await unblockPage(parse(`<body><div class="g-recaptcha" data-sitekey="k"></div></body>`), fast, visible)).toEqual({ captcha: { category: "recaptcha_v2", sitekey: "k" } });
  });
});
```

Run: `npx vitest run extension/test/unblock.test.ts`
Expected: FAIL — `../src/core/unblock` does not exist.

- [ ] **Step 2: Detection and dismissal**

**Create `extension/src/core/unblock.ts`:**
```ts
import type { BlockerCategory, UnblockerPolicy } from "@scraper61/shared";
import { isVisible } from "./autodetect";
import { norm } from "./dom";
import { sleep } from "./pool";
import { visibleText } from "./structured";

export type CaptchaCategory = Extract<BlockerCategory, "cloudflare_turnstile" | "recaptcha_v2" | "hcaptcha" | "recaptcha_v3" | "datadome" | "custom_captcha">;
/** A captcha that guards the page; the service worker decides (wait, solve or fail). */
export type Captcha = { category: CaptchaCategory; sitekey?: string; invisible?: boolean };
type Overlay = { category: Exclude<BlockerCategory, CaptchaCategory>; el: Element };

const CAPTCHAS: [CaptchaCategory, string][] = [
  ["datadome", 'iframe[src*="captcha-delivery.com"]'],
  ["cloudflare_turnstile", '.cf-turnstile, iframe[src*="challenges.cloudflare.com"], #challenge-form, #challenge-running, #cf-challenge-running'],
  ["hcaptcha", '.h-captcha, iframe[src*="hcaptcha.com"]'],
  ["recaptcha_v2", '.g-recaptcha, iframe[src*="recaptcha/api2/anchor"], iframe[src*="recaptcha/enterprise/anchor"]'],
  ["recaptcha_v3", 'script[src*="recaptcha/api.js?render="], script[src*="recaptcha/enterprise.js?render="]'],
];
const CUSTOM = /verify (?:that )?you are (?:a )?human|are you a robot|unusual traffic|security check|enter the characters|captcha/i;
const OVERLAYS =
  '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open], #onetrust-banner-sdk, #CybotCookiebotDialog, #cookie-law-info-bar, .cc-window, #usercentrics-root, #didomi-host, .fc-consent-root, #qc-cmp2-container';
const TEXT: [Overlay["category"], RegExp][] = [
  ["consent_banner", /cookie|consent|gdpr|privacy (?:settings|preferences)|çerez|datenschutz/i],
  ["age_verification", /\b(?:1[89]|2[01]) ?\+|age (?:verification|gate)|are you (?:over|at least|of legal)|legal (?:drinking )?age|date of birth|years? old/i],
  ["country_chooser", /(?:choose|select) (?:your )?(?:country|region|location)|ship(?:ping)? to/i],
  ["newsletter_popup", /newsletter|subscribe|sign up for|join our (?:mailing )?list|off your first/i],
];
const CONTROLS = 'button, a, [role="button"], input[type="button"], input[type="submit"]';
const REJECT = /reject|decline|refuse|deny|necessary|essential|only required|ablehnen|notwendig|refuser|rechazar|reddet/i;
const CONFIRM = /\b(?:i am|i'm) (?:over|at least|\d\d)|^yes\b|^enter\b|confirm|^continue\b|^evet/i;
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

/** The first captcha that guards the page (reCAPTCHA / hCaptcha / Turnstile with its sitekey when found). */
export function detectCaptcha(doc: Document): Captcha | null {
  if (/^just a moment/i.test(doc.title)) return { category: "cloudflare_turnstile", sitekey: doc.querySelector(".cf-turnstile")?.getAttribute("data-sitekey") ?? undefined };
  for (const [category, sel] of CAPTCHAS) {
    const el = [...doc.querySelectorAll(sel)].find((e) => guards(doc, e));
    if (!el) continue;
    const src = el.getAttribute("src") ?? "";
    const sitekey = el.getAttribute("data-sitekey") ?? doc.querySelector(`[data-sitekey]`)?.getAttribute("data-sitekey") ?? param(src, "k", "sitekey") ?? /\/(0x4[\w-]{10,})\//.exec(src)?.[1];
    const invisible = el.getAttribute("data-size") === "invisible" || param(src, "size") === "invisible";
    return { category, ...(sitekey ? { sitekey } : {}), ...(invisible ? { invisible } : {}) };
  }
  const text = pageText(doc);
  return text.length < 1500 && CUSTOM.test(text) ? { category: "custom_captcha" } : null;
}

/** The first visible overlay not handled yet: dialogs, known consent tools and fixed boxes that read like a banner. */
export function detectOverlay(doc: Document, skip: Set<Element> = new Set(), visible = isVisible): Overlay | null {
  const fixedBoxes = [...doc.querySelectorAll("body > *, body > * > *")].filter((e) => fixed(e) && !e.matches("header, nav") && !e.querySelector("nav")); // not a sticky site header
  for (const el of new Set([...doc.querySelectorAll(OVERLAYS), ...fixedBoxes])) {
    if (skip.has(el) || !visible(el)) continue;
    const t = norm(el.textContent);
    if (!t || t.length > 3000) continue; // a long "dialog" is page content
    const category = TEXT.find(([, re]) => re.test(t))?.[0] ?? (fixedBoxes.includes(el) ? null : "other_popup");
    if (category) return { category, el };
  }
  return null;
}

const controlText = (c: Element) => norm(c.textContent) || c.getAttribute("aria-label") || (c as HTMLInputElement).value || c.getAttribute("title") || "";
const control = (el: Element, re: RegExp) => [...el.querySelectorAll(CONTROLS)].find((c) => re.test(controlText(c)) || (re === CLOSE && /close|dismiss/i.test(c.getAttribute("aria-label") ?? ""))) as HTMLElement | undefined;

/** Removes the overlay itself and the scroll lock it put on the page. */
function hide(el: Element) {
  el.remove();
  const doc = el.ownerDocument;
  for (const e of [doc.documentElement, doc.body]) if (e && (doc.defaultView?.getComputedStyle(e).overflow ?? e.style.overflow) === "hidden") e.style.overflow = "visible";
}

/**
 * The unblocker's page side (spec §3.2.2), before extraction: up to maxBlockersToProcess overlays are dismissed per
 * policy — handle: consent → its reject / necessary-only control, age gate → its confirm control, else a close control,
 * else the overlay is removed; warn: a close control only; error: blocked. A captcha that guards the page is returned
 * for the service worker to decide. visible is injectable because jsdom has no layout.
 */
export async function unblockPage(doc: Document, p: UnblockerPolicy, visible = isVisible): Promise<{ blocked?: BlockerCategory; captcha?: Captcha }> {
  const seen = new Set<Element>();
  for (let n = 0; n < p.maxBlockersToProcess; n++) {
    const captcha = detectCaptcha(doc);
    if (captcha) return { captcha };
    const o = detectOverlay(doc, seen, visible);
    if (!o) return {};
    seen.add(o.el);
    const act = p[o.category];
    if (act === "error") return { blocked: o.category };
    const btn =
      (act === "handle" && o.category === "consent_banner" && control(o.el, REJECT)) ||
      (act === "handle" && o.category === "age_verification" && control(o.el, CONFIRM)) ||
      control(o.el, CLOSE);
    if (btn) {
      btn.click();
      await sleep(p.minDelayBetweenAttempts);
    }
    if (act === "handle" && o.el.isConnected && visible(o.el)) hide(o.el);
  }
  const captcha = detectCaptcha(doc);
  return captcha ? { captcha } : {};
}
```

- [ ] **Step 3: The content command**

In `extension/src/messages.ts` replace
```ts
import type { ContactsOptions, DetailsStep, Field, RecipeList, Row, SelectorSet } from "@scraper61/shared";
```
with
```ts
import type { ContactsOptions, DetailsStep, Field, RecipeList, Row, SelectorSet, UnblockerPolicy } from "@scraper61/shared";
```
and replace
```ts
  | { cmd: "mapsFeed" };
```
with
```ts
  | { cmd: "mapsFeed" }
  | { cmd: "unblock"; policy: UnblockerPolicy };
```

In `extension/src/content/index.ts` replace
```ts
import { mainText } from "../core/text";
```
with
```ts
import { mainText } from "../core/text";
import { unblockPage } from "../core/unblock";
```
and replace
```ts
      return mapsFeed(document);
```
with
```ts
      return mapsFeed(document);
    case "unblock":
      return unblockPage(document, m.policy);
```

- [ ] **Step 4: Verify**

Run: `npm test && npm run typecheck`
Expected: every test passes (the new ones included); typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add extension/src extension/test/unblock.test.ts
git commit -m "feat(ext): unblocker page side — consent reject / age confirm / close / remove per policy; captchas that guard the page are reported" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 16: The unblocker in every run, and the opt-in captcha solver

**Files:**
- Create: `extension/src/sw/solver.ts`, `extension/src/sw/unblock.ts`, `extension/test/solver.test.ts`
- Modify: `shared/src/protocol.ts` (jobs carry `unblocker`), `extension/src/jobs.ts`, `extension/src/sw/details.ts`, `extension/src/sw/list.ts`, `extension/src/sw/capture.ts`, `extension/src/sw/contacts.ts`, `extension/src/sw/images.ts`, `extension/src/sw/maps.ts`, `extension/src/sw/remote.ts`
- Test: `extension/test/capture.test.ts` (its chrome stub gains `storage.local`)

`clearBlockers` runs after every `inject` of an extraction: details (and through it text and Maps places), contacts, images and the Maps feed. For list and api runs it runs before every page. Shopify never renders a page. The policy is the defaults, then Settings (`chrome.storage.local` "unblocker"), then the job's own `unblocker`. The solver reads "solver" from `chrome.storage.local` only when a solvable captcha shows up. The key goes to the provider and nowhere else: not in the policy, the jobs, the daemon, or error messages.

- [ ] **Step 1: Write the failing tests**

**Create `extension/test/solver.test.ts`:**
```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_UNBLOCKER } from "@scraper61/shared";
import { injectToken, solveCaptcha, type SolverConfig } from "../src/sw/solver";
import { clearBlockers, unblockerPolicy } from "../src/sw/unblock";

const cfg: SolverConfig = { enabled: true, provider: "2captcha", key: "SECRET-KEY" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let calls: { url: string; body: Record<string, unknown> }[] = [];
let polls = 0; // getTaskResult answers "processing" this many times first
let createAnswer: Record<string, unknown> = { errorId: 0, taskId: 42 };

beforeEach(() => {
  calls = [];
  polls = 1;
  createAnswer = { errorId: 0, taskId: 42 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push({ url, body });
      if (url.endsWith("/createTask")) return json(createAnswer);
      return json(polls-- > 0 ? { errorId: 0, status: "processing" } : { errorId: 0, status: "ready", solution: { gRecaptchaResponse: "TOKEN-1" } });
    }),
  );
});

describe("solveCaptcha", () => {
  it("createTask with the provider's task type, polls getTaskResult until ready", async () => {
    expect(await solveCaptcha(cfg, { category: "recaptcha_v2", sitekey: "sk", invisible: true, url: "https://s.test/login" }, 1)).toBe("TOKEN-1");
    expect(calls.map((c) => c.url)).toEqual(["https://api.2captcha.com/createTask", "https://api.2captcha.com/getTaskResult", "https://api.2captcha.com/getTaskResult"]);
    expect(calls[0].body).toEqual({ clientKey: "SECRET-KEY", task: { type: "RecaptchaV2TaskProxyless", websiteURL: "https://s.test/login", websiteKey: "sk", isInvisible: true } });
    expect(calls[1].body).toEqual({ clientKey: "SECRET-KEY", taskId: 42 });
    await solveCaptcha({ ...cfg, provider: "capsolver", endpoint: "http://127.0.0.1:9/" }, { category: "cloudflare_turnstile", sitekey: "0x4AAA", url: "https://s.test" }, 1);
    expect(calls.at(-1)?.url).toBe("http://127.0.0.1:9/getTaskResult");
    expect(calls.find((c) => c.url === "http://127.0.0.1:9/createTask")?.body.task).toMatchObject({ type: "AntiTurnstileTaskProxyLess" });
  });

  it("provider errors and timeouts are clear and never show the key", async () => {
    createAnswer = { errorId: 1, errorCode: "ERROR_KEY_DOES_NOT_EXIST", errorDescription: "The key is wrong" };
    const err = await solveCaptcha(cfg, { category: "hcaptcha", sitekey: "sk", url: "https://s.test" }, 1).catch((e: Error) => e.message);
    expect(err).toBe("captcha solver (2captcha): ERROR_KEY_DOES_NOT_EXIST — The key is wrong");
    expect(err).not.toContain("SECRET");
    createAnswer = { errorId: 0, taskId: 43 };
    polls = 1000;
    await expect(solveCaptcha(cfg, { category: "hcaptcha", sitekey: "sk", url: "https://s.test" }, 1, 20)).rejects.toThrow(/no answer within 0 s/);
  });
});

describe("injectToken", () => {
  it("fills the response field and calls data-callback", () => {
    document.body.innerHTML = `<div class="g-recaptcha" data-sitekey="k" data-callback="onOk"></div><textarea id="g-recaptcha-response"></textarea>`;
    const got: string[] = [];
    (window as unknown as Record<string, unknown>).onOk = (t: string) => got.push(t);
    expect(injectToken("recaptcha_v2", "TOK")).toBe(true);
    expect((document.getElementById("g-recaptcha-response") as HTMLTextAreaElement).value).toBe("TOK");
    expect(got).toEqual(["TOK"]);
  });

  it("finds a reCAPTCHA callback in ___grecaptcha_cfg; false when there is none", () => {
    document.body.innerHTML = `<div class="g-recaptcha"></div>`;
    const got: string[] = [];
    (window as unknown as Record<string, unknown>).___grecaptcha_cfg = { clients: { 0: { x: { y: { callback: (t: string) => got.push(t) } } } } };
    expect(injectToken("recaptcha_v2", "T2")).toBe(true);
    expect(got).toEqual(["T2"]);
    document.body.innerHTML = `<div class="h-captcha"></div><textarea name="h-captcha-response"></textarea>`;
    expect(injectToken("hcaptcha", "T3")).toBe(false);
    expect((document.querySelector('[name="h-captcha-response"]') as HTMLTextAreaElement).value).toBe("T3");
  });
});

describe("clearBlockers", () => {
  let answers: unknown[] = [];
  let storage: Record<string, unknown> = {};
  const injected: unknown[] = [];
  vi.stubGlobal("chrome", {
    tabs: { sendMessage: async () => answers.shift() ?? {}, get: async () => ({ status: "complete", url: "https://s.test/page" }) },
    scripting: { executeScript: async (o: { world?: string; args?: unknown[] }) => void (o.world === "MAIN" && injected.push(o.args)) },
    storage: { local: { get: async (k: string) => ({ [k]: storage[k] }) } },
  });
  beforeEach(() => {
    storage = {};
    injected.length = 0;
  });
  const captcha = (category: string, sitekey?: string) => ({ captcha: { category, ...(sitekey ? { sitekey } : {}) } });

  it("policy: settings over the defaults, the job's own over both", async () => {
    storage = { unblocker: { newsletter_popup: "error" } };
    expect(await unblockerPolicy({ consent_banner: "warn" })).toMatchObject({ ...DEFAULT_UNBLOCKER, newsletter_popup: "error", consent_banner: "warn" });
  });

  it("blocked:<category> without the solver; warn goes on; an overlay on error blocks", async () => {
    answers = [captcha("recaptcha_v2", "k")];
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER)).rejects.toThrow(/^blocked:recaptcha_v2$/);
    answers = [captcha("recaptcha_v2", "k")];
    await clearBlockers(1, { ...DEFAULT_UNBLOCKER, recaptcha_v2: "warn" });
    answers = [{ blocked: "age_verification" }];
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER)).rejects.toThrow("blocked:age_verification");
    answers = [captcha("datadome")];
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER)).rejects.toThrow("blocked:datadome");
  });

  it("a Turnstile gets its wait, then blocks", async () => {
    answers = [captcha("cloudflare_turnstile"), captcha("cloudflare_turnstile"), {}];
    await clearBlockers(1, DEFAULT_UNBLOCKER, 5000); // passed by itself on the third look
    answers = [captcha("cloudflare_turnstile"), captcha("cloudflare_turnstile")];
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER, 0)).rejects.toThrow("blocked:cloudflare_turnstile");
  });

  it("with the solver on: solves once, injects the token in the page, re-checks", { timeout: 30_000 }, async () => {
    storage = { solver: { ...cfg, endpoint: "https://solver.test" } };
    polls = 0;
    answers = [captcha("recaptcha_v2", "k"), {}];
    await clearBlockers(1, DEFAULT_UNBLOCKER);
    expect(injected).toEqual([["recaptcha_v2", "TOKEN-1"]]);
    answers = [captcha("hcaptcha", "k"), captcha("hcaptcha", "k")];
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER)).rejects.toThrow("blocked:hcaptcha"); // still there after one solve
    storage = { solver: { ...cfg, enabled: false } };
    answers = [captcha("recaptcha_v2", "k")];
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER)).rejects.toThrow("blocked:recaptcha_v2");
  });
});
```

In `extension/test/capture.test.ts` replace
```ts
  storage: { session: { set: async () => {}, remove: async () => {} } },
});
```
with
```ts
  storage: { session: { set: async () => {}, remove: async () => {} }, local: { get: async () => ({}) } }, // no unblocker settings: the defaults
});
```

Run: `npx vitest run extension/test/solver.test.ts`
Expected: FAIL — `../src/sw/solver` does not exist.

- [ ] **Step 2: The solver**

**Create `extension/src/sw/solver.ts`:**
```ts
import { sleep } from "../core/pool";
import type { CaptchaCategory } from "../core/unblock";

/** Settings → captcha solver, in chrome.storage.local only ("solver"): never sent to the daemon, never in recipes or logs. */
export type SolverConfig = { enabled: boolean; provider: "2captcha" | "capsolver"; key: string; endpoint?: string };
export type Solvable = Extract<CaptchaCategory, "recaptcha_v2" | "hcaptcha" | "cloudflare_turnstile">;
export const SOLVABLE = new Set<string>(["recaptcha_v2", "hcaptcha", "cloudflare_turnstile"]);

const ENDPOINT = { "2captcha": "https://api.2captcha.com", capsolver: "https://api.capsolver.com" };
const TASK: Record<SolverConfig["provider"], Record<Solvable, string>> = {
  "2captcha": { recaptcha_v2: "RecaptchaV2TaskProxyless", hcaptcha: "HCaptchaTaskProxyless", cloudflare_turnstile: "TurnstileTaskProxyless" },
  capsolver: { recaptcha_v2: "ReCaptchaV2TaskProxyLess", hcaptcha: "HCaptchaTaskProxyLess", cloudflare_turnstile: "AntiTurnstileTaskProxyLess" },
};

/** The solver settings when the solver is on and has a key, else null. */
export async function solverConfig(): Promise<SolverConfig | null> {
  const { solver } = await chrome.storage.local.get("solver");
  const s = solver as SolverConfig | undefined;
  return s?.enabled && s.key ? s : null;
}

/**
 * Solves one captcha with the user's provider (createTask, then getTaskResult every pollMs until ready, ≤ timeoutMs)
 * and returns the token. Errors name the provider's error code, never the key.
 */
export async function solveCaptcha(cfg: SolverConfig, c: { category: Solvable; sitekey: string; invisible?: boolean; url: string }, pollMs = 5000, timeoutMs = 120_000): Promise<string> {
  const base = (cfg.endpoint || ENDPOINT[cfg.provider]).replace(/\/+$/, "");
  if (!/^https?:\/\//.test(base)) throw new Error("captcha solver: the API URL must be http(s)");
  const call = async (path: string, body: object) => {
    const r = await fetch(`${base}/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clientKey: cfg.key, ...body }), signal: AbortSignal.timeout(30_000) });
    const j = (await r.json().catch(() => ({}))) as { errorId?: number; errorCode?: string; errorDescription?: string; taskId?: unknown; status?: string; solution?: { gRecaptchaResponse?: string; token?: string } };
    if (!r.ok || j.errorId) throw new Error(`captcha solver (${cfg.provider}): ${j.errorCode ?? `HTTP ${r.status}`}${j.errorDescription ? ` — ${j.errorDescription}` : ""}`);
    return j;
  };
  const task = { type: TASK[cfg.provider][c.category], websiteURL: c.url, websiteKey: c.sitekey, ...(c.invisible ? { isInvisible: true } : {}) };
  const { taskId } = await call("createTask", { task });
  for (const end = Date.now() + timeoutMs; Date.now() < end; ) {
    await sleep(pollMs);
    const r = await call("getTaskResult", { taskId });
    if (r.status !== "ready") continue;
    const token = r.solution?.gRecaptchaResponse ?? r.solution?.token;
    if (!token) throw new Error(`captcha solver (${cfg.provider}): the answer has no token`);
    return token;
  }
  throw new Error(`captcha solver (${cfg.provider}): no answer within ${Math.round(timeoutMs / 1000)} s`);
}

/**
 * Runs in the page's MAIN world (executeScript func, so it must be self-contained): puts the token into the widget's
 * response fields and calls its callback — data-callback, or for reCAPTCHA the one in ___grecaptcha_cfg. True when a
 * callback was called.
 */
export function injectToken(category: string, token: string): boolean {
  const field = { recaptcha_v2: "g-recaptcha-response", hcaptcha: "h-captcha-response", cloudflare_turnstile: "cf-turnstile-response" }[category] ?? "";
  const widget = { recaptcha_v2: ".g-recaptcha", hcaptcha: ".h-captcha", cloudflare_turnstile: ".cf-turnstile" }[category] ?? "";
  for (const el of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(`[name="${field}"], #${field}, [name="g-recaptcha-response"]`)) el.value = token;
  const w = window as unknown as Record<string, unknown>;
  const name = document.querySelector(widget)?.getAttribute("data-callback") ?? "";
  let cb: unknown = name ? w[name] : undefined;
  const find = (o: unknown, depth: number): unknown => {
    if (!o || typeof o !== "object" || depth > 5) return undefined;
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      if (k === "callback" && typeof v === "function") return v;
      const f = find(v, depth + 1);
      if (f) return f;
    }
    return undefined;
  };
  if (typeof cb !== "function" && category === "recaptcha_v2") cb = find(w.___grecaptcha_cfg, 0);
  if (typeof cb !== "function") return false;
  (cb as (t: string) => void)(token);
  return true;
}
```

- [ ] **Step 3: Policy and captcha decisions**

**Create `extension/src/sw/unblock.ts`:**
```ts
import { DEFAULT_UNBLOCKER, type UnblockerPolicy } from "@scraper61/shared";
import { sleep } from "../core/pool";
import type { Captcha } from "../core/unblock";
import { injectToken, SOLVABLE, solveCaptcha, solverConfig, type Solvable } from "./solver";
import { send, waitLoaded } from "./tabs";

/** A run's policy: the defaults (spec §3.2.2), then Settings in the side panel, then the job's own (scrape / recipe unblocker). */
export async function unblockerPolicy(job?: Partial<UnblockerPolicy>): Promise<UnblockerPolicy> {
  const { unblocker } = await chrome.storage.local.get("unblocker");
  return { ...DEFAULT_UNBLOCKER, ...(unblocker as Partial<UnblockerPolicy> | undefined), ...job };
}

const reinject = async (tabId: number) => {
  await waitLoaded(tabId, 15_000);
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
};

/**
 * Before extraction on an injected tab (spec §3.2.2). The content script dismisses overlays per policy; a captcha that
 * guards the page is decided here: "warn" goes on; a Turnstile on "handle" gets turnstileMs to pass by itself (the
 * challenge page reloads); then reCAPTCHA v2, hCaptcha and Turnstile go to the opt-in solver (Settings) once; anything
 * left throws "blocked:<category>", which becomes the page's _error.
 */
export async function clearBlockers(tabId: number, policy: UnblockerPolicy, turnstileMs = 15_000): Promise<void> {
  const end = Date.now() + turnstileMs;
  let solved = false;
  for (;;) {
    const r = await send<{ blocked?: string; captcha?: Captcha }>(tabId, { cmd: "unblock", policy }).catch(() => null); // a reloading page drops the reply
    if (!r) {
      if (Date.now() >= end) throw new Error("the page did not settle");
      await sleep(1000);
      await reinject(tabId);
      continue;
    }
    if (r.blocked) throw new Error(`blocked:${r.blocked}`);
    const c = r.captcha;
    if (!c || policy[c.category] === "warn") return;
    if (c.category === "cloudflare_turnstile" && policy[c.category] === "handle" && Date.now() < end) {
      await sleep(1000);
      await reinject(tabId);
      continue;
    }
    const solver = !solved && c.sitekey && SOLVABLE.has(c.category) ? await solverConfig() : null;
    if (!solver) throw new Error(`blocked:${c.category}`);
    const url = (await chrome.tabs.get(tabId)).url ?? "";
    const token = await solveCaptcha(solver, { category: c.category as Solvable, sitekey: c.sitekey!, invisible: c.invisible, url });
    await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: injectToken, args: [c.category, token] });
    solved = true;
    await sleep(2000); // the callback may submit and navigate
    await reinject(tabId);
  }
}
```

- [ ] **Step 4: Jobs carry their policy**

In `shared/src/protocol.ts` replace
```ts
import type { ContactsOptions, ShopifyOptions } from "./modes";
```
with
```ts
import type { ContactsOptions, ShopifyOptions, UnblockerPolicy } from "./modes";
```
and replace
```ts
export type RemoteJob =
  /**
```
with
```ts
/** unblocker overrides the extension's policy (Settings) for this run's pages. */
export type RemoteJob = (
  /**
```
and replace
```ts
  | { mode: "maps"; url: string; options: RunOptions };
```
with
```ts
  | { mode: "maps"; url: string; options: RunOptions }
) & { unblocker?: Partial<UnblockerPolicy> };
```

In `extension/src/jobs.ts` replace
```ts
import type { DetailsStep, PaginationSpec, RemoteJob, Row, RunOptions } from "@scraper61/shared";
```
with
```ts
import type { DetailsStep, PaginationSpec, RemoteJob, Row, RunOptions, UnblockerPolicy } from "@scraper61/shared";
```
and replace
```ts
export type ListJob = { kind: "list"; title: string; url: string; tabId: number; list: ConcreteList; pagination: PaginationSpec; options: RunOptions; clean: boolean };
export type DetailsJob = { kind: "details"; title: string; url: string; urls: string[]; steps: DetailsStep[]; options: RunOptions; clean: boolean };
```
with
```ts
/** unblocker = a daemon job's own policy on top of Settings (side-panel jobs use Settings). */
export type ListJob = { kind: "list"; title: string; url: string; tabId: number; list: ConcreteList; pagination: PaginationSpec; options: RunOptions; clean: boolean; unblocker?: Partial<UnblockerPolicy> };
export type DetailsJob = { kind: "details"; title: string; url: string; urls: string[]; steps: DetailsStep[]; options: RunOptions; clean: boolean; unblocker?: Partial<UnblockerPolicy> };
```

In `extension/src/sw/remote.ts` replace
```ts
    await runDetails({ kind: "details", title: "", url: job.urls[0], urls: job.urls, steps, options: job.options, clean: false }, emit, signal);
```
with
```ts
    await runDetails({ kind: "details", title: "", url: job.urls[0], urls: job.urls, steps, options: job.options, clean: false, unblocker: job.unblocker }, emit, signal);
```
and replace
```ts
    await runList({ kind: "list", title: "", url: job.url, tabId, list, pagination, options: job.options, clean: false }, emit, signal);
```
with
```ts
    await runList({ kind: "list", title: "", url: job.url, tabId, list, pagination, options: job.options, clean: false, unblocker: job.unblocker }, emit, signal);
```

- [ ] **Step 5: Every runner clears blockers before it extracts**

In `extension/src/sw/details.ts` replace
```ts
import { inject, laneTabs, send } from "./tabs";
```
with
```ts
import { inject, laneTabs, send } from "./tabs";
import { clearBlockers, unblockerPolicy } from "./unblock";
```
and replace
```ts
  const tabs = laneTabs(o.timeoutMs);
  let done = 0;
```
with
```ts
  const tabs = laneTabs(o.timeoutMs);
  const policy = await unblockerPolicy(job.unblocker);
  let done = 0;
```
and replace
```ts
          await inject(tabId);
          row = { _url: url,
```
with
```ts
          await inject(tabId);
          await clearBlockers(tabId, policy);
          row = { _url: url,
```

In `extension/src/sw/list.ts` replace
```ts
import { inject, send, waitLoaded } from "./tabs";

export function runList(job: ListJob, emit: Emit, signal: AbortSignal): Promise<void> {
  return paginate(job.tabId, job.pagination, job.options, async () => (await send<{ rows: Row[] }>(job.tabId, { cmd: "extractList", list: job.list })).rows, emit, signal);
}
```
with
```ts
import { inject, send, waitLoaded } from "./tabs";
import { clearBlockers, unblockerPolicy } from "./unblock";

export async function runList(job: ListJob, emit: Emit, signal: AbortSignal): Promise<void> {
  const policy = await unblockerPolicy(job.unblocker);
  const read = async () => {
    await clearBlockers(job.tabId, policy); // before every page: a banner may come with the next one
    return (await send<{ rows: Row[] }>(job.tabId, { cmd: "extractList", list: job.list })).rows;
  };
  return paginate(job.tabId, job.pagination, job.options, read, emit, signal);
}
```

In `extension/src/sw/capture.ts` replace
```ts
import { assertHttp, closeTab, inject, navigateTo, openTab, send, waitLoaded } from "./tabs";
```
with
```ts
import { assertHttp, closeTab, inject, navigateTo, openTab, send, waitLoaded } from "./tabs";
import { clearBlockers, unblockerPolicy } from "./unblock";
```
and replace
```ts
export async function runApi(job: Extract<RemoteJob, { mode: "api" }>, emit: Emit, signal: AbortSignal): Promise<void> {
  await withCapture(job.url, job.options.timeoutMs, async (tabId, take) => {
    await sleep(job.pagination.delays?.pageLoadMs ?? DEFAULT_DELAYS.pageLoadMs); // the first requests land after load
    const pagination = await pagingFor(tabId, job.pagination);
    await paginate(tabId, pagination, job.options, async () => apiRows(take(), job.api), emit, signal);
  });
}
```
with
```ts
export async function runApi(job: Extract<RemoteJob, { mode: "api" }>, emit: Emit, signal: AbortSignal): Promise<void> {
  const policy = await unblockerPolicy(job.unblocker);
  await withCapture(job.url, job.options.timeoutMs, async (tabId, take) => {
    await sleep(job.pagination.delays?.pageLoadMs ?? DEFAULT_DELAYS.pageLoadMs); // the first requests land after load
    const pagination = await pagingFor(tabId, job.pagination);
    const read = async () => {
      await clearBlockers(tabId, policy);
      return apiRows(take(), job.api);
    };
    await paginate(tabId, pagination, job.options, read, emit, signal);
  });
}
```

In `extension/src/sw/contacts.ts` replace
```ts
import { assertHttp, inject, laneTabs, send } from "./tabs";
```
with
```ts
import { assertHttp, inject, laneTabs, send } from "./tabs";
import { clearBlockers, unblockerPolicy } from "./unblock";
```
and replace
```ts
  const tabs = laneTabs(o.timeoutMs);
  const pause
```
with
```ts
  const tabs = laneTabs(o.timeoutMs);
  const policy = await unblockerPolicy(job.unblocker);
  const pause
```
and replace
```ts
          await inject(tabId);
          pages.push(
```
with
```ts
          await inject(tabId);
          await clearBlockers(tabId, policy);
          pages.push(
```

In `extension/src/sw/images.ts` replace
```ts
import { assertHttp, inject, laneTabs, send } from "./tabs";
```
with
```ts
import { assertHttp, inject, laneTabs, send } from "./tabs";
import { clearBlockers, unblockerPolicy } from "./unblock";
```
and replace
```ts
  const tabs = laneTabs(o.timeoutMs);
  const reps
```
with
```ts
  const tabs = laneTabs(o.timeoutMs);
  const policy = await unblockerPolicy(job.unblocker);
  const reps
```
and replace
```ts
          await inject(tabId);
          const { images }
```
with
```ts
          await inject(tabId);
          await clearBlockers(tabId, policy);
          const { images }
```

In `extension/src/sw/maps.ts` replace
```ts
import { assertHttp, closeTab, inject, openTab, send, waitLoaded } from "./tabs";
```
with
```ts
import { assertHttp, closeTab, inject, openTab, send, waitLoaded } from "./tabs";
import { clearBlockers, unblockerPolicy } from "./unblock";
```
and replace
```ts
      await inject(t);
      for (let idle
```
with
```ts
      await inject(t);
      await clearBlockers(t, await unblockerPolicy(job.unblocker));
      for (let idle
```
and replace
```ts
, clean: false }, emit, signal);
```
with
```ts
, clean: false, unblocker: job.unblocker }, emit, signal);
```

- [ ] **Step 6: Verify**

Run: `npm test && npm run typecheck`
Expected: every test passes (the new ones included); typecheck exits 0.

`solver.test.ts` takes ~15 s: `clearBlockers` uses the real 5-s poll interval for its two solves.

- [ ] **Step 7: Commit**

```bash
git add shared/src extension/src extension/test
git commit -m "feat(ext): unblocker in every run (blocked:<category> per page, Turnstile wait); opt-in 2Captcha/CapSolver solver with token injection" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 17: `unblocker` in `scrape` and recipes

**Files:**
- Modify: `daemon/src/schemas.ts`, `daemon/src/api.ts`, `daemon/src/recipe.ts`, `daemon/src/mcp.ts`
- Test: `daemon/test/api.test.ts`, `daemon/test/recipe.test.ts`

The parameter is strict: categories, `maxBlockersToProcess` and `minDelayBetweenAttempts` only. A solver setting or a key is a validation error. The solver exists only in the user's extension.

- [ ] **Step 1: Write the failing tests**

Append to `daemon/test/api.test.ts`:
```ts

describe("unblocker", () => {
  it("per category, strict (no solver settings), carried by every job", () => {
    expect(toRemoteJob(scrapeArgs.parse({ url: "https://a.test", unblocker: { consent_banner: "error", maxBlockersToProcess: 3 } }))).toMatchObject({ mode: "list", unblocker: { consent_banner: "error", maxBlockersToProcess: 3 } });
    expect(toRemoteJob(scrapeArgs.parse({ mode: "images", urls: ["https://a.test/1"], unblocker: { recaptcha_v2: "warn" } }))).toMatchObject({ unblocker: { recaptcha_v2: "warn" } });
    expect(toRemoteJob(scrapeArgs.parse({ url: "https://a.test" }))).not.toHaveProperty("unblocker");
    expect(() => scrapeArgs.parse({ url: "https://a.test", unblocker: { solver: { key: "k" } } })).toThrow();
    expect(() => scrapeArgs.parse({ url: "https://a.test", unblocker: { consent_banner: "ignore" } })).toThrow();
  });
});
```

Append to `daemon/test/recipe.test.ts`:
```ts

describe("recipe unblocker", () => {
  it("is carried into the job; never a solver", () => {
    expect(recipeToJob(parse({ mode: "maps", unblocker: { consent_banner: "warn" } }))).toEqual({ mode: "maps", url: "https://a.test/list", options: DEFAULT_OPTIONS, unblocker: { consent_banner: "warn" } });
    expect(issues({ unblocker: { solver: { key: "k" } } })).toMatch(/^unblocker/);
  });
});
```

Run: `npx vitest run daemon/test`
Expected: FAIL — `unblocker` is not a scrape argument or a recipe field.

- [ ] **Step 2: Schema, jobs, recipes**

In `daemon/src/schemas.ts` replace
```ts
import { SOCIAL_PLATFORMS } from "@scraper61/shared";
```
with
```ts
import { BLOCKER_CATEGORIES, SOCIAL_PLATFORMS, type BlockerCategory } from "@scraper61/shared";
```
and replace
```ts
export const detectShape = { url: httpUrl, browser };
```
with
```ts
const blockerAction = z.enum(["handle", "warn", "error"]).optional();
export const unblockerOptions = z
  .object({
    ...(Object.fromEntries(BLOCKER_CATEGORIES.map((c) => [c, blockerAction])) as Record<BlockerCategory, typeof blockerAction>),
    maxBlockersToProcess: z.number().int().min(0).max(5).optional(),
    minDelayBetweenAttempts: z.number().int().min(0).max(10_000).optional(),
  })
  .strict()
  .describe(
    "per blocker category: handle | warn | error, over the extension's settings. Defaults: consent_banner, age_verification, cloudflare_turnstile handle; newsletter_popup, other_popup, country_chooser warn; recaptcha_v2, hcaptcha, recaptcha_v3, datadome, custom_captcha error (a page that stays blocked gets _error \"blocked:<category>\"). The captcha solver is a setting of the user's extension only.",
  );

export const detectShape = { url: httpUrl, browser };
```
and replace
```ts
  text: textOptions.optional().describe("text mode options"),
  max_items
```
with
```ts
  text: textOptions.optional().describe("text mode options"),
  unblocker: unblockerOptions.optional(),
  max_items
```

In `daemon/src/api.ts` replace
```ts
export function toRemoteJob(a: ScrapeArgs): RemoteJob {
```
with
```ts
export function toRemoteJob(a: ScrapeArgs): RemoteJob {
  return a.unblocker ? { ...jobOf(a), unblocker: a.unblocker } : jobOf(a);
}

function jobOf(a: ScrapeArgs): RemoteJob {
```

In `daemon/src/recipe.ts` replace
```ts
import { contactsOptions, field as cssField, httpUrl, shopifyOptions, textOptions } from "./schemas";
```
with
```ts
import { contactsOptions, field as cssField, httpUrl, shopifyOptions, textOptions, unblockerOptions } from "./schemas";
```
and replace
```ts
  key: z.string().min(1).optional().describe("the column that identifies an item, for diff_runs (e.g. title_url)"),
```
with
```ts
  unblocker: unblockerOptions.optional(),
  key: z.string().min(1).optional().describe("the column that identifies an item, for diff_runs (e.g. title_url)"),
```
and replace
```ts
/** The job for one run of r; urls (run_recipe) replace start.urls. */
export function recipeToJob(r: Recipe, urls?: string[]): RemoteJob {
```
with
```ts
/** The job for one run of r; urls (run_recipe) replace start.urls. */
export function recipeToJob(r: Recipe, urls?: string[]): RemoteJob {
  return r.unblocker ? { ...jobOf(r, urls), unblocker: r.unblocker } : jobOf(r, urls);
}

function jobOf(r: Recipe, urls?: string[]): RemoteJob {
```

In `daemon/src/mcp.ts` replace
```ts
(name, rating, review_count, category, address, latitude, longitude, phone, website, hours, images). Returns the run_id quickly:
```
with
```ts
(name, rating, review_count, category, address, latitude, longitude, phone, website, hours, images). Blockers (cookie banners, popups, captchas) are handled per the unblocker policy; a page that stays blocked becomes a row with _error "blocked:<category>". Returns the run_id quickly:
```
and replace
```ts
"shopify" and "maps" take one start url.
```
with
```ts
"shopify" and "maps" take one start url. unblocker = a per-recipe blocker policy.
```

- [ ] **Step 3: Verify**

Run: `npm test && npm run typecheck`
Expected: every test passes (the new ones included); typecheck exits 0.

- [ ] **Step 4: Commit**

```bash
git add daemon/src daemon/test
git commit -m "feat(daemon): unblocker policy per scrape and recipe (strict: categories and limits, never a solver)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 18: ⚙ Settings — unblocker policy and captcha solver

**Files:**
- Create: `extension/src/ui/sidepanel/SettingsView.tsx`
- Modify: `extension/src/ui/sidepanel/App.tsx`

The solver is off by default. Its key is a password field, saved only to `chrome.storage.local`. The cost note sits next to it.

- [ ] **Step 1: The view**

**Create `extension/src/ui/sidepanel/SettingsView.tsx`:**
```tsx
import { useEffect, useState } from "react";
import { BLOCKER_CATEGORIES, DEFAULT_UNBLOCKER, type BlockerAction, type UnblockerPolicy } from "@scraper61/shared";
import type { SolverConfig } from "../../sw/solver";

const LABEL: Record<string, string> = {
  consent_banner: "Cookie / consent banner",
  age_verification: "Age gate",
  newsletter_popup: "Newsletter popup",
  other_popup: "Other popup",
  country_chooser: "Country chooser",
  cloudflare_turnstile: "Cloudflare Turnstile",
  recaptcha_v2: "reCAPTCHA v2",
  hcaptcha: "hCaptcha",
  recaptcha_v3: "reCAPTCHA v3",
  datadome: "DataDome",
  custom_captcha: "Other captcha",
};
const ACTIONS: BlockerAction[] = ["handle", "warn", "error"];

/** Settings in chrome.storage.local: the unblocker policy ("unblocker") and the opt-in captcha solver ("solver", key included). */
export function SettingsView() {
  const [policy, setPolicy] = useState<UnblockerPolicy>(DEFAULT_UNBLOCKER);
  const [solver, setSolver] = useState<SolverConfig>({ enabled: false, provider: "2captcha", key: "" });
  const [msg, setMsg] = useState("");
  useEffect(() => {
    void chrome.storage.local.get(["unblocker", "solver"]).then((s) => {
      setPolicy({ ...DEFAULT_UNBLOCKER, ...(s.unblocker as Partial<UnblockerPolicy> | undefined) });
      if (s.solver) setSolver(s.solver as SolverConfig);
    });
  }, []);
  async function save() {
    if (solver.enabled && !solver.key.trim()) return setMsg("Enter your solver API key, or turn the solver off.");
    if (solver.endpoint && !/^https?:\/\//.test(solver.endpoint)) return setMsg("The API URL must start with https://");
    await chrome.storage.local.set({ unblocker: policy, solver: { ...solver, key: solver.key.trim() } });
    setMsg("Saved.");
  }
  return (
    <div className="card">
      <h3>Settings</h3>
      <div>Blockers before extraction · handle = remove / wait · warn = close if possible · error = the page fails</div>
      {BLOCKER_CATEGORIES.map((c) => (
        <label key={c} className="row">
          <span style={{ flex: 1 }}>{LABEL[c]}</span>
          <select style={{ width: "auto" }} value={policy[c]} onChange={(e) => setPolicy({ ...policy, [c]: e.target.value as BlockerAction })}>
            {ACTIONS.map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
        </label>
      ))}
      <div>Captcha solver (optional, off by default)</div>
      <p className="muted">
        Solves reCAPTCHA v2, hCaptcha and Turnstile with your own 2Captcha or CapSolver account. Every solved captcha is billed by the provider (roughly $1–3 per 1,000).
        The key stays in this browser and goes only to the provider — never to the daemon, recipes or logs.
      </p>
      <label className="row">
        <input type="checkbox" style={{ width: "auto" }} checked={solver.enabled} onChange={(e) => setSolver({ ...solver, enabled: e.target.checked })} /> Use the solver
      </label>
      <select value={solver.provider} onChange={(e) => setSolver({ ...solver, provider: e.target.value as SolverConfig["provider"] })}>
        <option value="2captcha">2Captcha</option>
        <option value="capsolver">CapSolver</option>
      </select>
      <input type="password" placeholder="API key" value={solver.key} onChange={(e) => setSolver({ ...solver, key: e.target.value })} />
      <input placeholder="API URL (optional: a compatible service)" value={solver.endpoint ?? ""} onChange={(e) => setSolver({ ...solver, endpoint: e.target.value.trim() || undefined })} />
      <button className="primary" onClick={() => void save()}>
        Save
      </button>
      {msg && <div className="muted">{msg}</div>}
    </div>
  );
}
```

- [ ] **Step 2: ⚙ in the header**

In `extension/src/ui/sidepanel/App.tsx` replace
```tsx
import { Progress, Result } from "./RunViews";
```
with
```tsx
import { Progress, Result } from "./RunViews";
import { SettingsView } from "./SettingsView";
```
and replace
```tsx
type View = "menu" | "list" | "page" | "contacts" | "shopify" | "maps" | "images" | "text" | "running" | "result" | "recipes" | "daemon";
```
with
```tsx
type View = "menu" | "list" | "page" | "contacts" | "shopify" | "maps" | "images" | "text" | "running" | "result" | "recipes" | "daemon" | "settings";
```
and replace
```tsx
          <button onClick={() => view !== "running" && setView("daemon")}>DAEMON</button>
```
with
```tsx
          <button onClick={() => view !== "running" && setView("daemon")}>DAEMON</button>
          <button title="Settings" onClick={() => view !== "running" && setView("settings")}>
            ⚙
          </button>
```
and replace
```tsx
      {view === "text" && <TextTool onRun={run} />}
```
with
```tsx
      {view === "text" && <TextTool onRun={run} />}
      {view === "settings" && <SettingsView />}
```

- [ ] **Step 3: Verify**

Run: `npm test && npm run typecheck && npm run build`
Expected: all green.

Manual check: ⚙ → set consent_banner to error → a page with a cookie banner run with PAGE EXTRACTOR gives `_error: blocked:consent_banner`. Set it back to handle. With the solver on and a real key, TEXT on the reCAPTCHA v2 demo page (`https://www.google.com/recaptcha/api2/demo`) is no longer blocked: the token lands in its `g-recaptcha-response` field (scraper61 never submits forms). This costs one solve.

- [ ] **Step 4: Commit**

```bash
git add extension/src/ui
git commit -m "feat(ext): settings view — unblocker policy per category, opt-in captcha solver (provider, key, API URL, cost note)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 19: End-to-end — unblocker and solver (Milestone C tests)

**Files:**
- Modify: `daemon/e2e/fixtures.ts`, `daemon/e2e/mcp.e2e.test.ts`

The solver test needs the user's Chrome: headless runs have no solver key. It starts a second Playwright Chromium with the built extension and pairs it as the `chrome` instance through `pair.html`. In that extension's storage it sets the solver, with the API URL pointing at the fixture's fake 2Captcha-style provider. No real provider is called.

- [ ] **Step 1: Fixtures — overlays over an article, a captcha page, a fake solver provider**

In `daemon/e2e/fixtures.ts` replace
```ts
  const m = /^\/product\/(\d+)$/.exec(path);
```
with
```ts
  // unblocker: a cookie banner and an age gate over an article; a captcha page; the page's own handlers write #state
  if (path === "/blocked/overlays")
    return page(
      "Overlays",
      `<article><h1>Behind the overlays</h1><p>${"Some real content of the page. ".repeat(20)}</p><p id="state">state:</p></article>` +
        `<div id="onetrust-banner-sdk" style="position:fixed;bottom:0;left:0;right:0;height:80px;background:#fff">We use cookies. <button id="accept">Accept all</button><button id="reject">Reject all</button></div>` +
        `<div role="dialog" style="position:fixed;top:20%;left:20%;width:300px;height:150px;background:#eee">Are you over 18? <button id="adult">Yes, I am 18+</button><a href="/">No</a></div>` +
        `<script>const st=document.getElementById("state");const on=(id,t,box)=>document.getElementById(id).addEventListener("click",()=>{st.textContent+=" "+t;document.querySelector(box).remove()});` +
        `on("accept","consent:accepted","#onetrust-banner-sdk");on("reject","consent:rejected","#onetrust-banner-sdk");on("adult","age:confirmed","[role=dialog]")</script>`,
    );
  if (path === "/blocked/captcha")
    return page(
      "Checking your browser",
      `<h1>One more step</h1><div class="g-recaptcha" data-sitekey="e2e-sitekey" data-callback="onSolved" style="width:300px;height:80px"></div><textarea id="g-recaptcha-response" style="display:none"></textarea><p id="state">waiting</p>`,
      `<script>function onSolved(t){document.getElementById("state").textContent="solved:"+t;document.querySelector(".g-recaptcha").remove()}</script>`,
    );
  const m = /^\/product\/(\d+)$/.exec(path);
```
and replace
```ts
  const hits: string[] = []; // every path requested
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    hits.push(u.pathname);
```
with
```ts
  const hits: string[] = []; // every path requested
  const solverTasks: Record<string, unknown>[] = []; // createTask bodies the fake captcha solver received
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    hits.push(u.pathname);
    if (req.method === "POST" && u.pathname.startsWith("/solver/")) {
      // a fake 2Captcha-style provider: createTask, then getTaskResult is ready at once
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        if (u.pathname === "/solver/createTask") solverTasks.push(body);
        const answer = u.pathname === "/solver/createTask" ? { errorId: 0, taskId: 7 } : { errorId: 0, status: "ready", solution: { gRecaptchaResponse: "E2E-TOKEN" } };
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer));
      });
      return;
    }
```
and replace
```ts
    hits,
    setVersion
```
with
```ts
    hits,
    solverTasks,
    setVersion
```

- [ ] **Step 2: Tests**

In `daemon/e2e/mcp.e2e.test.ts` replace
```ts
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
```
with
```ts
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EXTENSION_ID } from "@scraper61/shared";
```

Append to `daemon/e2e/mcp.e2e.test.ts`:
```ts

describe("unblocker over MCP (headless)", () => {
  it("unblocker: rejects the cookie banner and confirms the age gate before extracting", async () => {
    const r = await call("scrape", { mode: "text", urls: [`${base}/blocked/overlays`], unblocker: { minDelayBetweenAttempts: 300 }, browser: "headless" });
    expect(r.rows[0].text).toContain("state: consent:rejected age:confirmed");
  });

  it("unblocker: a captcha page without the solver is blocked:recaptcha_v2", async () => {
    const r = await call("scrape", { mode: "text", urls: [`${base}/blocked/captcha`], browser: "headless" });
    expect(r.rows[0]).toEqual({ _url: `${base}/blocked/captcha`, _error: "blocked:recaptcha_v2" });
  });
});

describe("captcha solver in the user's Chrome (a fake provider)", () => {
  it("solves through the configured provider and injects the token into the page", async () => {
    // a second Chromium with the extension, paired as the user's "chrome" instance, solver configured in its storage
    const ext = fileURLToPath(new URL("../../extension/dist", import.meta.url));
    const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "s61-chrome-")), {
      channel: "chromium",
      headless: true,
      args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
    });
    try {
      const token = readFileSync(join(home, "token"), "utf8").trim();
      const pagePair = await ctx.newPage();
      await pagePair.goto(`chrome-extension://${EXTENSION_ID}/pair.html#token=${token}&port=${port}`);
      await pagePair.evaluate(
        (solver) => (globalThis as unknown as { chrome: { storage: { local: { set(v: object): Promise<void> } } } }).chrome.storage.local.set({ solver }),
        { enabled: true, provider: "2captcha", key: "e2e-key", endpoint: `${base}/solver` },
      );
      const connected = async () => ((await (await fetch(`http://127.0.0.1:${port}/health`, { headers: { authorization: `Bearer ${token}` } })).json()) as { instances: { kind: string }[] }).instances.some((i) => i.kind === "chrome");
      for (let i = 0; i < 50 && !(await connected()); i++) await new Promise((r) => setTimeout(r, 200));
      const r = await call("scrape", { mode: "text", urls: [`${base}/blocked/captcha`], browser: "chrome", wait_seconds: 120 });
      expect(r.rows[0]._error).toBeUndefined();
      expect(r.rows[0].text).toContain("solved:E2E-TOKEN");
      expect(fx!.solverTasks).toEqual([{ clientKey: "e2e-key", task: { type: "RecaptchaV2TaskProxyless", websiteURL: `${base}/blocked/captcha`, websiteKey: "e2e-sitekey" } }]);
    } finally {
      await ctx.close();
    }
  });
});
```

- [ ] **Step 3: Run**

Run: `npm test && npm run typecheck && npm run build && npm run test:e2e`
Expected: every unit test passes, typecheck exits 0, both builds succeed, every e2e test passes.

- [ ] **Step 4: Commit**

```bash
git add daemon/e2e
git commit -m "test(e2e): unblocker (consent rejected, age gate confirmed, captcha → blocked:recaptcha_v2) and the solver via a fake provider in a paired Chrome" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 20: Docs, versions, spec notes (Milestone C checkpoint)

**Files:**
- Modify: `README.md`, `docs/superpowers/specs/2026-10-19-scraper61-design.md`, `extension/static/manifest.json`, `daemon/package.json`, `daemon/src/mcp.ts`

- [ ] **Step 1: Versions**

In `extension/static/manifest.json` replace
```json
  "version": "0.3.0",
```
with
```json
  "version": "0.4.0",
```

In `daemon/package.json` replace
```json
  "version": "0.3.0",
```
with
```json
  "version": "0.4.0",
```

In `daemon/src/mcp.ts` replace
```ts
  const server = new McpServer({ name: "scraper61", version: "0.3.0" });
```
with
```ts
  const server = new McpServer({ name: "scraper61", version: "0.4.0" });
```

- [ ] **Step 2: README**

In `README.md` replace
```markdown
- **Data:** sort, search, rename or delete columns. Export to CSV (UTF-8 with BOM and a formula-injection guard), Excel, JSON or the clipboard.
```
with
```markdown
- **Email & social:** emails (plain, obfuscated like `name [at] site [dot] com`, `mailto:`) and profile links (LinkedIn, X/Twitter, Facebook, Instagram, YouTube, TikTok, GitHub, Pinterest) of pages and their sub-pages, one row per URL. Logout-, delete- and unsubscribe-like links are never opened.
- **Shopify:** a store's products as a Shopify product-import CSV (one row per variant), fetched from `products.json`; optional detail pass (barcodes, inventory) and in-stock only.
- **Maps:** search Google Maps in a tab, start, and get name, rating, review count, category, address, coordinates, phone, website, hours and images of each place.
- **Images:** every image of the page (img, srcset, lazy `data-src`, CSS backgrounds, og:image), grouped by size; download the chosen groups with a file-name template such as `{index}-{alt}`.
- **Text:** the main text of pages (navigation, ads and scripts removed), word count and metadata.
- **Settings (⚙):** what to do with cookie banners, age gates, popups and captchas, and the optional captcha solver.
- **Data:** sort, search, rename or delete columns. Export to CSV (UTF-8 with BOM and a formula-injection guard), Excel, JSON or the clipboard.
```
and replace
```markdown
- **scraping:** `detect_lists`, `scrape` (list + pagination, detail pages, or a page's JSON API), `get_run`, `list_runs`, `cancel_run`, `export_run`
```
with
```markdown
- **scraping:** `detect_lists`, `scrape` (modes `list`, `details`, `api`, `contacts`, `text`, `images`, `shopify`, `maps`), `get_run`, `list_runs`, `cancel_run`, `export_run` (files, or `format: "images_dir"` to download an images run)
```
and replace
```markdown
## Logged-in sites and proxies

```
with
```markdown
## Blockers and captchas

Before extracting, every page goes through the unblocker. Each category is set to `handle`, `warn` or `error` in ⚙ Settings, and per run with `scrape {unblocker: {...}}` or a recipe's `unblocker`:

| Category | Default | What happens |
|---|---|---|
| consent_banner | handle | its reject / necessary-only button, else close, else the banner is removed |
| age_verification | handle | its confirm button, else close / remove |
| newsletter_popup, other_popup, country_chooser | warn | closed if it has a close button |
| cloudflare_turnstile | handle | up to 15 s to pass by itself, then the solver (if on) |
| recaptcha_v2, hcaptcha | error | the solver (if on) |
| recaptcha_v3, datadome, custom_captcha | error | — |

At most 2 blockers are handled per page (`maxBlockersToProcess`), 2 s apart (`minDelayBetweenAttempts`). A page that stays blocked becomes a row with `_error: "blocked:<category>"`. A captcha widget inside a form of a normal page (a contact form) is not a blocker.

The **captcha solver** is off by default. Turn it on in ⚙ Settings with your own 2Captcha or CapSolver key; every solved captcha is billed by the provider. The key stays in the browser (`chrome.storage.local`) and goes only to the provider: never to the daemon, recipes or logs. A headless run has no key, so captcha pages there stay blocked; use `browser: "chrome"`.

## Logged-in sites and proxies

```
and replace
```markdown
- The Google Sheets sink writes the header row once. Later runs follow that header and drop new columns.
```
with
```markdown
- The Google Sheets sink writes the header row once. Later runs follow that header and drop new columns.
- Google Maps selectors follow its 2025 DOM and break when Google changes it (they live in `extension/src/core/maps.ts`). CI tests a static look-alike, not live Maps.
- Shopify stores that block `products.json` are not supported (no sitemap fallback). Shopify answers HTTP 429 when asked too fast: raise the delay.
- The text extractor is a readability-style heuristic, not Mozilla Readability.
- The modes with fixed columns (contacts, text, images, shopify, maps) are not cleaned unless `clean: true`.
```

- [ ] **Step 3: Spec notes**

In `docs/superpowers/specs/2026-10-19-scraper61-design.md` replace
```markdown
| UI: side panel | Tabs `MENU · DATA · RECIPES · DAEMON`.
```
with
```markdown
| UI: side panel | Tabs `MENU · DATA · RECIPES · DAEMON · ⚙` (settings).
```
and replace
```markdown
- Implemented modes: `list`, `details`, `api`. `start` has `urls` only. `urlsFrom`, `start.sitemap`, per-recipe `proxy` and `unblocker` are not implemented; use `discover_urls` plus `run_recipe {urls}` instead.
```
with
```markdown
- Implemented modes: `list`, `details`, `api` (Phase 4 adds the rest, §4.4). `start` has `urls` only. `urlsFrom`, `start.sitemap` and per-recipe `proxy` are not implemented; use `discover_urls` plus `run_recipe {urls}` instead.
```
and replace
```markdown
Legacy `EXTRACT_PAGES_EMAIL`, `EXTRACT_PAGES_TEXT`, `EXTRACT_PAGES_GOOGLE_MAPS` and `EXTRACT_PAGES` element steps are import errors until Phase 4.
```
with
```markdown
Legacy `EXTRACT_PAGES` element steps are import errors (their format is undocumented).
```
and replace
```markdown
## 5. WS protocol (daemon ⇄ extension)
```
with
```markdown
### 4.4 Phase 4 implementation notes

- Modes `contacts`, `images`, `shopify` and `maps` are `RemoteJob`s of their own. `text` is a `details` job with a `{kind: "text", options}` step. A Maps place page is the details action `google_maps`; mode `maps` collects the place URLs from the results feed, then runs `details` over them.
- The side panel runs these modes through the same job shape as the daemon (`ModeJob`). Its Maps tool uses the user's own tab for the feed, because Maps only loads more results in a rendered tab.
- Option objects (`contacts`, `shopify`, `text`, `unblocker`) use the recipe's camelCase names in `scrape` too, so they copy into `save_recipe` as is. Their defaults are in `shared/src/modes.ts`.
- `contacts` gives one row per start URL: `_url`, `emails`, one column per platform (and per custom pattern), `pages_scanned`. Sub-pages are same-site by default and contact-like first. They never include assets or the crawl's destructive links. `domainFilters` keeps only emails at those domains.
- `shopify` has no `/sitemap.xml` fallback. Its rows follow Shopify's own export: product fields on the first variant row, then image-only rows for the extra images.
- The fixed-column modes (`contacts`, `text`, `images`, `shopify`, `maps`) are not cleaned unless `clean: true` / recipe `cleaning`.
- `images` rows: url, width, height, alt, page, group (±15%), size (icon/small/medium/large), source. The `images_dir` sink (config, inline recipe sink or `export_run format:"images_dir"`) fetches through the sitemap guard: http(s), redirects re-checked, no private address unless the image's page is on one; ≤ 2000 images, 20 MB and 30 s each, files created with "wx" in a new folder.
- The unblocker runs before every extraction in the extension (`clearBlockers` after `inject`, and before every page of a list or api run). Overlays are handled in the content script; captchas are decided in the service worker. The policy is the defaults ← Settings ← the job's `unblocker`. A captcha guards the page only on a short page (< 1500 chars of text) or inside an overlay. Country choosers are closed, not answered.
- The solver settings (`chrome.storage.local` "solver": provider, key, optional API URL) never leave the extension except to the provider. The token is injected in the page's MAIN world (`g-recaptcha-response` / `h-captcha-response` / `cf-turnstile-response`, then `data-callback` or the `___grecaptcha_cfg` callback). One solve per page; polls every 5 s, ≤ 120 s.

## 5. WS protocol (daemon ⇄ extension)
```

- [ ] **Step 4: Milestone C checkpoint — everything green**

Run: `npm test && npm run typecheck && npm run build && npm run test:e2e`
Expected: every unit test passes, typecheck exits 0, both builds succeed, every e2e test passes.

Manual check in the user's Chrome (Phase-2 setup, extension reloaded):
1. Every MENU tool runs and "Save as recipe" stores it in RECIPES; Run now works.
2. ⚙ Settings saves; the solver stays off until enabled with a key.
3. `scrape {mode: "contacts", urls: [...], browser: "chrome"}` from an agent gives the same row as the panel.

- [ ] **Step 5: Commit**

```bash
git add README.md docs/superpowers/specs/2026-10-19-scraper61-design.md extension/static/manifest.json daemon/package.json daemon/src/mcp.ts
git commit -m "docs: phase-4 tools, unblocker and solver; spec phase-4 notes; v0.4.0" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

**Checkpoint C:** Phase 4 is complete.

---

## Coverage vs spec §11 phase 4 and the controller's decisions

| Item | Task |
|---|---|
| contacts: 5 email patterns incl. obfuscations, mailto, dedupe + lowercase, validation, domainFilters | 2 |
| contacts: 8 social platforms + customPatterns; deep scan (maxDepth, maxLinksPerPage, stayOnDomain); never logout/destructive links (crawl's `DESTRUCTIVE`, reused) | 2, 3 |
| text: readability-style main text, metadata, word count; cleanText / removeAds / removeNavigation | 4 |
| images: img / srcset / data-src / CSS background / og:image; groups ±15% + size category | 5 |
| images: panel downloads via `chrome.downloads` (optional permission, on click), multi-column filename templates | 8 |
| images: MCP rows only + `images_dir` sink (http(s), sitemap's private-address guard, redirects re-checked, 20 MB / 30 s / 2000 caps, "wx") | 5, 7 |
| shopify: meta.json detection, products.json?limit=250&page=N, collections/{h}/products.json, /products/{h}.js detail pass, inStockOnly, import CSV one row per variant, SW fetch with polite delay | 10 |
| maps: feed scroll, each place opened; name, rating, review_count, category, address, coordinates (URL), phone, website, hours, images; selectors isolated with a ponytail note; no API key | 11 |
| Modes via MCP `scrape` and recipes (+ legacy EMAIL / TEXT / GOOGLE_MAPS import) | 6, 12 |
| Side panel tool screens (EMAIL & SOCIAL, SHOPIFY, MAPS, IMAGES, TEXT) in MENU card style, each with Save as recipe | 8, 13 |
| Unblocker: categories + original defaults, maxBlockersToProcess 2, minDelayBetweenAttempts 2000; text + selectors + iframe src; all modes; `_error: "blocked:<category>"` | 15, 16 |
| Unblocker policy in Settings and per scrape / recipe (`unblocker`) | 16, 17, 18 |
| Solver: opt-in, off by default, user's key in chrome.storage.local only; 2Captcha + CapSolver createTask/getTaskResult (reCAPTCHA v2 incl. invisible, hCaptcha, Turnstile); token injection + callback; ≤ 120 s; cost note; fake provider in tests | 16, 18, 19 |
| E2E: contacts deep scan (obfuscated emails + socials on sub-pages, logout never opened), text, images + images_dir | 9 |
| E2E: shopify fixture (/meta.json, /products.json, /products/{h}.js), maps static look-alike (live Maps not in CI) | 14 |
| E2E: consent banner rejected, age gate confirmed, captcha → blocked:recaptcha_v2 (solver off), fake solver → token injected | 19 |
| Docs, spec notes, version 0.4.0 | 20 |

## Self-review notes

- **Placeholder scan:** every step has the full code (new files) or exact old → new snippets taken from the files as they are at `main` c9a9840 and as earlier tasks leave them. No TODO/TBD.
- **Validation:** the plan was applied, task by task, to a fresh clone of `main` c9a9840 by a script that requires every "replace" snippet to match exactly once. `npm test` and `npm run typecheck` were run after every task, and `npm run build` plus `npm run test:e2e` at each milestone checkpoint (see the report).
- **Type and name consistency:**
  - shared: `ContactsOptions`, `ShopifyOptions`, `TextOptions`, `UnblockerPolicy`, `BlockerCategory`, `BlockerAction`, `BLOCKER_CATEGORIES`, `SOCIAL_PLATFORMS`, `DEFAULT_CONTACTS` / `_SHOPIFY` / `_TEXT` / `_UNBLOCKER`, `imageFileName`; `RemoteJob` modes `contacts | images | shopify | maps` & `{unblocker?}`; `DetailsStep` `{kind: "text"}`; `DetailsAction` `google_maps`; `SinkRef` `images_dir`.
  - extension core: `findEmails`, `socialLinks`, `pageContacts`, `subPages`, `contactsRow`, `PageContacts`; `mainText`; `collectImages`, `largestSrc`, `sizeGroup`, `sizeCategory`, `imageRow`, `FoundImage`; `SHOPIFY_COLUMNS`, `getJson`, `shopifyInfo`, `productRows`, `ShopInfo`; `MAPS`, `coordinates`, `mapsFeed`, `mapsPlace`; `detectCaptcha`, `detectOverlay`, `unblockPage`, `Captcha`, `CaptchaCategory`; `visibleText`.
  - extension sw: `laneTabs`, `runContacts`, `runImages`, `runShopify`, `runMaps`, `runMode`, `unblockerPolicy`, `clearBlockers`, `solverConfig`, `solveCaptcha`, `injectToken`, `SOLVABLE`, `SolverConfig`; `ASSET` / `DESTRUCTIVE` exported from crawl.ts.
  - daemon: `contactsOptions`, `shopifyOptions`, `textOptions`, `unblockerOptions` (schemas.ts); `defaultCleaning` (api.ts); `fetchBody`, `privateHost` (sitemap.ts); `toImagesDir` (sinks.ts).
  - Content commands `contacts`, `images`, `mapsFeed`, `unblock`; panel `ModeJob`, `ContactsTool`, `TextTool`, `ImagesTool`, `ShopifyTool`, `MapsTool`, `SettingsView`, exported `parseUrls`.
- **Snippet chain:** `protocol.ts`, `remote.ts`, `content/index.ts`, `messages.ts`, `schemas.ts`, `api.ts`, `recipe.ts`, `legacy.ts`, `mcp.ts`, `ModeTools.tsx`, `App.tsx`, `fixtures.ts` and `mcp.e2e.test.ts` are edited by several tasks. Each edit matches the text that the previous task leaves, so run the tasks in order.
- **Security:**
  - Pages opened are http(s) only (`assertHttp` in every new runner, `httpUrl` in zod). Contacts never opens assets or logout/delete/unsubscribe-like links. Shopify fetches never send cookies.
  - `images_dir` reuses the sitemap guard: http(s), no private address unless the image's page is on one, redirects re-checked hop by hop. Size and time are capped. It writes to a fresh 0700 folder in the exports dir with "wx", using sanitised names (`imageFileName` strips `/`, leading dots and unsafe characters).
  - The solver is off by default. Its key exists only in `chrome.storage.local` and the provider request body. It is absent from the unblocker policy, jobs, recipes (`unblockerOptions` is strict) and error texts (tested). The provider API URL must be http(s). Token injection runs in the page's MAIN world and only fills response fields and calls the widget's own callback.
  - `chrome.downloads` is an optional permission requested on the user's click; manifest permissions are unchanged otherwise (tested).
- **Known ceilings (ponytail notes in code):** the email bare-word patterns match some prose (validation filters most), the readability heuristic, Maps selectors tied to Google's DOM, the captcha-guards-page heuristic (1500 chars / overlay), the sitemap guard's DNS-rebinding window (as in Phase 3).
