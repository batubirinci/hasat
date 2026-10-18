import type { FieldType } from "@scraper61/shared";

const CUR = "[$€£¥₺₹]|USD|EUR|GBP|TRY|TL";
const PRICE = new RegExp(`^(?:${CUR})\\s?\\d[\\d.,\\s]*$|^\\d[\\d.,\\s]*\\s?(?:${CUR})$`, "i");
const EMAIL = /^[\w.%+-]+@[\w.-]+\.[a-z]{2,}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+Z?)?$|^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$|^[A-Z][a-z]{2,8}\.? \d{1,2},? \d{4}$|^\d{1,2} [A-Z][a-z]{2,8}\.? \d{4}$/;
const NUMBER = /^[-+]?\d[\d.,]*%?$/;
const PHONE = /^\+?\(?\d[\d\s().-]{5,18}\d$/;

/** null = plain text. Order matters: dates look like numbers, numbers look like phones. */
export function valueType(v: string): FieldType | null {
  const s = v.trim();
  if (!s) return null;
  if (PRICE.test(s)) return "price";
  if (EMAIL.test(s)) return "email";
  if (DATE.test(s)) return "date";
  if (NUMBER.test(s)) return "number";
  const digits = s.replace(/\D/g, "").length;
  if (PHONE.test(s) && digits >= 7 && digits <= 15) return "phone";
  return null;
}

export function columnType(values: string[]): FieldType {
  const counts = new Map<FieldType, number>();
  let n = 0;
  for (const v of values) {
    if (!v.trim()) continue;
    n++;
    const t = valueType(v) ?? "text";
    counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  for (const [t, c] of counts) if (t !== "text" && c / n >= 0.8) return t;
  return "text";
}
