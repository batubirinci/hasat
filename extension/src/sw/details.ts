import type { Row } from "@scraper61/shared";
import { jitter, pool, sleep } from "../core/pool";
import type { DetailsJob, Emit } from "../jobs";
import { inject, navigateTo, send, waitLoaded } from "./tabs";

/** One background tab per worker; a failed URL becomes a row with _error instead of failing the run. */
export async function runDetails(job: DetailsJob, emit: Emit, signal: AbortSignal): Promise<void> {
  const o = job.options;
  const tabs: (number | undefined)[] = [];
  let done = 0;
  try {
    await pool(
      job.urls,
      o.concurrency,
      async (url, i, w) => {
        let row: Row;
        try {
          let tabId = tabs[w];
          if (tabId === undefined) {
            tabId = (await chrome.tabs.create({ url, active: false })).id!;
            tabs[w] = tabId;
            await waitLoaded(tabId, o.timeoutMs);
          } else await navigateTo(tabId, url, o.timeoutMs);
          await inject(tabId);
          row = { _url: url, ...(await send<{ row: Row }>(tabId, { cmd: "extractPage", steps: job.steps })).row };
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          // whatever the error was, a closed tab must be recreated for the next URL in this lane
          if (tabs[w] !== undefined && !(await chrome.tabs.get(tabs[w]!).catch(() => null))) tabs[w] = undefined;
          row = { _url: url, _error: msg };
        }
        await emit.rows([row], i);
        emit.progress(++done, job.urls.length, url);
        if (!signal.aborted) await sleep(jitter(Math.min(o.delayMs, 10000), o.jitterPct));
      },
      signal,
    );
  } finally {
    await Promise.all(tabs.map((t) => (t === undefined ? undefined : chrome.tabs.remove(t).catch(() => {}))));
  }
}
