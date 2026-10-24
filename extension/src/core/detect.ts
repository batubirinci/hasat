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

let grouping = true;
/** Switches the grouping of rows off and on (the tests compare what a page reads with and without it); it is on. */
export const setRowGroups = (on: boolean) => {
  grouping = on;
};

/**
 * Rows that make one record: when the items are siblings that come at ONE period k (2 ≤ k ≤ 6), every head, the last included, is
 * followed by its k−1 rows, and those are the same kind of row after every head (same tag and classes) and shaped unlike the item
 * (another cell structure), the item is the head of a group and the rows after it belong to it: a Hacker News story is `tr.athing`,
 * a points row and a spacer. Returns k, or 1 — the plain list of rows, the safe reading — for anything else:
 * - a page that is not exactly periodic: an ad row between records, a record that lacks a row, a last head with a missing or foreign
 *   follower (a group of last rows, which would read the next record's head, always has one), a pager after the last record in
 *   place of its rows;
 * - rows that follow one another, striped rows of one shape (odd, even), items of several parents, fewer than 3 items;
 * - a row before the first head that has the tag of a row after it and is not an empty spacer (the "head" may be a record's last
 *   row: a dl of dt and dd with the dd taken for the head, a "Showing 1-6" line above the records);
 * - k−1 ≥ 2 rows after the head that are all of one kind (a heading and its cards, a header row and its data rows): a list of their own;
 * - rows of a follower's kind past the last record, which would never be read (a last section that is longer).
 * What the rows after a head give is written `+N(sig) css` (see hopOf), which reads empty where the row is not of that kind.
 */
export function rowGroupSpan(items: Element[]): number {
  const parent = items[0]?.parentElement;
  if (!grouping || items.length < 3 || !parent || items.some((i) => i.parentElement !== parent)) return 1;
  const kids = [...parent.children];
  const pos = new Map(kids.map((c, i) => [c, i]));
  const at = items.map((i) => pos.get(i)!);
  const k = at[1] - at[0];
  if (k < 2 || k > MAX_SPAN || at.some((a, j) => j > 0 && a - at[j - 1] !== k)) return 1;
  const followers = Array.from({ length: k - 1 }, (_, o) => kids[at[0] + o + 1]);
  const sigs = followers.map(signature);
  if (at.some((a) => sigs.some((sg, o) => !kids[a + o + 1] || signature(kids[a + o + 1]) !== sg))) return 1; // every head, the last too
  const shape = (e: Element) => [...e.children].map(signature).join(",");
  if (followers.some((f) => shape(f) === shape(kids[at[0]]))) return 1; // a striped row: the same record kind again
  if (k > 2 && new Set(sigs).size === 1) return 1; // a list of its own
  const tags = new Set(followers.map((f) => f.localName));
  if (kids.slice(0, at[0]).some((r) => tags.has(r.localName) && (r.children.length > 0 || norm(r.textContent) !== ""))) return 1; // not the first row
  const past = kids[at[at.length - 1] + k];
  if (past && sigs.includes(signature(past))) return 1; // a longer last record: its rows would be dropped
  return k;
}

/** The rows of a group: the item and the span − 1 siblings after it (fewer where the parent ends or the next record begins). */
export function groupRows(item: Element, span: number): Element[] {
  const rows = [item];
  for (let r = item.nextElementSibling; r && rows.length < span && !sameKind(r, item); r = r.nextElementSibling) rows.push(r);
  return rows;
}
