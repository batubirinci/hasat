import { sleep } from "../core/pool";
import type { ContentMsg } from "../messages";

export async function inject(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
}

export async function send<T>(tabId: number, msg: ContentMsg): Promise<T> {
  const r: unknown = await chrome.tabs.sendMessage(tabId, msg);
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
