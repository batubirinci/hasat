import { pageRow, type PageInfo, type RemoteJob, type Row } from "@hasat/shared";
import { contactsRow, subPages, type PageContacts, type PageEmails } from "../core/contacts";
import { jitter, pool, sleep } from "../core/pool";
import type { Emit } from "../jobs";
import { ASSET, DESTRUCTIVE } from "./crawl";
import { tabNote } from "./insecure";
import { assertHttp, assertOk, inject, laneTabs, pageInfo, send } from "./tabs";
import { politeOptions, respectsRobots } from "./robots";
import { clearBlockers, unblockerPolicy } from "./unblock";

// the crawl's guard: assets and logout/delete-like links are never opened (the scan may run in a logged-in Chrome)
const skip = (u: URL) => ASSET.test(u.pathname) || DESTRUCTIVE.test(u.pathname + u.search);
// ponytail: a fixed budget (depth 3 × 50 links would be 125k pages); make it a contacts option if 100 proves too few
const MAX_PAGES = 100;

/**
 * mode "contacts": each start URL and its sub-pages (breadth-first, maxDepth hops, ≤ maxLinksPerPage per page) in one
 * background tab per lane, ≤ MAX_PAGES pages per start URL; one row per start URL with all its emails and social links.
 * A start page that fails becomes {_url, _error}; a failing sub-page is skipped.
 */
export async function runContacts(job: Extract<RemoteJob, { mode: "contacts" }>, emit: Emit, signal: AbortSignal): Promise<void> {
  job.urls.forEach(assertHttp);
  const respect = await respectsRobots(job.respectRobots);
  const o = await politeOptions(job.options, job.urls[0], respect, signal);
  const c = job.contacts;
  const tabs = laneTabs(o, respect, signal); // a disallowed sub-page is skipped like an unreachable one
  const policy = await unblockerPolicy(job.unblocker);
  const pause = () => (signal.aborted ? undefined : sleep(jitter(Math.min(o.delayMs, 10000), o.jitterPct)));
  let done = 0;
  try {
    await pool(
      job.urls,
      o.concurrency,
      async (start, i, w) => {
        const pages: PageEmails[] = []; // a page's links are only needed until its sub-pages are picked
        let page: PageInfo = {};
        let downgrade: "insecure_redirect" | undefined;
        const visit = async (url: string, start = false): Promise<string[]> => {
          const tabId = await tabs.load(w, url, start); // only the start page is tried twice: a sub-page that hangs is skipped
          if (start) downgrade = tabNote(tabId); // the start page's, like its status: a sub-page's load clears the tab's
          await inject(tabId);
          await clearBlockers(tabId, policy, signal);
          if (start) {
            page = await pageInfo(tabId);
            assertOk(page); // a sub-page's status is not checked: it only adds emails and links
          }
          const { emails, social, links } = await send<PageContacts>(tabId, { cmd: "contacts", options: c });
          pages.push({ emails, social });
          return links;
        };
        let row: Row;
        try {
          const seen = new Set([new URL(start).href.replace(/#.*$/, "")]);
          let frontier = subPages(await visit(start, true), start, c, seen, skip);
          for (let depth = 1; depth <= c.maxDepth && frontier.length && !signal.aborted; depth++) {
            const next: string[] = [];
            for (const url of frontier) {
              if (signal.aborted || pages.length >= MAX_PAGES) break;
              await pause();
              const links = await visit(url).catch(async () => (await tabs.reset(w), []));
              if (depth < c.maxDepth) next.push(...subPages(links, start, c, seen, skip));
            }
            frontier = next;
          }
          row = contactsRow(start, pages, c);
        } catch (e) {
          if (signal.aborted) return; // a stopped run: no row for the start page it did not get to
          await tabs.reset(w);
          row = { _url: start, _error: e instanceof Error ? e.message : String(e) };
        }
        if (downgrade) row._note = downgrade;
        row = pageRow(row, "contacts", page, new Date().toISOString());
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
