import { PRICE, type CssField, type Field, type FieldType, type RareField } from "@hasat/shared";
import { norm, readValue } from "./dom";
import { groupRows, rowGroupSpan } from "./detect";
import { hopOf, nthCss, relSelector, resolve, selectorSetFor, signature, stableClasses } from "./selectors";
import { columnType, valueType } from "./valuetype";

const VOCAB = ["price", "title", "name", "rating", "review", "reviews", "description", "date", "time", "author", "category", "brand", "image", "link", "url", "sku", "stock", "discount", "address", "phone", "email", "location", "company", "tag", "status", "count", "id"];
const TYPE_NAMES: Partial<Record<FieldType, string>> = { price: "price", date: "date", email: "email", phone: "phone", number: "number", link: "url", image: "image" };
const SKIP = "script,style,noscript,template,svg";

export const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").toLowerCase();
const tokens = (s: string) => s.toLowerCase().split(/[-_]/);

const LAYOUT_SUFFIX = new Set(["container", "wrapper", "wrap", "box", "section", "inner", "holder"]);

function baseName(el: Element): string | null {
  const prop = el.getAttribute("itemprop");
  if (prop && !el.hasAttribute("itemscope")) return snake(prop); // itemprop + itemscope names a nested object (offers), not this value
  for (const c of stableClasses(el)) {
    const t = tokens(c);
    const i = t.findIndex((x) => VOCAB.includes(x));
    if (i >= 0) {
      const rest = t.slice(i);
      while (rest.length > 1 && LAYOUT_SUFFIX.has(rest[rest.length - 1])) rest.pop();
      return rest.join("_");
    }
  }
  return null;
}

/**
 * header: the text of the column a table cell sits in (columnHeader), which names a leaf nothing else names (itemprop and the
 * vocabulary classes win) — in place of the type and tag fallbacks: Population, not number; a link in it reads population_url.
 */
export function nameFor(el: Element, attr: string, type: FieldType, header: string | null = null): string {
  if (attr.startsWith("data-")) return snake(attr.slice(5));
  const own = baseName(el);
  const base = own ?? header;
  if (attr === "href") return base && base !== "url" ? `${base}_url` : "url";
  if (attr === "src") return base ? (header === base && !base.includes("image") ? `${base}_image` : base) : "image";
  // a column headed URL holds a link: the href is url, so the link's text is url_text (a name from a class or itemprop keeps its old reading)
  if (own === null && header === "url" && el.closest("a[href]")) return "url_text";
  return base ?? TYPE_NAMES[type] ?? snake(el.prefix ? `${el.prefix}_${el.localName}` : el.localName); // media:title is media_title, as in an HTML parse of the feed; title stays the real <title>
}

/** The longest header name: _url, _image and _N still fit 40 characters in all. */
const HEADER_NAME_MAX = 30;
const FOOTNOTE = /\[(?:\d+|[a-z]|note \w+|nb \w+)\]/gi;
/** A sup that is only a mark: 1, 12, a, *, †, (a). */
const BARE_MARK = /^\s*[[(]?(?:\d{1,3}|[a-z]|[*†‡§¶#]+)[\])]?\s*$/i;

/** "Revenue (USD (millions))" → "Revenue": the groups in () or [] that end the text, nested ones too. */
function withoutTrailingGroups(text: string): string {
  let t = text.trimEnd();
  for (;;) {
    const close = t.at(-1);
    if (close !== ")" && close !== "]") return t;
    let depth = 0;
    let open = -1;
    for (let i = t.length - 1; i >= 0 && open < 0; i--) {
      if (t[i] === ")" || t[i] === "]") depth++;
      else if ((t[i] === "(" || t[i] === "[") && --depth === 0) open = i;
    }
    if (open < 0) return t; // unbalanced: left as it is
    t = t.slice(0, open).trimEnd();
  }
}

/** Letters that do not decompose into a base letter and a mark: the dotless ı, ß, ø, đ, ł, æ, œ. */
const FOLDS: Record<string, string> = { ı: "i", İ: "I", ß: "ss", ø: "o", Ø: "O", đ: "d", Đ: "D", ł: "l", Ł: "L", æ: "ae", Æ: "AE", œ: "oe", Œ: "OE" };
const fold = (s: string) => s.replace(/[ıİßøØđĐłŁæÆœŒ]/g, (c) => FOLDS[c]);

/** A snake-cased header of 30 characters at most, ending at a word when it is cut; null without a letter. */
function fit(text: string): string | null {
  const s = snake(text);
  if (!/[a-z]/.test(s)) return null;
  const cut = s.length > HEADER_NAME_MAX && s[HEADER_NAME_MAX] !== "_" && s.lastIndexOf("_", HEADER_NAME_MAX) > 0 ? s.slice(0, s.lastIndexOf("_", HEADER_NAME_MAX)) : s.slice(0, HEADER_NAME_MAX);
  return cut.replace(/_+$/, "");
}

/**
 * The two names a header text gives. plain: footnote marks and accents off (ı ß ø … folded), snake case, 30 characters.
 * stripped: "Population (2020) [1]" → population, the trailing (unit) and (year) groups and a trailing year gone as well — the name
 * of a header the strip would empty is its plain one. null without a letter. gridOf uses the stripped name only where the table's
 * columns stay distinct by it.
 */
function headerNames(text: string): { stripped: string; plain: string } | null {
  const bare = fold(norm(text).replace(FOOTNOTE, "")).normalize("NFKD").replace(/\p{M}/gu, "");
  const plain = fit(bare);
  if (!plain) return null;
  return { stripped: fit(withoutTrailingGroups(bare).replace(/[\s,/–-]+(?:19|20)\d{2}$/, "").trim()) ?? plain, plain };
}

const HIDDEN_CLASS = /^(?:sr-only|visually-hidden|screen-reader-text|vh)$/i;
const hidden = (e: Element) => e.hasAttribute("hidden") || e.getAttribute("aria-hidden") === "true" || /display\s*:\s*none/i.test(e.getAttribute("style") ?? "") || [...e.classList].some((c) => HIDDEN_CLASS.test(c));

/**
 * The text of a header cell as it shows: a space where a line break or block ends ("% of<br>world" is "% of world", not
 * "% ofworld"), without what is hidden (a screen-reader "sort ascending", a sort arrow) and without a bare footnote mark (<sup>1</sup>).
 */
function cellText(cell: Element): string {
  const c = cell.cloneNode(true) as Element;
  for (const e of [...c.querySelectorAll("*")]) if (/^(?:style|script|noscript)$/i.test(e.localName) || hidden(e) || (e.localName === "sup" && BARE_MARK.test(e.textContent ?? ""))) e.remove();
  for (const e of c.querySelectorAll("sup,sub")) e.prepend(" "); // what stays of one is a word: Rate<sup>per capita</sup>
  for (const e of c.querySelectorAll("br")) e.replaceWith(" ");
  for (const e of c.querySelectorAll("p,div,li")) e.append(" ");
  return norm(c.textContent);
}

type Grid = { col: Map<Element, number>; header: (string | null)[] };
const ROWS = ":scope > tr, :scope > thead > tr, :scope > tbody > tr, :scope > tfoot > tr";
export const tableRows = (table: Element) => [...table.querySelectorAll(ROWS)];
export const cellsOf = (row: Element) => [...row.children].filter((c) => c.localName === "td" || c.localName === "th");
const span = (cell: Element, attr: string) => Math.min(100, Math.max(1, Number(cell.getAttribute(attr)) || 1)); // rowspan=0 (to the end of the group) counts as one: only the header rows below matter

/**
 * Where every cell of a table starts (the columns a colspan takes and a rowspan from the row above holds are skipped, as in the HTML
 * table model) and the name of each column: the cells of the thead, else of the leading rows that are all th. A two-level header
 * names a column by its lowest row, by the upper one where the lower has no letter (a rowspan cell is in every row it spans).
 */
function gridOf(table: Element): Grid {
  const rows = tableRows(table);
  const thead = table.querySelector(":scope > thead");
  // a row of one cell that spans the table is its title (an infobox's name, "Built-in Functions"), not the name of any column
  const title = (r: Element) => {
    const cells = cellsOf(r);
    return cells.length === 1 && span(cells[0], "colspan") > 1;
  };
  const head = new Set(thead ? rows.filter((r) => r.parentElement === thead && !title(r)) : []);
  if (!thead)
    for (const r of rows) {
      const cells = cellsOf(r);
      if (!cells.length) continue; // an empty row (Wikipedia's tr.mw-empty-elt) is no row of the header and no end of it
      if (cells.some((c) => c.localName !== "th")) break;
      if (!title(r)) head.add(r);
    }
  // a header is a few rows over a body: more than 3, most of the table or a table with no data row (all th) names nothing
  if (head.size > 3 || head.size * 2 > rows.length || !rows.some((r) => !head.has(r) && cellsOf(r).some((c) => c.localName === "td"))) head.clear();
  let spanFrom = Infinity; // the first column with a cell in a body row that spans rows
  const col = new Map<Element, number>();
  const text = new Map<Element, string[]>(); // header row → the text above each column
  const pending: number[] = []; // per column: the rows below a rowspan that still hold it
  let group: Element | null = null;
  rows.forEach((row, ri) => {
    if (row.parentElement !== group) {
      group = row.parentElement;
      pending.length = 0;
    }
    const taken = pending.map((n) => n > 0);
    const set: [number, number][] = [];
    let c = 0;
    for (const cell of cellsOf(row)) {
      while (taken[c]) c++;
      col.set(cell, c);
      const cs = span(cell, "colspan");
      const rs = span(cell, "rowspan");
      if (rs > 1 && !head.has(row)) spanFrom = Math.min(spanFrom, c);
      const t = head.has(row) ? cellText(cell) : "";
      for (let j = 0; j < cs; j++, c++) {
        taken[c] = true;
        set.push([c, rs - 1]);
        for (let k = 0; t && k < rs; k++) {
          const below = rows[ri + k];
          if (below && head.has(below) && below.parentElement === group) (text.get(below) ?? text.set(below, []).get(below)!)[c] = t;
        }
      }
    }
    for (let j = 0; j < pending.length; j++) pending[j] = Math.max(0, pending[j] - 1);
    for (const [j, left] of set) pending[j] = Math.max(pending[j] ?? 0, left);
  });
  const headRows = rows.filter((r) => head.has(r));
  const width = Math.max(0, ...[...col.values()].map((c) => c + 1));
  // A rowspan in a body row moves the cells after it, in the rows below, one position left of their column, while the fields read by
  // position (td:nth-of-type) and the grid would name by column: from the first such column on the names are left to the type names;
  // the columns before it are read where the grid says. (A colspan in a body row is left to the 90% agreement of the sampled rows.)
  const names = Array.from({ length: Math.min(width, spanFrom) }, (_, c) => {
    for (let i = headRows.length - 1; i >= 0; i--) {
      const n = headerNames(text.get(headRows[i])?.[c] ?? "");
      if (n) return n;
    }
    return null;
  });
  // the unit and year come off only where the columns stay distinct by what is left: Population (2020) and (2021) keep their years
  const seen = new Map<string, number>();
  for (const n of names) if (n) seen.set(n.stripped, (seen.get(n.stripped) ?? 0) + 1);
  const header = names.map((n) => (n ? ((seen.get(n.stripped) ?? 0) > 1 ? n.plain : n.stripped) : null));
  return { col, header };
}

/**
 * The header of the table column that el, a leaf of the row `item`, sits in (snake case); null when item is not a table row, el is
 * not in one of its cells, or the column has no header with a letter. grids: the tables read so far (each is read once).
 */
export function columnHeader(el: Element, item: Element, grids: WeakMap<Element, Grid> = new WeakMap()): string | null {
  if (item.localName !== "tr") return null;
  const cell = el.closest("td,th");
  const table = item.closest("table");
  if (!cell || cell.parentElement !== item || !table) return null;
  const grid = grids.get(table) ?? grids.set(table, gridOf(table)).get(table)!;
  const c = grid.col.get(cell);
  return c === undefined ? null : (grid.header[c] ?? null);
}

// per set and name: the next suffix to try — the sets only grow, so every one below it is taken (a name asked for 20,000 times costs 20,000 steps, not 200 million)
const nextSuffix = new WeakMap<Set<string>, Map<string, number>>();

export function unique(name: string, used: Set<string>): string {
  let n = name;
  if (used.has(n)) {
    const next = nextSuffix.get(used) ?? nextSuffix.set(used, new Map()).get(used)!;
    let i = next.get(name) ?? 2;
    while (used.has(`${name}_${i}`)) i++;
    next.set(name, i + 1);
    n = `${name}_${i}`;
  }
  used.add(n);
  return n;
}

// getAttributeNames and the sibling walk: iterating el.attributes and el.childNodes cost every read of a later page twice what it does
function dataAttr(el: Element): string | null {
  for (const a of el.getAttributeNames()) {
    // getAttribute misses a name set with setAttributeNS in another case (data-Price): no value it can read, no leaf
    if (a.startsWith("data-") && el.getAttribute(a)?.trim() && tokens(a.slice(5)).some((t) => VOCAB.includes(t))) return a;
  }
  return null;
}

const ownText = (el: Element) => {
  for (let n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 3 && (n.textContent ?? "").trim() !== "") return true;
  return false;
};

/** item: the element the key's css starts at — the row of the group a leaf is in (hop: its distance from the list item, 0 = the item itself). */
type Leaf = { key: string; el: Element; attr: string; item: Element; hop: number };

const ELLIPSIS = /\s*(?:\.\.\.|…)$/;

/**
 * An element whose title holds its shown text or more reads title: sites cut long text ("Asus VivoBook...") and keep the whole
 * value there. Every sampled item must agree, cut or not — fields come from the first page, the cut names may only come later.
 */
function untruncated(ls: Leaf[]): string {
  const keepsWhole = (l: Leaf) => {
    const title = norm(l.el.getAttribute("title"));
    return !!title && title.startsWith(readValue(l.el, "text").replace(ELLIPSIS, ""));
  };
  return ls.every(keepsWhole) ? "title" : "text";
}

/** Whether a column already reads this leaf (growLeaves): those are no candidates, and their css is never built. */
type Skip = (el: Element, attr: string) => boolean;

const INLINE_TEXT_TAG = /^(?:span|b|strong|i|em|mark|small|sub|sup|u|s|code|time|abbr)$/i;

/** Innermost multi-node price container (e.g. <div><span>36.</span><span>46</span><span>€</span></div>) whose whole text is a single PRICE. */
function isSplitPrice(el: Element, item: Element): boolean {
  if (el === item || el.tagName === "A" || el.tagName === "IMG" || el.children.length < 2) return false;
  const text = norm(el.textContent);
  if (text.length < 2 || text.length > 28 || !PRICE.test(text)) return false;
  if (el.querySelector("a[href],img,table,ul,ol")) return false;
  // Pick the innermost container: if any descendant already holds a complete price, let that descendant match instead.
  for (const d of el.querySelectorAll("*")) {
    const dt = norm(d.textContent);
    if (dt.length >= 2 && dt.length <= 28 && PRICE.test(dt)) return false;
  }
  return true;
}

/** True when all descendants of an ownText element are purely inline formatting/text spans with no links, images, or vocab data-* attrs. */
function pureInlineChildren(el: Element): Element[] | null {
  if (!el.children.length) return null;
  const desc = [...el.querySelectorAll("*")];
  if (desc.length > 12) return null;
  for (const d of desc) {
    if (!INLINE_TEXT_TAG.test(d.localName) || dataAttr(d) !== null || d.hasAttribute("itemprop")) return null;
  }
  return desc;
}

/** The leaves of a row; those of the rows after a group's head are keyed `+N(sig) css` (hopOf), the row itself `+N(sig) :scope`. */
function leaves(item: Element, hop = 0, skip?: Skip): Leaf[] {
  const out: Leaf[] = [];
  const at = hop ? `+${hop}(${signature(item)}) ` : ""; // the row the css starts at, and the kind of row it is
  // a row after a head (a big detail table in an accordion) is read for its first MAX_HOP_ELEMENTS elements only: finding the css of
  // every one of them was most of the cost of detecting a page of 20 orders
  const els = hop ? [item, ...item.querySelectorAll("*")].slice(0, MAX_HOP_ELEMENTS) : [item, ...item.querySelectorAll("*")];
  const coveredAll = new Set<Element>();
  const coveredText = new Set<Element>();
  for (const el of els) {
    if (coveredAll.has(el)) continue;
    const splitPrice = isSplitPrice(el, item);
    if (splitPrice) {
      for (const d of el.querySelectorAll("*")) coveredAll.add(d);
    }
    const wantText = splitPrice || (!coveredText.has(el) && ownText(el));
    if (wantText && !splitPrice && el !== item) {
      const inlines = pureInlineChildren(el);
      if (inlines) for (const d of inlines) coveredText.add(d);
    }
    const attrs = [dataAttr(el), wantText ? "text" : null, el.tagName === "A" && el.getAttribute("href") ? "href" : null, el.tagName === "IMG" ? "src" : null].filter((a): a is string => a !== null && !skip?.(el, a));
    if (!attrs.length || el.closest(SKIP)) continue; // closest last: it is the slow test, and most elements are no leaf
    const rel = el === item ? (hop ? ":scope" : "") : relSelector(el, item);
    for (const attr of attrs) out.push({ key: `${at}${rel}|${attr}`, el, attr, item, hop });
  }
  return out;
}

/** The elements of a row after a group's head that are read, and the columns such a row can give. */
const MAX_HOP_ELEMENTS = 120;
const MAX_HOP_FIELDS = 30;

/** Past the last member of a repeated series that has 20% of the items, this many more are kept (a 200-item run in one item stays 5). */
const SERIES_EXTRA = 5;
const MAX_RARE = 50;

const hasClass = (el: Element) => stableClasses(el).length > 0;
const intersect = (a: string[], b: string[]) => a.filter((c) => b.includes(c));

/** el's earlier sibling with the same signature (the ones between them, a "," separator, skipped), found by one pass over each parent. */
function prevIndex(): (el: Element) => Element | undefined {
  const prev = new Map<Element, Element | undefined>();
  const done = new Set<Element>();
  return (el) => {
    const p = el.parentElement;
    if (p && !done.has(p)) {
      done.add(p);
      const last = new Map<string, Element>();
      for (const c of p.children) {
        const sig = signature(c);
        prev.set(c, last.get(sig));
        last.set(sig, c);
      }
    }
    return prev.get(el);
  };
}

/**
 * The series a leaf element belongs to: its nearest ancestor-or-self below the item that has an earlier same-signature sibling
 * (`anc`, and `prev` that sibling) — the tag itself in <div class="tags"><a class="tag">, the <li> in <ul><li><a class="tag">. Only an
 * element whose signature has a class: a run of bare <li>, <td> or <span> is no series, it is under the 20% rule like any leaf.
 */
function seriesOf(el: Element, item: Element, prevOf: (e: Element) => Element | undefined): { anc: Element; prev: Element } | null {
  if (!hasClass(el)) return null;
  for (let anc: Element | null = el; anc && anc !== item; anc = anc.parentElement) {
    const prev = prevOf(anc);
    if (prev) return { anc, prev };
  }
  return null;
}

/** The child positions from anc down to el, and the element at the same positions under another element. */
function pathBelow(anc: Element, el: Element): number[] {
  const path: number[] = [];
  for (let c = el; c !== anc; c = c.parentElement!) path.unshift([...c.parentElement!.children].indexOf(c));
  return path;
}
const under = (root: Element, path: number[]) => path.reduce<Element | undefined>((e, i) => e?.children[i], root);

/**
 * The columns of a list, decided on its (up to 50) first items: a leaf present in ≥20% of them, in first-seen order — or the next
 * member of a repeated series whose previous member is a column (a quote's fifth tag, with only one quote that long; see seriesOf)
 * — and `rare`, the leaves that stay out, most frequent first (≤ 50, rareMore counts the others), so a caller can say what the
 * columns do not hold. A series member's css names its element's classes (a.tag:nth-of-type(5)): where another kind of element
 * sits at that position it reads empty, never the neighbour.
 */
export function autoFieldsReport(items: Element[], span = rowGroupSpan(items)): { fields: Field[]; rare: RareField[]; rareMore: number } {
  const { fields, rare, rareMore } = report(items, span);
  return { fields, rare, rareMore };
}

/**
 * A kept key as growLeaves weighs it: its field, its name before it was made unique (growLeaves names only what it adds), its hits,
 * and the css a column added later reads it by (a series member's names its class).
 */
type Kept = { field: Field; base: string; hits: Leaf[]; css: () => string };

/**
 * autoFieldsReport, and for growLeaves: the leaves `skip` says a column reads left out, names unique against `used` too, a key kept
 * from minHits items on (default 20% of the sample, at least 1), the kept keys.
 */
function report(items: Element[], span: number, opts: { skip?: Skip; used?: Iterable<string>; minHits?: number } = {}): { fields: Field[]; rare: RareField[]; rareMore: number; kept: Kept[] } {
  const sample = items.slice(0, 50); // span: the items are heads of a group when it is above 1 — the rows after each are columns too
  const order: string[] = [];
  const hits = new Map<string, Leaf[]>();
  const keyOf = new Map<Element, Leaf[]>(); // elements are unique across items
  for (const it of sample) {
    for (const l of groupRows(it, span).flatMap((row, hop) => leaves(row, hop, opts.skip))) {
      if (!hits.has(l.key)) {
        hits.set(l.key, []);
        order.push(l.key);
      }
      hits.get(l.key)!.push(l);
      keyOf.set(l.el, [...(keyOf.get(l.el) ?? []), l]);
    }
  }
  const minHits = opts.minHits ?? Math.max(1, Math.ceil(sample.length * 0.2));
  const kept = new Map<string, number>(); // key → members past the last one that has minHits
  const hopKept = new Map<number, number>(); // the columns each row after the head gives
  const room = (key: string) => {
    const hop = hits.get(key)![0].hop;
    if (!hop) return true;
    if ((hopKept.get(hop) ?? 0) >= MAX_HOP_FIELDS) return false;
    hopKept.set(hop, (hopKept.get(hop) ?? 0) + 1);
    return true;
  };
  for (const key of order) if (hits.get(key)!.length >= minHits && room(key)) kept.set(key, 0);

  const prevOf = prevIndex();
  type Series = { first: Leaf; anc: Element; before: string[] };
  const seriesMemo = new Map<string, Series | null>();
  /** how a key's elements continue a series: the keys of the members before them (cheap: no css is built) */
  const series = (key: string): Series | null => {
    if (seriesMemo.has(key)) return seriesMemo.get(key)!;
    let out: Series | null = null;
    for (const l of hits.get(key)!) {
      const s = seriesOf(l.el, l.item, prevOf);
      if (!s) continue;
      out ??= { first: l, anc: s.anc, before: [] };
      const sib = under(s.prev, pathBelow(s.anc, l.el));
      const k = sib && signature(sib) === signature(l.el) ? keyOf.get(sib)?.find((x) => x.attr === l.attr)?.key : undefined;
      if (k) out.before.push(k);
    }
    seriesMemo.set(key, out);
    return out;
  };
  const classMemo = new Map<string, string[]>();
  /** the classes every element of the series so far has: the key's own, and those of the members before it */
  const sharedClasses = (key: string): string[] => {
    if (classMemo.has(key)) return classMemo.get(key)!;
    classMemo.set(key, []);
    let cls = hits.get(key)!.map((l) => stableClasses(l.el)).reduce(intersect);
    for (const b of series(key)?.before ?? []) cls = intersect(cls, sharedClasses(b));
    classMemo.set(key, cls);
    return cls;
  };
  const cssMemo = new Map<string, string | null>();
  /**
   * The css that reads only that kind of element, naming the classes the whole series shares (not those of one hit: a tag that is also
   * featured on one page is a plain tag on the next); null when the series shares none, or a hit of the key is another kind of element.
   */
  const seriesCss = (key: string): string | null => {
    if (cssMemo.has(key)) return cssMemo.get(key)!;
    const s = series(key);
    let css: string | null = null;
    const cls = s ? sharedClasses(key) : [];
    if (s && cls.length) {
      const up = (e: Element, d: number): Element => (d ? up(e.parentElement!, d - 1) : e);
      let depth = 0;
      for (let e: Element | null = s.first.el; e && e !== s.anc; e = e.parentElement) depth++;
      const classed = new Map<Element, string[]>([[s.first.el, cls]]);
      if (depth) classed.set(s.anc, hits.get(key)!.map((l) => stableClasses(up(l.el, depth))).reduce(intersect));
      try {
        const c = nthCss(s.first.el, s.first.item, classed);
        if (hits.get(key)!.every((h) => h.item.querySelector(c) === h.el)) css = s.first.hop ? `+${s.first.hop}(${signature(s.first.item)}) ${c}` : c;
      } catch {
        // a css the page makes invalid is no series
      }
    }
    cssMemo.set(key, css);
    return css;
  };

  // the first member before a rare key that is kept makes it kept, and so on down the series
  for (let grew = true; grew; ) {
    grew = false;
    for (const key of order) {
      if (kept.has(key)) continue;
      const at = series(key)?.before.map((p) => kept.get(p)).find((n) => n !== undefined && n < SERIES_EXTRA);
      if (at === undefined || !seriesCss(key) || !room(key)) continue;
      kept.set(key, at + 1);
      grew = true;
    }
  }

  const used = new Set<string>(opts.used);
  const grids = new WeakMap<Element, Grid>();
  /**
   * The header the column's sampled cells are under, when ≥ 90% of them agree on one (a list over several tables, whose columns
   * come in another order, has no one header); null for the rows after a group's head, which are not the head's columns.
   */
  const agreedHeader = (ls: Leaf[], g: WeakMap<Element, Grid>): string | null => {
    if (ls[0].hop) return null;
    const count = new Map<string, number>();
    for (const l of ls) {
      const h = columnHeader(l.el, l.item, g);
      if (h) count.set(h, (count.get(h) ?? 0) + 1);
    }
    const [best, n] = [...count].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
    return best !== null && n >= ls.length * 0.9 ? best : null;
  };
  const describe = (key: string) => {
    const ls = hits.get(key)!;
    const attr = ls[0].attr === "text" ? untruncated(ls) : ls[0].attr;
    const rel = key.slice(0, key.lastIndexOf("|"));
    const type: FieldType = attr === "src" ? "image" : attr === "href" ? "link" : columnType(ls.map((l) => readValue(l.el, attr)));
    const base = nameFor(ls[0].el, attr, type, agreedHeader(ls, grids));
    return { name: unique(base, used), base, rel, attr, type };
  };
  const isConstantSvgIcon = (ls: Leaf[]): boolean => {
    if (ls.length < 5 || ls[0].attr !== "src") return false;
    let first: string | null = null;
    for (const l of ls) {
      const v = readValue(l.el, "src").trim();
      if (!v) continue;
      if (!/\.svg(?:[?#].*)?$/i.test(v)) return false;
      if (first === null) first = v;
      else if (v !== first) return false;
    }
    return first !== null;
  };
  const fields: Field[] = [];
  const keptOut: Kept[] = [];
  for (const key of order) {
    if (!kept.has(key)) continue;
    if (isConstantSvgIcon(hits.get(key)!)) continue;
    const { name, base, rel, attr, type } = describe(key);
    const css = kept.get(key)! > 0 ? seriesCss(key) : rel;
    fields.push({ name, selector: css ? { candidates: [{ type: "css", value: css }] } : null, attr, type });
    keptOut.push({ field: fields.at(-1)!, base, hits: hits.get(key)!, css: () => seriesCss(key) ?? rel });
  }
  // only the 50 most frequent are named (what a name costs grows with the leaves of every item), in first-seen order like the columns
  const left = order.flatMap((key, at) => (kept.has(key) ? [] : [{ key, at, n: hits.get(key)!.length }])).sort((a, b) => b.n - a.n || a.at - b.at);
  const top = left.slice(0, MAX_RARE);
  const named = new Map([...top].sort((a, b) => a.at - b.at).map((r) => [r.key, describe(r.key)]));
  const rare = top.map((r) => {
    const { name, rel, attr } = named.get(r.key)!;
    return { name, css: seriesCss(r.key) ?? (rel || ":scope"), ...(attr === "text" ? {} : { attr }), items: r.n };
  });
  return { fields, rare, rareMore: left.length - top.length, kept: keptOut };
}

export const autoFields = (items: Element[]): Field[] => autoFieldsReport(items).fields;

/** A run grows at most MAX_GROWN series fields (growFields) and MAX_GROWN leaf fields (growLeaves), each at most READ_GROWN in a read. */
const MAX_GROWN = 20;
const READ_GROWN = 10;
/** growLeaves weighs a read of MIN_SAMPLE items at least (a page half rendered is no page), and a leaf of MIN_HITS of them at least. */
const MIN_SAMPLE = 10;
const MIN_HITS = 3;
const byPosition = (f: Field) => !!f.selector?.candidates.some((c) => c.type === "css" && c.value.includes(":nth-"));

/**
 * An automatic list reads on past its first page, where a series may go on: a quote with a sixth tag when the columns end at tag_5.
 * For each item, a following sibling with the signature (a class too) of a member a column reads — an original column, or one
 * growLeaves added (author_2 goes on to author_3) — that no column reads yet, becomes a member and gets the fields of the member before
 * it, named on (tag_6, tag_url_6) and with the class-naming css of a series column. At most SERIES_EXTRA members past the last member
 * those columns read (the series columns grown so far do not move that point), MAX_GROWN series fields in a run and READ_GROWN in a
 * read; what a cap leaves out comes in on a later page. `grown` carries the count of all grown fields from read to read (the last
 * `grown` entries of `fields`), `leaves` the names of those growLeaves added.
 * resolved: what each field read in each item, when the caller has it (nothing is resolved twice). Returns the fields as they were
 * when nothing continued, and `covered`: the members this rule grows, has grown or leaves to a cap — growLeaves leaves them alone.
 * ponytail: members that are siblings only — a series wrapped per member (ul > li > a.tag) is no series here, growLeaves takes such a
 * member where 20% of a page have it; and a series needs a column that reads by position.
 */
export function growFields(items: Element[], fields: Field[], grown = 0, resolved?: (Element | null)[][], leaves: ReadonlySet<string> = new Set()): { fields: Field[]; grown: number; covered: Set<Element> } {
  const original = Math.max(0, fields.length - grown);
  const covered = new Set<Element>();
  const early = (f: Field, k: number) => k < original || leaves.has(f.name);
  // a series with columns has one that reads by position (tag_2, tag_3 …): without any, there is nothing to scan for
  if (!fields.some((f, k) => early(f, k) && byPosition(f))) return { fields, grown, covered };
  const cur = [...fields];
  const used = new Set(cur.map((f) => f.name));
  const sigs = new Map<Element, string>();
  const sigOf = (e: Element) => sigs.get(e) ?? sigs.set(e, signature(e)).get(e)!;
  const start = grown - leaves.size; // the series fields grown before this read
  let series = start;
  for (const [i, item] of items.entries()) {
    const read = resolved?.[i] ?? [];
    const first = new Map<Element, Field[]>(); // what the original columns and the leaf columns read in this item
    const late = new Map<Element, Field[]>(); // what the series columns grown so far read
    cur.forEach((f, k) => {
      const el = k < read.length ? read[k] : f.selector ? resolve(item, f.selector) : item;
      if (!el || el === item || !item.contains(el)) return; // a column of another row of the group (`+N css`) grows no series
      const into = early(f, k) ? first : late;
      into.set(el, [...(into.get(el) ?? []), f]);
    });
    const parents = new Set<Element>();
    for (const el of first.keys()) {
      const p = el.parentElement;
      if (!p || parents.has(p)) continue;
      parents.add(p);
      const groups = new Map<string, Element[]>();
      for (const c of p.children) groups.set(sigOf(c), [...(groups.get(sigOf(c)) ?? []), c]);
      for (const members of groups.values()) {
        const from = members.findIndex((m) => first.has(m));
        if (members.length < 2 || from < 0 || !hasClass(members[0])) continue;
        let before = first.get(members[from])!; // the fields of the member before
        let steps = 0;
        let full = false;
        for (const s of members.slice(from + 1)) {
          if (first.has(s)) {
            before = first.get(s)!;
            steps = 0;
          } else if (++steps > SERIES_EXTRA) continue;
          else if (late.has(s)) {
            covered.add(s);
            before = late.get(s)!;
          } else if (full) covered.add(s);
          else {
            const css = nthCss(s, item, new Map([[s, stableClasses(s)]]));
            if (item.querySelector(css) !== s) break; // no css of its own: neither this member nor the ones after it grow here
            covered.add(s);
            if (series + before.length > MAX_GROWN || series - start + before.length > READ_GROWN) {
              full = true;
              continue;
            }
            const added = before.map((f) => ({ name: unique(nameFor(s, f.attr, f.type), used), selector: { candidates: [{ type: "css" as const, value: css }] }, attr: f.attr, type: f.type }));
            cur.push(...added);
            late.set(s, added);
            before = added;
            series += added.length;
          }
        }
      }
    }
  }
  return { fields: cur, grown: grown + series - start, covered };
}

/**
 * Whether a key's hits are one leaf: of one kind (signature), or of kinds that share a tag and a class the css names (span.badge over
 * span.badge.new) — a positional css whose hits are an author link in some items and a tag in others is two leaves, no column.
 */
function oneKind(css: string, kinds: string[]): boolean {
  if (kinds.length === 1) return true;
  const [tag, ...cls] = kinds[0].split(".");
  const last = css.slice(css.lastIndexOf(">") + 1);
  return cls.some((c) => kinds.every((k) => k.split(".")[0] === tag && k.split(".").includes(c)) && new RegExp(`\\.${c}(?![\\w-])`).test(last));
}

/** A leaf of a later page that is no column, as fields_rare reports one; of = the size of the read its items were counted in. */
export type LaterRare = RareField & { of: number };

/**
 * An automatic list reads on past its first page, where a leaf may first show: a sale badge on 30% of page 2's products, a second
 * author link on 40% of page 3's. A read of MIN_SAMPLE items or more weighs its last 50 as the first page's were (report), what a column
 * reads left out — `cells`: what each field reads in each item after readList's guards, compared by element and attr, not by css. A
 * leaf that MIN_HITS items and 20% of the sample have becomes a column, named as on the first page (unique against the run's names; a
 * leaf left out takes no name), read by the css the first page would give it (a series member's names its class) — but by its position
 * where that is a bare type (em); `kinds` = the signatures of the elements it was found on (readList reads nothing from an element of
 * another kind). Not a column:
 * - a member growFields grows, has grown or leaves to its cap (`covered`);
 * - a leaf whose css reads anything but it in one of the sampled items (another element where it is missing): into `declined`
 *   (css, attr and kinds), never added in this run;
 * - what the caps leave out — READ_GROWN in a read, the most frequent first, and MAX_GROWN leaf fields in a run (`leaves` so far):
 *   it may come in on a later page.
 * The item's own leaves only: the rows after a group's head (`+N(sig)` fields) are left as they are. Returns the fields with the new
 * ones after them, their kinds, and `rare`: this read's leaves that are no column (the kept ones left out, then the rare ones).
 */
export function growLeaves(
  items: Element[],
  fields: Field[],
  o: { grown: number; leaves: number; declined: Set<string>; covered: ReadonlySet<Element>; cells: (Element | null)[][] },
): { fields: Field[]; grown: number; kinds: Record<string, string[]>; rare: LaterRare[] } {
  const from = Math.max(0, items.length - 50); // the newest items: a scrolled list's read holds every batch so far
  const sample = items.slice(from);
  if (sample.length < MIN_SAMPLE) return { fields, grown: o.grown, kinds: {}, rare: [] };
  const read = new Map<Element, Set<string>>(); // element → the attrs a column reads of it
  sample.forEach((_, i) =>
    fields.forEach((f, k) => {
      const el = o.cells[from + i][k];
      if (el) (read.get(el) ?? read.set(el, new Set()).get(el)!).add(f.attr === "title" ? "text" : f.attr);
    }),
  );
  const minHits = Math.max(MIN_HITS, Math.ceil(sample.length * 0.2));
  const r = report(sample, 1, { skip: (el, attr) => read.get(el)?.has(attr) ?? false, used: fields.map((f) => f.name), minHits });
  /** the css reads the leaf in every item that has it, and nothing (or an empty value) in every other */
  const reads = (k: Kept, css: string): boolean => {
    const hit = new Map(k.hits.map((l) => [l.item, l.el]));
    try {
      return sample.every((it) => {
        const e = css ? it.querySelector(css) : it;
        const h = hit.get(it);
        return h ? e === h : !e || readValue(e, k.field.attr) === "";
      });
    } catch {
      return false;
    }
  };
  const of = sample.length;
  const take: { at: number; k: Kept; css: string; kinds: string[] }[] = [];
  const left: LaterRare[] = [];
  const ranked = r.kept.map((k, at) => ({ k, at })).sort((a, b) => b.k.hits.length - a.k.hits.length || a.at - b.at);
  for (const { k, at } of ranked) {
    // a bare type css (em) reads the first em at any depth — on a later page, one inside the title: such a leaf is read by its position
    const css = /^[a-zA-Z][\w-]*$/.test(k.css()) ? nthCss(k.hits[0].el, k.hits[0].item) : k.css();
    const kinds = [...new Set(k.hits.map((l) => signature(l.el)))].sort();
    const key = `${css}|${k.field.attr}|${kinds.join(",")}`;
    const room = take.length < READ_GROWN && o.leaves + take.length < MAX_GROWN;
    if (k.hits.length >= minHits && room && !o.declined.has(key) && !k.hits.some((l) => o.covered.has(l.el))) {
      if (oneKind(css, kinds) && reads(k, css)) {
        take.push({ at, k, css, kinds });
        continue;
      }
      o.declined.add(key);
    }
    left.push({ name: k.field.name, css: css || ":scope", ...(k.field.attr === "text" ? {} : { attr: k.field.attr }), items: k.hits.length, of });
  }
  const used = new Set(fields.map((f) => f.name));
  take.sort((a, b) => a.at - b.at);
  const added: Field[] = take.map(({ k, css }) => ({ ...k.field, name: unique(k.base, used), selector: css ? { candidates: [{ type: "css", value: css }] } : null }));
  return {
    fields: added.length ? [...fields, ...added] : fields,
    grown: o.grown + added.length,
    kinds: Object.fromEntries(added.map((f, i) => [f.name, take[i].kinds])),
    rare: [...left, ...r.rare.map((x) => ({ ...x, of }))],
  };
}

// leaf values vary in length between detail pages, so a recorded byteSize would reject the right candidate
const leafSet = (el: Element) => {
  const { byteSize: _, ...set } = selectorSetFor(el);
  return set;
};

/** Fields for one element picked on a detail page (absolute selectors). A link yields text + url. */
export function fieldsForElement(el: Element): Field[] {
  if (el.tagName === "IMG") return [{ name: nameFor(el, "src", "image"), selector: leafSet(el), attr: "src", type: "image" }];
  const type = valueType(readValue(el, "text")) ?? "text";
  const out: Field[] = [{ name: nameFor(el, "text", type), selector: leafSet(el), attr: "text", type }];
  const a = el.closest("a[href]");
  if (a) out.push({ name: nameFor(a, "href", "link"), selector: leafSet(a), attr: "href", type: "link" });
  return out;
}

/**
 * Throws for a css selector that does not parse (agent-supplied fields), instead of yielding a silently empty column. For a page's
 * fields ("details"), a `+N css` is refused as well: it starts at the following rows of a list item, which a page has not.
 */
export function checkCss(fields: Field[], mode: "list" | "details" = "list"): void {
  const probe = document.createDocumentFragment();
  for (const f of fields)
    for (const c of f.selector?.candidates ?? []) {
      if (c.type !== "css") continue;
      const h = hopOf(c.value);
      if (h && h.hop < 1) throw new Error(`invalid css for field ${f.name}: ${c.value}`); // +0 starts at no other row: write the css without it
      if (h && mode === "details") throw new Error(`\`+N css\` reads following sibling rows of a list item: it works in list mode only (field ${f.name}: ${c.value})`);
      try {
        probe.querySelector(h ? (h.css === ":scope" ? "*" : h.css) : c.value);
      } catch {
        throw new Error(`invalid css for field ${f.name}: ${c.value}`);
      }
    }
}

/** Fields given as plain CSS (MCP agents): relative to the list item, or to the document on detail pages. */
export function cssFields(specs: CssField[]): Field[] {
  // ":scope" alone is the item itself (a leaf on the root of the item, as fields_rare reports it): the selector null every item-wide field has
  return specs.map((s) => ({ name: s.name, selector: s.css.trim() === ":scope" ? null : { candidates: [{ type: "css", value: s.css }] }, attr: s.attr ?? "text", type: "text" }));
}
