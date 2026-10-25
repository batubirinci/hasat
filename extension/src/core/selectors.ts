import type { SelectorCandidate, SelectorSet } from "@hasat/shared";
import { norm } from "./dom";

const IDENT = /^[a-zA-Z][\w-]*$/;
// hashed / generated names: long digit runs, CSS-in-JS prefixes, long upper/digit runs,
// styled-components hashes (5-8 letters, 2+ capitals and a lowercase; Price/isActive stay) and CSS-module suffixes (__ + hash with a digit or capital; plain BEM __element stays)
// ponytail: a hash with a single capital slips through; a real two-capital name ("getURLs") is dropped — acceptable
const UNSTABLE = /\d{3,}|^css-|^sc-|^jsx-|[A-Z0-9]{6,}|^(?=(?:.*[A-Z]){2})(?=.*[a-z])[a-zA-Z]{5,8}$|__(?=\w*[\dA-Z])\w{4,}/;

export function stableClasses(el: Element): string[] {
  return [...el.classList].filter((c) => IDENT.test(c) && !UNSTABLE.test(c)).sort();
}

/**
 * The type selector of el: its local name, case kept and escaped. "media:thumbnail" is local name "thumbnail" in an XML feed (and
 * a media\:thumbnail element in an HTML parse of one); "pubDate" matches only as written; a bare colon is no selector.
 */
export const tagOf = (el: Element): string => el.localName.replace(/[^\w-]/gu, "\\$&");

export function signature(el: Element): string {
  return [tagOf(el), ...stableClasses(el)].join(".");
}

function step(el: Element, withId: boolean): string {
  // ids are per-item in lists, so relative selectors (root is an Element) never use them
  if (withId && el.id && IDENT.test(el.id) && !UNSTABLE.test(el.id)) return `#${el.id}`;
  return tagOf(el) + stableClasses(el).map((c) => `.${c}`).join("");
}

function first(root: Document | Element, sel: string): Element | null {
  try {
    return root.querySelector(sel);
  } catch {
    return null;
  }
}

/** Shortest ancestor chain whose first match under root is el; null if none within 6 steps. */
export function semanticCss(el: Element, root: Document | Element): string | null {
  const parts: string[] = [];
  for (let cur: Element | null = el; cur && cur !== root && cur.tagName !== "HTML" && parts.length < 6; cur = cur.parentElement) {
    if (clashes(cur)) return null; // a bare type selector would also match the look-alike under another prefix
    parts.unshift(step(cur, root.nodeType === 9));
    const sel = parts.join(" > ");
    if (first(root, sel) === el) return sel;
  }
  return null;
}

/**
 * A sibling with the same local name under another prefix (<media:title> beside <title>): the type selector matches both and so
 * does :nth-of-type, which counts by expanded name, not by the qualified name el.tagName carries.
 */
const clashes = (el: Element) => [...(el.parentElement?.children ?? [])].some((s) => s !== el && s.localName === el.localName && s.tagName !== el.tagName);

/** classed: the classes to name in the step of an element (a.tag:nth-of-type(5)), so the position only matches an element of that kind. */
export function nthCss(el: Element, root: Document | Element, classed: Map<Element, string[]> = new Map()): string {
  const parts: string[] = [];
  for (let cur: Element | null = el; cur && cur !== root && cur.tagName !== "HTML"; cur = cur.parentElement) {
    const node = cur;
    const sibs = node.parentElement ? [...node.parentElement.children] : [node];
    // ponytail: with a prefix clash the only exact index is the position among all siblings; it shifts if an item lacks an earlier element
    const kind = clashes(node) ? "child" : "of-type";
    const pool = kind === "child" ? sibs : sibs.filter((c) => c.tagName === node.tagName);
    const classes = (classed.get(node) ?? []).map((c) => `.${c}`).join("");
    parts.unshift(`${tagOf(node)}${classes}:nth-${kind}(${pool.indexOf(node) + 1})`);
  }
  return (root.nodeType === 1 ? ":scope > " : "") + parts.join(" > ");
}

export function xpath(el: Element): string {
  const parts: string[] = [];
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    const node = cur;
    const tag = node.tagName.toLowerCase();
    const same = node.parentElement ? [...node.parentElement.children].filter((c) => c.tagName === node.tagName) : [node];
    parts.unshift(same.length > 1 ? `${tag}[${same.indexOf(node) + 1}]` : tag);
  }
  return "/" + parts.join("/");
}

export function relSelector(el: Element, root: Element): string {
  return semanticCss(el, root) ?? nthCss(el, root);
}

const cssString = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\A ")}"`;

function xpathLiteral(s: string): string {
  if (!s.includes('"')) return `"${s}"`;
  if (!s.includes("'")) return `'${s}'`;
  return `concat(${s.split('"').map((p) => `"${p}"`).join(`, '"', `)})`;
}

function buttonCandidates(el: Element): SelectorCandidate[] {
  const tag = el.tagName.toLowerCase();
  const out: SelectorCandidate[] = [];
  const text = norm(el.textContent);
  if (text && text.length <= 40) out.push({ type: "xpath", value: `//${tag}[normalize-space(translate(string(),'\u00a0',' '))=${xpathLiteral(text)}]` });
  const aria = el.getAttribute("aria-label");
  if (aria) out.push({ type: "css", value: `${tag}[aria-label=${cssString(aria)}]` });
  if (el.getAttribute("rel") === "next") out.push({ type: "css", value: `${tag}[rel="next"]` });
  return out;
}

export function selectorSetFor(el: Element, opts: { button?: boolean } = {}): SelectorSet {
  const doc = el.ownerDocument;
  const all: SelectorCandidate[] = opts.button ? buttonCandidates(el) : [];
  const sem = semanticCss(el, doc);
  if (sem) all.push({ type: "css", value: sem });
  all.push({ type: "xpath", value: xpath(el) }, { type: "css", value: nthCss(el, doc) });
  const seen = new Set<string>();
  const candidates = all.filter((c) => {
    const k = c.type + "\u0000" + c.value;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { candidates, byteSize: el.outerHTML.length, ...(opts.button ? { text: norm(el.textContent) } : {}) };
}

/**
 * `+N css`, a css that starts at a row group's other rows (see rowGroupSpan): the Nth following sibling of the item, then `css`
 * inside it; `+1 :scope` is that sibling itself. `+N(sig) css` also names the kind of row it was found on, as signature() prints it
 * (tag.class.class): the field reads nothing from a row of another kind. A plain css never starts with a `+`, so no valid selector
 * is read differently.
 */
export const hopOf = (css: string): { hop: number; sig?: string; css: string } | null => {
  const m = /^\+(\d+)(?:\(([^()\s]+)\))?\s+(\S[\s\S]*)$/.exec(css);
  return m ? { hop: Number(m[1]), ...(m[2] ? { sig: m[2] } : {}), css: m[3].trim() } : null;
};

/** A signature as a selector reads it: the tag in lower case, the classes in order (a hand-written +1(TR.b.a) is +1(tr.a.b)). */
const normSig = (sig: string) => {
  const [tag, ...classes] = sig.split(".");
  return [tag.toLowerCase(), ...classes.sort()].join(".");
};

/**
 * Whether `a` is another record of the kind `b` heads: the same tag, and — when b has stable classes — one of them (a head with a
 * class more, tr.athing.submission.promoted, is still a head). A classless head is matched by every sibling of its tag, classed or not.
 */
export function sameKind(a: Element, b: Element): boolean {
  if (a.localName !== b.localName) return false;
  const cb = stableClasses(b);
  return cb.length === 0 || stableClasses(a).some((c) => cb.includes(c));
}

export function queryAll(root: Document | Element, c: SelectorCandidate): Element[] {
  try {
    if (c.type === "css") {
      const h = hopOf(c.value);
      if (!h) return [...root.querySelectorAll(c.value)];
      if (root.nodeType !== 1) return []; // a hop starts from an item
      let row = root as Element;
      if (h.hop === 0 && h.sig !== undefined && normSig(signature(row)) !== normSig(h.sig)) return []; // no hop, but the kind it names
      for (let i = 1; i <= h.hop; i++) {
        const next = row.nextElementSibling;
        if (!next) return [];
        // on the way (and at the Nth row when no kind is given) a row of the item's own kind is the next record: what this record lacks
        // reads empty; the Nth row must be the kind the field was found on, or it is empty too
        if (i < h.hop || h.sig === undefined ? sameKind(next, root as Element) : normSig(signature(next)) !== normSig(h.sig)) return [];
        row = next;
      }
      return h.css === ":scope" ? [row] : [...row.querySelectorAll(h.css)];
    }
    const doc = (root.ownerDocument ?? root) as Document;
    const r = doc.evaluate(c.value, root, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
    const out: Element[] = [];
    for (let i = 0; i < r.snapshotLength; i++) {
      const n = r.snapshotItem(i);
      if (n && n.nodeType === 1) out.push(n as Element);
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * First candidate whose byteSize (±25%) and text (buttons) agree wins.
 * Lenient mode falls back to the first candidate that matched anything; strict mode returns null instead.
 */
export function resolve(root: Document | Element, set: SelectorSet, opts: { strict?: boolean } = {}): Element | null {
  let fallback: Element | null = null;
  for (const c of set.candidates) {
    const el = queryAll(root, c)[0];
    if (!el) continue;
    const ratio = set.byteSize ? el.outerHTML.length / set.byteSize : 1;
    const sizeOk = ratio >= 0.75 && ratio <= 1.25;
    // ponytail: exact text match; buttons with live counters ("Load more (24)") end pagination early — relax if that shows up
    const textOk = set.text === undefined || norm(el.textContent) === set.text;
    if (sizeOk && textOk) return el;
    if (!opts.strict) fallback ??= el;
  }
  return fallback;
}
