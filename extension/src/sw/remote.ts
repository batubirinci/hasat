import type { Candidate, DetailsStep, PaginationSpec, RemoteJob, SelectorSet, ToDaemon } from "@scraper61/shared";
import type { DetectedList, NextButton } from "../core/autodetect";
import type { ConcreteList } from "../core/extract";
import { cssFields } from "../core/fields";
import type { Emit } from "../jobs";
import { runDetails } from "./details";
import { runList } from "./list";
import { inject, send, waitLoaded } from "./tabs";

const cssSet = (css: string): SelectorSet => ({ candidates: [{ type: "css", value: css }] });

/** Agent-supplied URLs are opened in the user's browser: only http(s), never file:, chrome:, javascript:… */
function assertHttp(url: string): void {
  let ok = false;
  try {
    ok = /^https?:$/.test(new URL(url).protocol);
  } catch {
    // not a URL
  }
  if (!ok) throw new Error(`refusing to open ${url}: only http(s) URLs are allowed`);
}

/** Opens url in a background tab, runs fn with the content script injected, always closes the tab. */
async function withTab<T>(url: string, timeoutMs: number, fn: (tabId: number) => Promise<T>): Promise<T> {
  assertHttp(url);
  const tab = await chrome.tabs.create({ url, active: false });
  try {
    await waitLoaded(tab.id!, timeoutMs);
    await inject(tab.id!);
    return await fn(tab.id!);
  } finally {
    await chrome.tabs.remove(tab.id!).catch(() => {});
  }
}

export function detectRemote(url: string): Promise<Candidate[]> {
  return withTab(url, 30000, async (tabId) => {
    const { lists } = await send<{ lists: DetectedList[] }>(tabId, { cmd: "detectLists" });
    return lists.map((l, index) => ({ index, count: l.count, fields: l.list.fields.map((f) => f.name), sample: l.sample }));
  });
}

/** Runs a daemon job with the Phase-1 runners; rows/progress are streamed in batches of ≤50. Throws on failure. */
export async function runRemote(runId: string, job: RemoteJob, out: (m: ToDaemon) => void, signal: AbortSignal): Promise<void> {
  const emit: Emit = {
    async rows(rows, startIdx) {
      for (let k = 0; k < rows.length; k += 50) out({ type: "rows", runId, startIdx: startIdx + k, rows: rows.slice(k, k + 50) });
    },
    progress(done, total, message) {
      out({ type: "progress", runId, done, total, message });
    },
  };
  if (job.mode === "details") {
    job.urls.forEach(assertHttp);
    const steps: DetailsStep[] = [];
    if (job.fields?.length) steps.push({ kind: "elements", fields: cssFields(job.fields) });
    for (const action of job.actions) steps.push({ kind: "action", action });
    await runDetails({ kind: "details", title: "", url: job.urls[0], urls: job.urls, steps, options: job.options, clean: false }, emit, signal);
    return;
  }
  await withTab(job.url, job.options.timeoutMs, async (tabId) => {
    const { lists } = await send<{ lists: DetectedList[] }>(tabId, { cmd: "detectLists" });
    const found = lists[job.candidate];
    if (!found) throw new Error(`No list #${job.candidate} on ${job.url} (found ${lists.length}). Call detect_lists to see the candidates.`);
    const list: ConcreteList = job.fields?.length ? { ...found.list, fields: cssFields(job.fields) } : found.list;
    const p = job.pagination;
    let pagination: PaginationSpec;
    if (p.method === "auto") {
      const { next } = await send<{ next: NextButton | null }>(tabId, { cmd: "findNext" });
      // no next/load-more control: try infinite scroll (it stops by itself after two scrolls without new rows)
      pagination = next ? { method: next.navigates ? "navigate" : "click_button", next: next.selector, maxPages: p.maxPages } : { method: "scroll", maxPages: p.maxPages };
    } else pagination = { method: p.method, next: p.nextCss ? cssSet(p.nextCss) : undefined, maxPages: p.maxPages };
    await runList({ kind: "list", title: "", url: job.url, tabId, list, pagination, options: job.options, clean: false }, emit, signal);
  });
}
