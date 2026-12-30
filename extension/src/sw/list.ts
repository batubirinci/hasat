import { cellText, DEFAULT_DELAYS, type Field, type PaginationSpec, type Row, type RunOptions, type StopReason } from "@hasat/shared";
import { bindProof } from "../core/cellSource";
import type { ListRead } from "../core/extract";
import { countPending, PENDING_EVENT } from "../core/nethook";
import { sleep } from "../core/pool";
import type { Emit, ListJob } from "../jobs";
import { robotsCheck } from "./robots";
import { inject, send, waitLoaded } from "./tabs";
import { clearBlockers, unblockerPolicy } from "./unblock";

/**
 * How long the end of a list is waited for (a slow click, a scroll's request in flight): never more than this, however long a page may take
 * to load (timeoutMs, the agent's timeout_seconds) — a click-paginated list ends after about two of these, as it always did.
 */
export const END_OF_LIST_WAIT_MS = 30_000;
/**
 * After a click or a navigation, a page's rows are taken once reads have had as many of them for SETTLE_MS — while a request is still
 * in flight, for up to 4 times as long: a page that renders 2 of its 20 items first is not a page of 2.
 */
const SETTLE_MS = 400;

/** A list's rows, page after page; why its pagination ended, when the page says (paginate). */
export async function runList(job: ListJob, emit: Emit, signal: AbortSignal): Promise<StopReason | undefined> {
  const policy = await unblockerPolicy(job.unblocker);
  job.list = { ...job.list, token: crypto.randomUUID() }; // the items this run's reads weigh for growth are its own (readList)
  let read1 = !!job.later;
  let preRan = false;
  const read = async () => {
    await clearBlockers(job.tabId, policy, signal); // before every page: a banner may come with the next one
    if (!preRan && job.preActions?.length) {
      preRan = true;
      await send(job.tabId, { cmd: "preActions", actions: job.preActions });
    }
    // the first read is the first page as detect_lists showed it: the columns grow from the second on (from the first, past a run's first URL)
    const { rows, source, ...next } = await send<ListRead>(job.tabId, { cmd: "extractList", list: job.list, grow: read1, ...(emit.captureSources ? {withSource:true} : {}) });
    if(emit.captureSources && source?.length === rows.length) rows.forEach((r,i)=>bindProof(r,source[i]));
    read1 = true;
    // an automatic list grew (a series went on, a leaf first showed): the next page reads those columns too; declined and the
    // rareLater tally (the leaves of later pages that are no column) go along, and the tally is on job.list when the run ends
    job.list = { ...job.list, ...next };
    return rows;
  };
  // rows are told apart by the columns the run started with: a page read again after its columns grew is the page already read
  const start = new Set(job.list.fields.map((f) => f.name));
  const key = job.list.auto ? (r: Row) => JSON.stringify(Object.keys(r).every((k) => start.has(k)) ? r : Object.fromEntries(Object.entries(r).filter(([k]) => start.has(k)))) : undefined;
  const idMatcher = job.pagination.method === "scroll" ? scrollIdentified(job.list.fields) : linked(job.list.fields);
  return paginate(job.tabId, job.pagination, job.options, read, emit, signal, job.respectRobots ?? false, idMatcher, key);
}

/**
 * A list row is identified by a link: one of the link (href) fields holds a real URL, not empty, `#` or `javascript:`, and not the
 * one link every row of the read shares (a "see all" on each card identifies nothing). A one-row read has nothing to compare with.
 * ponytail: the shared-link check costs O(rows) per row only when every row has the same link; a per-read cache if that ever shows.
 */
export function linked(fields: Field[]): (r: Row, rows?: Row[]) => boolean {
  const links = fields.filter((f) => f.attr === "href").map((f) => f.name);
  const real = (v: string) => v !== "" && !v.startsWith("#") && !v.endsWith("#") && !/^javascript:/i.test(v); // hrefs are absolute: "#" arrives as "<page>#"
  return (r, rows = []) =>
    links.some((c) => {
      const v = cellText(r[c]);
      return real(v) && (rows.length < 2 || rows.some((x) => cellText(x[c]) !== v));
    });
}

/** Identity matcher for scroll mode: recognizes href links plus unique data-id/id/sku columns on virtualized/recycled DOM lists. */
export function scrollIdentified(fields: Field[]): (r: Row, rows?: Row[]) => boolean {
  const byLink = linked(fields);
  const idCols = fields.filter((f) => f.attr === "data-id" || f.attr === "id" || f.name === "id" || f.name === "sku").map((f) => f.name);
  return (r, rows = []) =>
    byLink(r, rows) ||
    idCols.some((c) => {
      const v = cellText(r[c]).trim();
      return v !== "" && (rows.length < 2 || rows.some((x) => cellText(x[c]).trim() !== v));
    });
}

/**
 * Reads rows, then pages (scroll / click next) until a page adds nothing, maxPages or maxItems.
 * respectRobots: a page that robots.txt disallows ends the pagination (a side-panel run on the user's tab does not check).
 * Which rows are new: an `identified` row (it carries a link or key) is a duplicate when a row identical in every cell came before,
 * the same item shown again after an overlapping page. Any other row is never merged with another item: it counts by content in
 * the page on screen, so a re-read adds nothing, but two identical-looking items are two rows, on one page and on two (an overlap
 * between two pages of keyless rows is therefore emitted twice). A page read before (a Next that wraps around, the last page
 * shown again, an old page still showing) adds nothing and, once nothing else comes, ends the run: that is the brake on a loop.
 * scroll reads are cumulative and never compared as pages. rowKey says what a row is by (default: every cell): a list whose columns grow
 * leaves out the grown ones, so a row read again with more columns is the row it was. A list that ran out (no next control, or pages that
 * add nothing) on a page with a sign-in wall answers login_required: the site shows more only to a signed-in user.
 */
export async function paginate(tabId: number, p: PaginationSpec, o: RunOptions, read: () => Promise<Row[]>, emit: Emit, signal: AbortSignal, respectRobots = false, identified: (r: Row, rows: Row[]) => boolean = () => false, rowKey: (r: Row) => string = (r) => JSON.stringify(r)): Promise<StopReason | undefined> {
  const d = { ...DEFAULT_DELAYS, ...p.delays };
  const max = o.maxItems ?? Infinity;
  const seen = new Set<string>(); // identified rows, whole rows, for the whole run
  const shown = new Map<string, number>(); // other rows by content: how many of each came from the page on screen
  const pages = new Set<string>(); // every whole read of navigate / click_button so far
  let count = 0;
  let page = 1;

  async function readRows(): Promise<Row[]> {
    await inject(tabId);
    return read();
  }
  const extract = async () => take(await readRows());

  /** Emits the rows of a read that are new (see above); the count of them. */
  async function take(rows: Row[]): Promise<number> {
    const keys = rows.map(rowKey);
    if (p.method !== "scroll") {
      const sig = keys.join("\n");
      if (pages.has(sig)) return 0;
      pages.add(sig);
    }
    const ids = rows.map((r) => identified(r, rows));
    const here = new Map<string, number>();
    for (const [i, k] of keys.entries()) if (!ids[i]) here.set(k, (here.get(k) ?? 0) + 1);
    // navigate and click_button may replace the page: a read that lacks rows already shown is another page, all its rows are new
    // (scroll and a load-more only add; an empty read is a page still rendering, not another page)
    if (p.method !== "scroll" && rows.length && [...shown].some(([k, n]) => (here.get(k) ?? 0) < n)) shown.clear();
    const nth = new Map<string, number>();
    const fresh = rows
      .filter((_, i) => {
        const k = keys[i];
        if (ids[i]) {
          const dup = seen.has(k);
          seen.add(k);
          return !dup;
        }
        nth.set(k, (nth.get(k) ?? 0) + 1);
        return nth.get(k)! > (shown.get(k) ?? 0);
      })
      .slice(0, max - count);
    for (const [k, n] of here) shown.set(k, Math.max(n, shown.get(k) ?? 0));
    if (fresh.length) {
      await emit.rows(fresh, count);
      count += fresh.length;
    }
    emit.progress(count, undefined, p.method === "none" ? "" : `${p.method === "scroll" ? "Scroll" : "Page"} ${page}`);
    return fresh.length;
  }

  /**
   * After a click: the next page's rows, waited for up to timeoutMs (at most END_OF_LIST_WAIT_MS) — a slow fetch or a late render is not the end of the list.
   * The page is taken once it has finished rendering (SETTLE_MS), so its rows are emitted once and a page shown again is known by
   * all of its rows; at the deadline the last read is taken as it is. A page that adds nothing (the old one still showing) is waited
   * past. A read that fails while the page is still changing (a late navigation) is retried until the deadline.
   */
  async function extractNext(): Promise<number> {
    const end = Date.now() + Math.min(o.timeoutMs, END_OF_LIST_WAIT_MS);
    const attempt = () => readRows().catch((e: unknown) => (Date.now() < end ? null : Promise.reject(e)));
    const quiet = async () => {
      const net = await send<{ pending: number; idleMs: number }>(tabId, { cmd: "netIdle" }).catch(() => ({ pending: 0, idleMs: Infinity }));
      return !(net.pending > 0) && !(net.idleMs < SETTLE_MS);
    };
    let last = -1; // the row count of the read before
    let since = 0; // since when the reads have had that many rows
    for (;;) {
      const rows = await attempt();
      if (signal.aborted) return 0;
      const n = rows?.length ?? -1;
      if (n !== last) [last, since] = [n, Date.now()];
      const late = Date.now() >= end;
      const held = Date.now() - since;
      if (rows && (late || (n > 0 && held >= SETTLE_MS && (held >= 4 * SETTLE_MS || (await quiet()))))) {
        const fresh = await take(rows);
        if (fresh || late || count >= max) return fresh;
        last = -1; // rows read before: the next page may still come
      }
      if (late) return 0;
      await sleep(n > 0 ? SETTLE_MS / 2 : d.contentLoadMs);
    }
  }

  /**
   * After a scroll: the rows that came. Nothing yet while the page has a fetch/XHR in flight, or ended one within
   * contentLoadMs, waits for it (up to timeoutMs, at most END_OF_LIST_WAIT_MS): a slow batch is not the end of the list, a page gone quiet is — so the
   * end of a list costs no more than before. ponytail: a page that polls without pause keeps it waiting until then.
   */
  async function extractScrolled(): Promise<number> {
    const end = Date.now() + Math.min(o.timeoutMs, END_OF_LIST_WAIT_MS);
    for (;;) {
      const n = await extract();
      if (n || count >= max || signal.aborted || Date.now() >= end) return n;
      const net = await send<{ pending: number; idleMs: number }>(tabId, { cmd: "netIdle" }).catch(() => ({ pending: 0, idleMs: Infinity }));
      if (!net.pending && net.idleMs >= d.contentLoadMs) return 0;
      await sleep(Math.min(250, d.contentLoadMs));
    }
  }

  await extract();
  const maxSteps = p.maxPages ?? (p.method === "scroll" ? 50 : 1000);
  let misses = 0;
  let ranOut = false; // the list ended by itself, not at max_pages, max_items or a stop
  while (p.method !== "none" && page < maxSteps && count < max && !signal.aborted) {
    page++;
    if (p.method === "scroll") {
      // the requests the scroll starts must be counted: the counter goes in first (once per page)
      await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: countPending, args: [PENDING_EVENT] }).catch(() => {});
      await send(tabId, { cmd: "scrollBottom" });
      await sleep(d.contentLoadMs);
    } else {
      if (!p.next) throw new Error("This pagination mode needs a selected button.");
      const before = (await chrome.tabs.get(tabId)).url;
      // a click that navigates can drop the reply; treat that as a successful click
      const { ok } = await send<{ ok: boolean }>(tabId, { cmd: "click", target: p.next }).catch(() => ({ ok: true }));
      if (!ok) {
        ranOut = true; // button gone or disabled → last page
        break;
      }
      if (p.method === "navigate") {
        await sleep(d.navigationMs);
        await waitLoaded(tabId, o.timeoutMs, before);
        const now = (await chrome.tabs.get(tabId)).url;
        if (respectRobots && now && !(await robotsCheck(now, signal)).allowed) break; // fetched by the click already; not extracted
        await sleep(d.pageLoadMs);
      } else await sleep(d.contentLoadMs);
    }
    misses = (await (p.method === "scroll" ? extractScrolled() : extractNext())) ? 0 : misses + 1;
    if (misses >= (p.method === "navigate" ? 1 : 2)) {
      ranOut = true;
      break;
    }
  }
  if (!ranOut || signal.aborted) return undefined;
  await inject(tabId).catch(() => {});
  const { wall } = await send<{ wall?: boolean }>(tabId, { cmd: "signInWall" }, 5000).catch(() => ({ wall: false }));
  return wall ? "login_required" : undefined;
}
