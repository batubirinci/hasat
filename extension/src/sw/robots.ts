import { parseRobots, robotsDecision, siteDown, type RobotsRules } from "@hasat/shared";
import { sleep } from "../core/pool";

const DAY = 24 * 3600_000;
const UNREACHABLE_TTL = 60_000; // an answer that failed is asked again after a minute: the site may have recovered
/** Three tries of at most ROBOTS_TRY_MS, these waits between them: ROBOTS_WORST_MS (shared) is what the daemon allows a request for one probe set. */
export const RETRY_WAITS = [1000, 3000];
export const ROBOTS_TRY_MS = 15_000;
const MAX_BYTES = 500 * 1024;
/** root: asked only when no robots.txt try got an HTTP answer — true when the origin root answered, else why it did not. */
type Entry = { at: number; rules?: RobotsRules; unreachable?: string; root?: true | string };
/** An origin's probe: the promise every check of it shares, the settled entry beside it (read synchronously: freshness is decided without a yield), and who still waits. */
type Slot = { promise: Promise<Entry>; entry?: Entry; ac: AbortController; waiters: number };
// ponytail: memory only — a restarted service worker fetches robots.txt again; add chrome.storage.session if that shows up
const cache = new Map<string, Slot>();
export const clearRobotsCache = () => cache.clear();

/** p, or a rejection with the signal's reason as soon as it aborts. */
const abortable = <T>(p: Promise<T>, signal: AbortSignal): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });

/** Why a request failed: a timeout by the time it was given, anything else by its message and, with ms, how long it took. */
const failure = (e: unknown, ms?: number) =>
  e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")
    ? `timed out after ${ROBOTS_TRY_MS / 1000} s`
    : `${e instanceof Error ? e.message : String(e)}${ms === undefined ? "" : ` after ${Math.round(ms / 100) / 10} s`}`;

/** Does the origin root answer at all (any status, a redirect too)? HEAD, no cookies, no cache. true, or why not. */
async function rootAnswers(root: string, signal: AbortSignal): Promise<true | string> {
  const t0 = Date.now();
  try {
    await fetch(root, { method: "HEAD", cache: "no-store", credentials: "omit", redirect: "manual", signal: AbortSignal.any([signal, AbortSignal.timeout(ROBOTS_TRY_MS)]) });
    return true;
  } catch (e) {
    return failure(e, Date.now() - t0);
  }
}

/**
 * robots.txt of an origin: rules (2xx text), none (4xx, or HTML served as robots.txt), or unreachable after 3 tries (5xx, timeout, network).
 * When no try got an HTTP answer, the origin root is asked once, alongside the last try (the worst case stays ROBOTS_WORST_MS; a try that
 * answers aborts it): no answer there either and the host looks down or blocks this network. Aborts with signal.
 */
async function load(origin: string, signal: AbortSignal): Promise<Entry> {
  let why = "";
  let answered = false;
  const probeAc = new AbortController();
  let probe: Promise<true | string> | undefined;
  for (let attempt = 0; attempt <= RETRY_WAITS.length; attempt++) {
    if (attempt) await abortable(sleep(RETRY_WAITS[attempt - 1]), signal);
    if (attempt === RETRY_WAITS.length && !answered) probe = rootAnswers(`${origin}/`, AbortSignal.any([signal, probeAc.signal]));
    try {
      const r = await fetch(`${origin}/robots.txt`, { credentials: "omit", signal: AbortSignal.any([signal, AbortSignal.timeout(ROBOTS_TRY_MS)]) });
      answered = true;
      probeAc.abort(); // the site answered: the root need not
      if (r.status >= 400 && r.status < 500) return { at: Date.now() };
      if (r.ok) {
        const text = (await r.text()).slice(0, MAX_BYTES);
        const html = /text\/html/i.test(r.headers.get("content-type") ?? "") || /^\s*<(?:!doctype|html)/i.test(text);
        return { at: Date.now(), rules: html ? undefined : parseRobots(text) };
      }
      why = `HTTP ${r.status}`;
    } catch (e) {
      signal.throwIfAborted(); // the run was stopped: not an answer
      why = failure(e);
    }
  }
  const root = !answered && probe ? await probe : undefined;
  signal.throwIfAborted(); // a probe the run's stop ended is no answer
  return { at: Date.now(), unreachable: `${why} on ${RETRY_WAITS.length + 1} tries`, root };
}

const stale = (e: Entry) => Date.now() - e.at > (e.unreachable ? UNREACHABLE_TTL : DAY);

/**
 * The origin's entry: the settled one while it is fresh, else the probe in flight, else a new probe. Checked and set without a yield, so
 * concurrent checks of an expired origin share one probe set. The probe is not tied to one caller: it aborts when every caller waiting for it has.
 */
async function entryOf(origin: string, signal?: AbortSignal): Promise<Entry> {
  signal?.throwIfAborted();
  let slot = cache.get(origin);
  if (!slot || (slot.entry && stale(slot.entry))) {
    const fresh: Slot = { ac: new AbortController(), waiters: 0, promise: undefined as unknown as Promise<Entry> };
    fresh.promise = load(origin, fresh.ac.signal).then(
      (e) => ((fresh.entry = e), e),
      (err) => {
        if (cache.get(origin) === fresh) cache.delete(origin); // an aborted probe is no answer
        throw err;
      },
    );
    cache.set(origin, (slot = fresh));
  }
  if (slot.entry) return slot.entry;
  const s = slot;
  s.waiters++;
  try {
    return await (signal ? abortable(s.promise, signal) : s.promise);
  } finally {
    if (--s.waiters === 0 && !s.entry) {
      // nobody waits for this probe any more: out of the cache first, so a check that starts before its rejection has travelled starts its own
      if (cache.get(origin) === s) cache.delete(origin);
      s.ac.abort();
    }
  }
}

/**
 * May Hasat open url? Cached per origin for a day (an unreachable robots.txt for a minute); concurrent checks of one origin share one probe.
 * down: the host answered neither robots.txt nor its origin root — reason names both causes, not a robots.txt rule. signal = the run's:
 * its abort ends the wait at once.
 */
export async function robotsCheck(url: string, signal?: AbortSignal): Promise<{ allowed: boolean; reason?: string; crawlDelayMs?: number; down?: true }> {
  const u = new URL(url);
  const got = await entryOf(u.origin, signal);
  const root = `${u.origin}/`;
  if (got.unreachable && typeof got.root === "string") return { allowed: false, down: true, reason: siteDown(u.hostname, got.unreachable, root, got.root) };
  if (got.unreachable) return { allowed: false, reason: `robots.txt unreachable (${got.unreachable}) — every page counts as disallowed; ${got.root ? `${root} answers` : "the page itself may be fine"}` };
  if (!got.rules) return { allowed: true };
  const d = robotsDecision(got.rules, url);
  const delay = d.crawlDelayMs !== undefined ? { crawlDelayMs: d.crawlDelayMs } : {};
  return d.allowed ? { allowed: true, ...delay } : { allowed: false, reason: `robots.txt disallows ${u.pathname}${u.search} (${d.rule})`, ...delay };
}

/**
 * Throws when robots.txt disallows url and the run follows it; the message starts with "robots.txt" (row status robots_disallowed). A host
 * that answered nothing throws its own message (row status error), which says itself what respect_robots: false would do.
 */
export async function assertRobots(url: string, respect: boolean, signal?: AbortSignal): Promise<void> {
  if (!respect) return;
  const c = await robotsCheck(url, signal);
  if (!c.allowed) throw new Error(c.down ? c.reason : `${c.reason} — pass respect_robots: false with robots_reason (the user's permission) to take responsibility`);
}

/** A run's delay raised to the site's Crawl-delay (at most 10 s), when the run follows robots.txt. */
export async function politeOptions<T extends { delayMs: number }>(o: T, url: string | undefined, respect: boolean, signal?: AbortSignal): Promise<T> {
  if (!respect || !url) return o;
  const { crawlDelayMs } = await robotsCheck(url, signal).catch((e) => {
    signal?.throwIfAborted(); // a stopped run stops here; any other failure only means no Crawl-delay is known
    return { crawlDelayMs: undefined };
  });
  return crawlDelayMs ? { ...o, delayMs: Math.max(o.delayMs, Math.min(crawlDelayMs, 10_000)) } : o;
}

/** A job's choice (the daemon always says), else the side panel's "Follow robots.txt" setting (default on). */
export async function respectsRobots(job: boolean | undefined): Promise<boolean> {
  if (job !== undefined) return job;
  const { robots } = await chrome.storage.local.get("robots");
  return robots !== false;
}
