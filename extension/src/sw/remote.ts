import { pageBlocked, pageRow, structuredNote, type Candidate, type DetailsStep, type DetectReply, type Field, type PageInfo, type RemoteJob, type Row, type RowStatus, type RunEnd, type SelectorSet, type StopReason, type ToDaemon, type UnblockerPolicy } from "@hasat/shared";
import type { DetectedList, ItemMatch } from "../core/autodetect";
import type { ConcreteList } from "../core/extract";
import { cssFields, unique } from "../core/fields";
import type { Emit, ListJob } from "../jobs";
import { runApi } from "./capture";
import { runJson } from "./json";
import { runContacts } from "./contacts";
import { runCrawl } from "./crawl";
import { runDetails } from "./details";
import { runImages } from "./images";
import { runList } from "./list";
import { runMaps } from "./maps";
import { pagingFor } from "./paging";
import { runShopify } from "./shopify";
import { assertRobots, politeOptions, respectsRobots, robotsCheck } from "./robots";
import { jitter, sleep } from "../core/pool";
import { assertHttp, assertOk, closeTab, explainDownload, inject, openTab, pageInfo, send, waitLoaded } from "./tabs";
import { blockedError, CHALLENGE_MS, clearBlockers, passChallenge, unblockerPolicy } from "./unblock";

/** What withTab's look at the loaded page found: the captcha still guarding it after the policy (and the wait) had their say, and the wait. */
type Gate = Awaited<ReturnType<typeof passChallenge>>;

const firstCss = (s: SelectorSet) => s.candidates.find((c) => c.type === "css")?.value ?? "";

/**
 * Opens url in a background tab, runs fn with the content script injected, always closes the tab. A bot check that passes by itself
 * (AWS WAF's, Cloudflare's "Just a moment") is part of the load: on "handle" it gets what timeoutMs left, at most CHALLENGE_MS, to reload
 * into the page (passChallenge, stopped with signal); fn gets what is left of it (gate).
 */
async function withTab<T>(url: string, timeoutMs: number, policy: UnblockerPolicy, signal: AbortSignal | undefined, fn: (tabId: number, gate: Gate) => Promise<T>): Promise<T> {
  assertHttp(url);
  const tabId = await openTab(url);
  const end = Date.now() + timeoutMs;
  try {
    try {
      await waitLoaded(tabId, timeoutMs);
      await inject(tabId);
    } catch (e) {
      throw await explainDownload(e, url); // a download (a CSV) closes the tab: say what the URL is
    }
    const gate = await passChallenge(tabId, Math.min(CHALLENGE_MS, end - Date.now()), policy, signal);
    return await fn(tabId, gate);
  } finally {
    await closeTab(tabId);
  }
}

export async function detectRemote(url: string, respectRobots = true, timeoutMs = 30000): Promise<DetectReply> {
  assertHttp(url);
  await assertRobots(url, respectRobots);
  // detect has no unblocker of its own: the extension's settings say whether a bot check is waited for
  return withTab(url, timeoutMs, await unblockerPolicy(), undefined, async (tabId) => {
    // what the document is, first: a JSON, CSV or XML document is no list page — the lines of Chrome's XML viewer would be "lists" — so its
    // answer is no candidates and the note, and the lists are not even looked for
    const page = await send<PageInfo>(tabId, { cmd: "pageInfo" }, 5000).catch(() => ({}) as PageInfo);
    const facts = { status: page.httpStatus, title: page.title, contentType: page.contentType, ...(page.sniffed ? { sniffed: page.sniffed } : {}), ...(page.challenge ? { challenge: page.challenge } : {}) };
    // still AWS WAF's bot check after the wait: no list to look for, the daemon's hint says why
    if (structuredNote(page.contentType, page.sniffed) || page.challenge) return { candidates: [], page: facts };
    const { lists } = await send<{ lists: DetectedList[] }>(tabId, { cmd: "detectLists" }, 30_000); // bounded: the daemon waits for the whole answer (DETECT_WORK_MS)
    const candidates = lists.map((l, index) => ({ index, item: l.list.item, container: firstCss(l.list.container), count: l.count, fields: l.list.fields.map((f) => f.name), sample: l.sample, ...(l.rare.length ? { fields_rare: l.rare } : {}), ...(l.rareMore ? { fields_rare_more: l.rareMore } : {}) }));
    // a document that answered an error comes with its status and title even when lists were found (a nav menu is not the content); with none, also a block page
    const note = (page.httpStatus ?? 0) >= 400 || (!candidates.length && pageBlocked(facts));
    return note ? { candidates, page: facts } : candidates;
  });
}

/** Why an item css is no candidate, when the page knows: not css at all, the candidate whose container it selects, else the closest one. */
const near = (item: string, lists: DetectedList[], m?: ItemMatch | null) => {
  if (m && "invalid" in m) return `: ${item} is not a valid css selector`;
  const l = m ? lists[m.index] : undefined;
  if (!m || !l) return "; call detect_lists again";
  return m.container ? `: that is the container of candidate ${m.index}; its item is ${l.list.item} (${l.count} items)` : `; did you mean ${l.list.item} (${l.count} items)?`;
};

type ListRun = Extract<RemoteJob, { mode: "list" }>;
/** listFor's error for a page that has no such list (it loaded, nothing blocked it): in a list over several URLs that page's row is empty. */
const notFound = (message: string) => Object.assign(new Error(message), { notFound: true });

/**
 * The job's list on the open page: a recipe's list as is, else the detected candidate (by item: its signature, or a css that selects
 * exactly a candidate's items; then index). A captcha still guarding the page after withTab's look (gate) fails it: AWS WAF's challenge
 * with how long it was waited for, any other through clearBlockers (the solver, if on, else blocked:<category>).
 */
async function listFor(tabId: number, job: ListRun, gate: Gate, policy: UnblockerPolicy, signal: AbortSignal): Promise<ConcreteList> {
  // a JSON, CSV or XML document is no list page, whatever its DOM holds (the lines of Chrome's XML viewer would be read as rows)
  const doc = await send<PageInfo>(tabId, { cmd: "pageInfo" }, 5000).catch(() => ({}) as PageInfo);
  const kind = structuredNote(doc.contentType, doc.sniffed);
  if (kind) throw new Error(`${job.url}: ${kind}`);
  if (gate.left?.category === "waf_challenge") throw new Error(blockedError(gate.left, policy, gate.waitedMs));
  if (gate.left) await clearBlockers(tabId, policy, signal, { turnstileMs: 0, pollMs: 5000, stepMs: 1000 }); // waited already: no second wait
  if (job.list) {
    const { list } = await send<{ list: ConcreteList | null }>(tabId, { cmd: "resolveList", list: job.list });
    if (!list) throw notFound(`the recipe's list was not found on ${job.url} — the page changed; pick the list again`);
    return list;
  }
  const { lists, match } = await send<{ lists: DetectedList[]; match?: ItemMatch | null }>(tabId, { cmd: "detectLists", ...(job.item === undefined ? {} : { item: job.item }) });
  // by item signature when given (the index shifts when the page changes); the index breaks ties between same-signature lists
  const byIndex = lists[job.candidate];
  const found =
    job.item === undefined ? byIndex : byIndex?.list.item === job.item ? byIndex : (lists.find((l) => l.list.item === job.item) ?? (match && "exact" in match ? lists[match.index] : undefined));
  if (!found) {
    const page = await pageInfo(tabId);
    const e = page.embedded;
    if (e && !lists.length)
      throw notFound(`no list in ${job.url}'s HTML, but the page embeds one (${e.count} items): scrape mode api with this url and api {url_pattern: "${e.url_pattern}", items_path: "${e.items_path}"}`);
  }
  if (!found)
    throw notFound(
      job.item === undefined
        ? `No list #${job.candidate} on ${job.url} (found ${lists.length}). Call detect_lists to see the candidates.`
        : `list ${job.item} not found on page${near(job.item, lists, match)}`,
    );
  return found.list;
}

/** Runs a daemon job with the Phase-1 runners; rows/progress are streamed in batches of ≤50. Throws on failure; returns early when cancelled. Returns what goes with the run's done. */
export async function runRemote(runId: string, job: RemoteJob, out: (m: ToDaemon) => void, signal: AbortSignal): Promise<RunEnd | void> {
  if (signal.aborted) return;
  const emit: Emit = {
    async rows(rows, startIdx) {
      for (let k = 0; k < rows.length; k += 50) out({ type: "rows", runId, startIdx: startIdx + k, rows: rows.slice(k, k + 50) });
    },
    progress(done, total, message) {
      out({ type: "progress", runId, done, total, message });
    },
  };
  return runMode({ ...job, respectRobots: job.respectRobots ?? true }, emit, signal); // an agent's job follows robots.txt unless it says not to
}

/** A job of any mode, for the daemon and for the side panel's tools (tabId = the user's tab, used by maps). A list run returns its rareLater (RunEnd). */
export async function runMode(job: RemoteJob, emit: Emit, signal: AbortSignal, tabId?: number): Promise<RunEnd | void> {
  if ("url" in job) assertHttp(job.url); // first: a file:, chrome: or javascript: URL never reaches a robots.txt fetch
  const respect = await respectsRobots(job.respectRobots);
  // the one page a single-URL mode starts from (list, shopify's products.json, maps' place pages); the multi-URL modes check each URL
  if (job.mode === "list" && !job.urls && tabId === undefined) await assertRobots(job.url, respect, signal);
  if (job.mode === "shopify") await assertRobots(`${new URL(job.url).origin}/products.json`, respect, signal);
  if (job.mode === "maps" && respect) {
    const c = await robotsCheck(`${new URL(job.url).origin}/maps/place/x`, signal);
    if (!c.allowed) throw new Error(c.down ? c.reason : `${new URL(job.url).hostname}'s robots.txt disallows Maps place pages — run with respect_robots: false to take responsibility`);
  }
  if (job.mode === "contacts") return runContacts(job, emit, signal);
  if (job.mode === "images") return runImages(job, emit, signal);
  if (job.mode === "shopify") return runShopify(job, emit, signal);
  if (job.mode === "maps") return runMaps(job, emit, signal, tabId);
  if (job.mode === "api") return runApi(job, emit, signal);
  if (job.mode === "json") return runJson(job, emit, signal);
  if (job.mode === "crawl") return runCrawl(job, emit, signal);
  if (job.mode === "details") {
    job.urls.forEach(assertHttp);
    const steps: DetailsStep[] = [...(job.steps ?? [])];
    if (job.fields?.length) steps.push({ kind: "elements", fields: cssFields(job.fields) });
    for (const action of job.actions) steps.push({ kind: "action", action });
    await runDetails({ kind: "details", title: "", url: job.urls[0], urls: job.urls, steps, options: job.options, clean: false, unblocker: job.unblocker, respectRobots: respect }, emit, signal);
    return;
  }
  const policy = await unblockerPolicy(job.unblocker);
  if (job.urls) return runListUrls(job, job.urls, policy, respect, emit, signal);
  return withTab(job.url, job.options.timeoutMs, policy, signal, async (tabId, gate): Promise<RunEnd | undefined> => {
    const found = await listFor(tabId, job, gate, policy, signal);
    if (signal.aborted) return;
    const lj: ListJob = { kind: "list", title: "", url: job.url, tabId, list: jobColumns(job, found), pagination: await pagingFor(tabId, job.pagination, firstCss(found.container)), options: job.options, clean: false, unblocker: job.unblocker, respectRobots: respect };
    // runList leaves on lj.list the columns grown on later pages and the tally of later leaves that never became columns (runEnd). A run
    // that fails part way carries them on its error: its rows are in, and the bridge sends them with the failed done.
    let stop: StopReason | undefined; // why the pagination ended, when the page said (a sign-in wall)
    try {
      stop = await runList(lj, emit, signal);
    } catch (e) {
      throw Object.assign(e instanceof Error ? e : new Error(String(e)), { runEnd: runEnd(lj.list) });
    }
    return runEnd(lj.list, stop);
  });
}

/** fields replace every detected column and fieldsAdd come after whatever columns there are; either ends the auto: the agent has named columns of its own, so the list adds none behind its back while it reads on. */
function jobColumns(job: ListRun, found: ConcreteList): ConcreteList {
  const { auto: _auto, grown: _grown, ...plain } = found;
  const base: ConcreteList = job.fields?.length ? { ...plain, fields: cssFields(job.fields) } : found;
  const used = new Set(base.fields.map((f) => f.name));
  return job.fieldsAdd?.length ? { ...plain, fields: [...base.fields, ...cssFields(job.fieldsAdd).map((f) => ({ ...f, name: unique(f.name, used) }))] } : base;
}

/** What a list run ends with: the names of the columns it grew on later pages (the last list.grown fields; [] says none grew — the daemon leaves them out of columns_changed), the later leaves that never became columns (fields_rare_later), why it stopped. */
const runEnd = (list: ConcreteList | undefined, stop?: StopReason): RunEnd => ({
  grown: list?.grown ? (list.fields as Field[]).slice(-list.grown).map((f) => f.name) : [],
  ...(list?.rareLater?.length ? { rareLater: list.rareLater } : {}),
  ...(stop ? { stopReason: stop } : {}),
});

const WALL_STOP = "pagination stopped at a sign-in wall (login_required): the site shows more only to a signed-in user";
const WALL_NO_LIST = 'blocked:login_required — no list: the page shows a sign-in wall (the site shows it only to a signed-in user) — use browser: "chrome" or use_session: true if the user agrees';

/**
 * A list over several start URLs, one after another, each in a tab of its own, the run's delay (and the site's Crawl-delay) between them:
 * each page's list (its item, else its candidate index; a recipe's list) is read with the run's columns — the first list found decides them
 * (detected, or fields / fieldsAdd), its own pagination (max_pages per URL) — and an automatic list's columns grow on any page after the
 * first URL's first, as on any later page. maxItems counts the run's rows. Rows carry _source_url and _fetched_at; a URL that gave no
 * row (robots.txt, a load error, a captcha, an error page, no such list, an empty one) is one row {_source_url, _status, _error} and the
 * run goes on; one whose pagination failed or stopped at a sign-in wall after its rows adds a partial row. A stop ends it between pages
 * and during one (that page gets no row of its own).
 */
async function runListUrls(job: ListRun, urls: string[], policy: UnblockerPolicy, respect: boolean, emit: Emit, signal: AbortSignal): Promise<RunEnd | void> {
  urls.forEach(assertHttp); // every one before any tab opens
  const o = await politeOptions(job.options, urls[0], respect, signal);
  const max = o.maxItems ?? Infinity;
  let list: ConcreteList | undefined; // the run's columns once a page's list was found, with what they grew
  let stop: StopReason | undefined;
  let index = 0; // the next row's place in the run
  let taken = 0; // the data rows so far (maxItems)
  for (const [n, url] of urls.entries()) {
    if (n) await sleep(jitter(Math.min(o.delayMs, 10_000), o.jitterPct), signal);
    if (signal.aborted || taken >= max) break;
    const at = index;
    const before = taken;
    const out: Emit = {
      async rows(rows, k) {
        const now = new Date().toISOString();
        index = Math.max(index, at + k + rows.length);
        taken = before + (index - at);
        await emit.rows(rows.map((r) => ({ _source_url: url, ...r, _fetched_at: now })), at + k);
      },
      progress: (done, _total, message) => emit.progress(before + done, undefined, `URL ${n + 1} of ${urls.length}${message ? ` · ${message}` : ""}`),
    };
    let page: PageInfo = {};
    let wall = false;
    let note: Row | undefined; // the URL's own row: why it gave no rows, or what cut them short
    try {
      await assertRobots(url, respect, signal);
      const s = await withTab(url, o.timeoutMs, policy, signal, async (tabId, gate) => {
        const facts = () => send<PageInfo>(tabId, { cmd: "pageInfo" }, 5000).catch((): PageInfo => ({}));
        let found: ConcreteList;
        try {
          found = await listFor(tabId, { ...job, url }, gate, policy, signal);
        } catch (e) {
          page = await facts();
          if ((e as { notFound?: true }).notFound) wall = !!(await send<{ wall?: boolean }>(tabId, { cmd: "signInWall" }, 5000).catch(() => ({ wall: false }))).wall;
          throw e;
        }
        page = await facts();
        assertOk(page); // an error page's lists are its menus, not the content
        if (signal.aborted) return;
        // past the first list found: this page's list (where it is, what its items are) with the run's columns
        const here: ConcreteList = list ? { ...list, container: found.container, item: found.item, deep: found.deep } : jobColumns(job, found);
        const lj: ListJob = { kind: "list", title: "", url, tabId, list: here, pagination: await pagingFor(tabId, job.pagination, firstCss(found.container)), options: { ...o, maxItems: max - taken }, clean: false, unblocker: job.unblocker, respectRobots: respect, later: !!list };
        try {
          return await runList(lj, out, signal);
        } finally {
          list = lj.list;
        }
      });
      if (s) stop = s;
      if (s === "login_required" && taken > before) note = { _source_url: url, _status: "partial", _warning: WALL_STOP, _fetched_at: new Date().toISOString() };
      else if (taken === before && !signal.aborted) note = failed(url, page, "the list was found but gave no rows", "empty");
    } catch (e) {
      if (signal.aborted) break;
      const error = e instanceof Error ? e.message : String(e);
      note =
        taken > before
          ? failed(url, page, error, "partial")
          : wall
            ? failed(url, page, WALL_NO_LIST, "blocked")
            : failed(url, page, error, (e as { notFound?: true }).notFound && !((page.httpStatus ?? 0) >= 400) ? "empty" : undefined);
    }
    if (signal.aborted) break;
    if (note) await emit.rows([note], index++);
  }
  return runEnd(list, stop);
}

/** A URL's own row: its error, the status assessRow gives it (blocked, robots_disallowed, http_error, unsupported_format, error) unless status says, and what the page said of itself. */
const failed = (url: string, page: PageInfo, error: string, status?: RowStatus): Row => {
  const row = pageRow({ _source_url: url, _error: error }, "details", page, new Date().toISOString());
  return status ? { ...row, _status: status } : row;
};
