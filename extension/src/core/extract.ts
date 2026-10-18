import type { Field, ListSpec, Row } from "@scraper61/shared";
import { itemsOf } from "./detect";
import { readValue } from "./dom";
import { resolve } from "./selectors";

export type ConcreteList = ListSpec & { fields: Field[] };

export function extractRow(root: Document | Element, fields: Field[]): Row {
  const row: Row = {};
  for (const f of fields) {
    const el = f.selector ? resolve(root, f.selector) : root.nodeType === 1 ? (root as Element) : null;
    row[f.name] = el ? readValue(el, f.attr) : "";
  }
  return row;
}

export function extractList(doc: Document, list: ConcreteList): Row[] {
  const container = resolve(doc, list.container);
  return container ? itemsOf(container, list.item).map((i) => extractRow(i, list.fields)) : [];
}
