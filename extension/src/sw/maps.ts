import { DEFAULT_DELAYS, type RemoteJob } from "@scraper61/shared";
import { sleep } from "../core/pool";
import type { Emit } from "../jobs";
import { runDetails } from "./details";
import { assertHttp, closeTab, inject, openTab, send, waitLoaded } from "./tabs";

/**
 * mode "maps": a Google Maps search. Its results feed is scrolled until Maps says the list ended, three scrolls add no
 * place or maxItems places are found; then every place page is extracted like a details run (action google_maps).
 * tabId = the user's own tab (side panel: Maps only loads more results in a rendered tab); otherwise a background tab.
 * A place URL is extracted directly.
 */
export async function runMaps(job: Extract<RemoteJob, { mode: "maps" }>, emit: Emit, signal: AbortSignal, tabId?: number): Promise<void> {
  assertHttp(job.url);
  const max = job.options.maxItems ?? Infinity;
  const places = new Set<string>();
  if (/\/maps\/place\//.test(job.url)) places.add(job.url);
  else {
    const t = tabId ?? (await openTab(job.url));
    try {
      if (tabId === undefined) await waitLoaded(t, job.options.timeoutMs);
      await inject(t);
      for (let idle = 0; idle < 3 && places.size < max && !signal.aborted; ) {
        const before = places.size;
        const r = await send<{ links: string[]; end: boolean }>(t, { cmd: "mapsFeed" });
        for (const l of r.links) if (places.size < max) places.add(l);
        emit.progress(0, undefined, `${places.size} places found`);
        if (r.end) break;
        idle = places.size === before ? idle + 1 : 0;
        await sleep(DEFAULT_DELAYS.pageLoadMs);
      }
    } finally {
      if (tabId === undefined) await closeTab(t);
    }
  }
  if (signal.aborted) return;
  const urls = [...places];
  await runDetails({ kind: "details", title: "", url: job.url, urls, steps: [{ kind: "action", action: "google_maps" }], options: job.options, clean: false }, emit, signal);
}
