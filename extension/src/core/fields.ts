import type { CssField, Field, FieldType } from "@hasat/shared";
import { norm, readValue } from "./dom";
import { relSelector, selectorSetFor, stableClasses } from "./selectors";
import { columnType, valueType } from "./valuetype";

const VOCAB = ["price", "title", "name", "rating", "review", "reviews", "description", "date", "time", "author", "category", "brand", "image", "link", "url", "sku", "stock", "discount", "address", "phone", "email", "location", "company", "tag", "status", "count", "id"];
const TYPE_NAMES: Partial<Record<FieldType, string>> = { price: "price", date: "date", email: "email", phone: "phone", number: "number", link: "url", image: "image" };
const SKIP = "script,style,noscript,template,svg";

export const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").toLowerCase();
const tokens = (s: string) => s.toLowerCase().split(/[-_]/);

function baseName(el: Element): string | null {
  const prop = el.getAttribute("itemprop");
  if (prop && !el.hasAttribute("itemscope")) return snake(prop); // itemprop + itemscope names a nested object (offers), not this value
  for (const c of stableClasses(el)) {
    const t = tokens(c);
    const i = t.findIndex((x) => VOCAB.includes(x));
    if (i >= 0) return t.slice(i).join("_");
  }
  return null;
}

export function nameFor(el: Element, attr: string, type: FieldType): string {
  if (attr.startsWith("data-")) return snake(attr.slice(5));
  const base = baseName(el);
  if (attr === "href") return base && base !== "url" ? `${base}_url` : "url";
  if (attr === "src") return base ?? "image";
  return base ?? TYPE_NAMES[type] ?? snake(el.prefix ? `${el.prefix}_${el.localName}` : el.localName); // media:title is media_title, as in an HTML parse of the feed; title stays the real <title>
}

export function unique(name: string, used: Set<string>): string {
  let n = name;
  for (let i = 2; used.has(n); i++) n = `${name}_${i}`;
  used.add(n);
  return n;
}

function dataAttr(el: Element): string | null {
  for (const a of el.attributes) {
    if (a.name.startsWith("data-") && a.value.trim() && tokens(a.name.slice(5)).some((t) => VOCAB.includes(t))) return a.name;
  }
  return null;
}

const ownText = (el: Element) => [...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? "").trim() !== "");

type Leaf = { key: string; el: Element; attr: string };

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

function leaves(item: Element): Leaf[] {
  const out: Leaf[] = [];
  for (const el of [item, ...item.querySelectorAll("*")]) {
    if (el.closest(SKIP)) continue;
    const rel = el === item ? "" : relSelector(el, item);
    const add = (attr: string) => out.push({ key: `${rel}|${attr}`, el, attr });
    const d = dataAttr(el);
    if (d) add(d);
    if (ownText(el)) add("text");
    if (el.tagName === "A" && el.getAttribute("href")) add("href");
    if (el.tagName === "IMG") add("src");
  }
  return out;
}

/** Fields present in ≥20% of (up to 50) items, in first-seen order. */
export function autoFields(items: Element[]): Field[] {
  const sample = items.slice(0, 50);
  const order: string[] = [];
  const hits = new Map<string, Leaf[]>();
  for (const it of sample) {
    for (const l of leaves(it)) {
      if (!hits.has(l.key)) {
        hits.set(l.key, []);
        order.push(l.key);
      }
      hits.get(l.key)!.push(l);
    }
  }
  const minHits = Math.max(1, Math.ceil(sample.length * 0.2));
  const used = new Set<string>();
  const fields: Field[] = [];
  for (const key of order) {
    const ls = hits.get(key)!;
    if (ls.length < minHits) continue;
    const el = ls[0].el;
    const attr = ls[0].attr === "text" ? untruncated(ls) : ls[0].attr;
    const rel = key.slice(0, key.lastIndexOf("|"));
    const type: FieldType = attr === "src" ? "image" : attr === "href" ? "link" : columnType(ls.map((l) => readValue(l.el, attr)));
    fields.push({ name: unique(nameFor(el, attr, type), used), selector: rel ? { candidates: [{ type: "css", value: rel }] } : null, attr, type });
  }
  return fields;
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

/** Throws for a css selector that does not parse (agent-supplied fields), instead of yielding a silently empty column. */
export function checkCss(fields: Field[]): void {
  const probe = document.createDocumentFragment();
  for (const f of fields)
    for (const c of f.selector?.candidates ?? []) {
      if (c.type !== "css") continue;
      try {
        probe.querySelector(c.value);
      } catch {
        throw new Error(`invalid css for field ${f.name}: ${c.value}`);
      }
    }
}

/** Fields given as plain CSS (MCP agents): relative to the list item, or to the document on detail pages. */
export function cssFields(specs: CssField[]): Field[] {
  return specs.map((s) => ({ name: s.name, selector: { candidates: [{ type: "css", value: s.css }] }, attr: s.attr ?? "text", type: "text" }));
}
