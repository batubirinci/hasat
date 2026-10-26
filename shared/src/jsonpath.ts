import type { Cell } from "./cell";
import type { Row } from "./index";

/** A column picked from each item by a path: api / json mode fields. */
export type PathField = { name: string; path: string };

export const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** A filter segment: the first item of an array whose value at path equals is. */
export type PathFilter = { path: PathSeg[]; is: string | number };
export type PathSeg = string | number | PathFilter;

// ponytail: a subset of JSONPath — $, .key, ['key'], [n] and [?(@.key == 'text' | number)] (the FIRST item that matches, equality only);
// no .., [*], other filters or functions
// the quoted parts take an escape (\x) or one other character, never a backslash both ways: no exponential backtracking on \\\\…
const SEG = /\.([^.[\]\s]+)|\[(\d+)\]|\[(['"])((?:\\.|(?!\3)[^\\])*)\3\]/y;
const FILTER = /\[\?\(\s*@((?:\.[^.[\]\s()=!]+|\[(['"])(?:\\.|(?!\2)[^\\])*\2\])+)\s*==\s*('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?)\s*\)\]/y;
const BAD_PATH = "use $.a.b, $['a b'], $.a[0] or $.a[?(@.k == 'v')] (the first item whose k is v)";

/** "$.a['b c'][0]" → ["a", "b c", 0]; "[?(@['@type']=='ItemList')]" → {path: ["@type"], is: "ItemList"}; a path without $ is relative to the value ("data.items"). */
export function parsePath(p: string): PathSeg[] {
  const s = p.trim().startsWith("$") ? p.trim() : `$.${p.trim()}`;
  const out: PathSeg[] = [];
  for (let i = 1; i < s.length; ) {
    FILTER.lastIndex = i;
    const f = FILTER.exec(s);
    if (f) {
      i = FILTER.lastIndex; // before the inner parsePath moves it
      out.push({ path: parsePath(`$${f[1]}`), is: literal(f[3]) as string | number });
      continue;
    }
    SEG.lastIndex = i;
    const m = SEG.exec(s);
    if (!m) throw new Error(`bad path ${p} at "${s.slice(i)}": ${BAD_PATH}`);
    out.push(m[1] ?? (m[2] !== undefined ? Number(m[2]) : m[4].replace(/\\(.)/g, "$1")));
    i = SEG.lastIndex;
  }
  return out;
}

export const getAt = (v: unknown, segs: PathSeg[]): unknown =>
  segs.reduce<unknown>(
    (x, k) =>
      typeof k === "object" ? (Array.isArray(x) ? x.find((y) => holds(getAt(y, k.path), "==", k.is)) : undefined) : typeof k === "number" ? (Array.isArray(x) ? x[k] : undefined) : isObj(x) ? x[k] : undefined,
    v,
  );
export const getPath = (v: unknown, path: string): unknown => getAt(v, parsePath(path));

/** A value as a cell: text, numbers, booleans and null as they are; objects and arrays as JSON text; missing = null. */
const cellOf = (v: unknown): Cell => (v === undefined ? null : v === null || typeof v !== "object" ? (v as Cell) : JSON.stringify(v));

// ponytail: four levels keep a typical API flat without a column per leaf of a deep tree; a deeper field comes as JSON text
const MAX_DEPTH = 4;
// ponytail: keys that are ids (numbers, UUIDs, long hex) make a map, not a record; a map keyed by names still opens
const ID_KEY = /^(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,})$/i;
/** An object keyed by ids ({"<provider uuid>": 81.5, …}): one column per key would be a column per id. */
const isMap = (o: Record<string, unknown>) => {
  const keys = Object.keys(o);
  return keys.length > 0 && keys.every((k) => ID_KEY.test(k));
};

/**
 * An item as a row: nested objects open into "a.b.c" columns (four levels), arrays, id-keyed maps and deeper objects
 * become JSON text; strings, numbers, booleans and null keep their type. One argument: it is used as .map(flatten).
 */
export function flatten(item: Record<string, unknown>): Row {
  const row: Row = {};
  const walk = (o: Record<string, unknown>, prefix: string, depth: number) => {
    for (const [k, v] of Object.entries(o)) {
      if (isObj(v) && depth < MAX_DEPTH && !isMap(v)) walk(v, `${prefix}${k}.`, depth + 1);
      else row[prefix + k] = cellOf(v);
    }
  };
  walk(item, "", 1);
  return row;
}

/** The row of an item: the fields' values by path when given (typed, the field order), else the item flattened. */
export function itemRow(item: Record<string, unknown>, fields?: PathField[]): Row {
  if (!fields?.length) return flatten(item);
  return Object.fromEntries(fields.map((f) => [f.name, cellOf(getPath(item, f.path))]));
}

// the path: a [?( … )] segment (spaces and quoted text inside it), a [ that starts no such segment, or any other non-space
const COND = /^\s*(\$(?:\[\?\((?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|[^'"()])*\)\]|\[(?!\?\()|[^\s[])*?)\s*(==|!=|>=|<=|>|<)\s*('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?|true|false|null)\s*$/;
const BAD_FILTER = "use $.path == 'text' | number | true | false | null (also != > >= < <=), joined with &&";

export function literal(s: string): string | number | boolean | null {
  if (s === "true" || s === "false") return s === "true";
  if (s === "null") return null;
  if (/^['"]/.test(s)) return s.slice(1, -1).replace(/\\(.)/g, "$1");
  return Number(s);
}

function holds(v: unknown, op: string, lit: string | number | boolean | null): boolean {
  if (typeof lit === "number") {
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN; // "0.74" from a DOM run counts
    if (Number.isNaN(n)) return op === "!=";
    return op === "==" ? n === lit : op === "!=" ? n !== lit : op === ">" ? n > lit : op === ">=" ? n >= lit : op === "<" ? n < lit : n <= lit;
  }
  const x = v === undefined ? null : v; // a missing field is null
  if (op === "==" || op === "!=") return (x === lit || (typeof lit === "string" && x !== null && typeof x !== "object" && String(x) === lit)) === (op === "==");
  if (typeof x !== "string" || typeof lit !== "string") return false; // order: text with text only (ISO dates work)
  return op === ">" ? x > lit : op === ">=" ? x >= lit : op === "<" ? x < lit : x <= lit;
}

/**
 * "$.model_type == 'llm' && $.price.output < 1" → a test on an item. Numbers compare as numbers, text as text, a
 * missing field is null. ponytail: && only (no ||, no parentheses), and "&&" inside a quoted value splits the filter.
 */
export function parseFilter(expr: string): (item: unknown) => boolean {
  const tests = expr.split("&&").map((c) => {
    const m = COND.exec(c);
    if (!m) throw new Error(`bad filter "${c.trim()}": ${BAD_FILTER}`);
    const segs = parsePath(m[1]);
    const lit = literal(m[3]);
    return (x: unknown) => holds(getAt(x, segs), m[2], lit);
  });
  return (x) => tests.every((t) => t(x));
}
