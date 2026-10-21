import type { Row, TextOptions } from "@hasat/shared";
import { pageMetadata, visibleText } from "./structured";

const HIDDEN = "data-s61-hidden";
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

const countWords = (s: string) => s.split(/\s+/).filter(Boolean).length;

/**
 * mode "text": the page's main content as text (readability-style: the densest paragraph container of the page with
 * scripts, navigation and ad-like blocks removed), its word count and (includeMetadata) the page metadata; pageWords =
 * the words of the whole cleaned page, so a thin main text can be told from a thin page.
 * ponytail: a scoring heuristic, not Mozilla Readability; set removeNavigation false when a page keeps its text in <header>/<aside>.
 */
export function mainTextPage(doc: Document, o: TextOptions): { row: Row; pageWords: number } {
  const root = doc.body ?? doc.documentElement;
  // the clone is detached (no computed style): mark what the live page does not render, clone, then drop the marked nodes from the clone
  const view = doc.defaultView;
  const hidden = [...root.querySelectorAll("*")].filter((e) => {
    if (e.closest(`[${HIDDEN}]`)) return false; // inside an already marked subtree
    const s = view?.getComputedStyle(e);
    if (!(e.hasAttribute("hidden") || s?.display === "none" || s?.visibility === "hidden")) return false; // ponytail: visibility:hidden drops a visible child with it
    e.setAttribute(HIDDEN, "");
    return true;
  });
  const body = root.cloneNode(true) as Element;
  hidden.forEach((e) => e.removeAttribute(HIDDEN));
  body.querySelectorAll(`[${HIDDEN}]`).forEach((e) => e.remove());
  body.querySelectorAll(NOISE).forEach((e) => e.remove());
  if (o.removeNavigation) body.querySelectorAll(NAV).forEach((e) => e.remove());
  if (o.removeAds) {
    // an ad-like class on a page wrapper ("social-share-enabled", "has-cookie-banner") must not take the article with it
    const half = (body.textContent ?? "").length / 2;
    for (const e of body.querySelectorAll("[class], [id]"))
      if (AD.test(`${e.getAttribute("class") ?? ""} ${e.id}`) && !e.querySelector("article, main, [role='main']") && (e.textContent ?? "").length <= half) e.remove();
  }
  const main = mainElement(body);
  const pageWords = countWords(visibleText(body));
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
  const row = { ...(o.includeMetadata ? pageMetadata(doc) : { title: doc.title.trim() }), text, word_count: String(countWords(text)) };
  return { row, pageWords };
}

export const mainText = (doc: Document, o: TextOptions): Row => mainTextPage(doc, o).row;
