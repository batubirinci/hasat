import { norm } from "./dom";
import { sameKind, signature, stableClasses, tagOf } from "./selectors";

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

/** The longest row group read (a head and the rows after it): a longer period is not a record's rows but a coincidence. */
const MAX_SPAN = 6;
/** The share of the heads that must have the period (and the rows after them the same signatures): the rest is tolerated. */
const MOST = 0.8;

/**
 * Rows that make one record: when the items are siblings that come at a period k (2 ≤ k ≤ 6) — for at least 80% of them, the rest
 * is tolerated — and are followed each time by the same k−1 rows (same tag and classes) that are shaped unlike the item (another
 * cell structure), the item is the head of a group and the rows after it belong to it: a Hacker News story is `tr.athing`, a points
 * row and a spacer. Returns k, or 1 for anything else: rows that follow one another, striped rows of one shape (odd, even), no common
 * period, items of several parents, fewer than 3, and three look-alikes of a group that are none:
 * - the item is a record's LAST row, not its head: the row before the first head looks like the last follower and holds content
 *   (a dl of text-only dt and rich dd: the "head" dd would read the next term);
 * - the k−1 rows after it are all the same kind (a heading and its cards, a header row and its data rows): they are a list of their
 *   own, which the plain list of rows reads better — a spacer or a points row differs from the title row;
 * - rows of the follower kinds go on past the last record's k−1 rows (a last section that is longer): they would never be read.
 * A field of the other rows is written `+N css` (see hopOf), which reads empty where a record lacks a row.
 */
export function rowGroupSpan(items: Element[]): number {
  const parent = items[0]?.parentElement;
  if (items.length < 3 || !parent || items.some((i) => i.parentElement !== parent)) return 1;
  const kids = [...parent.children];
  const pos = new Map(kids.map((c, i) => [c, i]));
  const at = items.map((i) => pos.get(i)!);
  const gaps = at.slice(1).map((a, j) => a - at[j]);
  const count = new Map<number, number>();
  for (const g of gaps) count.set(g, (count.get(g) ?? 0) + 1);
  const [k, n] = [...count].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  if (k < 2 || k > MAX_SPAN || n < gaps.length * MOST) return 1;
  // the heads that have the period (and the last, which has no gap): the first of them shows the shape of a record
  const regular = at.filter((a, j) => j === gaps.length || gaps[j] === k);
  const shape = (e: Element) => [...e.children].map(signature).join(",");
  const first = regular[0];
  const followers = Array.from({ length: k - 1 }, (_, o) => kids[first + o + 1]);
  if (followers.some((f) => shape(f) === shape(kids[first]))) return 1; // a striped row: the same record kind again
  if (k > 2 && new Set(followers.map(signature)).size === 1) return 1; // a list of its own
  for (let o = 1; o < k; o++) {
    const alike = regular.filter((a) => kids[a + o] && signature(kids[a + o]) === signature(followers[o - 1])).length;
    if (alike < regular.length * MOST) return 1;
  }
  const before = kids[at[0] - 1];
  if (before && signature(before) === signature(followers[k - 2]) && norm(before.textContent)) return 1; // the head is not the first row
  const past = kids[at[at.length - 1] + k];
  if (past && followers.some((f) => signature(f) === signature(past))) return 1; // a longer last record: its rows would be dropped
  return k;
}

/** The rows of a group: the item and the span − 1 siblings after it (fewer where the parent ends or the next record begins). */
export function groupRows(item: Element, span: number): Element[] {
  const rows = [item];
  for (let r = item.nextElementSibling; r && rows.length < span && !sameKind(r, item); r = r.nextElementSibling) rows.push(r);
  return rows;
}
