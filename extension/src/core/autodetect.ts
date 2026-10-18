import type { Row, SelectorSet } from "@scraper61/shared";
import { isRich, levelAt, type ListPick } from "./detect";
import { norm } from "./dom";
import { extractRow, type ConcreteList } from "./extract";
import { autoFields } from "./fields";
import { selectorSetFor } from "./selectors";

export type DetectedList = { list: ConcreteList; count: number; sample: Row[] };
export type NextButton = { selector: SelectorSet; navigates: boolean };

const SKIP_ZONES = "nav,header,footer,aside,form,select,[role=navigation],[role=menu],[role=menubar],.pagination,script,style,noscript,template,svg";
const avgText = (items: Element[]) => items.reduce((n, e) => n + Math.min(norm(e.textContent).length, 300), 0) / items.length;

/**
 * Finds repeating, content-rich sibling groups without a click and ranks them best-first.
 * ponytail: score = count × log2(2 + avg text) × (0.5 + share of items with a link/image); tune on real pages if the wrong list wins.
 */
export function detectLists(doc: Document, max = 5): DetectedList[] {
  const found: { pick: ListPick; score: number }[] = [];
  for (const parent of doc.body.querySelectorAll("*")) {
    if (parent.children.length < 3 || parent.closest(SKIP_ZONES)) continue;
    const tried: string[] = [];
    for (const child of parent.children) {
      if (tried.some((sel) => child.matches(sel))) continue;
      const pick = levelAt(child);
      if (!pick) continue;
      tried.push(pick.item);
      if (pick.items.length < 3 || !isRich(pick.items)) continue;
      const media = pick.items.filter((e) => e.querySelector("a[href],img")).length / pick.items.length;
      found.push({ pick, score: pick.items.length * Math.log2(2 + avgText(pick.items)) * (0.5 + media) });
    }
  }
  found.sort((a, b) => b.score - a.score);
  const chosen: ListPick[] = [];
  for (const { pick } of found) {
    // nested lists (rows inside a chosen grid, or the grid around a chosen row) are the same data
    if (!chosen.some((c) => c.container.contains(pick.container) || pick.container.contains(c.container))) chosen.push(pick);
    if (chosen.length >= max) break;
  }
  return chosen.map((p) => {
    const fields = autoFields(p.items);
    return { list: { container: selectorSetFor(p.container), item: p.item, fields }, count: p.items.length, sample: p.items.slice(0, 3).map((i) => extractRow(i, fields)) };
  });
}

const NEXT_TEXT = /^(next|next page|›|»|>|→|load more|show more|more|sonraki|daha fazla|weiter|suivant|siguiente|avanti|próximo)$/i;

/** The page's next-page / load-more control, if any. navigates = a real link to another URL. */
export function findNextButton(doc: Document): NextButton | null {
  const els = [...doc.querySelectorAll("a,button,[role=button]")].filter((e) => !e.closest('[disabled],[aria-disabled="true"],.disabled'));
  const hit =
    els.find((e) => e.getAttribute("rel") === "next") ??
    els.find((e) => /\bnext\b/i.test(e.getAttribute("aria-label") ?? "")) ??
    els.find((e) => NEXT_TEXT.test(norm(e.textContent)));
  if (!hit) return null;
  const href = hit.getAttribute("href") ?? "";
  return { selector: selectorSetFor(hit, { button: true }), navigates: hit.tagName === "A" && href !== "" && !href.startsWith("#") && !/^javascript:/i.test(href) };
}
