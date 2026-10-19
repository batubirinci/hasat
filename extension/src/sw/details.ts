import type { Row } from "@scraper61/shared";
import { jitter, pool, sleep } from "../core/pool";
import type { DetailsJob, Emit } from "../jobs";
import { assertHttp, inject, laneTabs, send } from "./tabs";
import { clearBlockers, unblockerPolicy } from "./unblock";

/** One background tab per worker; a failed URL becomes a row with _error instead of failing the run. */
export async function runDetails(job: DetailsJob, emit: Emit, signal: AbortSignal): Promise<void> {
  const o = job.options;
  const tabs = laneTabs(o.timeoutMs);
  const policy = await unblockerPolicy(job.unblocker);
  let done = 0;
  try {
    await pool(
      job.urls,
      o.concurrency,
      async (url, i, w) => {
        let row: Row;
        try {
          assertHttp(url); // whoever built the list, never chrome:, file:, javascript:… in the user's Chrome
          const tabId = await tabs.load(w, url);
          await inject(tabId);
          await clearBlockers(tabId, policy, signal);
          row = { _url: url, ...(await send<{ row: Row }>(tabId, { cmd: "extractPage", steps: job.steps })).row };
        } catch (e) {
          await tabs.reset(w); // whatever the error was, a closed tab must be recreated for the next URL in this lane
          row = { _url: url, _error: e instanceof Error ? e.message : String(e) };
        }
        await emit.rows([row], i);
        emit.progress(++done, job.urls.length, url);
        if (!signal.aborted) await sleep(jitter(Math.min(o.delayMs, 10000), o.jitterPct));
      },
      signal,
    );
  } finally {
    await tabs.close();
  }
}
