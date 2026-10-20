const CUR = "[$€£¥₺₹]|USD|EUR|GBP|TRY|TL";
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
