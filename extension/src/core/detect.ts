import { stableClasses } from "./selectors";

export type ListPick = { container: Element; item: string; items: Element[] };

export function itemsOf(container: Element, item: string): Element[] {
  return [...container.children].filter((c) => c.matches(item));
}

/** tag + the stable classes common to el and the same-tag siblings that share a stable class with it, so varying extras (first/last/instock) don't split items. */
function itemSignature(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const own = stableClasses(el);
  if (!own.length) return tag;
  const sibs = [...(el.parentElement?.children ?? [])].filter((s) => s.tagName === el.tagName && stableClasses(s).some((c) => own.includes(c)));
  return [tag, ...own.filter((c) => sibs.every((s) => stableClasses(s).includes(c)))].join(".");
}

// an item is "rich" when it has some structure (cards, rows), unlike icons or bare text nodes
const isRich = (items: Element[]) => items.filter((e) => e.querySelectorAll("*").length >= 2).length >= Math.ceil(items.length * 0.6);

/**
 * Walks up from the clicked element and collects every level where the ancestor repeats among its siblings.
 * ponytail: heuristic — lowest rich level with ≥3 items, else lowest level with ≥3, else ≥2. Picker hover shows the result, so users can retry.
 */
export function findList(clicked: Element): ListPick | null {
  const levels: ListPick[] = [];
  for (let cur: Element | null = clicked; cur?.parentElement && cur.tagName !== "BODY"; cur = cur.parentElement) {
    if (cur.tagName === "TD" || cur.tagName === "TH") continue; // a row, never a single cell
    const item = itemSignature(cur);
    const items = itemsOf(cur.parentElement, item);
    if (items.length >= 2) levels.push({ container: cur.parentElement, item, items });
  }
  return levels.find((l) => l.items.length >= 3 && isRich(l.items)) ?? levels.find((l) => l.items.length >= 3) ?? levels[0] ?? null;
}
