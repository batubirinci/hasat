import type { RareField, RecipeList, Row, SelectorSet } from "@hasat/shared";
import { deepItemsOf, groupRows, hasContent, isRich, itemsOf, levelAt, rowGroupSpan, type ListPick } from "./detect";
import { norm } from "./dom";
import { extractRow, type ConcreteList } from "./extract";
import { autoFields, autoFieldsReport, cellsOf, tableRows } from "./fields";
import { queryAll, resolve, selectorSetFor, signature } from "./selectors";

/** rare: the leaves of the items that the fields left out (fewer than 20% of the items have them), rareMore how many more there are than shown. */
export type DetectedList = { list: ConcreteList; count: number; sample: Row[]; rare: RareField[]; rareMore: number };
export type NextButton = { selector: SelectorSet; navigates: boolean };

// no "form": ASP.NET wraps the whole page in one
const SKIP_ZONES = "nav,header,footer,aside,select,[role=navigation],[role=menu],[role=menubar],.pagination,script,style,noscript,template,svg";
/** members: the elements of each record (one, or the rows of a group) */
const avgText = (members: Element[][]) => members.reduce((n, m) => n + Math.min(m.reduce((t, e) => t + norm(e.textContent).length, 0), 300), 0) / members.length;

/** rows, span: for a row group (rowGroupSpan), every row of it and the period — the items are its heads. */
type Found = ListPick & { deep?: boolean; score: number; demoted?: boolean; rows?: Element[][]; span?: number };

/**
 * One item signature in several containers (10 shelves × 8 products) is one list: its items are the deep matches under the
 * containers' nearest common ancestor. Merged only when that deep query finds every item of the parts (it does not for, e.g., a bare
 * "div" signature whose matches nest), otherwise the parts stay separate.
 */
function merge(picks: ListPick[]): (ListPick & { deep?: boolean })[] {
  // the cells of a grid are merged within their table only: a page-wide deep query for "td" would take in the cells of every other
  // table between them, and fail (hence flood the answer with one-row lists) where the tables sit inside the cells of a layout table
  const tables = new Map<Element, number>();
  const keyOf = (p: ListPick) => {
    const table = p.items[0].localName === "td" ? p.container.closest("table") : null;
    return table ? `${p.item}\0${tables.get(table) ?? tables.set(table, tables.size).get(table)}` : p.item;
  };
  const groups = new Map<string, ListPick[]>();
  for (const p of picks) groups.set(keyOf(p), [...(groups.get(keyOf(p)) ?? []), p]);
  const out: (ListPick & { deep?: boolean })[] = [];
  for (const parts of groups.values()) {
    const item = parts[0].item;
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
 * A table without any header whose rows hold several cells of one kind that are links or images (the index of links on
 * docs.python.org: 14 rows of 5, each cell a link around code) is a grid of records: each cell is an item, the row only wraps them.
 * Any th (a header, a row header) or a thead makes the table one of rows, as do cells of different kinds (name | price | image),
 * cells of plain text (a Docs export, td > p > span, is a table of rows whatever wraps its text) and fewer than 3 rows.
 */
function isCellGrid(table: Element): boolean {
  if (table.querySelector(":scope > thead")) return false;
  const rows = tableRows(table);
  const kinds = new Map<string, number>();
  let wide = 0;
  let cells = 0;
  let linked = 0;
  for (const row of rows) {
    const cs = cellsOf(row);
    if (cs.some((c) => c.localName === "th")) return false;
    if (cs.length >= 2) wide++;
    for (const c of cs) {
      if (!norm(c.textContent) && !c.querySelector("img")) continue; // an empty cell
      const kind = c.firstElementChild ? signature(c.firstElementChild) : "";
      kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
      cells++;
      if (c.querySelector("a[href],img")) linked++;
    }
  }
  const [kind, n] = [...kinds].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
  return rows.length >= 3 && wide >= Math.max(3, rows.length * 0.8) && kind !== "" && n >= cells * 0.9 && linked >= cells * 0.9;
}

/** Items that sit inside a table: the rows of one, its cells, or what the cells hold (the lines of a line block). */
const inTable = (f: { items: Element[] }) => f.items.every((i) => i.closest("table"));

/**
 * Finds repeating, content-rich sibling groups without a click and ranks them best-first.
 * ponytail: score = count × log2(2 + avg text) × (0.5 + share of items with a link/image); tune on real pages if the wrong list wins.
 * Rows that make one record (rowGroupSpan) are one list, scored on all their rows; heads of several parents merged into one deep
 * list are not a group (it reads the heads alone, and the plain list competes). A table keeps a place in the answer (see the end).
 */
export function detectLists(doc: Document, max = 5): DetectedList[] {
  const picks: ListPick[] = [];
  const grids = new Map<Element, boolean>();
  let skipped = 0;
  for (const parent of (doc.body ?? doc.documentElement).querySelectorAll("*")) {
    if (parent.children.length < 3 || parent.closest(SKIP_ZONES)) continue;
    const tried: string[] = [];
    for (const child of parent.children) {
      // a row's cells are its fields, never records — unless the table is a grid of same-kind cells (isCellGrid)
      if (child.tagName === "TH") continue;
      if (child.tagName === "TD") {
        const table = parent.closest("table");
        if (!table) continue;
        if (!grids.has(table)) grids.set(table, isCellGrid(table));
        if (!grids.get(table)) continue;
      }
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
  // rows that make one record (HN: a story is three rows) are one list, headed by the first row. It competes with the plain list of
  // the same rows under the overlap rule below, by score: both count the rows that hold something (a spacer covers nothing) on the
  // text of the whole record — so a real group wins (more text per record) and a look-alike that rowGroupSpan let through loses to
  // a bigger list. Only a pick that stays a single list is a group (heads merged across parents are read as heads, and the plain
  // list competes), and only when its heads are every match of its item on the page: the periodic part of a page must not take the
  // records of the rest with it. rowGroupSpan runs once per pick, and the chosen ones are read with that span.
  const body = doc.body ?? doc.documentElement;
  const groups = new Map<ListPick, { span: number; rows: Element[][] }>();
  for (const p of picks) {
    const span = rowGroupSpan(p.items);
    if (span > 1 && body.querySelectorAll(p.item).length === p.items.length) groups.set(p, { span, rows: p.items.map((i) => groupRows(i, span)) });
  }
  const found: Found[] = merge(picks).map((p) => {
    const g = groups.get(p);
    const members = g?.rows ?? p.items.map((i) => [i]);
    const media = members.filter((m) => m.some((e) => e.querySelector("a[href],img"))).length / members.length;
    const covered = members.reduce((n, m) => n + m.filter(hasContent).length, 0); // the rows that hold something
    return { ...p, ...(g ? g : {}), score: covered * Math.log2(2 + avgText(members)) * (0.5 + media) };
  });
  demoteNested(found);
  found.sort((a, b) => b.score - a.score);
  const chosen: Found[] = [];
  const taken = new Set<Element>();
  const all = (f: Found) => f.rows?.flat() ?? f.items;
  for (const f of found) {
    if (all(f).some((i) => taken.has(i))) continue; // shares items with a better list: same data
    for (const i of all(f)) taken.add(i);
    chosen.push(f);
    if (chosen.length >= max) break;
  }
  // a table is what a question about "the table" is about, however much prose outweighs it: the last slot goes to the best candidate
  // in a table when no other of the answer is in one (the first slots, and one slot alone, are the ranking's)
  if (max > 1 && chosen.length === max && !chosen.some(inTable)) {
    const rest = new Set(chosen.slice(0, -1).flatMap(all));
    const table = found.find((f) => inTable(f) && !all(f).some((i) => rest.has(i)));
    if (table) chosen[max - 1] = table;
  }
  return chosen.map((p) => {
    const { fields, rare, rareMore } = autoFieldsReport(p.items, p.span ?? 1);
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
