import { andList, clock, t, weekday } from "../i18n";

const pad = (n: number) => String(n).padStart(2, "0");
/** A plain number in 0..max, else null. */
const int = (s: string, max: number): number | null => (/^\d{1,2}$/.test(s) && Number(s) <= max ? Number(s) : null);
/** "*\/N" → N when it divides the cycle evenly (cron restarts the count each hour/day: "*\/7" also fires at :56 and :00). */
const step = (s: string, cycle: number): number | null => {
  const n = int(/^\*\/(\d{1,2})$/.exec(s)?.[1] ?? "", cycle - 1);
  return n && cycle % n === 0 ? n : null;
};

/** A day-of-week field of digits, ranges and lists ("1-5", "1,3,5", "0") → sorted days 0..6 (7 = Sunday); null for anything else. */
function days(s: string): number[] | null {
  const out = new Set<number>();
  for (const part of s.split(",")) {
    const m = /^(\d)(?:-(\d))?$/.exec(part);
    if (!m) return null;
    const [a, b = a] = [Number(m[1]), Number(m[2] ?? m[1])];
    if (a > 7 || b > 7 || a > b) return null;
    for (let d = a; d <= b; d++) out.add(d % 7);
  }
  return [...out].sort();
}

/**
 * A cron schedule in words for the common patterns — "her gün 08:00", "every 15 minutes", "hafta içi her gün 09:30" — or null
 * (the caller shows the raw pattern). 5 fields, or 6 with seconds first when the seconds are 0. Months other than "*" and
 * names (MON, JAN) are left to the fallback.
 * ponytail: lists of hours or minutes ("0 8,18 * * *") fall back to the raw cron; add them if people use them.
 */
export function cronWords(cron: string): string | null {
  let f = cron.trim().split(/\s+/);
  if (f.length === 6) {
    if (f[0] !== "0") return null;
    f = f.slice(1);
  }
  if (f.length !== 5) return null;
  const [mi, h, dom, mon, dow] = f;
  if (mon !== "*") return null;
  if (dom === "*" && dow === "*") {
    if (h === "*") {
      if (mi === "*" || step(mi, 60) === 1) return t("cron.everyMinute");
      const n = step(mi, 60);
      if (n) return t("cron.everyMinutes", { n });
      const m = int(mi, 59);
      return m === null ? null : m === 0 ? t("cron.everyHour") : t("cron.hourAt", { mm: pad(m) });
    }
    const n = step(h, 24);
    if (n && int(mi, 59) === 0) return n === 1 ? t("cron.everyHour") : t("cron.everyHours", { n });
  }
  const [hh, mm] = [int(h, 23), int(mi, 59)];
  if (hh === null || mm === null) return null;
  const time = clock(hh, mm);
  if (dom === "*" && dow === "*") return t("cron.daily", { time });
  if (dom === "*") {
    const ds = days(dow);
    if (!ds) return null;
    const key = ds.join("");
    if (key === "0123456") return t("cron.daily", { time });
    if (key === "12345") return t("cron.weekdays", { time });
    if (key === "06") return t("cron.weekend", { time });
    return t("cron.weekly", { days: andList(ds.map(weekday)), time });
  }
  const d = int(dom, 31);
  return dow === "*" && d ? t("cron.monthly", { d, time }) : null;
}
