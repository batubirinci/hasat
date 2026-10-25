import { getPath, isObj } from "@hasat/shared";
import { findItemsPath, type NetRecord } from "./netapi";
import { MAX_BODY } from "./nethook";

const parse = (text: string | null | undefined): unknown => {
  if (!text || text.length > MAX_BODY) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined; // broken blocks are common: skip them
  }
};
const record = (url: string, body: unknown): NetRecord => ({ url, method: "EMBED", status: 200, body });

/**
 * The app router's RSC flight data: the strings of self.__next_f.push([1, "…"]) joined across scripts, then its rows —
 * "id:json\n", or "id:T<hex byte length>,<text>" with no newline after it (text rows are skipped by their length). A row
 * whose list has 3+ items is a record. ponytail: an undocumented format read by its shape; module rows (I, HL…) are skipped.
 */
function nextFlight(doc: Document): NetRecord[] {
  let flight = "";
  for (const s of doc.querySelectorAll("script:not([src])")) {
    const t = s.textContent ?? "";
    const at = t.indexOf("__next_f.push(");
    if (at < 0) continue;
    const a = parse(t.slice(at + "__next_f.push(".length, t.lastIndexOf(")"))); // one push per script, as Next writes them
    if (Array.isArray(a) && a[0] === 1 && typeof a[1] === "string") flight += a[1];
  }
  const b = new TextEncoder().encode(flight);
  const text = new TextDecoder();
  const out: NetRecord[] = [];
  const nextLine = (from: number) => {
    const nl = b.indexOf(0x0a, from);
    return nl < 0 ? b.length : nl + 1;
  };
  for (let p = 0; p < b.length; ) {
    const w = b.subarray(p, p + 9).indexOf(0x3a); // a row id is short hex: look for its colon nowhere else
    const colon = w < 0 ? -1 : p + w;
    const id = colon < 0 ? "" : text.decode(b.subarray(p, colon));
    if (!/^[0-9a-f]+$/.test(id)) {
      p = nextLine(p); // not a row start
      continue;
    }
    if (b[colon + 1] === 0x54) {
      // T: text of a given byte length, no newline after it
      const c = b.subarray(colon + 2, colon + 11).indexOf(0x2c);
      const n = c < 0 ? NaN : parseInt(text.decode(b.subarray(colon + 2, colon + 2 + c)), 16);
      p = n >= 0 ? colon + 3 + c + n : nextLine(colon); // a broken length: the row is lost, the next line is not
      continue;
    }
    const nl = b.indexOf(0x0a, colon);
    const end = nl < 0 ? b.length : nl;
    const row = text.decode(b.subarray(colon + 1, end));
    p = end + 1;
    const body = /^[[{]/.test(row) ? parse(row) : undefined;
    const path = body === undefined ? null : findItemsPath(body);
    if (path && (getPath(body, path) as unknown[]).filter(isObj).length >= 3) out.push(record(`embedded:next_f/${id}`, body));
  }
  return out;
}

/**
 * The data a server-rendered page carries for its scripts: __NEXT_DATA__, the RSC flight data, other
 * <script type="application/json"> blocks (Nuxt's __NUXT_DATA__…) and JSON-LD — each one that holds a list of objects, as
 * a record capture_api and mode api read like a fetched response (url_pattern "embedded:…"); a block seen before is left out.
 */
export function embeddedRecords(doc: Document): NetRecord[] {
  const out: NetRecord[] = [];
  doc.querySelectorAll('script[type="application/json"]').forEach((s, i) => {
    const body = parse(s.textContent);
    if (body !== undefined) out.push(record(s.id === "__NEXT_DATA__" ? "embedded:next_data" : `embedded:json/${s.id || i}`, body));
  });
  out.push(...nextFlight(doc));
  doc.querySelectorAll('script[type="application/ld+json"]').forEach((s, i) => {
    const body = parse(s.textContent);
    if (body !== undefined) out.push(record(`embedded:ld_json/${i}`, body));
  });
  const seen = new Set<string>(); // a page may carry the same JSON-LD block twice
  return out.filter((r) => {
    const k = JSON.stringify(r.body);
    if (findItemsPath(r.body) === null || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** The embedded list with the most items, for a hint on an empty page row; undefined when the page embeds none. */
export function embeddedHint(doc: Document): { url_pattern: string; items_path: string; count: number } | undefined {
  let best: { url_pattern: string; items_path: string; count: number } | undefined;
  for (const r of embeddedRecords(doc)) {
    const path = findItemsPath(r.body)!;
    const count = (getPath(r.body, path) as unknown[]).filter(isObj).length;
    if (!best || count > best.count) best = { url_pattern: r.url, items_path: path, count };
  }
  return best;
}
