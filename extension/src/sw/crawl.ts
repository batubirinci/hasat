import type { RemoteJob, Row } from "@scraper61/shared";
import { jitter, sleep } from "../core/pool";
import type { Emit } from "../jobs";
import { assertHttp, closeTab, inject, navigateTo, openTab, send, waitLoaded } from "./tabs";

// discovered, never opened
const ASSET = /\.(jpe?g|png|gif|webp|svg|ico|pdf|zip|gz|mp4|mp3|css|js|json|xml)(\?|$)/i;

/**
 * discover_urls crawl: breadth-first over same-origin a[href] in one background tab. Pages fewer than `depth` hops from the
 * start are opened; every new same-origin URL (≤ max, hash dropped) is emitted once as {url, depth} when it matches pattern.
 */
export async function runCrawl(job: Extract<RemoteJob, { mode: "crawl" }>, emit: Emit, signal: AbortSignal): Promise<void> {
  assertHttp(job.url);
  const origin = new URL(job.url).origin;
  const pattern = job.pattern ? new RegExp(job.pattern) : null;
  const noHash = (u: string) => {
    const x = new URL(u);
    x.hash = "";
    return x.href;
  };
  const start = noHash(job.url);
  const seen = new Set([start]);
  const queue = [{ url: start, depth: 0 }];
  let found = 0; // discovered URLs, the start excluded
  let emitted = 0;
  let tabId: number | undefined;
  try {
    while (queue.length && found < job.max && !signal.aborted) {
      const page = queue.shift()!;
      if (page.depth >= job.depth || ASSET.test(page.url)) continue;
      let links: string[] = [];
      try {
        if (tabId === undefined) {
          tabId = await openTab(page.url);
          await waitLoaded(tabId, job.options.timeoutMs);
        } else await navigateTo(tabId, page.url, job.options.timeoutMs);
        await inject(tabId);
        links = (await send<{ links: string[] }>(tabId, { cmd: "links" })).links;
      } catch {
        // an unreachable page adds no links; a closed tab is reopened for the next one
        if (tabId !== undefined && !(await chrome.tabs.get(tabId).catch(() => null))) tabId = undefined;
      }
      const fresh: Row[] = [];
      for (const l of links) {
        let u: string;
        try {
          u = noHash(l);
        } catch {
          continue;
        }
        if (found >= job.max || seen.has(u) || new URL(u).origin !== origin) continue;
        seen.add(u);
        found++;
        queue.push({ url: u, depth: page.depth + 1 });
        if (!pattern || pattern.test(u)) fresh.push({ url: u, depth: String(page.depth + 1) });
      }
      if (fresh.length) {
        await emit.rows(fresh, emitted);
        emitted += fresh.length;
      }
      emit.progress(found, job.max, page.url);
      if (queue.length && !signal.aborted) await sleep(jitter(Math.min(job.options.delayMs, 10000), job.options.jitterPct));
    }
  } finally {
    if (tabId !== undefined) await closeTab(tabId);
  }
}
