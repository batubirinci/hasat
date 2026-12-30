import type { Row } from "@hasat/shared";

/** Deterministic, read-only comparison. Only documented identifiers are strong evidence:
 * retail SKU, price, a URL, title alone, or position never authorize an automatic match. */
const aliases = {
  title: ["title", "name", "product", "product name", "product title", "ürün", "ürün adı", "ürün ismi", "başlık"],
  brand: ["brand", "marka", "manufacturer", "üretici"],
  gtin: ["gtin", "gtin8", "gtin12", "gtin13", "gtin14", "ean", "ean13", "upc", "barcode", "barkod"],
  mpn: ["mpn", "manufacturer part number", "üretici parça numarası"],
  color: ["color", "colour", "renk"],
  size: ["size", "beden", "boyut", "numara"],
  capacity: ["capacity", "storage", "storage capacity", "disk capacity", "kapasite", "depolama", "depolama kapasitesi"],
  ram: ["ram", "memory", "system memory", "ram capacity", "bellek", "sistem belleği"],
  pack: ["pack", "pack size", "pack count", "paket adedi", "paket"],
  variant: ["variant", "variation", "varyant"],
  model: ["model", "model number", "model numarası"],
  weight: ["weight", "ağırlık"],
  volume: ["volume", "hacim"],
  material: ["material", "malzeme"],
} as const;
type Field = keyof typeof aliases;
const fields = Object.keys(aliases) as Field[];
const norm = (v: string) => v.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
const column = (v: string) => norm(v.replace(/[_-]/g, " ")).replace(/i\u0307/g, "i");
const lookup = new Map<string, Field>(fields.flatMap((f) => aliases[f].map((k) => [k, f] as [string, Field])));
export const MAX_CATALOG = 5000;
const MAX_PAIRS = 12000;
export type Reason = "gtin" | "maker" | "title";
type Product = {
  raw: Partial<Record<Field, string>>;
  norm: Partial<Record<Field, string>>;
  bad: boolean;
  uncertain: boolean;
  validGtin: string;
  extras: Map<string, string>;
};
const nonIdentity = new Set([
  "price",
  "current price",
  "old price",
  "sale price",
  "list price",
  "member price",
  "unit price",
  "fiyat",
  "güncel fiyat",
  "eski fiyat",
  "indirimli fiyat",
  "satış fiyatı",
  "currency",
  "para birimi",
  "url",
  "link",
  "product url",
  "ürün bağlantısı",
  "sku",
  "seller sku",
  "seller",
  "satıcı",
  "retailer",
  "stock",
  "availability",
  "stok",
  "stock count",
  "stock status",
  "stok durumu",
]);
// A number with its heading unit is a quantity. Never strip GB/TB or infer RAM from disk capacity.
const unitHeader =
  /^(.*?)\s*(?:\((kg|g|mg|ml|l|oz|lb|mm|cm|m|in|kb|mb|gb|tb|kib|mib|gib|tib)\)|\[(kg|g|mg|ml|l|oz|lb|mm|cm|m|in|kb|mb|gb|tb|kib|mib|gib|tib)\]|\s+(kg|g|mg|ml|l|oz|lb|mm|cm|m|in|kb|mb|gb|tb|kib|mib|gib|tib))$/u;
const placeholder = (s: string) =>
  !/[\p{L}\p{N}]/u.test(s) ||
  /^0+$/u.test(s) ||
  /^(?:n\/?a|unknown|none|null|yok|bilinmiyor|not (?:available|applicable|specified)|undefined|tbd)$/iu.test(s);
const variants: Field[] = ["color", "size", "capacity", "ram", "pack", "variant", "model", "weight", "volume", "material"];
/** GS1 modulo-10 check plus length; do not discard initial zeros. */
function gtin(s: string) {
  if (!/^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(s) || /^0+$/.test(s)) return "";
  let sum = 0;
  for (let i = s.length - 2, m = 3; i >= 0; i--, m = 4 - m) sum += Number(s[i]) * m;
  return (10 - (sum % 10)) % 10 === Number(s.at(-1)) ? s.padStart(14, "0") : "";
}
function product(row: Row): Product {
  const p: Product = { raw: {}, norm: {}, bad: false, uncertain: false, validGtin: "", extras: new Map() };
  for (const [key, v] of Object.entries(row)) {
    if (v == null || v === "") continue;
    const heading = column(key),
      suffix = heading.match(unitHeader),
      base = suffix?.[1]?.trim();
    const dimensional = base ? lookup.get(base) : undefined;
    const f = lookup.get(heading) ?? (dimensional && variants.includes(dimensional) ? dimensional : undefined);
    const unit = f && suffix && variants.includes(f) ? suffix[2] || suffix[3] || suffix[4] : "";
    // A JSON number may already have rounded two distinct long identifiers into the same Number.
    // Preserve long digit strings verbatim, never infer identity from an unrepresentable numeric ID.
    if (
      typeof v === "number" &&
      (!Number.isFinite(v) ||
        Math.abs(v) > Number.MAX_SAFE_INTEGER ||
        (f && ["mpn", "brand", "gtin", "model", "title"].includes(f) && !Number.isSafeInteger(v)))
    ) {
      if (f) p.bad = true;
      else if (!nonIdentity.has(heading)) p.uncertain = true;
      continue;
    }
    let raw = String(v).trim();
    if (!raw) continue;
    if (!f) {
      if (nonIdentity.has(heading)) continue;
      // Unknown columns are NOT assumed harmless. Compare bounded literal, typed values (not fuzzy
      // normalization); a different, missing or unrepresentable value disables automatic identity.
      // These values are never exported as evidence.
      if (p.extras.size >= 40 || key.length > 100 || raw.length > 350) {
        p.uncertain = true;
        continue;
      }
      const exactKey = key.normalize("NFC"),
        val = JSON.stringify([typeof v, v]);
      if (p.extras.has(exactKey) && p.extras.get(exactKey) !== val) p.uncertain = true;
      p.extras.set(exactKey, val);
      continue;
    }
    if (typeof v === "boolean") {
      p.bad = true;
      continue;
    } // a boolean cannot substantiate size, identifier, brand, etc.
    if (placeholder(raw)) {
      p.uncertain = true;
      continue;
    }
    if (unit) raw = raw + " " + unit;
    if (raw.length > 350) {
      p.bad = true;
      continue;
    } // don't manufacture equality by truncating evidence
    let n = f === "mpn" ? raw.normalize("NFC") : norm(raw);
    if (f === "gtin") {
      const checked = typeof v === "string" ? gtin(raw) : "";
      n = checked || raw;
      p.validGtin = checked;
      if (!checked) p.bad = true;
    }
    if (p.norm[f] !== undefined && p.norm[f] !== n) p.bad = true;
    p.norm[f] = n;
    p.raw[f] = raw;
  }
  return p;
}
type Pair = { a: number; b: number; kind: "auto" | "review"; reason: Reason; checkFields?: boolean };
export type Comparison = { left: Product[]; right: Product[]; pairs: Pair[] };
export type Decisions = Record<string, "accept" | "reject" | undefined>;
export const pairId = (p: Pick<Pair, "a" | "b">) => p.a + ":" + p.b;
const compound = (a?: string, b?: string) => (a && b ? JSON.stringify([a, b]) : "");
function keys(p: Product): string[] {
  const a = p.norm;
  return [
    ...(p.validGtin ? ["g" + p.validGtin] : []),
    ...(a.brand && a.mpn ? ["m" + compound(a.brand, a.mpn)] : []),
    ...(a.title ? ["t" + a.title] : []),
  ];
}
function classify(a: Product, b: Product): Pick<Pair, "kind" | "reason" | "checkFields"> | undefined {
  const l = a.norm,
    r = b.norm;
  if (a.bad || b.bad) return; // ambiguous aliases, malformed IDs or oversized identity fields are not trustworthy
  const conflicts = (f: Field) => l[f] && r[f] && l[f] !== r[f];
  if ((["gtin", "brand", "mpn", ...variants] as Field[]).some(conflicts)) return;
  const reason: Reason | undefined =
    a.validGtin && a.validGtin === b.validGtin
      ? "gtin"
      : l.brand && l.brand === r.brand && l.mpn && l.mpn === r.mpn
        ? "maker"
        : l.title && l.title === r.title
          ? "title"
          : undefined;
  if (!reason) return;
  const aligned =
    variants.every((f) => l[f] === r[f]) &&
    !a.uncertain &&
    !b.uncertain &&
    a.extras.size === b.extras.size &&
    Array.from(a.extras).every(([k, v]) => b.extras.get(k) === v);
  return {
    reason,
    checkFields: !aligned,
    kind: reason !== "title" && aligned && !!l.title && l.title === r.title ? "auto" : "review",
  };
}
export function matchCatalogs(leftRows: Row[], rightRows: Row[]): Comparison {
  if (leftRows.length > MAX_CATALOG || rightRows.length > MAX_CATALOG) throw new RangeError("catalog-limit");
  const left = leftRows.map(product),
    right = rightRows.map(product),
    ix = new Map<string, number[]>();
  right.forEach((p, b) => {
    if (!p.bad)
      for (const k of keys(p)) {
        if (!ix.has(k)) ix.set(k, []);
        ix.get(k)!.push(b);
      }
  });
  const lcounts = new Map<string, number>();
  for (const p of left) for (const k of keys(p)) lcounts.set(k, (lcounts.get(k) ?? 0) + 1);
  const rcounts = new Map<string, number>();
  for (const p of right) for (const k of keys(p)) rcounts.set(k, (rcounts.get(k) ?? 0) + 1);
  const pairs: Pair[] = [];
  let tested = 0;
  const lc = left.map(() => 0),
    rc = right.map(() => 0);
  left.forEach((p, a) => {
    if (p.bad) return;
    const candidates = new Set(keys(p).flatMap((k) => ix.get(k) || []));
    tested += candidates.size;
    if (tested > MAX_PAIRS) throw new RangeError("catalog-limit"); // explicit refusal; no invisible partial export
    for (const b of candidates) {
      const c = classify(p, right[b]);
      if (!c) continue;
      pairs.push({ a, b, ...c });
      lc[a]++;
      rc[b]++;
    }
  });
  // Numerical tie-breakers are never evidence. Any competition on either side requires a human.
  for (const p of pairs) {
    const a = left[p.a],
      key = p.reason === "gtin" ? "g" + a.validGtin : "m" + compound(a.norm.brand, a.norm.mpn);
    if (lc[p.a] !== 1 || rc[p.b] !== 1 || lcounts.get(key) !== 1 || rcounts.get(key) !== 1) p.kind = "review";
  }
  return { left, right, pairs };
}
export function decisionRows(c: Comparison, d: Decisions) {
  const left = new Set<number>(),
    right = new Set<number>();
  return c.pairs
    .filter((p) => p.kind === "auto" || d[pairId(p)] === "accept")
    .map((p) => {
      if (left.has(p.a) || right.has(p.b)) throw new Error("duplicate-decision");
      left.add(p.a);
      right.add(p.b);
      return {
        left_row: p.a + 1,
        right_row: p.b + 1,
        left_name: c.left[p.a].raw.title ?? "",
        right_name: c.right[p.b].raw.title ?? "",
        decision: p.kind === "auto" ? "auto" : "confirmed",
        evidence: p.reason,
        left_evidence: evidenceText(c.left[p.a]),
        right_evidence: evidenceText(c.right[p.b]),
      };
    });
}
export const evidenceText = (p: Product) =>
  fields
    .filter((f) => f !== "title" && p.raw[f])
    .map((f) => f + ": " + p.raw[f])
    .join(" · ");
