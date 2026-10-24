import { stableClasses, tagOf } from "./selectors";

export type ListPick = { container: Element; item: string; items: Element[] };

export function itemsOf(container: Element, item: string): Element[] {
  return [...container.children].filter((c) => c.matches(item));
}

/** Descendants of container matching item, outermost only (a match inside another match is part of that item). */
export function deepItemsOf(container: Element, item: string): Element[] {
  return [...container.querySelectorAll(item)].filter((e) => {
    const outer = e.parentElement?.closest(item);
    return !outer || !container.contains(outer) || outer === container;
  });
}

/** tag + the stable classes common to el and the same-local-name siblings (the type selector matches any prefix) that share a stable class with it, so varying extras (first/last/instock) don't split items. */
function itemSignature(el: Element): string {
  const tag = tagOf(el);
  const own = stableClasses(el);
  if (!own.length) return tag;
  const sibs = [...(el.parentElement?.children ?? [])].filter((s) => s.localName === el.localName && stableClasses(s).some((c) => own.includes(c)));
  return [tag, ...own.filter((c) => sibs.every((s) => stableClasses(s).includes(c)))].join(".");
}

/** The list in which el is one item: its parent and the siblings that share el's item signature. */
export function levelAt(el: Element): ListPick | null {
  if (!el.parentElement) return null;
  const item = itemSignature(el);
  return { container: el.parentElement, item, items: itemsOf(el.parentElement, item) };
}

// an item is "rich" when it has some structure (cards, rows), unlike icons or bare text nodes
export const isRich = (items: Element[]) => items.filter((e) => e.querySelectorAll("*").length >= 2).length >= Math.ceil(items.length * 0.6);

/**
 * Walks up from the clicked element and collects every level where the ancestor repeats among its siblings.
 * ponytail: heuristic — lowest rich level with ≥3 items, else lowest level with ≥3, else ≥2. Picker hover shows the result, so users can retry.
 */
export function findList(clicked: Element): ListPick | null {
  const levels: ListPick[] = [];
  for (let cur: Element | null = clicked; cur?.parentElement && cur.tagName !== "BODY"; cur = cur.parentElement) {
    if (cur.tagName === "TD" || cur.tagName === "TH") continue; // a row, never a single cell
    const level = levelAt(cur);
    if (level && level.items.length >= 2) levels.push(level);
  }
  return levels.find((l) => l.items.length >= 3 && isRich(l.items)) ?? levels.find((l) => l.items.length >= 3) ?? levels[0] ?? null;
}
