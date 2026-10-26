import type { Row } from "@hasat/shared";
import { abs, norm } from "./dom";

type Obj = Record<string, unknown>;
const SKIP = new Set(["WebSite", "WebPage", "BreadcrumbList", "Organization", "SearchAction", "ItemList", "SiteNavigationElement", "ImageObject", "ListItem"]);

const types = (o: Obj): string[] => {
  const t = o["@type"];
  return Array.isArray(t) ? t.map(String) : t ? [String(t)] : [];
};
const firstOf = (v: unknown): unknown => (Array.isArray(v) ? v[0] : v);

function str(v: unknown): string {
  const x = firstOf(v);
  if (x == null) return "";
  if (typeof x === "object") {
    const o = x as Obj;
    return str(o.name ?? o.url ?? o["@id"] ?? "");
  }
  return norm(String(x));
}

function flatten(x: unknown): Obj[] {
  if (Array.isArray(x)) return x.flatMap(flatten);
  if (x && typeof x === "object") {
    const o = x as Obj;
    return o["@graph"] ? flatten(o["@graph"]) : [o];
  }
  return [];
}

function allLd(doc: Document): Obj[] {
  const out: Obj[] = [];
  for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      out.push(...flatten(JSON.parse(s.textContent ?? "")));
    } catch {
      // invalid JSON-LD blocks are common; skip them
    }
  }
  return out;
}

const PREFERRED = new Set(["Product", "Article", "NewsArticle", "BlogPosting", "Recipe", "Event", "LocalBusiness", "Restaurant", "JobPosting", "Book", "Movie", "Course", "SoftwareApplication", "Place", "Person"]);

const MEDIA = new Set(["ImageObject", "VideoObject"]);

/** The page's main JSON-LD object: a preferred type (Product, Article…), else the first that is not boilerplate (*Page, WebSite, BreadcrumbList…) nor media. */
export function jsonLdEntity(doc: Document): Obj | null {
  const all = allLd(doc);
  return all.find((o) => types(o).some((t) => PREFERRED.has(t))) ?? all.find((o) => types(o).length > 0 && types(o).every((t) => !SKIP.has(t) && !MEDIA.has(t) && !t.endsWith("Page"))) ?? null;
}

const MEDIA_REF = new Set(["primaryImageOfPage", "image", "logo"]);
/**
 * A page that is one image or video (a Dribbble shot): its first ImageObject / VideoObject that no other node names by @id as its
 * primaryImageOfPage, image or logo (Yoast's page image and site logo are not the page's object).
 */
function mediaEntity(doc: Document): Obj | null {
  const all = allLd(doc);
  const named = new Set<unknown>();
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object")
      for (const [k, x] of Object.entries(v as Obj)) {
        if (MEDIA_REF.has(k)) for (const r of [x].flat()) if (r && typeof r === "object") named.add((r as Obj)["@id"]);
        walk(x);
      }
  };
  walk(all);
  return all.find((o) => types(o).some((t) => MEDIA.has(t)) && !(o["@id"] !== undefined && named.has(o["@id"]))) ?? null;
}

const link = (e: Element, attr: string) => {
  const v = e.getAttribute(attr);
  return v ? abs(e.ownerDocument, v) : null;
};

const URL_PROP = /^(?:url|image|logo|sameAs)$/i;

function itempropValue(e: Element): string {
  const tag = e.tagName;
  const content = e.getAttribute("content");
  const urlLike = URL_PROP.test(e.getAttribute("itemprop") ?? "") || tag === "A" || tag === "LINK" || tag === "IMG";
  const v =
    (content != null && urlLike && content.trim() ? link(e, "content") : content) ??
    (tag === "A" || tag === "LINK" ? link(e, "href") : tag === "IMG" ? link(e, "src") : tag === "TIME" ? e.getAttribute("datetime") : null);
  return norm(v ?? e.textContent);
}

/** Flat view of the first non-boilerplate itemscope; nested scopes contribute their props (first value wins). */
export function microdataEntity(doc: Document): Obj | null {
  const scope = [...doc.querySelectorAll("[itemscope][itemtype]")].find((e) => !SKIP.has((e.getAttribute("itemtype") ?? "").split("/").pop() ?? ""));
  if (!scope) return null;
  const o: Obj = { "@type": (scope.getAttribute("itemtype") ?? "").split("/").pop() };
  for (const p of scope.querySelectorAll("[itemprop]")) {
    if (p.hasAttribute("itemscope")) continue;
    const k = p.getAttribute("itemprop")!;
    if (!(k in o)) o[k] = itempropValue(p);
  }
  return o;
}

const absUrl = (doc: Document, v: string | null | undefined) => (v ? abs(doc, v) : "");

/** The properties productColumns reads: the main object's others become columns of their own (otherProps). */
const READ = new Set(["name", "headline", "description", "offers", "price", "priceCurrency", "availability", "aggregateRating", "ratingValue", "reviewCount", "ratingCount", "image", "sku", "brand", "author", "datePublished", "url"]);
// schema.org's URL properties (url, image, logo, sameAs, contentUrl, thumbnailUrl, embedUrl…) and a value that is a path: /a, ./a, ../a, or
// no spaces with a / and a file extension (images/a.png) — "n/a" or "yes" stay text, an absolute URL stays as it is
const URL_KEY = /^(?:url|image|logo|sameAs|[a-z]+Url)$/;
const PATH_LIKE = /^(?:\/|\.\.?\/)|^[^\s:]*\/\S*\.[a-z\d]{2,5}(?:[?#]\S*)?$/i;
/**
 * An object's scalar properties by their own names: nested objects as a.b (three levels), a list of text, numbers or booleans joined with
 * "; " (as details joins its multiple values), a path in a URL property absolute. JSON-LD keywords (@type, @id, @context) and lists of
 * objects are left out.
 */
function otherProps(o: Obj, doc: Document, prefix = "", depth = 0): Row {
  const row: Row = {};
  for (const [k, v] of Object.entries(o)) {
    if (k.startsWith("@") || (!prefix && READ.has(k))) continue;
    const vals = Array.isArray(v) ? v : [v];
    if (vals.every((x) => x !== null && typeof x !== "object")) {
      const text = vals
        .map((x) => norm(String(x)))
        .map((t) => (URL_KEY.test(k) && PATH_LIKE.test(t) ? absUrl(doc, t) : t))
        .filter(Boolean)
        .join("; ");
      if (text) row[prefix + k] = text;
    } else if (v && typeof v === "object" && !Array.isArray(v) && depth < 2) Object.assign(row, otherProps(v as Obj, doc, `${prefix}${k}.`, depth + 1));
  }
  return row;
}

/** The main object as a row: the product / article columns (type, name, price, author…), then its other properties by their own names. */
export function productColumns(o: Obj, doc: Document): Row {
  const offers = (firstOf(o.offers) as Obj | undefined) ?? {};
  const rating = (o.aggregateRating as Obj | undefined) ?? {};
  const row: Row = {
    type: str(o["@type"]),
    name: str(o.name ?? o.headline),
    description: str(o.description),
    price: str(offers.price ?? offers.lowPrice ?? o.price),
    currency: str(offers.priceCurrency ?? o.priceCurrency),
    availability: str(offers.availability ?? o.availability).replace(/^https?:\/\/schema\.org\//, ""),
    rating: str(rating.ratingValue ?? o.ratingValue),
    review_count: str(rating.reviewCount ?? rating.ratingCount ?? o.reviewCount ?? o.ratingCount),
    image: absUrl(doc, str(o.image)),
    sku: str(o.sku),
    brand: str(o.brand),
    author: str(o.author),
    date_published: str(o.datePublished),
    url: absUrl(doc, str(o.url)),
  };
  const out = Object.fromEntries(Object.entries(row).filter(([, v]) => v !== ""));
  for (const [k, v] of Object.entries(otherProps(o, doc))) if (!(k in out)) out[k] = v;
  return out;
}

export function automaticExtract(doc: Document): Row {
  const o = jsonLdEntity(doc) ?? microdataEntity(doc) ?? mediaEntity(doc);
  return o ? productColumns(o, doc) : {};
}

/** The columns json_ld always names (productColumns): its others are the main object's own properties. */
const LD_COLUMNS = new Set(["type", "name", "description", "price", "currency", "availability", "rating", "review_count", "image", "sku", "brand", "author", "date_published", "url"]);
const blank = (v: unknown) => v === "" || v === null || v === undefined;
/**
 * Adds a details step's columns to the row (the CSS fields run first, then the actions in their order), replacing like before except:
 * an empty value never replaces one that is not, and json_ld's own-property columns (jsonLd: a JobPosting's title, keywords…) never
 * replace a column already there — the user's CSS field title stays.
 */
export function addColumns(row: Row, add: Row, jsonLd = false): void {
  for (const [k, v] of Object.entries(add)) if (!(k in row) || !((jsonLd && !LD_COLUMNS.has(k)) || (blank(v) && !blank(row[k])))) row[k] = v;
}

function meta(doc: Document, ...names: string[]): string {
  for (const n of names) {
    const c = doc.querySelector(`meta[name="${n}"],meta[property="${n}"]`)?.getAttribute("content");
    if (c?.trim()) return norm(c);
  }
  return "";
}

export function pageMetadata(doc: Document): Row {
  const ld = jsonLdEntity(doc);
  const icon = doc.querySelector('link[rel~="icon"]')?.getAttribute("href");
  return {
    title: meta(doc, "og:title", "twitter:title") || norm(doc.title),
    description: meta(doc, "description", "og:description", "twitter:description"),
    image: absUrl(doc, meta(doc, "og:image", "twitter:image")),
    site_name: meta(doc, "og:site_name"),
    page_type: meta(doc, "og:type"),
    author: meta(doc, "author", "article:author") || (ld ? str(ld.author) : ""),
    published_date: meta(doc, "article:published_time", "datePublished") || (ld ? str(ld.datePublished) : ""),
    modified_date: meta(doc, "article:modified_time", "dateModified") || (ld ? str(ld.dateModified) : ""),
    keywords: meta(doc, "keywords"),
    canonical_url: absUrl(doc, doc.querySelector('link[rel="canonical"]')?.getAttribute("href")),
    language: doc.documentElement.getAttribute("lang") ?? "",
    title_tag: norm(doc.title),
    h1: norm(doc.querySelector("h1")?.textContent),
    favicon: absUrl(doc, icon),
    robots: meta(doc, "robots"),
    twitter_card: meta(doc, "twitter:card"),
    schema_types: [...new Set(allLd(doc).flatMap(types))].join(", "),
  };
}

// no \s in the body class: numbers on separate lines/cells must not glue together
const PHONE_RE = /\+?\(?\d[\d \u00a0().-]{6,18}\d/g;
// ponytail: dot-grouped digits (12.500.000) read as prices, so a 3-3-3 dotted phone is missed
const GROUPED_PRICE = /^\d{1,3}(\.\d{3}){2,}$/;
const NON_TEXT = "script,style,noscript,template";

const BLOCK = "p,div,li,ul,ol,tr,td,th,table,section,article,header,footer,nav,aside,main,form,blockquote,pre,address,dl,dt,dd,h1,h2,h3,h4,h5,h6";

/**
 * Visible text under root; a newline only at block / cell / <br> boundaries, so inline pieces ("+90" + " 212 555") stay
 * together. nodeSep goes between the text nodes of one block instead.
 */
export function visibleText(root: Element, nodeSep = ""): string {
  let out = "";
  let prev: Element | null = null;
  const w = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    if (n instanceof Element) {
      if (n.tagName === "BR") out += "\n";
      continue;
    }
    const el = n.parentElement;
    if (!el || el.closest(NON_TEXT)) continue;
    const block = el.closest(BLOCK) ?? root;
    if (prev) out += block !== prev ? "\n" : nodeSep;
    prev = block;
    out += n.textContent ?? "";
  }
  return out;
}
const DATE_LIKE = /^\d{4}[-./]\d{1,2}[-./]\d{1,2}$|^\d{1,2}[-./]\d{1,2}[-./]\d{2,4}$/;

/** ponytail: regex heuristic — international formats only loosely; swap for libphonenumber if precision matters. */
export function phones(doc: Document): Row {
  const found = new Set<string>();
  for (const a of doc.querySelectorAll('a[href^="tel:"]')) found.add(decodeURIComponent(a.getAttribute("href")!.slice(4)).trim());
  for (const m of visibleText(doc.body ?? doc.documentElement).matchAll(PHONE_RE)) {
    const s = m[0].trim();
    const digits = s.replace(/\D/g, "").length;
    if (digits >= 7 && digits <= 15 && !DATE_LIKE.test(s) && !GROUPED_PRICE.test(s)) found.add(s);
  }
  return { phones: [...found].join("; ") };
}
