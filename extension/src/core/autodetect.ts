import type { RareField, RecipeList, Row, SelectorSet } from "@hasat/shared";
import { deepItemsOf, isRich, itemsOf, levelAt, type ListPick } from "./detect";
import { norm } from "./dom";
import { extractRow, type ConcreteList } from "./extract";
import { autoFields, autoFieldsReport } from "./fields";
import { queryAll, resolve, selectorSetFor } from "./selectors";

/** rare: the leaves of the items that the fields left out (fewer than 20% of the items have them), rareMore how many more there are than shown. */
export type DetectedList = { list: ConcreteList; count: number; sample: Row[]; rare: RareField[]; rareMore: number };
export type NextButton = { selector: SelectorSet; navigates: boolean };

// no "form": ASP.NET wraps the whole page in one
const SKIP_ZONES = "nav,header,footer,aside,select,[role=navigation],[role=menu],[role=menubar],.pagination,script,style,noscript,template,svg";
const avgText = (items: Element[]) => items.reduce((n, e) => n + Math.min(norm(e.textContent).length, 300), 0) / items.length;

type Found = ListPick & { deep?: boolean; score: number; demoted?: boolean };

/**
 * One item signature in several containers (10 shelves × 8 products) is one list: its items are the deep matches under the
 * containers' nearest common ancestor. Merged only when that deep query finds every item of the parts (it does not for, e.g., a bare
 * "div" signature whose matches nest), otherwise the parts stay separate.
 */
function merge(picks: ListPick[]): (ListPick & { deep?: boolean })[] {
  const groups = new Map<string, ListPick[]>();
  for (const p of picks) groups.set(p.item, [...(groups.get(p.item) ?? []), p]);
  const out: (ListPick & { deep?: boolean })[] = [];
  for (const [item, parts] of groups) {
    if (parts.length < 2) {
      out.push(...parts);
      continue;
    }
    let root = parts[0].container;
    while (!parts.every((p) => root.contains(p.container))) root = root.parentElement!;
    const items = deepItemsOf(root, item);
    const found = new Set(items);
    if (parts.every((p) => p.items.every((i) => found.has(i)))) out.push({ container: root, item, items, deep: true });
    else out.push(...parts);
  }
  return out;
}

/**
 * When every item of `outer` contains items of `inner`, the level holding most of the text is the data: shelves → products demotes
 * the shelves, cards → colour swatches demotes the swatches. Both stay candidates.
 * ponytail: div-based tables (row > cell divs) read like shelves, so their cells would win; td/th are never items, add a
 * column-alignment check if div tables show up.
 */
function demoteNested(found: Found[]): void {
  const len = new Map<Element, number>();
  const text = (e: Element) => len.get(e) ?? len.set(e, norm(e.textContent).length).get(e)!;
  for (const outer of found)
    for (const inner of found) {
      if (outer === inner || inner.items.length < outer.items.length || !outer.container.contains(inner.items[0])) continue;
      const owners = new Set(outer.items);
      const held = new Map<Element, number>();
      for (const i of inner.items) {
        let p = i.parentElement;
        while (p && p !== outer.container && !owners.has(p)) p = p.parentElement;
        if (p && owners.has(p)) held.set(p, (held.get(p) ?? 0) + text(i));
      }
      if (held.size < outer.items.length) continue;
      const total = outer.items.reduce((n, o) => n + text(o), 0);
      const share = total ? [...held.values()].reduce((a, b) => a + b, 0) / total : 0;
      (share >= 0.5 ? outer : inner).demoted = true;
    }
  for (const f of found) if (f.demoted) f.score *= 0.3;
}

/**
 * Finds repeating, content-rich sibling groups without a click and ranks them best-first.
 * ponytail: score = count × log2(2 + avg text) × (0.5 + share of items with a link/image); tune on real pages if the wrong list wins.
 */
export function detectLists(doc: Document, max = 5): DetectedList[] {
  const picks: ListPick[] = [];
  let skipped = 0;
  for (const parent of (doc.body ?? doc.documentElement).querySelectorAll("*")) {
    if (parent.children.length < 3 || parent.closest(SKIP_ZONES)) continue;
    const tried: string[] = [];
    for (const child of parent.children) {
      // a row's cells are its fields, never records
      if (child.tagName === "TD" || child.tagName === "TH") continue;
      let pick: ListPick | null;
      try {
        if (tried.some((sel) => child.matches(sel))) continue;
        pick = levelAt(child);
      } catch (e) {
        // a signature the page makes an invalid selector is no candidate and never fails the whole detect; any other error is a bug
        if ((e as { name?: string } | null)?.name !== "SyntaxError") throw e;
        skipped++;
        continue;
      }
      if (!pick) continue;
      tried.push(pick.item);
      if (pick.items.length < 3 || !isRich(pick.items)) continue;
      picks.push(pick);
    }
  }
  if (skipped) console.warn(`hasat: detectLists skipped ${skipped} candidate(s) whose selector the page makes invalid`);
  const found: Found[] = merge(picks).map((p) => {
    const media = p.items.filter((e) => e.querySelector("a[href],img")).length / p.items.length;
    return { ...p, score: p.items.length * Math.log2(2 + avgText(p.items)) * (0.5 + media) };
  });
  demoteNested(found);
  found.sort((a, b) => b.score - a.score);
  const chosen: Found[] = [];
  const taken = new Set<Element>();
  for (const f of found) {
    if (f.items.some((i) => taken.has(i))) continue; // shares items with a better list: same data
    for (const i of f.items) taken.add(i);
    chosen.push(f);
    if (chosen.length >= max) break;
  }
  return chosen.map((p) => {
    const { fields, rare, rareMore } = autoFieldsReport(p.items);
    const list: ConcreteList = { container: selectorSetFor(p.container), item: p.item, fields, auto: true, ...(p.deep ? { deep: true } : {}) };
    return { list, count: p.items.length, sample: p.items.slice(0, 3).map((i) => extractRow(i, fields)), rare, rareMore };
  });
}

const NEXT_TEXT = /^(next|next page|›|»|>|→|load more|show more|more|sonraki|daha fazla|weiter|suivant|siguiente|avanti|próximo)$/i;
/** "Next →", "« Next page", "Load more ↓": the label without the arrows and punctuation around it (a bare "›" is in NEXT_TEXT itself). */
const nextLabel = (t: string) => t.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
// slide arrows, site header and menus also say "next"/"more"/"›"; nav stays allowed, pagination often lives there
const NOT_PAGER = ["carousel", "slider", "swiper", "slick", "glide"]
  .flatMap((w) => [`[class*=${w}]`, `[id*=${w}]`])
  .concat("[aria-roledescription=carousel]", "header", "[role=menu]", "[role=menubar]")
  .join(",");

/** Rendered and not hidden. Injectable because jsdom has no layout (every rect is 0×0). */
export const isVisible = (el: Element) => el.checkVisibility?.() !== false && [...el.getClientRects()].some((r) => r.width > 0 && r.height > 0);

/**
 * The page's next-page / load-more control, if any. navigates = a real link to another URL.
 * Tiers: rel=next, then aria-label "next", then the visible text; within a tier, controls after the list container come first.
 */
export function findNextButton(doc: Document, container?: Element | null, visible: (el: Element) => boolean = isVisible): NextButton | null {
  const els = [...doc.querySelectorAll("a,button,[role=button]")].filter((e) => !e.closest('[disabled],[aria-disabled="true"],.disabled,' + NOT_PAGER) && visible(e));
  const after = (e: Element) => !!container && !container.contains(e) && !!(container.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING);
  const ordered = [...els.filter(after), ...els.filter((e) => !after(e))];
  const hit =
    ordered.find((e) => (e as HTMLAnchorElement).relList?.contains("next")) ??
    ordered.find((e) => /\bnext\b/i.test(e.getAttribute("aria-label") ?? "")) ??
    ordered.find((e) => {
      const t = norm(e.textContent);
      return NEXT_TEXT.test(t) || NEXT_TEXT.test(nextLabel(t));
    });
  if (!hit) return null;
  const href = hit.getAttribute("href") ?? "";
  const selector = selectorSetFor(hit, { button: true });
  // a text/aria candidate can first match an earlier look-alike (e.g. a "Next" story link above the list): keep only those that land on hit
  selector.candidates = selector.candidates.filter((c) => queryAll(doc, c)[0] === hit);
  return { selector, navigates: hit.tagName === "A" && href !== "" && !href.startsWith("#") && !/^javascript:/i.test(href) };
}

/**
 * A recipe's list on this page, or null when its container (or every item) is gone. item omitted (legacy imports) = the most
 * common item signature among the container's children; fields "auto" = detected now.
 */
export function concreteList(doc: Document, l: RecipeList): ConcreteList | null {
  const container = resolve(doc, l.container);
  if (!container) return null;
  const item = l.item ?? [...container.children].map((c) => levelAt(c)).sort((a, b) => (b?.items.length ?? 0) - (a?.items.length ?? 0))[0]?.item;
  if (!item) return null;
  const items = l.deep ? deepItemsOf(container, item) : itemsOf(container, item);
  if (!items.length) return null;
  return { container: l.container, item, fields: l.fields === "auto" ? autoFields(items) : l.fields, ...(l.fields === "auto" ? { auto: true as const } : {}), ...(l.deep ? { deep: true } : {}) };
}
