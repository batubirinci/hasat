import { DEFAULT_DELAYS, type CaptureAction, type Endpoint, type RemoteJob } from "@scraper61/shared";
import { apiRows, summarize, type NetRecord } from "../core/netapi";
import { sleep } from "../core/pool";
import type { Emit } from "../jobs";
import { paginate } from "./list";
import { cssSet, pagingFor } from "./paging";
import { assertHttp, closeTab, inject, navigateTo, openTab, send } from "./tabs";

const MAX_RECORDS = 200;
const PREFIX = "s61net-";
const buffers = new Map<number, NetRecord[]>();

/** {type: "net"} from the relay: kept only for tabs under capture (other tabs on the same host are ignored). */
export function recordNet(tabId: number | undefined, rec: NetRecord): void {
  const b = tabId === undefined ? undefined : buffers.get(tabId);
  if (b && b.length < MAX_RECORDS) b.push(rec);
}

/** Worker startup: a capture the previous worker died in left its hook registered. */
export async function clearStaleCaptures(): Promise<void> {
  const ids = (await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id).filter((id) => id.startsWith(PREFIX));
  if (ids.length) await chrome.scripting.unregisterContentScripts({ ids });
}

/**
 * Opens url in a background tab with the fetch/XHR hook registered (MAIN world, document_start) for its host only while
 * fn runs; take() drains the JSON responses recorded so far.
 * ponytail: the registration covers every tab on that host for the duration (recordNet ignores the others); a per-tab hook
 * would need the "debugger" permission.
 */
export async function withCapture<T>(url: string, timeoutMs: number, fn: (tabId: number, take: () => NetRecord[]) => Promise<T>): Promise<T> {
  assertHttp(url);
  const u = new URL(url);
  const id = `${PREFIX}${crypto.randomUUID()}`;
  const matches = [`${u.protocol}//${u.hostname}/*`]; // no port in a match pattern: it covers every port
  await chrome.scripting.registerContentScripts([
    { id: `${id}-main`, js: ["nethook.js"], matches, runAt: "document_start", world: "MAIN", persistAcrossSessions: false },
    { id: `${id}-relay`, js: ["netrelay.js"], matches, runAt: "document_start", persistAcrossSessions: false },
  ]);
  let tabId: number | undefined;
  try {
    tabId = await openTab("about:blank"); // the buffer exists before the page's first request
    const t = tabId;
    buffers.set(t, []);
    await navigateTo(t, url, timeoutMs);
    await inject(t);
    return await fn(t, () => buffers.get(t)?.splice(0) ?? []);
  } finally {
    if (tabId !== undefined) {
      buffers.delete(tabId);
      await closeTab(tabId);
    }
    await chrome.scripting.unregisterContentScripts({ ids: [`${id}-main`, `${id}-relay`] }).catch(() => {});
  }
}

/** capture_api: load the page, replay the actions, summarise the JSON endpoints it called. */
export function captureRemote(url: string, actions: CaptureAction[]): Promise<Endpoint[]> {
  return withCapture(url, 30000, async (tabId, take) => {
    await sleep(DEFAULT_DELAYS.pageLoadMs); // the first requests land after load
    for (const a of actions) {
      if (a.type === "wait") await sleep(Math.min(a.ms, 10000));
      else {
        await inject(tabId); // a click may have navigated
        if (a.type === "scroll") await send(tabId, { cmd: "scrollBottom" });
        else await send(tabId, { cmd: "click", target: cssSet(a.css) }).catch(() => {}); // a click that navigates drops the reply
      }
      await sleep(DEFAULT_DELAYS.contentLoadMs);
    }
    return summarize(take());
  });
}

/** mode "api": the items of the page's JSON responses that match api.urlPattern, paged like a list (scroll / click / navigate). */
export async function runApi(job: Extract<RemoteJob, { mode: "api" }>, emit: Emit, signal: AbortSignal): Promise<void> {
  await withCapture(job.url, job.options.timeoutMs, async (tabId, take) => {
    await sleep(job.pagination.delays?.pageLoadMs ?? DEFAULT_DELAYS.pageLoadMs); // the first requests land after load
    const pagination = await pagingFor(tabId, job.pagination);
    await paginate(tabId, pagination, job.options, async () => apiRows(take(), job.api), emit, signal);
  });
}
