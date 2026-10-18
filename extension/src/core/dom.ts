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
    // ponytail: skips data: placeholders; sizes/width descriptors in srcset are ignored (first URL wins)
    const srcset = (v: string | null) => v?.trim().split(/\s+/)[0] ?? "";
    const cands = [(el as HTMLImageElement).currentSrc, ...["src", "data-src", "data-lazy-src", "data-original"].map((a) => el.getAttribute(a)), srcset(el.getAttribute("srcset")), srcset(el.getAttribute("data-srcset"))];
    const s = cands.find((c) => c && !c.startsWith("data:"));
    return s ? abs(el.ownerDocument, s) : "";
  }
  return norm(el.getAttribute(attr));
}
