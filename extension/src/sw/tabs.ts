import { assertRobots } from "./robots";
import type { PageInfo } from "@hasat/shared";
import { sleep } from "../core/pool";
import type { ContentMsg } from "../messages";

/** Background tab for a run, tracked in session storage so a restarted worker can close what a dead one left open. */
export async function openTab(url: string): Promise<number> {
  const id = (await chrome.tabs.create({ url, active: false })).id!;
  await chrome.storage.session.set({ [`tab:${id}`]: true });
  return id;
}

export async function closeTab(id: number): Promise<void> {
  await chrome.tabs.remove(id).catch(() => {});
  await chrome.storage.session.remove(`tab:${id}`).catch(() => {});
}

/** Worker startup: no run survives the worker, so every tracked tab is an orphan. */
export async function closeOrphanTabs(): Promise<void> {
  const keys = Object.keys(await chrome.storage.session.get(null)).filter((k) => k.startsWith("tab:"));
  await Promise.all(keys.map((k) => chrome.tabs.remove(Number(k.slice(4))).catch(() => {})));
  await chrome.storage.session.remove(keys);
}

export async function inject(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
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
  throw new Error("page load timeout");
}

export async function navigateTo(tabId: number, url: string, timeoutMs: number): Promise<void> {
  const from = (await chrome.tabs.get(tabId)).url;
  await chrome.tabs.update(tabId, { url });
  const navigated = await waitLoaded(tabId, timeoutMs, from === url ? undefined : from);
  if (!navigated && from !== url) throw new Error("navigation did not start"); // never save the old page under the new URL
}

/**
 * One background tab per pool lane: load(w, url) opens lane w's tab or navigates it; after a failure, reset(w) forgets a
 * tab that got closed, so the lane's next URL opens a new one; close() closes them all.
 */
export function laneTabs(timeoutMs: number, respectRobots = false) {
  const tabs: (number | undefined)[] = [];
  return {
    async load(w: number, url: string): Promise<number> {
      await assertRobots(url, respectRobots); // before the page is fetched: a disallowed URL becomes its row's error
      const t = tabs[w];
      if (t !== undefined) {
        await navigateTo(t, url, timeoutMs);
        return t;
      }
      const id = (tabs[w] = await openTab(url));
      await waitLoaded(id, timeoutMs);
      return id;
    },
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
