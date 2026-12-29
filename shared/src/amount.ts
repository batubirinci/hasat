const CUR = "[$€£¥₺₹]|USD|EUR|GBP|TRY|TL|CHF";
/** A price as shown: currency before or after the digits ("$1,299.99", "1.299,99 TL"). */
export const PRICE = new RegExp(`^(?:${CUR})\\s?\\d[\\d.,\\s]*$|^\\d[\\d.,\\s]*\\s?(?:${CUR})$`, "i");

/**
 * The number in a shown price, with "." as the decimal point ("1.299,99 TL" → "1299.99"); "" without digits.
 * Both separators: the last one is the decimal point. One separator: thousands when it repeats or is followed by exactly 3 digits.
 * ponytail: "1,299" reads as 1299 — currencies with 3 decimals (KWD, BHD) would need the locale.
 */
export function parseAmount(v: string): string {
  const s = v.replace(/[^\d.,]/g, "").replace(/[.,]+$/, "");
  if (!/\d/.test(s)) return "";
  const last = Math.max(s.lastIndexOf("."), s.lastIndexOf(","));
  if (last < 0) return s;
  const both = s.includes(".") && s.includes(",");
  const decimal = both || (s.indexOf(s[last]) === last && s.length - last - 1 !== 3);
  if (!decimal) return s.replace(/[.,]/g, "");
  return `${s.slice(0, last).replace(/[.,]/g, "") || "0"}.${s.slice(last + 1)}`;
}

const CURRENCY_PATTERNS: [RegExp, string][] = [
  [/₺|\b(?:TRY|TL)\b/i, "TRY"],
  [/€|\bEUR\b/i, "EUR"],
  [/US\$|\$|\bUSD\b/i, "USD"],
  [/£|\bGBP\b/i, "GBP"],
  [/¥|\bJPY\b/i, "JPY"],
  [/₹|\bINR\b/i, "INR"],
  [/\bCHF\b/i, "CHF"],
];

/** Extracts a normalized 3-letter ISO currency code from a price or currency string ("1.299,90 TL" → "TRY", "€49,90" → "EUR", "$19.99" → "USD"). */
export function parseCurrency(v: string): string {
  const s = v.trim();
  if (!s) return "";
  for (const [re, code] of CURRENCY_PATTERNS) {
    if (re.test(s)) return code;
  }
  return "";
}

/** Parses a formatted multi-currency price string into `{ amount, currency? }` (e.g. `"1.299,90 TL"` → `{ amount: 1299.9, currency: "TRY" }`). */
export function parsePrice(v: string | number): { amount: number; currency?: string } | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? { amount: v } : undefined;
  const s = v.trim();
  if (!s) return undefined;
  const raw = parseAmount(s);
  if (!raw) return undefined;
  const amount = Number(raw);
  if (!Number.isFinite(amount)) return undefined;
  const currency = parseCurrency(s);
  return currency ? { amount, currency } : { amount };
}

const OUT_OF_STOCK_RE = /\b(?:out\s*of\s*stock|sold\s*out|unavailable|currently\s+unavailable|discontinued|back\s*order(?:ed)?|stokta\s*yok|tükendi|tukendi|mevcut\s*değil|mevcut\s*degil)\b/i;
const IN_STOCK_RE = /\b(?:in\s*stock|limited\s*availability|online\s*only|pre\s*order|available|stokta(?:\s*var)?|mevcut)\b/i;

/** Normalizes schema.org availability URLs and multilingual stock text into a boolean (`true` = in stock, `false` = out of stock, `undefined` = unknown). */
export function parseInStock(v: unknown): boolean | undefined {
  if (typeof v === "boolean") return v;
  if (typeof v !== "string") return undefined;
  const s = v.replace(/^https?:\/\/schema\.org\//i, "").trim();
  if (!s) return undefined;
  if (OUT_OF_STOCK_RE.test(s)) return false;
  if (IN_STOCK_RE.test(s)) return true;
  return undefined;
}
