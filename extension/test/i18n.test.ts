import { afterEach, describe, expect, it } from "vitest";
import { duration, num, pickLang, setLang, t } from "../src/ui/i18n";
import { en } from "../src/ui/i18n/en";
import { tr } from "../src/ui/i18n/tr";

const vars = (s: string) => [...s.matchAll(/\{(\w+)/g)].map((m) => m[1]).sort();

describe("i18n dictionaries", () => {
  it("tr and en have the same keys, no empty value and the same {variables}", () => {
    expect(Object.keys(tr).sort()).toEqual(Object.keys(en).sort());
    for (const [k, v] of Object.entries(en)) {
      const other = (tr as Record<string, string>)[k];
      expect(v.trim(), `en ${k}`).not.toBe("");
      expect(other.trim(), `tr ${k}`).not.toBe("");
      expect([...new Set(vars(other))], k).toEqual([...new Set(vars(v))]);
    }
  });
});

describe("t()", () => {
  afterEach(() => setLang("en"));
  it("interpolates {name}, formats numbers with Intl and leaves unknown variables as written", () => {
    setLang("en");
    expect(t("recipe.saved", { name: "Laptops" })).toBe("Saved “Laptops” — see Recipes.");
    expect(t("home.rows", { count: 1234 })).toBe("1,234 rows");
    expect(t("images.namesHint", { example: "1-a.png" })).toContain("{index}, {name}");
    setLang("tr");
    expect(t("home.rows", { count: 1234 })).toBe("1.234 satır");
    expect(document.documentElement.lang).toBe("tr");
  });
  it("picks the plural form with Intl.PluralRules", () => {
    setLang("en");
    expect(t("home.rows", { count: 1 })).toBe("1 row");
    expect(t("home.rows", { count: 0 })).toBe("0 rows");
    expect(t("page.list", { count: 2 })).toBe("List · 2 items");
    setLang("tr");
    expect(t("page.list", { count: 1 })).toBe("Liste · 1 öğe");
  });
  it("durations and numbers follow the language", () => {
    setLang("tr");
    expect(duration(42.4)).toBe("42 sn");
    expect(duration(185)).toBe("3 dk 5 sn");
    expect(num(1234.5)).toBe("1.234,5");
    setLang("en");
    expect(duration(185)).toBe("3 min 5 s");
  });
});

describe("pickLang", () => {
  it("a pinned language wins; auto follows Chrome's UI language (tr* → Turkish, anything else → English)", () => {
    expect(pickLang("en", "tr")).toBe("en");
    expect(pickLang("tr", "en-US")).toBe("tr");
    expect(pickLang("auto", "tr")).toBe("tr");
    expect(pickLang(undefined, "tr-TR")).toBe("tr");
    expect(pickLang("auto", "de")).toBe("en");
    expect(pickLang("fr", "en-GB")).toBe("en");
  });
});
