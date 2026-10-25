import type { Field, ListSpec, Row } from "@hasat/shared";
import { deepItemsOf, itemsOf } from "./detect";
import { readValue } from "./dom";
import { growFields, growLeaves, type LaterRare } from "./fields";
import { queryAll, resolve, signature } from "./selectors";

/**
 * auto: the fields were detected (not given): a read may grow them (readList); grown = how many of the last fields growth added in
 * this run (series and leaves); kinds = for each leaf column growLeaves added, the signatures of the elements it was found on;
 * declined = what growLeaves found a css for that reads another element (css|attr|kinds), never added in this run; rareLater = the
 * leaves of the pages after the first that are no column (as fields_rare: name, css, attr, items = the most items one read had it in,
 * of = that read's size).
 */
export type ConcreteList = ListSpec & { fields: Field[]; auto?: true; grown?: number; kinds?: Record<string, string[]>; declined?: string[]; rareLater?: LaterRare[] };
/** A read of a list: its rows, and what the next read goes on with (the caller puts it on the list). */
export type ListRead = { rows: Row[]; fields?: Field[]; grown?: number; kinds?: Record<string, string[]>; declined?: string[]; rareLater?: LaterRare[] };

export function extractRow(root: Document | Element, fields: Field[]): Row {
  const row: Row = {};
  for (const f of fields) {
    const el = f.selector ? resolve(root, f.selector) : root.nodeType === 1 ? (root as Element) : null;
    row[f.name] = el ? readValue(el, f.attr) : "";
  }
  return row;
}

const MAX_RARE_LATER = 50;

/** The run's tally with this read's left-out leaves: one entry per css and attr (the read that had it most), none a column reads, the 50 most frequent. */
function tally(before: LaterRare[], now: LaterRare[], fields: Field[]): LaterRare[] {
  const attr = (a?: string) => (!a || a === "title" ? "text" : a);
  const cols = new Set(fields.map((f) => `${f.selector?.candidates[0]?.value ?? ":scope"}|${attr(f.attr)}`));
  const by = new Map<string, LaterRare>();
  for (const x of [...before, ...now]) {
    const k = `${x.css}|${attr(x.attr)}`;
    if (cols.has(k)) continue;
    const had = by.get(k);
    by.set(k, !had ? x : x.items > had.items ? { ...x, name: had.name } : had);
  }
  return [...by.values()].sort((a, b) => b.items - a.items).slice(0, MAX_RARE_LATER);
}

/**
 * What each field reads in item; got = what was resolved so far, extended in place (nothing is resolved twice). A grown field (from
 * `late` on) reads nothing where an earlier field reads that element and attr, nor — a leaf column (kinds) — from an element of a kind it
 * was not found on: a positional css that finds another element on a later page reads it into no column.
 */
function cellsOf(item: Element, fields: Field[], late: number, kinds: Record<string, string[]>, got: (Element | null)[]): (Element | null)[] {
  for (let j = got.length; j < fields.length; j++) got.push(fields[j].selector ? resolve(item, fields[j].selector!) : item);
  if (late >= fields.length) return got;
  const seen = new Map<Element, Set<string>>();
  return fields.map((f, j) => {
    const e = got[j];
    if (!e) return null;
    const a = f.attr === "title" ? "text" : f.attr;
    const s = seen.get(e) ?? seen.set(e, new Set()).get(e)!;
    if (j >= late && (s.has(a) || (kinds[f.name] && !kinds[f.name].includes(signature(e))))) return null;
    s.add(a);
    return e;
  });
}

/** The items a read of this run has weighed for growth: a read again of the same page (a poll for the next one) weighs nothing. */
let weighed = new WeakSet<Element>();

/**
 * The rows of the list on the page and — for an automatic list, unless grow is false (a run's first read, which starts the run's
 * weighed items afresh) — the columns it grows when the page holds an item no read of the run has weighed: a series that goes on past
 * its columns (growFields), a leaf that first shows on this page (growLeaves); the caller keeps what the read returns besides the rows
 * for the next read. Grown columns are left out of the rows of items that have nothing in them. Every field is resolved once.
 */
export function readList(doc: Document, list: ConcreteList, grow = true): ListRead {
  if (!grow) weighed = new WeakSet();
  // first candidate match that still holds items: the container may have grown or an earlier look-alike may exist
  for (const c of list.container.candidates)
    for (const el of queryAll(doc, c)) {
      const items = list.deep ? deepItemsOf(el, list.item) : itemsOf(el, list.item);
      if (!items.length) continue;
      if (!list.auto) return { rows: items.map((i) => extractRow(i, list.fields)) };
      const raw = items.map((i) => list.fields.map((f) => (f.selector ? resolve(i, f.selector) : i)));
      const late = list.fields.length - (list.grown ?? 0); // the first grown field
      let kinds = list.kinds ?? {};
      let g: { fields: Field[]; grown: number } = { fields: list.fields, grown: list.grown ?? 0 };
      let cells: (Element | null)[][] | undefined;
      let rare: LaterRare[] = [];
      const declined = new Set(list.declined);
      const fresh = grow && items.some((i) => !weighed.has(i));
      if (fresh) {
        for (const i of items) weighed.add(i);
        const leaves = new Set(Object.keys(kinds));
        const s = growFields(items, list.fields, g.grown, raw, leaves);
        cells = items.map((i, k) => cellsOf(i, s.fields, late, kinds, raw[k]));
        const l = growLeaves(items, s.fields, { grown: s.grown, leaves: leaves.size, declined, covered: s.covered, cells });
        if (l.fields.length > s.fields.length) {
          kinds = { ...kinds, ...l.kinds };
          cells = undefined;
        }
        g = l;
        rare = l.rare;
      }
      const read = cells ?? items.map((i, k) => cellsOf(i, g.fields, late, kinds, raw[k]));
      const grownFields = g.fields.slice(late);
      const rows = items.map((_, k) => {
        const row: Row = {};
        g.fields.forEach((f, j) => {
          const e = read[k][j];
          row[f.name] = e ? readValue(e, f.attr) : "";
        });
        for (const f of grownFields) if (row[f.name] === "") delete row[f.name];
        return row;
      });
      const rareLater = fresh ? tally(list.rareLater ?? [], rare, g.fields) : [];
      return {
        rows,
        ...(g.fields.length > list.fields.length ? { fields: g.fields, grown: g.grown, ...(Object.keys(kinds).length ? { kinds } : {}) } : {}),
        ...(declined.size > (list.declined?.length ?? 0) ? { declined: [...declined] } : {}),
        ...(fresh && (rareLater.length || list.rareLater?.length) ? { rareLater } : {}),
      };
    }
  return { rows: [] };
}

export const extractList = (doc: Document, list: ConcreteList): Row[] => readList(doc, list).rows;
