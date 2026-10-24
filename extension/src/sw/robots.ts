import { parseRobots, robotsDecision, type RobotsRules } from "@hasat/shared";
import { sleep } from "../core/pool";

const DAY = 24 * 3600_000;
const UNREACHABLE_TTL = 60_000; // an answer that failed is asked again after a minute: the site may have recovered
const RETRY_WAITS = [1000, 3000]; // three tries, these waits between them
const MAX_BYTES = 500 * 1024;
type Entry = { at: number; rules?: RobotsRules; unreachable?: string };
// ponytail: memory only — a restarted service worker fetches robots.txt again; add chrome.storage.session if that shows up
const cache = new Map<string, Promise<Entry>>();
export const clearRobotsCache = () => cache.clear();

/** robots.txt of an origin: rules (2xx text), none (4xx, or HTML served as robots.txt), or unreachable after 3 tries (5xx, timeout, network). */
async function load(origin: string): Promise<Entry> {
  let why = "";
  for (let attempt = 0; attempt <= RETRY_WAITS.length; attempt++) {
    if (attempt) await sleep(RETRY_WAITS[attempt - 1]);
    try {
      const r = await fetch(`${origin}/robots.txt`, { credentials: "omit", signal: AbortSignal.timeout(15_000) });
      if (r.status >= 400 && r.status < 500) return { at: Date.now() };
      if (r.ok) {
        const text = (await r.text()).slice(0, MAX_BYTES);
        const html = /text\/html/i.test(r.headers.get("content-type") ?? "") || /^\s*<(?:!doctype|html)/i.test(text);
        return { at: Date.now(), rules: html ? undefined : parseRobots(text) };
      }
      why = `HTTP ${r.status}`;
    } catch (e) {
      why = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError") ? "timed out after 15 s" : e instanceof Error ? e.message : String(e);
    }
  }
  return { at: Date.now(), unreachable: `${why} on ${RETRY_WAITS.length + 1} tries` };
}

/** May Hasat open url? Cached per origin for a day (an unreachable robots.txt for a minute); concurrent checks of one origin share one fetch. */
export async function robotsCheck(url: string): Promise<{ allowed: boolean; reason?: string; crawlDelayMs?: number }> {
  const u = new URL(url);
  let e = cache.get(u.origin);
  if (!e || Date.now() - (await e).at > ((await e).unreachable ? UNREACHABLE_TTL : DAY)) cache.set(u.origin, (e = load(u.origin)));
  const got = await e;
  if (got.unreachable) return { allowed: false, reason: `robots.txt unreachable (${got.unreachable}) — every page counts as disallowed; the page itself may be fine` };
  if (!got.rules) return { allowed: true };
  const d = robotsDecision(got.rules, url);
  const delay = d.crawlDelayMs !== undefined ? { crawlDelayMs: d.crawlDelayMs } : {};
  return d.allowed ? { allowed: true, ...delay } : { allowed: false, reason: `robots.txt disallows ${u.pathname}${u.search} (${d.rule})`, ...delay };
}

/** Throws when robots.txt disallows url and the run follows it; the message starts with "robots.txt" (row status robots_disallowed). */
export async function assertRobots(url: string, respect: boolean): Promise<void> {
  if (!respect) return;
  const c = await robotsCheck(url);
  if (!c.allowed) throw new Error(`${c.reason} — pass respect_robots: false to take responsibility`);
}

/** A run's delay raised to the site's Crawl-delay (at most 10 s), when the run follows robots.txt. */
export async function politeOptions<T extends { delayMs: number }>(o: T, url: string | undefined, respect: boolean): Promise<T> {
  if (!respect || !url) return o;
  const { crawlDelayMs } = await robotsCheck(url).catch(() => ({ crawlDelayMs: undefined }));
  return crawlDelayMs ? { ...o, delayMs: Math.max(o.delayMs, Math.min(crawlDelayMs, 10_000)) } : o;
}

/** A job's choice (the daemon always says), else the side panel's "Follow robots.txt" setting (default on). */
export async function respectsRobots(job: boolean | undefined): Promise<boolean> {
  if (job !== undefined) return job;
  const { robots } = await chrome.storage.local.get("robots");
  return robots !== false;
}
