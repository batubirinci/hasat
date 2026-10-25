// The service worker has no DOMParser, so this is a small XML reader: dependency-free, one pass, no recursion.
// ponytail: no DTD (a custom entity stays as written), no namespace resolution (a prefix stays in the key), no schema.
const TAG = /<(\/?)([^\s/>!?<]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;
const ATTR = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const ENTITY = /&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/g;
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const MAX_DEPTH = 200; // the rest of the pipeline (flatten, JSON.stringify) recurses: a 5000-level document would kill the run
const isChar = (cp: number) => cp === 9 || cp === 10 || cp === 13 || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff); // XML 1.0 Char
const decode = (s: string) =>
  s.replace(ENTITY, (m, dec, hex, name) => {
    if (name) return NAMED[name];
    const cp = dec ? Number(dec) : parseInt(hex, 16);
    return isChar(cp) ? String.fromCodePoint(cp) : m; // &#0;, a lone surrogate, out of range: left as written
  });

type Frame = { name: string; node: Record<string, unknown>; text: string };
const frame = (name: string): Frame => ({ name, node: Object.create(null), text: "" }); // null prototype: a tag named __proto__ or constructor is a key

/**
 * XML (RSS, Atom, any) as plain data: an element is an object; repeated sibling tags make an array; an element with
 * only text is that text (trimmed); attributes are "@name" keys (Atom's <link href=…/> is {"@href": …}); an element
 * with attributes or children and text also has "#text". CDATA is text, entities are decoded once (&amp;amp; → &amp;),
 * comments, processing instructions and DOCTYPE are skipped, prefixes stay in the key ("media:thumbnail"). The result
 * is {rootName: value}. Malformed input throws "malformed XML at offset N" (a document nested deeper than 200 levels too).
 */
export function parseXml(src: string): unknown {
  const fail = (at: number, why = ""): never => {
    throw new Error(`malformed XML at offset ${at}${why}`);
  };
  const find = (what: string, from: number, at = from) => {
    const e = src.indexOf(what, from);
    return e < 0 ? fail(at) : e;
  };
  const stack = [frame("")];
  const close = () => {
    const f = stack.pop() as Frame;
    const text = f.text.trim();
    if (text && Object.keys(f.node).length) f.node["#text"] = text;
    const value = Object.keys(f.node).length ? f.node : text;
    const parent = stack[stack.length - 1].node;
    const prev = parent[f.name];
    parent[f.name] = prev === undefined ? value : Array.isArray(prev) ? (prev.push(value), prev) : [prev, value];
  };
  for (let i = 0; i < src.length; ) {
    const top = stack[stack.length - 1];
    const lt = src.indexOf("<", i);
    const text = src.slice(i, lt < 0 ? undefined : lt);
    if (stack.length === 1 && text.trim()) fail(i + text.length - text.trimStart().length); // text outside the root element
    top.text += decode(text);
    if (lt < 0) break;
    i = lt;
    if (src.startsWith("<!--", i)) i = find("-->", i + 4, i) + 3;
    else if (src.startsWith("<![CDATA[", i)) {
      const e = find("]]>", i + 9, i);
      top.text += src.slice(i + 9, e);
      i = e + 3;
    } else if (src.startsWith("<?", i)) i = find("?>", i + 2, i) + 2;
    else if (src.startsWith("<!", i)) {
      const gt = find(">", i);
      const sub = src.slice(i, gt).indexOf("["); // a DOCTYPE with an internal subset: <!DOCTYPE a [<!ENTITY …>]> (bounded by gt: a search to the end of src made 4 MB of <!x> quadratic)
      i = (sub >= 0 ? find(">", find("]", i + sub, i), i) : gt) + 1;
    } else {
      TAG.lastIndex = i;
      const m = TAG.exec(src);
      if (!m) return fail(i);
      const [all, closing, name, attrs, selfClosing] = m;
      if (closing) {
        if (attrs || selfClosing || top.name !== name) fail(i);
        close();
      } else {
        if (stack.length > MAX_DEPTH) fail(i, ` — nesting deeper than ${MAX_DEPTH} levels`);
        const f = frame(name);
        for (const [, k, dq, sq] of attrs.matchAll(ATTR)) f.node[`@${k}`] = decode(dq ?? sq);
        stack.push(f);
        if (selfClosing) close();
      }
      i += all.length;
    }
  }
  if (stack.length > 1 || !Object.keys(stack[0].node).length) fail(src.length); // an element never closed, or no element at all
  return stack[0].node;
}
