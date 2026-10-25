import type { Field, ListSpec, RareField, Row } from "@hasat/shared";
import { deepItemsOf, itemsOf } from "./detect";
import { readValue } from "./dom";
import { growFields, growLeaves } from "./fields";
import { queryAll, resolve } from "./selectors";

/**
 * auto: the fields were detected (not given): a read may grow them (readList); grown = how many of the last fields it added in this run;
 * declined = the css of what a cap or a css that reads another element left out, never added in this run; rareLater = the leaves of the
 * pages after the first that are no column (as fields_rare: name, css, attr, items = the most items one read's sample had it in).
 */
export type ConcreteList = ListSpec & { fields: Field[]; auto?: true; grown?: number; declined?: string[]; rareLater?: RareField[] };
/** A read of a list: its rows, and what the next read goes on with (the caller puts it on the list). */
export type ListRead = { rows: Row[]; fields?: Field[]; grown?: number; declined?: string[]; rareLater?: RareField[] };

export function extractRow(root: Document | Element, fields: Field[]): Row {
  const row: Row = {};
  for (const f of fields) {
    const el = f.selector ? resolve(root, f.selector) : root.nodeType === 1 ? (root as Element) : null;
    row[f.name] = el ? readValue(el, f.attr) : "";
  }
  return row;
}

const MAX_RARE_LATER = 50;

/** The run's tally with this read's left-out leaves: one entry per css and attr (the most items), none a column reads, the 50 most frequent. */
function tally(before: RareField[], now: RareField[], fields: Field[]): RareField[] {
  const attr = (a?: string) => (!a || a === "title" ? "text" : a);
  const cols = new Set(fields.map((f) => `${f.selector?.candidates[0]?.value ?? ":scope"}|${attr(f.attr)}`));
  const by = new Map<string, RareField>();
  for (const x of [...before, ...now]) {
    const k = `${x.css}|${attr(x.attr)}`;
    if (cols.has(k)) continue;
    const had = by.get(k);
    by.set(k, had ? { ...had, items: Math.max(had.items, x.items) } : x);
  }
  return [...by.values()].sort((a, b) => b.items - a.items).slice(0, MAX_RARE_LATER);
}

/**
 * The rows of the list on the page and — for an automatic list, unless grow is false (a run's first read) — the columns it grows: a
 * series that goes on past its columns (growFields), a leaf that first shows on this page (growLeaves); the caller keeps what the read
 * returns besides the rows for the next read. Grown columns are left out of the rows of items that have nothing in them. Every field is
 * resolved once.
 */
export function readList(doc: Document, list: ConcreteList, grow = true): ListRead {
  // first candidate match that still holds items: the container may have grown or an earlier look-alike may exist
  for (const c of list.container.candidates)
    for (const el of queryAll(doc, c)) {
      const items = list.deep ? deepItemsOf(el, list.item) : itemsOf(el, list.item);
      if (!items.length) continue;
      if (!list.auto) return { rows: items.map((i) => extractRow(i, list.fields)) };
      const els = items.map((i) => list.fields.map((f) => (f.selector ? resolve(i, f.selector) : i)));
      const start = list.grown ?? 0;
      const declined = new Set(list.declined);
      const s = grow ? growFields(items, list.fields, start, els, declined) : { fields: list.fields, grown: start };
      const g = grow ? growLeaves(items, s.fields, s.grown, start, declined, els) : { ...s, rare: [] };
      const late = g.fields.slice(Math.max(0, g.fields.length - g.grown));
      const rows = items.map((i, k) => {
        const row: Row = {};
        g.fields.forEach((f, j) => {
          const e = j < els[k].length ? els[k][j] : f.selector ? resolve(i, f.selector) : i;
          row[f.name] = e ? readValue(e, f.attr) : "";
        });
        for (const f of late) if (row[f.name] === "") delete row[f.name];
        return row;
      });
      const rareLater = grow ? tally(list.rareLater ?? [], g.rare, g.fields) : [];
      return {
        rows,
        ...(g.fields.length > list.fields.length ? { fields: g.fields, grown: g.grown } : {}),
        ...(declined.size > (list.declined?.length ?? 0) ? { declined: [...declined] } : {}),
        ...(grow && (rareLater.length || list.rareLater?.length) ? { rareLater } : {}),
      };
    }
  return { rows: [] };
}

export const extractList = (doc: Document, list: ConcreteList): Row[] => readList(doc, list).rows;
