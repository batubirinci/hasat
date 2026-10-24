import { DEFAULT_DELAYS, type RemoteJob } from "@hasat/shared";
import { sleep } from "../core/pool";
import type { Emit } from "../jobs";
import { DESTRUCTIVE } from "./crawl";
import { runDetails } from "./details";
import { assertHttp, closeTab, inject, openTab, send, waitLoaded } from "./tabs";
import { clearBlockers, unblockerPolicy } from "./unblock";

const MAX_SCROLLS = 200; // a feed that keeps loading without Maps' end marker
const MAX_PLACES = 500; // without maxItems
const FEED_LOOKS = 5; // Maps renders the results feed after the page loads: looks (pageLoadMs apart) before the search has none
export const NO_FEED =
  "this Maps search shows no results list (it opened one place, or nothing) — search a category at a map position, e.g. https://www.google.com/maps/search/restaurants/@41.9981,21.4254,13z";

/**
 * mode "maps": a Google Maps search. Its results feed is scrolled until Maps says the list ended, three scrolls add no
 * place, maxItems (default 500) places are found or after 200 scrolls; then every place page is extracted like a details
 * run (action google_maps). Only the search's own origin's /maps/place/ links are opened (they open in the user's Chrome).
 * tabId = the user's own tab (side panel: Maps only loads more results in a rendered tab); otherwise a background tab.
 * A place URL is extracted directly, unless the user's tab shows a results feed beside it.
 */
export async function runMaps(job: Extract<RemoteJob, { mode: "maps" }>, emit: Emit, signal: AbortSignal, tabId?: number): Promise<void> {
  assertHttp(job.url);
  const max = job.options.maxItems ?? MAX_PLACES;
  const places = new Set<string>();
  const isPlace = /\/maps\/place\//.test(job.url);
  if (isPlace && tabId === undefined) places.add(job.url);
  else {
    const t = tabId ?? (await openTab(job.url));
    try {
      let origin = new URL(job.url).origin;
      if (tabId === undefined) {
        await waitLoaded(t, job.options.timeoutMs);
        const final = (await chrome.tabs.get(t)).url;
        if (final && /^https?:/.test(final)) origin = new URL(final).origin; // google.com → www.google.com
      }
      const keep = (l: string) => {
        try {
          const u = new URL(l);
          // ponytail: DESTRUCTIVE also drops a place whose name says e.g. "cancel"; same-origin /maps/place/ alone is the hard guard
          return u.origin === origin && u.pathname.startsWith("/maps/place/") && !DESTRUCTIVE.test(u.pathname + u.search);
        } catch {
          return false;
        }
      };
      await inject(t);
      await clearBlockers(t, await unblockerPolicy(job.unblocker), signal);
      for (let idle = 0, scrolls = 0, looks = 0; idle < 3 && scrolls < MAX_SCROLLS && places.size < max && !signal.aborted; scrolls++) {
        const before = places.size;
        const r = await send<{ links: string[]; end: boolean; feed: boolean }>(t, { cmd: "mapsFeed" });
        if (isPlace && !r.feed) {
          places.add(job.url); // the user's tab shows one place
          break;
        }
        if (!r.feed) {
          // a city name alone opens the city's card, not a list: say so instead of a run of 0 places
          if (++looks >= FEED_LOOKS) throw new Error(NO_FEED);
          await sleep(DEFAULT_DELAYS.pageLoadMs);
          continue;
        }
        for (const l of r.links) if (places.size < max && keep(l)) places.add(l);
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
  await runDetails({ kind: "details", title: "", url: job.url, urls, steps: [{ kind: "action", action: "google_maps" }], options: job.options, clean: false, unblocker: job.unblocker }, emit, signal);
}
