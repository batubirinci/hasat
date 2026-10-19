import type { RemoteJob, Row } from "@scraper61/shared";
import { contactsRow, subPages, type PageContacts } from "../core/contacts";
import { jitter, pool, sleep } from "../core/pool";
import type { Emit } from "../jobs";
import { ASSET, DESTRUCTIVE } from "./crawl";
import { assertHttp, inject, laneTabs, send } from "./tabs";

// the crawl's guard: assets and logout/delete-like links are never opened (the scan may run in a logged-in Chrome)
const skip = (u: URL) => ASSET.test(u.pathname) || DESTRUCTIVE.test(u.pathname + u.search);

/**
 * mode "contacts": each start URL and its sub-pages (breadth-first, maxDepth hops, ≤ maxLinksPerPage per page) in one
 * background tab per lane; one row per start URL with all its emails and social links. A start page that fails becomes
 * {_url, _error}; a failing sub-page is skipped.
 */
export async function runContacts(job: Extract<RemoteJob, { mode: "contacts" }>, emit: Emit, signal: AbortSignal): Promise<void> {
  job.urls.forEach(assertHttp);
  const o = job.options;
  const c = job.contacts;
  const tabs = laneTabs(o.timeoutMs);
  const pause = () => (signal.aborted ? undefined : sleep(jitter(Math.min(o.delayMs, 10000), o.jitterPct)));
  let done = 0;
  try {
    await pool(
      job.urls,
      o.concurrency,
      async (start, i, w) => {
        const pages: PageContacts[] = [];
        const visit = async (url: string) => {
          const tabId = await tabs.load(w, url);
          await inject(tabId);
          pages.push(await send<PageContacts>(tabId, { cmd: "contacts", options: c }));
        };
        let row: Row;
        try {
          await visit(start);
          const seen = new Set([new URL(start).href.replace(/#.*$/, "")]);
          let frontier = subPages(pages[0].links, start, c, seen, skip);
          for (let depth = 1; depth <= c.maxDepth && frontier.length && !signal.aborted; depth++) {
            const next: string[] = [];
            for (const url of frontier) {
              if (signal.aborted) break;
              await pause();
              const before = pages.length;
              await visit(url).catch(() => tabs.reset(w));
              if (depth < c.maxDepth && pages.length > before) next.push(...subPages(pages.at(-1)!.links, start, c, seen, skip));
            }
            frontier = next;
          }
          row = contactsRow(start, pages, c);
        } catch (e) {
          await tabs.reset(w);
          row = { _url: start, _error: e instanceof Error ? e.message : String(e) };
        }
        await emit.rows([row], i);
        emit.progress(++done, job.urls.length, start);
        await pause();
      },
      signal,
    );
  } finally {
    await tabs.close();
  }
}
