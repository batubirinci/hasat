import type { RemoteJob, Row } from "@hasat/shared";
import { DESTRUCTIVE } from "../core/dom";
import { jitter, sleep } from "../core/pool";
import type { Emit } from "../jobs";
import { assertRobots, respectsRobots, robotsCheck } from "./robots";
import { assertHttp, closeTab, inject, navigateTo, openTab, send, waitLoaded } from "./tabs";

// discovered, never opened
export const ASSET = /\.(jpe?g|png|gif|webp|svg|ico|pdf|zip|gz|mp4|mp3|css|js|json|xml)(\?|$)/i;
// the crawl runs in the user's logged-in Chrome too: links matching DESTRUCTIVE are listed, never opened (path + query)
export { DESTRUCTIVE };
const PAGES_PER_MATCH = 5; // pages opened ≤ 5 × max, so a rare pattern cannot crawl forever

/**
 * discover_urls crawl: breadth-first over same-origin a[href] in one background tab (the origin the start page ends up on,
 * after redirects). Pages fewer than `depth` hops from the start are opened; every new same-origin URL (hash dropped) is
 * emitted once as {url, depth} when it matches pattern, up to max matches. A start page that cannot load fails the run.
 */
export async function runCrawl(job: Extract<RemoteJob, { mode: "crawl" }>, emit: Emit, signal: AbortSignal): Promise<void> {
  assertHttp(job.url);
  const respect = await respectsRobots(job.respectRobots);
  await assertRobots(job.url, respect, signal);
  let origin = new URL(job.url).origin;
  const pattern = job.pattern ? new RegExp(job.pattern) : null;
  const noHash = (u: string) => {
    const x = new URL(u);
    x.hash = "";
    return x.href;
  };
  const start = noHash(job.url);
  const seen = new Set([start]);
  const queue = [{ url: start, depth: 0 }];
  let emitted = 0; // matching URLs
  let pages = 0;
  let tabId: number | undefined;
  try {
    while (queue.length && emitted < job.max && pages < PAGES_PER_MATCH * job.max && !signal.aborted) {
      const page = queue.shift()!;
      if (page.depth >= job.depth || ASSET.test(page.url)) continue;
      if (page.depth > 0) {
        const u = new URL(page.url);
        if (DESTRUCTIVE.test(u.pathname + u.search)) continue;
      }
      pages++;
      let links: string[] = [];
      try {
        if (tabId === undefined) {
          tabId = await openTab(page.url);
          await waitLoaded(tabId, job.options.timeoutMs);
        } else await navigateTo(tabId, page.url, job.options.timeoutMs);
        if (page.depth === 0) {
          const final = (await chrome.tabs.get(tabId)).url;
          if (final && /^https?:/.test(final)) {
            origin = new URL(final).origin; // a redirect to www. or another host
            seen.add(noHash(final));
          }
        }
        await inject(tabId);
        links = (await send<{ links: string[] }>(tabId, { cmd: "links" })).links;
      } catch (e) {
        if (page.depth === 0) throw new Error(`could not load ${page.url}: ${e instanceof Error ? e.message : String(e)}`);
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
        if (emitted + fresh.length >= job.max) break;
        if (seen.has(u) || new URL(u).origin !== origin) continue;
        seen.add(u);
        if (respect && !(await robotsCheck(u, signal)).allowed) continue; // neither opened nor listed
        queue.push({ url: u, depth: page.depth + 1 });
        if (!pattern || pattern.test(u)) fresh.push({ url: u, depth: String(page.depth + 1) });
      }
      if (fresh.length) {
        await emit.rows(fresh, emitted);
        emitted += fresh.length;
      }
      emit.progress(emitted, job.max, page.url);
      if (queue.length && !signal.aborted) await sleep(jitter(Math.min(job.options.delayMs, 10000), job.options.jitterPct));
    }
  } finally {
    if (tabId !== undefined) await closeTab(tabId);
  }
}
