import type { Job, JobProgress, JobResult } from "../jobs";
import type { ContentMsg, PickCancelled, Picked, PickKind } from "../messages";
import { t } from "./i18n";
import { routeHash, type Route } from "./masa/route";

export const IMG = /^https?:\/\/\S+\.(?:png|jpe?g|webp|gif|avif|svg)(?:[?#]\S*)?$/i;
export const errMsg = (e: unknown) => e instanceof Error && e.message==="workspace:pending" ? t("workspace.pendingView") : (e instanceof Error ? e.message : String(e));

/** Saves text as a file (a temporary object URL on a clicked link). */
export function download(name: string, data: string, type: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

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
    const lang = document.documentElement.lang.toLowerCase().startsWith("tr") ? ("tr" as const) : ("en" as const);
    await toContent(tabId, { cmd: "pick", kind, id, lang });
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

/**
 * Opens the masa, or focuses its tab when one is open; with a route it shows that page (without one, the open tab keeps
 * what it shows). getContexts finds our own tabs without the "tabs" permission. Never rejects: every caller fires and
 * forgets, so a failure is logged here.
 */
export async function openMasa(route?: Route): Promise<void> {
  try {
    const base = chrome.runtime.getURL("masa.html");
    const url = route ? base + routeHash(route) : base;
    const open = (await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.TAB] })).find((c) => c.documentUrl?.startsWith(base) && c.tabId >= 0);
    if (!open) return void (await chrome.tabs.create({ url }));
    await chrome.tabs.update(open.tabId, { active: true, ...(route && open.documentUrl !== url ? { url } : {}) });
    await chrome.windows.update(open.windowId, { focused: true });
  } catch (e) {
    console.error("Hasat: could not open the masa", e);
  }
}
