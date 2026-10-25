import type { Field, ListSpec, Row } from "@hasat/shared";
import { deepItemsOf, itemsOf } from "./detect";
import { readValue } from "./dom";
import { growFields } from "./fields";
import { queryAll, resolve } from "./selectors";

/** auto: the fields were detected (not given): a read may grow them (readList); grown = how many of the last fields it added in this run. */
export type ConcreteList = ListSpec & { fields: Field[]; auto?: true; grown?: number };

export function extractRow(root: Document | Element, fields: Field[]): Row {
  const row: Row = {};
  for (const f of fields) {
    const el = f.selector ? resolve(root, f.selector) : root.nodeType === 1 ? (root as Element) : null;
    row[f.name] = el ? readValue(el, f.attr) : "";
  }
  return row;
}

/**
 * The rows of the list on the page and — for an automatic list whose items continue a series past its columns (growFields), unless
 * grow is false — the fields grown to hold it (the caller keeps them for the next read) with `grown`, how many of the last fields
 * that is. Those columns are left out of the rows of items that have nothing in them. Every field is resolved once.
 */
export function readList(doc: Document, list: ConcreteList, grow = true): { rows: Row[]; fields?: Field[]; grown?: number } {
  // first candidate match that still holds items: the container may have grown or an earlier look-alike may exist
  for (const c of list.container.candidates)
    for (const el of queryAll(doc, c)) {
      const items = list.deep ? deepItemsOf(el, list.item) : itemsOf(el, list.item);
      if (!items.length) continue;
      if (!list.auto) return { rows: items.map((i) => extractRow(i, list.fields)) };
      const els = items.map((i) => list.fields.map((f) => (f.selector ? resolve(i, f.selector) : i)));
      const g = grow ? growFields(items, list.fields, list.grown ?? 0, els) : { fields: list.fields, grown: list.grown ?? 0 };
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
      return { rows, ...(g.fields.length > list.fields.length ? { fields: g.fields, grown: g.grown } : {}) };
    }
  return { rows: [] };
}

export const extractList = (doc: Document, list: ConcreteList): Row[] => readList(doc, list).rows;
