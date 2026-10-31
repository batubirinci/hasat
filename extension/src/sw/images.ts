import { structuredNote, type RemoteJob, type Row } from "@hasat/shared";
import { imageRow, pickImages, type FoundImage } from "../core/images";
import { jitter, pool, sleep } from "../core/pool";
import type { Emit } from "../jobs";
import { tabNote } from "./insecure";
import { assertHttp, inject, laneTabs, pageInfo, send } from "./tabs";
import { politeOptions, respectsRobots } from "./robots";
import { clearBlockers, unblockerPolicy } from "./unblock";

/**
 * mode "images": every image of each URL, one row each (url, width, height, alt, page, group, size, source), each image
 * URL once per run (job.images: only the wide ones, the widest variant of each image, no avatars / icons — pickImages). Groups (±15% in
 * width and height) span the whole run. Downloading is the panel's or the images_dir sink's job.
 */
export async function runImages(job: Extract<RemoteJob, { mode: "images" }>, emit: Emit, signal: AbortSignal): Promise<void> {
  job.urls.forEach(assertHttp);
  const respect = await respectsRobots(job.respectRobots);
  const o = await politeOptions(job.options, job.urls[0], respect, signal);
  const tabs = laneTabs(o, respect, signal);
  const policy = await unblockerPolicy(job.unblocker);
  const reps: [number, number][] = [];
  const seen = new Set<string>();
  let count = 0;
  let done = 0;
  try {
    await pool(
      job.urls,
      o.concurrency,
      async (url, _i, w) => {
        let rows: Row[];
        let downgrade: "insecure_redirect" | undefined;
        try {
          const tabId = await tabs.load(w, url);
          downgrade = tabNote(tabId); // this page's: the lane's next load clears it
          await inject(tabId);
          await clearBlockers(tabId, policy, signal);
          const page = await pageInfo(tabId);
          const note = structuredNote(page.contentType, page.sniffed); // a JSON, CSV or XML document shown as a page has no images: say so
          if (note) throw new Error(note);
          const { images } = await send<{ images: FoundImage[] }>(tabId, { cmd: "images" });
          rows = pickImages(images, job.images, seen).map((i) => imageRow(i, url, reps));
        } catch (e) {
          if (signal.aborted) return; // a stopped run: no row for the page it did not get to
          await tabs.reset(w);
          rows = [{ _url: url, _error: e instanceof Error ? e.message : String(e) }];
        }
        if (downgrade) for (const r of rows) r._note = downgrade;
        rows = rows.slice(0, (o.maxItems ?? Infinity) - count);
        const at = count;
        count += rows.length; // reserved before the await: lanes emit concurrently
        if (rows.length) await emit.rows(rows, at);
        emit.progress(++done, job.urls.length, url);
        if (!signal.aborted) await sleep(jitter(Math.min(o.delayMs, 10000), o.jitterPct));
      },
      signal,
    );
  } finally {
    await tabs.close();
  }
}
