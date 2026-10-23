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
 * The app router's RSC flight data: the strings of self.__next_f.push([1, "…"]) joined across scripts, then one JSON per
 * "id:json" line. ponytail: an undocumented format read by its shape; text ("id:T…") and module lines are skipped.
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
  return flight.split("\n").flatMap((line) => {
    const m = /^([0-9a-f]+):([[{].*)$/s.exec(line);
    const body = m ? parse(m[2]) : undefined;
    return body === undefined ? [] : [record(`embedded:next_f/${m![1]}`, body)];
  });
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
