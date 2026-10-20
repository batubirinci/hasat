import { en, type Key } from "./en";
import { tr } from "./tr";

export type { Key };
export type Lang = "tr" | "en";
export type LangSetting = "auto" | Lang;

const DICTS: Record<Lang, Record<Key, string>> = { tr, en };
let lang: Lang = "en";

/** A pinned setting wins; "auto" (or nothing stored) = Chrome's UI language: Turkish for tr*, English otherwise. */
export const pickLang = (setting: unknown, uiLanguage: string): Lang => (setting === "tr" || setting === "en" ? setting : uiLanguage.toLowerCase().startsWith("tr") ? "tr" : "en");

export function setLang(l: Lang): void {
  lang = l;
  document.documentElement.lang = l;
}

export const num = (n: number): string => new Intl.NumberFormat(lang).format(n);
export const dateTime = (ms: number): string => new Intl.DateTimeFormat(lang, { dateStyle: "short", timeStyle: "short" }).format(ms);
/** A wall-clock time: "08:00" (tr), "08:00 AM" (en). */
export const clock = (h: number, m: number): string => new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit", timeZone: "UTC" }).format(Date.UTC(2023, 0, 1, h, m));
/** A weekday name, 0 = Sunday (7 too); lower case in Turkish, where it sits mid-sentence ("her pazartesi"). */
export function weekday(d: number): string {
  const s = new Intl.DateTimeFormat(lang, { weekday: "long", timeZone: "UTC" }).format(Date.UTC(2023, 0, 1 + (d % 7))); // 1 Jan 2023 was a Sunday
  return lang === "tr" ? s.toLocaleLowerCase("tr") : s;
}
/** "a, b and c" / "a, b ve c". */
export const andList = (items: string[]): string => new Intl.ListFormat(lang, { type: "conjunction" }).format(items);

/**
 * The text for key in the active language. `{name}` is replaced by vars.name (numbers formatted with Intl);
 * `{name, one|other}` picks a plural form with Intl.PluralRules. An unknown variable is left as written.
 */
export function t(key: Key, vars: Record<string, string | number> = {}): string {
  return DICTS[lang][key].replace(/\{(\w+)(?:,\s*([^}]*))?\}/g, (whole, name: string, forms: string | undefined) => {
    const v = vars[name];
    if (v === undefined) return whole;
    if (forms === undefined) return typeof v === "number" ? num(v) : v;
    const [one, other = one] = forms.split("|");
    return new Intl.PluralRules(lang).select(Number(v)) === "one" ? one : other;
  });
}

/** Elapsed seconds as "42 sn" / "3 dk 5 sn" (or "42 s" / "3 min 5 s"). */
export function duration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return s < 60 ? t("time.s", { s }) : t("time.ms", { m: Math.floor(s / 60), s: s % 60 });
}

/** Sets the language from chrome.storage.local `lang`; a later change reloads the page (cheaper than re-rendering every string). */
export async function initLang(): Promise<void> {
  const { lang: setting } = await chrome.storage.local.get("lang");
  setLang(pickLang(setting, chrome.i18n.getUILanguage()));
  chrome.storage.onChanged.addListener((c, area) => {
    if (area === "local" && c.lang && pickLang(c.lang.newValue, chrome.i18n.getUILanguage()) !== lang) location.reload();
  });
}
