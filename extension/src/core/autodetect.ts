import type { RareField, RecipeList, Row, SelectorSet } from "@hasat/shared";
import { deepItemsOf, groupRows, hasContent, isRich, itemsOf, levelAt, rowGroupSpan, type ListPick } from "./detect";
import { norm } from "./dom";
import { extractRow, locate, type ConcreteList } from "./extract";
import { autoFields, autoFieldsReport, cellsOf, tableRows } from "./fields";
import { queryAll, resolve, selectorSetFor, signature, stableClasses, tagOf } from "./selectors";

/** rare: the leaves of the items that the fields left out (fewer than 20% of the items have them), rareMore how many more there are than shown. */
export type DetectedList = { list: ConcreteList; count: number; sample: Row[]; rare: RareField[]; rareMore: number };
export type NextButton = { selector: SelectorSet; navigates: boolean };
/** Where an agent's item points among the detected lists (matchItem): exact = it is that list; container = it selects that list's container; invalid = no css. */
export type ItemMatch = { index: number; exact?: true; container?: true } | { invalid: true };

// no "form": ASP.NET wraps the whole page in one
const SKIP_ZONES = "nav,header,footer,aside,select,[role=navigation],[role=menu],[role=menubar],.pagination,script,style,noscript,template,svg";
/** members: the elements of each record (one, or the rows of a group) */
const avgText = (members: Element[][]) => members.reduce((n, m) => n + Math.min(m.reduce((t, e) => t + norm(e.textContent).length, 0), 300), 0) / members.length;

/**
 * rows, span: for a row group (rowGroupSpan), every row of it and the period — the items are its heads. text: prose or words in a
 * line (isText), no list of records; bag: a mixed bag of kinds (mixedBag).
 */
type Found = ListPick & { deep?: boolean; score: number; demoted?: boolean; rows?: Element[][]; span?: number; text?: boolean; bag?: boolean };

/**
 * One item signature in several containers (10 shelves × 8 products) is one list: its items are the deep matches under the
 * containers' nearest common ancestor. Merged only when that deep query finds every item of the parts (it does not for, e.g., a bare
 * "div" signature whose matches nest), otherwise the parts stay separate. span: the row group of each part (rowGroupSpan); the merged
 * list is a group of that span when every part is one, with the same rows after its heads, and the deep query finds nothing more
 * (arXiv: a dl per section, each a run of dt + dd).
 */
function merge(picks: ListPick[], span: Map<ListPick, number>, bags: Set<ListPick>): (ListPick & { deep?: boolean; span?: number; bag?: boolean })[] {
  // the cells of a grid are merged within their table only: a page-wide deep query for "td" would take in the cells of every other
  // table between them, and fail (hence flood the answer with one-row lists) where the tables sit inside the cells of a layout table
  const tables = new Map<Element, number>();
  const keyOf = (p: ListPick) => {
    const table = p.items[0].localName === "td" ? p.container.closest("table") : null;
    return table ? `${p.item}\0${tables.get(table) ?? tables.set(table, tables.size).get(table)}` : p.item;
  };
  const groups = new Map<string, ListPick[]>();
  for (const p of picks) groups.set(keyOf(p), [...(groups.get(keyOf(p)) ?? []), p]);
  const out: (ListPick & { deep?: boolean; span?: number; bag?: boolean })[] = [];
  const spanOf = (p: ListPick) => span.get(p) ?? 1;
  const rowsAfter = (p: ListPick) => groupRows(p.items[0], spanOf(p)).slice(1).map(signature).join(" ");
  for (const parts of groups.values()) {
    const item = parts[0].item;
    if (parts.length < 2) {
      out.push(...parts.map((p) => ({ ...p, span: spanOf(p), bag: bags.has(p) })));
      continue;
    }
    let root = parts[0].container;
    while (!parts.every((p) => root.contains(p.container))) root = root.parentElement!;
    const items = deepItemsOf(root, item);
    const found = new Set(items);
    if (!parts.every((p) => p.items.every((i) => found.has(i)))) {
      out.push(...parts.map((p) => ({ ...p, span: spanOf(p), bag: bags.has(p) })));
      continue;
    }
    const exact = items.length === parts.reduce((n, p) => n + p.items.length, 0);
    const group = exact && parts.every((p) => spanOf(p) === spanOf(parts[0]) && rowsAfter(p) === rowsAfter(parts[0]));
    out.push({ container: root, item, items, deep: true, span: group ? spanOf(parts[0]) : 1, bag: parts.filter((p) => bags.has(p)).length * 2 >= parts.length });
  }
  return out;
}

/**
 * When every item of `outer` contains items of `inner`, and most of `inner` is in them, the level holding most of the text is the data:
 * shelves → products demotes the shelves, cards → colour swatches demotes the swatches. Both stay candidates. An inner list that is
 * text (isText: the paragraphs of blog posts) or a mixed bag (mixedBag: a section's heading, note and column) is no level of data: it
 * demotes nothing.
 * ponytail: div-based tables (row > cell divs) read like shelves, so their cells would win; td/th are never items, add a
 * column-alignment check if div tables show up.
 */
function demoteNested(found: Found[]): void {
  const len = new Map<Element, number>();
  const text = (e: Element) => len.get(e) ?? len.set(e, norm(e.textContent).length).get(e)!;
  for (const outer of found)
    for (const inner of found) {
      if (outer === inner || inner.text || inner.bag || inner.items.length < outer.items.length || !outer.container.contains(inner.items[0])) continue;
      const owners = new Set(outer.items);
      const held = new Map<Element, number>();
      let n = 0;
      for (const [j, i] of inner.items.entries()) {
        let p = i.parentElement;
        while (p && p !== outer.container && !owners.has(p)) p = p.parentElement;
        if (!p || !owners.has(p)) continue;
        n++;
        // a group's record is all its rows (arXiv's dt and its dd in a dl per section)
        held.set(p, (held.get(p) ?? 0) + (inner.rows?.[j] ?? [i]).reduce((t, r) => t + text(r), 0));
      }
      // most of the inner list must be in the outer items: the code spans of 73 function links are a sliver of the page's 792
      if (held.size < outer.items.length || n * 2 < inner.items.length) continue;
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

/** The signatures of el's children, in order: how it is built. */
const built = (el: Element) => [...el.children].map(signature).join(",");

/**
 * The entries of a list of lines (docs.python.org's table of built-in functions: its 4 cells hold line blocks of a letter heading,
 * one function link a line and a blank line between letters): when every line is either one link and nothing else (every element
 * and all the text of the line inside the link) or no link at all, and some are not links, the links are the list — the headings and
 * blanks are no records. Null when that is not so; when a line without a link is built like a link's content (a sold-out product
 * without its link, an unlinked title: a record without its link); or when the links' signature, read deep in the container, would
 * find anything else.
 */
function entriesOf(f: ListPick): ListPick | null {
  const entries: Element[] = [];
  const bare: Element[] = [];
  for (const line of f.items) {
    const links = line.querySelectorAll("a[href]");
    if (!links.length) {
      bare.push(line);
      continue;
    }
    const a = links[0];
    if (links.length > 1 || !norm(line.textContent) || norm(a.textContent) !== norm(line.textContent) || [...line.querySelectorAll("*")].some((e) => !a.contains(e))) return null;
    entries.push(a);
  }
  if (entries.length < 3 || !bare.length || entries.length * 2 < f.items.length) return null;
  const content = new Set(entries.map(built));
  if (bare.some((l) => content.has(built(l)))) return null;
  const tag = entries[0].localName;
  if (entries.some((e) => e.localName !== tag)) return null;
  const item = [tagOf(entries[0]), ...stableClasses(entries[0]).filter((c) => entries.every((e) => stableClasses(e).includes(c)))].join(".");
  const items = deepItemsOf(f.container, item);
  return items.length === entries.length && items.every((e, j) => e === entries[j]) ? { container: f.container, item, items } : null;
}

/** Where a page keeps what is not its content: navboxes, sidebars and side navigation, tables of contents, breadcrumbs, pagers. */
const CHROME = ".navbox,[class*=sidebar],[id*=sidebar],[class*=sidenav],[id*=sidenav],#toc,.toc,[role=contentinfo],.breadcrumb,.breadcrumbs,.pager";
/** A footnote's or a reference's link back to where it is cited. */
const BACKLINK = ".mw-cite-backlink,a[href*='#cite_ref'],a[href^='#fnref'],.footnote-backref";
/**
 * The page's main content region, in this order: the first of these that names ONE element (several articles are a feed) holding
 * share or more of what the page says.
 */
const MAIN: [string, number][] = [["main", 0.4], ["[role=main]", 0.4], ["#main", 0.4], ["#content", 0.4], ["#mw-content-text", 0.4], ["article", 0.5], [".body", 0.4], [".document", 0.4]];
/** Elements that sit in a line of text (a link, a code span, a citation mark). */
const PHRASING = new Set("a,abbr,b,bdi,bdo,cite,code,data,dfn,em,i,kbd,mark,q,s,samp,small,span,strong,sub,sup,time,u,var".split(","));

/**
 * The siblings a bare tag takes in when each is of another kind: a classless div matches every div beside it, so the "div" of a
 * Wikipedia section is its heading, a note and a column of links, once each (merged over 60 sections, the page's first candidate).
 * Demoted, not dropped: a feed of a post, a video, a gallery and a quote may be all the page has. Kinds that repeat are a list
 * (Hacker News's bare tr is a story's title, points and spacer rows, two stories or thirty).
 */
function mixedBag(p: ListPick): boolean {
  if (p.item.includes(".")) return false;
  const kinds = new Map<string, number>();
  for (const i of p.items) kinds.set(signature(i), (kinds.get(signature(i)) ?? 0) + 1);
  return kinds.size > 1 && Math.max(...kinds.values()) < 2;
}

/** The length of what a reader sees of el's text (scripts and styles are text nodes too). */
function visibleText(el: Element): number {
  let n = 0;
  const walk = el.ownerDocument.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
  for (let t = walk.nextNode(); t; t = walk.nextNode()) if (!t.parentElement?.closest("script,style,noscript,template")) n += norm(t.textContent).length;
  return n;
}

/**
 * The page's main region (MAIN): most of what the page says, not a featured article, a main that wraps a hero or the body of a
 * dialog. null when there is none.
 */
function mainRegion(doc: Document, text: (e: Element) => number): Element | null {
  const body = doc.body ?? doc.documentElement;
  const total = text(body);
  for (const [sel, least] of MAIN) {
    const all = [...body.querySelectorAll(sel)];
    const outer = all.filter((e) => !all.some((o) => o !== e && o.contains(e)));
    if (outer.length === 1 && text(outer[0]) >= total * least) return outer[0];
  }
  return null;
}

/** A reference or a footnote: it links back to where it is cited, or most of its text is a cited work. */
const citation = (i: Element) => {
  if (i.querySelector(BACKLINK)) return true;
  const cited = [...i.querySelectorAll("cite")].reduce((n, c) => n + norm(c.textContent).length, 0);
  return cited > 0 && cited * 2 >= norm(i.textContent).length;
};

const share = (items: Element[], test: (e: Element) => boolean) => items.filter(test).length / items.length;
const ownText = (e: Element | null) => !!e && [...e.childNodes].some((n) => n.nodeType === 3 && norm(n.textContent) !== "");
const blockOf = (e: Element) => {
  let b = e.parentElement;
  while (b && PHRASING.has(b.localName)) b = b.parentElement;
  return b;
};
const linkDensity = (items: Element[]) => {
  const all = items.reduce((n, i) => n + norm(i.textContent).length, 0);
  return all ? items.reduce((n, i) => n + [...i.querySelectorAll("a[href]")].reduce((m, a) => m + norm(a.textContent).length, 0), 0) / all : 0;
};

/**
 * Text that is no list: prose (p items, under half of their text in links, not mostly built alike: a court's hearings, a p each of
 * a case, a court and a judge, are records) and words in a line of text (phrasing items whose block, the nearest ancestor that is
 * not phrasing, mostly has text of its own: code and links in paragraphs, the parameters of a signature, citation marks — not a line
 * that is one link).
 */
function isText(f: ListPick): boolean {
  if (f.items[0].localName === "p") {
    const builds = new Map<string, number>();
    for (const i of f.items) builds.set(built(i), (builds.get(built(i)) ?? 0) + 1);
    const [build, n] = [...builds].sort((a, b) => b[1] - a[1])[0];
    return linkDensity(f.items) < 0.5 && !(build !== "" && n * 2 > f.items.length);
  }
  return PHRASING.has(f.items[0].localName) && share(f.items, (i) => ownText(blockOf(i))) >= 0.5;
}

/** A table with a header of its own: a thead, or a th in one of its rows (not in a table nested in a cell). */
const headed = (table: Element) => !!table.querySelector(":scope > thead") || tableRows(table).some((r) => cellsOf(r).some((c) => c.localName === "th"));

/** What contentFactor reads of the page once: its main region and what its elements say. */
type Page = { main: Element | null; total: number; text: (e: Element) => number; headed: (t: Element) => boolean };

function pageOf(doc: Document): Page {
  const said = new Map<Element, number>();
  const text = (e: Element) => said.get(e) ?? said.set(e, visibleText(e)).get(e)!;
  const heads = new Map<Element, boolean>();
  return { main: mainRegion(doc, text), total: text(doc.body ?? doc.documentElement), text, headed: (t) => heads.get(t) ?? heads.set(t, headed(t)).get(t)! };
}

/**
 * How much a list is the page's content, as a factor of its score: the main region's lists count 1.5×, those outside it (when the
 * page names one) 0.5×; a data table's 3× (most items in a table of their own with a th or a thead: the most explicit markup of
 * records there is); the page's chrome 0.2× (most items a citation, or in a CHROME element that holds under half of what the page
 * says — not a layout wrapper that happens to be called sidebar); a mixed bag (mixedBag) 0.3×; text (isText) 0.1×.
 * ponytail: fixed factors, tuned on 21 saved pages and checked on 29 held-out ones (extension/test/corpus.test.ts); retune there.
 */
function contentFactor(f: ListPick & { text?: boolean; bag?: boolean }, page: Page): number {
  let x = page.main ? (page.main.contains(f.container) ? 1.5 : 0.5) : 1;
  const table = (i: Element) => i.parentElement?.closest("table");
  if (share(f.items, (i) => !!table(i) && page.headed(table(i)!)) >= 0.5) x *= 3;
  const chrome = (i: Element) => {
    const zone = i.closest(CHROME);
    return !!zone && page.text(zone) * 2 < page.total;
  };
  if (share(f.items, (i) => chrome(i) || citation(i)) >= 0.5) x *= 0.2;
  if (f.bag) x *= 0.3;
  if (f.text) x *= 0.1;
  return x;
}

/**
 * Finds repeating, content-rich sibling groups without a click and ranks them best-first.
 * ponytail: score = count × log2(2 + avg text) × (0.5 + share of items with a link/image); tune on real pages if the wrong list wins.
 * Rows that make one record (rowGroupSpan) are one list, scored on all their rows; heads of several parents merged into one deep
 * list are a group only when every part is one (see merge). The score is weighed by how much the list is the page's content
 * (contentFactor). A table keeps a place in the answer (see the end).
 */
export function detectLists(doc: Document, max = 5): DetectedList[] {
  const picks: ListPick[] = [];
  const bags = new Set<ListPick>();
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
      if (mixedBag(pick)) bags.add(pick);
    }
  }
  if (skipped) console.warn(`hasat: detectLists skipped ${skipped} candidate(s) whose selector the page makes invalid`);
  // rows that make one record (HN: a story is three rows) are one list, headed by the first row. It competes with the plain list of
  // the same rows under the overlap rule below, by score: both count the rows that hold something (a spacer covers nothing) on the
  // text of the whole record — so a real group wins (more text per record) and a look-alike that rowGroupSpan let through loses to
  // a bigger list. Heads merged across parents are a group only when every part is one (see merge), and a list is a group only when
  // its heads are every match of its item on the page: the periodic part of a page must not take the records of the rest with it.
  // rowGroupSpan runs once per pick, and the chosen lists are read with that span.
  const body = doc.body ?? doc.documentElement;
  const spans = new Map<ListPick, number>();
  for (const p of picks) {
    const span = rowGroupSpan(p.items);
    if (span > 1) spans.set(p, span);
  }
  const page = pageOf(doc);
  const found: Found[] = merge(picks, spans, bags).map((l) => {
    const entries = l.span && l.span > 1 ? null : entriesOf(l);
    const e = entries ? { ...entries, deep: true, span: 1 } : l;
    const p = { ...e, text: isText(e) };
    const g = p.span && p.span > 1 && body.querySelectorAll(p.item).length === p.items.length ? { span: p.span, rows: p.items.map((i) => groupRows(i, p.span!)) } : null;
    const members = g?.rows ?? p.items.map((i) => [i]);
    // an entry is a link: it is its own media (a link item of any other list, a chip of a row's tags, is not)
    const media = members.filter((m) => m.some((e) => (entries && e.matches("a[href]")) || e.querySelector("a[href],img"))).length / members.length;
    const covered = members.reduce((n, m) => n + m.filter(hasContent).length, 0); // the rows that hold something
    return { ...p, span: g?.span, rows: g?.rows, score: covered * Math.log2(2 + avgText(members)) * (0.5 + media) * contentFactor(p, page) };
  });
  demoteNested(found);
  found.sort((a, b) => b.score - a.score);
  const all = (f: Found) => f.rows?.flat() ?? f.items;
  const reports = new Map<Found, ReturnType<typeof autoFieldsReport>>();
  const reportOf = (f: Found) => reports.get(f) ?? reports.set(f, autoFieldsReport(f.items, f.span ?? 1)).get(f)!;
  // a list with no column (Dribbble's icons in every shot: no field — a rare leaf alone is none) is offered only when nothing else is
  const readable = (f: Found) => reportOf(f).fields.length > 0;
  const choose = (ok: (f: Found) => boolean) => {
    const chosen: Found[] = [];
    const taken = new Set<Element>();
    for (const f of found) {
      if (all(f).some((i) => taken.has(i)) || !ok(f)) continue; // shares items with a better list: same data
      for (const i of all(f)) taken.add(i);
      chosen.push(f);
      if (chosen.length >= max) break;
    }
    // a table is what a question about "the table" is about, however much prose outweighs it: the last slot goes to the best candidate
    // in a table when no other of the answer is in one (the first slots, and one slot alone, are the ranking's)
    if (max > 1 && chosen.length === max && !chosen.some(inTable)) {
      const rest = new Set(chosen.slice(0, -1).flatMap(all));
      const table = found.find((f) => inTable(f) && !all(f).some((i) => rest.has(i)) && ok(f));
      if (table) chosen[max - 1] = table;
    }
    return chosen;
  };
  const chosen = choose(readable);
  return (chosen.length ? chosen : choose(() => true)).map((p) => {
    const { fields, rare, rareMore } = reportOf(p);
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

/**
 * Which detected list an agent's item (a css) names: the one whose items it selects exactly in the page (li.shot-thumbnail for
 * li.js-thumbnail.shot-thumbnail.shot-thumbnail-container, its own signature too) is that list (exact). Else, to name in the error: the
 * one whose container is the one element it selects, else the one with the most items it selects, sits in or holds (the first on a tie).
 * null: it selects nothing of any list, or nothing at all; invalid: the page cannot read it as css.
 */
export function matchItem(doc: Document, lists: DetectedList[], item: string): ItemMatch | null {
  let picked: Set<Element>;
  try {
    picked = new Set(doc.querySelectorAll(item));
  } catch {
    return { invalid: true };
  }
  if (!picked.size) return null;
  const found = lists.map((l) => locate(doc, l.list));
  const exact = found.findIndex((f) => !!f && f.items.length === picked.size && f.items.every((i) => picked.has(i)));
  if (exact >= 0) return { index: exact, exact: true };
  const container = picked.size === 1 ? found.findIndex((f) => !!f && picked.has(f.container)) : -1;
  if (container >= 0) return { index: container, container: true };
  const near = found.map((f) => f?.items.filter((i) => !!i.closest(item) || !!i.querySelector(item)).length ?? 0);
  const best = Math.max(0, ...near);
  return best ? { index: near.indexOf(best) } : null;
}

/** detectLists' answer: the candidates, where an explicit item points, how many elements it matched, and — when those elements are not a detected candidate — the list built from them. */
export type PageLists = { lists: DetectedList[]; match?: ItemMatch | null; hits?: number; direct?: ConcreteList };

/**
 * The lists on a page. An explicit item css that selects nothing of any candidate is applied to the elements it matches (one is a
 * list); the detector is used for their columns. A css that touches a candidate (exactly, its container, or its items plus others: a
 * nav menu's li, a drifted recipe item) stays the detector's answer, so the runner keeps that candidate or names it. hits 0: it matched nothing.
 */
export function pageLists(doc: Document, item?: string): PageLists {
  const lists = detectLists(doc);
  if (item === undefined) return { lists };
  const match = matchItem(doc, lists, item);
  if (match && "invalid" in match) return { lists, match, hits: 0 };
  let els: Element[];
  try {
    els = [...doc.querySelectorAll(item)];
  } catch {
    return { lists, match: { invalid: true }, hits: 0 };
  }
  if (match) return { lists, match, hits: els.length };
  if (!els.length) return { lists, match, hits: 0 };
  const fields = autoFields(els);
  const direct: ConcreteList = { container: selectorSetFor(doc.documentElement), item, fields, auto: true, deep: true };
  return { lists, match, hits: els.length, direct };
}
