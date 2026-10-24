import type { Field, ListSpec, Row } from "@hasat/shared";
import { deepItemsOf, itemsOf } from "./detect";
import { readValue } from "./dom";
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

export function extractList(doc: Document, list: ConcreteList): Row[] {
  // first candidate match that still holds items: the container may have grown or an earlier look-alike may exist
  for (const c of list.container.candidates)
    for (const el of queryAll(doc, c)) {
      const items = list.deep ? deepItemsOf(el, list.item) : itemsOf(el, list.item);
      if (items.length) return items.map((i) => extractRow(i, list.fields));
    }
  return [];
}
