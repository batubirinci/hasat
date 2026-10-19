import type { Job, JobProgress, JobResult } from "../jobs";
import type { ContentMsg, PickCancelled, Picked, PickKind } from "../messages";
import { t } from "./i18n";

export const IMG = /^https?:\/\/\S+\.(?:png|jpe?g|webp|gif|avif|svg)(?:[?#]\S*)?$/i;
export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const fmt = (s: number) => (s < 60 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`);

export type ActiveTab = chrome.tabs.Tab & { id: number };

export async function activeTab(): Promise<ActiveTab> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !/^https?:/.test(tab.url ?? "")) throw new Error(t("err.openPage"));
  return tab as ActiveTab;
}

export async function toContent<T>(tabId: number, msg: ContentMsg): Promise<T> {
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  return chrome.tabs.sendMessage(tabId, msg);
}

/** Starts the on-page picker and resolves with what the user clicked (rejects on Esc or when nothing usable was found). */
export async function pick<T extends Picked>(tabId: number, kind: PickKind): Promise<T> {
  const id = crypto.randomUUID();
  let listener!: (m: Picked | PickCancelled, sender: chrome.runtime.MessageSender) => void;
  const result = new Promise<T>((resolve, reject) => {
    listener = (m, sender) => {
      if (sender.tab?.id !== tabId || m?.type !== "picked" || m.id !== id) return;
      chrome.runtime.onMessage.removeListener(listener);
      if ("cancelled" in m) reject(new Error(m.error ?? t("err.pickCancelled")));
      else resolve(m as T);
    };
  });
  chrome.runtime.onMessage.addListener(listener);
  try {
    await toContent(tabId, { cmd: "pick", kind, id });
  } catch (e) {
    chrome.runtime.onMessage.removeListener(listener);
    throw e;
  }
  return result;
}

/** Stops the on-page picker (the panel can't receive the page's Esc key); the pending pick() then rejects. */
export const cancelPick = (tabId: number): Promise<void> => toContent<unknown>(tabId, { cmd: "cancelPick" }).then(() => {}, () => {});

export function startJob(job: Job, on: (m: JobProgress | JobResult) => void): () => void {
  const port = chrome.runtime.connect({ name: "job" });
  let finished = false;
  port.onMessage.addListener((m: JobProgress | JobResult) => {
    if ("finished" in m) finished = true;
    on(m);
  });
  // the service worker can die mid-run; without this the panel would wait forever
  port.onDisconnect.addListener(() => {
    if (!finished) on({ finished: true, tableId: 0, status: "failed", count: 0, ms: 0, error: t("err.workerLost") });
  });
  port.postMessage({ start: job });
  return () => {
    try {
      port.postMessage({ cancel: true });
    } catch {
      // port already dead; onDisconnect has reported the failure
    }
  };
}

export function openTable(id?: number): void {
  void chrome.tabs.create({ url: chrome.runtime.getURL(id ? `table.html?id=${id}` : "table.html") });
}

/**
 * Opens the masa, or focuses its tab when one is open; id = show that run. Until the masa exists (milestone C) this is the
 * data page, table.html. getContexts finds our own tabs without the "tabs" permission.
 */
export async function openMasa(id?: number): Promise<void> {
  const base = chrome.runtime.getURL("table.html");
  const url = id ? `${base}?id=${id}` : base;
  const open = (await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.TAB] })).find((c) => c.documentUrl?.startsWith(base) && c.tabId >= 0);
  if (!open) return void (await chrome.tabs.create({ url }));
  await chrome.tabs.update(open.tabId, { active: true, ...(open.documentUrl === url ? {} : { url }) });
  await chrome.windows.update(open.windowId, { focused: true });
}
