import { DEFAULT_DELAYS, type PaginationSpec, type Row, type RunOptions } from "@hasat/shared";
import { sleep } from "../core/pool";
import type { Emit, ListJob } from "../jobs";
import { inject, send, waitLoaded } from "./tabs";
import { clearBlockers, unblockerPolicy } from "./unblock";

export async function runList(job: ListJob, emit: Emit, signal: AbortSignal): Promise<void> {
  const policy = await unblockerPolicy(job.unblocker);
  const read = async () => {
    await clearBlockers(job.tabId, policy, signal); // before every page: a banner may come with the next one
    return (await send<{ rows: Row[] }>(job.tabId, { cmd: "extractList", list: job.list })).rows;
  };
  return paginate(job.tabId, job.pagination, job.options, read, emit, signal);
}

/** Reads rows, then pages (scroll / click next) until a page adds nothing, maxPages or maxItems; each distinct row is emitted once. */
export async function paginate(tabId: number, p: PaginationSpec, o: RunOptions, read: () => Promise<Row[]>, emit: Emit, signal: AbortSignal): Promise<void> {
  const d = { ...DEFAULT_DELAYS, ...p.delays };
  const max = o.maxItems ?? Infinity;
  // ponytail: dedupe by full row — two genuinely identical items collapse into one; add a position key if that matters
  const seen = new Set<string>();
  let count = 0;
  let page = 1;

  async function extract(): Promise<number> {
    await inject(tabId);
    const fresh = (await read())
      .filter((r) => {
        const k = JSON.stringify(r);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, max - count);
    if (fresh.length) {
      await emit.rows(fresh, count);
      count += fresh.length;
    }
    emit.progress(count, undefined, p.method === "none" ? "" : `${p.method === "scroll" ? "Scroll" : "Page"} ${page}`);
    return fresh.length;
  }

  /**
   * After a click: the next page's rows, waited for up to timeoutMs — a slow fetch or a late render is not the end of the list.
   * Rows that came late may still be coming, so it reads on until a read adds nothing. A read that fails while the page is
   * still changing (a late navigation) is retried until the deadline.
   */
  async function extractNext(): Promise<number> {
    const end = Date.now() + o.timeoutMs;
    const attempt = () => extract().catch((e: unknown) => (Date.now() < end ? 0 : Promise.reject(e)));
    let total = await attempt();
    if (total) return total;
    while (count < max && !signal.aborted && Date.now() < end) {
      await sleep(d.contentLoadMs);
      const n = await attempt();
      total += n;
      if (total && !n) break;
    }
    return total;
  }

  await extract();
  const maxSteps = p.maxPages ?? (p.method === "scroll" ? 50 : 1000);
  let misses = 0;
  while (p.method !== "none" && page < maxSteps && count < max && !signal.aborted) {
    page++;
    if (p.method === "scroll") {
      await send(tabId, { cmd: "scrollBottom" });
      await sleep(d.contentLoadMs);
    } else {
      if (!p.next) throw new Error("This pagination mode needs a selected button.");
      const before = (await chrome.tabs.get(tabId)).url;
      // a click that navigates can drop the reply; treat that as a successful click
      const { ok } = await send<{ ok: boolean }>(tabId, { cmd: "click", target: p.next }).catch(() => ({ ok: true }));
      if (!ok) break; // button gone or disabled → last page
      if (p.method === "navigate") {
        await sleep(d.navigationMs);
        await waitLoaded(tabId, o.timeoutMs, before);
        await sleep(d.pageLoadMs);
      } else await sleep(d.contentLoadMs);
    }
    // ponytail: scroll keeps a single read — waiting timeoutMs per scroll would add a minute to the end of every infinite list
    misses = (await (p.method === "scroll" ? extract() : extractNext())) ? 0 : misses + 1;
    if (misses >= (p.method === "navigate" ? 1 : 2)) break;
  }
}
