import { afterEach, describe, expect, it } from "vitest";
import { setLang } from "../src/ui/i18n";
import { cronWords } from "../src/ui/masa/cron";

afterEach(() => setLang("en"));
const words = (cron: string) => cronWords(cron)?.replace(/\s/g, " "); // Intl may put a narrow no-break space before AM

describe("cron in words", () => {
  it("Turkish: the common patterns", () => {
    setLang("tr");
    const cases: [string, string][] = [
      ["0 8 * * *", "her gün 08:00"],
      ["* * * * *", "her dakika"],
      ["*/15 * * * *", "her 15 dakikada bir"],
      ["0 * * * *", "her saat başı"],
      ["30 * * * *", "her saat xx:30"],
      ["0 */12 * * *", "her 12 saatte bir"],
      ["0 */6 * * *", "her 6 saatte bir"],
      ["30 9 * * 1-5", "hafta içi her gün 09:30"],
      ["0 10 * * 0,6", "hafta sonu her gün 10:00"],
      ["0 8 * * 1", "her pazartesi 08:00"],
      ["0 8 * * 1,3,5", "her pazartesi, çarşamba ve cuma 08:00"],
      ["0 8 * * 7", "her pazar 08:00"],
      ["0 7 1 * *", "her ayın 1. günü 07:00"],
      ["0 0 8 * * *", "her gün 08:00"],
    ];
    for (const [cron, text] of cases) expect(words(cron), cron).toBe(text);
  });
  it("English", () => {
    setLang("en");
    expect(words("0 8 * * *")).toBe("every day at 08:00 AM");
    expect(words("*/5 * * * *")).toBe("every 5 minutes");
    expect(words("30 9 * * 1-5")).toBe("weekdays at 09:30 AM");
    expect(words("0 18 * * 1,3")).toBe("every Monday and Wednesday at 06:00 PM");
    expect(words("15 7 15 * *")).toBe("every month on day 15 at 07:15 AM");
  });
  it("anything else is left to the raw cron (null)", () => {
    for (const cron of ["", "garbage", "0 8 1 1 *", "0 8 * * MON", "0 8,18 * * *", "*/2 * * * * *", "*/7 * * * *", "*/45 * * * *", "0 */5 * * *", "0 */30 * * *", "0 8 1 * 1", "61 8 * * *", "0 24 * * *", "0 8 * * 5-1", "0 8 32 * *"])
      expect(cronWords(cron), cron).toBeNull();
  });
});
