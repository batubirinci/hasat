import { signature } from "./selectors";

export type ListPick = { container: Element; item: string; items: Element[] };

export function itemsOf(container: Element, item: string): Element[] {
  return [...container.children].filter((c) => signature(c) === item);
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
    const item = signature(cur);
    const items = itemsOf(cur.parentElement, item);
    if (items.length >= 2) levels.push({ container: cur.parentElement, item, items });
  }
  return levels.find((l) => l.items.length >= 3 && isRich(l.items)) ?? levels.find((l) => l.items.length >= 3) ?? levels[0] ?? null;
}
