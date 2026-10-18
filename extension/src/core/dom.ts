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
    const s = (el as HTMLImageElement).currentSrc || el.getAttribute("src") || el.getAttribute("data-src") || "";
    return s ? abs(el.ownerDocument, s) : "";
  }
  return norm(el.getAttribute(attr));
}
