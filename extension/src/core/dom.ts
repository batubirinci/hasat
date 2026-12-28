import { PRICE } from "@hasat/shared";

/** Words of links and controls never opened or clicked in the user's logged-in Chrome (crawl links, unblocker controls). */
export const DESTRUCTIVE = /log-?out|sign-?out|log-?off|sign-?off|delete|remove|unsub|opt-?out|deactivate|revoke|disconnect|cancel|destroy/i;
export const norm = (s: string | null | undefined): string => (s ?? "").replace(/\s+/g, " ").trim();

export function abs(doc: Document, href: string): string {
  try {
    return new URL(href, doc.baseURI).href;
  } catch {
    return href;
  }
}

export function readValue(el: Element, attr: string): string {
  if (attr === "text") {
    const s = norm(el.textContent);
    // Split-node prices (<span>36.</span><span>46</span><div>€</div>) join with whitespace around the decimal point.
    if (s.length <= 32 && PRICE.test(s)) return s.replace(/(\d[.,])\s+(\d{1,2})(?!\d)/g, "$1$2");
    return s;
  }
  if (attr === "href") {
    const h = el.getAttribute("href");
    return h ? abs(el.ownerDocument, h) : "";
  }
  if (attr === "src") {
    // ponytail: lazy-load attributes win over src; placeholder-looking URLs are only a last resort; srcset width descriptors are ignored (first URL wins)
    const srcset = (v: string | null) => v?.trim().split(/\s+/)[0] ?? "";
    const lazy = ["data-src", "data-lazy-src", "data-original"].map((a) => el.getAttribute(a));
    const cands = [...lazy, srcset(el.getAttribute("data-srcset")), (el as HTMLImageElement).currentSrc, el.getAttribute("src"), srcset(el.getAttribute("srcset"))].filter((c): c is string => !!c && !c.startsWith("data:"));
    const s = cands.find((c) => !/blank|placeholder|spacer|lazy|transparent/i.test(c)) ?? cands[0];
    return s ? abs(el.ownerDocument, s) : "";
  }
  // an item without the title the list's other items carry (fields.ts reads title for cut text) keeps its text instead of an empty cell
  if (attr === "title") return norm(el.getAttribute("title")) || norm(el.textContent);
  return norm(el.getAttribute(attr));
}
