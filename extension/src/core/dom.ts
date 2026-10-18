export const norm = (s: string | null | undefined): string => (s ?? "").replace(/\s+/g, " ").trim();

export function abs(doc: Document, href: string): string {
  try {
    return new URL(href, doc.baseURI).href;
  } catch {
    return href;
  }
}

export function readValue(el: Element, attr: string): string {
  if (attr === "text") return norm(el.textContent);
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
  return norm(el.getAttribute(attr));
}
