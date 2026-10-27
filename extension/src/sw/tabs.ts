import { assertRobots } from "./robots";
import { frameCause, probeResult, setTabNote, startProbe, stopProbe, tabNote, takeDowngrade, watchDowngrade } from "./insecure";
import { structuredNote, type PageInfo, type RunOptions } from "@hasat/shared";
import { jitter, sleep } from "../core/pool";
import type { ContentMsg } from "../messages";

/** Background tab for a run, tracked in session storage so a restarted worker can close what a dead one left open. An https → http redirect is opened as http once the probe (or the tab itself) shows it. */
export async function openTab(url: string): Promise<number> {
  const id = (await chrome.tabs.create({ url, active: false })).id!;
  startProbe(id, url);
  watchDowngrade(id, url);
  await chrome.storage.session.set({ [`tab:${id}`]: true });
  return id;
}

export async function closeTab(id: number): Promise<void> {
  takeDowngrade(id);
  stopProbe(id);
  setTabNote(id, undefined);
  await chrome.tabs.remove(id).catch(() => {});
  await chrome.storage.session.remove(`tab:${id}`).catch(() => {});
}

/** Worker startup: no run survives the worker, so every tracked tab is an orphan. */
export async function closeOrphanTabs(): Promise<void> {
  const keys = Object.keys(await chrome.storage.session.get(null)).filter((k) => k.startsWith("tab:"));
  await Promise.all(keys.map((k) => chrome.tabs.remove(Number(k.slice(4))).catch(() => {})));
  await chrome.storage.session.remove(keys);
}

export async function inject(tabId: number, pageUrl?: string): Promise<void> {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  } catch (e) {
    if (!(e instanceof Error) || !/showing error page/.test(e.message)) throw e;
    const url = pageUrl || (await chrome.tabs.get(tabId).catch(() => ({ url: undefined }))).url;
    if (!url || url.startsWith("chrome")) throw e;
    throw new Error(await frameCause(url));
  }
}

/**
 * One command to the tab's content script. The slowest waits ≤ 8 s for content and ≤ 3 s measuring images: a page that
 * has not answered in timeoutMs (a hung page) fails the command, so the run moves on instead of stalling.
 */
export async function send<T>(tabId: number, msg: ContentMsg, timeoutMs = 60000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, fail) => (timer = setTimeout(() => fail(new Error(`page did not answer "${msg.cmd}" in ${timeoutMs / 1000} s`)), timeoutMs)));
  const r: unknown = await Promise.race([chrome.tabs.sendMessage(tabId, msg), late]).finally(() => clearTimeout(timer));
  if (r && typeof r === "object" && "error" in r) throw new Error(String((r as { error: unknown }).error));
  return r as T;
}

const TIMEOUT = "page load timeout";
const LONGER = " — pass timeout_seconds (up to 120) to wait longer";
export const timedOut = (e: unknown) => e instanceof Error && e.message.startsWith(TIMEOUT);
/** A page that did not load in time on its second try either. */
export const triedTwice = (ms: number) => new Error(`${TIMEOUT} after 2 tries of ${ms / 1000} s each${LONGER}`);

/**
 * A URL Chrome downloads instead of showing (a CSV, a file) fails its load in one of two ways: a new tab is closed ("No tab with id"), and a tab that
 * already shows a page is not navigated at all ("navigation did not start": no event, it stays on the old page — observed in the headless Chromium).
 * Neither says what the URL is, so the error is replaced by the URL's own answer: a header read (no cookies, one byte asked for, aborted with the
 * run and after 10 s, asking as a browser navigating asks) whose content type, on a 2xx answer (or a 416, an empty file), is JSON, CSV or XML — "use scrape mode json". Anything else stays as it was.
 * chrome.downloads.onCreated would name the file without a request, but `downloads` is an optional permission nobody grants in the daemon's
 * headless profile (chrome.downloads is undefined there), so it cannot be relied on. Limits: a file behind a login (no cookies are sent) keeps
 * the original error, and the user's own Chrome still saves the file to its Downloads folder, which the extension cannot cancel without that permission.
 */
export async function explainDownload(e: unknown, url: string, signal?: AbortSignal): Promise<unknown> {
  if (!(e instanceof Error) || !/No tab with id|navigation did not start/.test(e.message) || signal?.aborted) return e;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 10_000);
  try {
    const r = await fetch(url, { credentials: "omit", headers: { range: "bytes=0-0", accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" }, signal: signal ? AbortSignal.any([signal, ac.signal]) : ac.signal });
    const note = r.ok || r.status === 416 ? structuredNote(r.headers.get("content-type") ?? "") : undefined; // 416: an empty file cannot give byte 0
    return note ? new Error(note) : e;
  } catch {
    return e;
  } finally {
    clearTimeout(timer);
    ac.abort(); // the headers are enough: the body is never read
  }
}

/**
 * Polls until the tab is "complete". With fromUrl, first waits up to urlChangeTimeoutMs for the URL to change or loading to start.
 * Returns whether a navigation was seen (false = same-document update, e.g. AJAX pagination).
 */
export async function waitLoaded(tabId: number, timeoutMs: number, fromUrl?: string, urlChangeTimeoutMs = 5000): Promise<boolean> {
  let navigated = fromUrl === undefined;
  const changeEnd = Date.now() + urlChangeTimeoutMs;
  while (!navigated && Date.now() < changeEnd) {
    const t = await chrome.tabs.get(tabId);
    if (t.status === "loading" || t.url !== fromUrl) navigated = true;
    else await sleep(100);
  }
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if ((await chrome.tabs.get(tabId)).status === "complete") return navigated;
    await sleep(200);
  }
  throw new Error(`${TIMEOUT} after ${timeoutMs / 1000} s${LONGER}`);
}

export async function navigateTo(tabId: number, url: string, timeoutMs: number): Promise<void> {
  startProbe(tabId, url);
  watchDowngrade(tabId, url);
  const from = (await chrome.tabs.get(tabId)).url;
  await chrome.tabs.update(tabId, { url });
  const navigated = await waitLoaded(tabId, timeoutMs, from === url ? undefined : from);
  if (!navigated && from !== url) throw new Error("navigation did not start"); // never save the old page under the new URL
}

/** After a load: the chain (or the tab) downgraded https to http. Open the http URL and mark the tab. */
export async function recoverInsecure(tabId: number, timeoutMs: number): Promise<void> {
  const watched = takeDowngrade(tabId);
  const probed = await probeResult(tabId);
  const http = watched ?? (probed?.note ? probed.url : undefined);
  if (!http || tabNote(tabId)) return;
  const from = (await chrome.tabs.get(tabId)).url;
  await chrome.tabs.update(tabId, { url: http });
  const navigated = await waitLoaded(tabId, timeoutMs, from === http ? undefined : from);
  if (!navigated && from !== http) throw new Error("navigation did not start");
  setTabNote(tabId, "insecure_redirect");
}

/**
 * One background tab per pool lane: load(w, url) opens lane w's tab or navigates it; after a failure, reset(w) forgets a
 * tab that got closed, so the lane's next URL opens a new one; close() closes them all. A load that timed out is tried
 * once more in a new tab after the run's delay (retry false: not at all — a sub-page that hangs is skipped); any other
 * error, a robots.txt refusal first, is final. A cancelled run does not retry.
 */
export function laneTabs(o: Pick<RunOptions, "timeoutMs" | "delayMs" | "jitterPct">, respectRobots = false, signal?: AbortSignal) {
  const tabs: (number | undefined)[] = [];
  const open = async (w: number, url: string): Promise<number> => {
    const t = tabs[w];
    if (t !== undefined) {
      await navigateTo(t, url, o.timeoutMs);
      await recoverInsecure(t, o.timeoutMs);
      return t;
    }
    const id = (tabs[w] = await openTab(url));
    await waitLoaded(id, o.timeoutMs);
    await recoverInsecure(id, o.timeoutMs);
    return id;
  };
  const load = async (w: number, url: string, retry: boolean): Promise<number> => {
    await assertRobots(url, respectRobots, signal); // before the page is fetched: a disallowed URL becomes its row's error
    try {
      return await open(w, url);
    } catch (e) {
      if (!retry || !timedOut(e) || signal?.aborted) throw e;
    }
    const stuck = tabs[w];
    tabs[w] = undefined;
    if (stuck !== undefined) await closeTab(stuck);
    await sleep(jitter(Math.min(o.delayMs, 10000), o.jitterPct));
    if (signal?.aborted) throw new Error(`${TIMEOUT} after ${o.timeoutMs / 1000} s${LONGER}`);
    try {
      return await open(w, url);
    } catch (e) {
      throw timedOut(e) ? triedTwice(o.timeoutMs) : e;
    }
  };
  return {
    load: (w: number, url: string, retry = true) =>
      load(w, url, retry).catch(async (e) => {
        throw await explainDownload(e, url, signal);
      }),
    async reset(w: number): Promise<void> {
      const t = tabs[w];
      if (t !== undefined && !(await chrome.tabs.get(t).catch(() => null))) tabs[w] = undefined;
    },
    close: () => Promise.all(tabs.map((t) => (t === undefined ? undefined : closeTab(t)))),
  };
}

/** Agent-supplied URLs are opened in the user's browser: only http(s), never file:, chrome:, javascript:… */
export function assertHttp(url: string): void {
  let ok = false;
  try {
    ok = /^https?:$/.test(new URL(url).protocol);
  } catch {
    // not a URL
  }
  if (!ok) throw new Error(`refusing to open ${url}: only http(s) URLs are allowed`);
}

/** The loaded page's HTTP status and URL after redirects, from its content script. */
export const pageInfo = (tabId: number) => send<PageInfo>(tabId, { cmd: "pageInfo" });

/** An HTTP error status fails the page: its body is an error page, not content. */
export function assertOk(page: PageInfo): void {
  if ((page.httpStatus ?? 0) >= 400) throw new Error(`HTTP ${page.httpStatus}`);
}
