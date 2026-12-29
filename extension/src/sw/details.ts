import { pageKind, pageRow, type PageInfo, type Row } from "@hasat/shared";
import { jitter, pool, sleep } from "../core/pool";
import type { DetailsJob, Emit } from "../jobs";
import { tabNote } from "./insecure";
import { assertHttp, assertOk, inject, laneTabs, pageInfo, send } from "./tabs";
import { politeOptions, respectsRobots } from "./robots";
import { clearBlockers, unblockerPolicy } from "./unblock";

/**
 * One background tab per worker; a failed URL becomes a row with _error instead of failing the run. Rows of details and
 * text runs (and Maps place rows) are stamped with _status, _http_status, _final_url and _fetched_at.
 */
export async function runDetails(job: DetailsJob, emit: Emit, signal: AbortSignal): Promise<void> {
  const respect = await respectsRobots(job.respectRobots);
  const o = await politeOptions(job.options, job.urls[0], respect, signal);
  const kind = pageKind(job.steps);
  const tabs = laneTabs(o, respect, signal);
  const policy = await unblockerPolicy(job.unblocker);
  let done = 0;
  try {
    await pool(
      job.urls,
      o.concurrency,
      async (url, i, w) => {
        let row: Row;
        let page: PageInfo = {};
        let pageWords: number | undefined;
        let opened: number | undefined;
        try {
          assertHttp(url); // whoever built the list, never chrome:, file:, javascript:… in the user's Chrome
          const tabId = await tabs.load(w, url);
          opened = tabId;
          await inject(tabId, url);
          await clearBlockers(tabId, policy, signal); // first: a Cloudflare challenge answers 403 until it passes
          page = await pageInfo(tabId);
          assertOk(page);
          if (job.preActions?.length) await send(tabId, { cmd: "preActions", actions: job.preActions });
          const r = await send<{ row: Row; pageWords?: number }>(tabId, { cmd: "extractPage", steps: job.steps });
          row = { _url: url, ...r.row };
          pageWords = r.pageWords;
        } catch (e) {
          if (signal.aborted) return; // a stopped run: the aborted check is not a failed page, and this URL gets no row
          await tabs.reset(w); // whatever the error was, a closed tab must be recreated for the next URL in this lane
          row = { _url: url, _error: e instanceof Error ? e.message : String(e) };
        }
        const note = opened !== undefined ? tabNote(opened) : undefined;
        if (note) row._note = note;
        await emit.rows([pageRow(row, kind, { ...page, pageWords }, new Date().toISOString())], i);
        emit.progress(++done, job.urls.length, url);
        if (!signal.aborted) await sleep(jitter(Math.min(o.delayMs, 10000), o.jitterPct));
      },
      signal,
    );
  } finally {
    await tabs.close();
  }
}
