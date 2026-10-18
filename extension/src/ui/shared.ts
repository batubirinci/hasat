import type { Job, JobProgress, JobResult } from "../jobs";
import type { ContentMsg, PickCancelled, Picked, PickKind } from "../messages";

export const IMG = /^https?:\/\/\S+\.(?:png|jpe?g|webp|gif|avif|svg)(?:[?#]\S*)?$/i;
export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const fmt = (s: number) => (s < 60 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`);

export type ActiveTab = chrome.tabs.Tab & { id: number };

export async function activeTab(): Promise<ActiveTab> {
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!t?.id || !/^https?:/.test(t.url ?? "")) throw new Error("Open a regular web page (http/https) in this window first.");
  return t as ActiveTab;
}

export async function toContent<T>(tabId: number, msg: ContentMsg): Promise<T> {
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  return chrome.tabs.sendMessage(tabId, msg);
}

/** Starts the on-page picker and resolves with what the user clicked (rejects on Esc or when nothing usable was found). */
export async function pick<T extends Picked>(tabId: number, kind: PickKind): Promise<T> {
  let listener!: (m: Picked | PickCancelled) => void;
  const result = new Promise<T>((resolve, reject) => {
    listener = (m) => {
      if (m?.type !== "picked" || m.kind !== kind) return;
      chrome.runtime.onMessage.removeListener(listener);
      if ("cancelled" in m) reject(new Error(m.error ?? "Selection cancelled."));
      else resolve(m as T);
    };
  });
  chrome.runtime.onMessage.addListener(listener);
  try {
    await toContent(tabId, { cmd: "pick", kind });
  } catch (e) {
    chrome.runtime.onMessage.removeListener(listener);
    throw e;
  }
  return result;
}

export function startJob(job: Job, on: (m: JobProgress | JobResult) => void): () => void {
  const port = chrome.runtime.connect({ name: "job" });
  port.onMessage.addListener(on);
  port.postMessage({ start: job });
  return () => port.postMessage({ cancel: true });
}

export function openTable(id?: number): void {
  void chrome.tabs.create({ url: chrome.runtime.getURL(id ? `table.html?id=${id}` : "table.html") });
}
