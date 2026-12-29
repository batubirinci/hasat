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
import { jitter, pool, sleep } from "../core/pool";
import { tabNote } from "./insecure";
import { assertHttp, assertOk, closeTab, explainDownload, inject, openTab, pageInfo, recoverInsecure, send, timedOut, triedTwice, waitLoaded } from "./tabs";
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
      await recoverInsecure(tabId, timeoutMs);
      await inject(tabId, url);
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
  return withTab(url, timeoutMs, await unblockerPolicy(), undefined, async (tabId, gate) => {
    // what the document is, first: a JSON, CSV or XML document is no list page — the lines of Chrome's XML viewer would be "lists" — so its
    // answer is no candidates and the note, and the lists are not even looked for
    const page = await send<PageInfo>(tabId, { cmd: "pageInfo" }, 5000).catch(() => ({}) as PageInfo);
    // a captcha the policy left guarding the page (AWS WAF's own challenge is page.challenge)
    const captcha = gate.left && gate.left.category !== "waf_challenge" ? gate.left.category : undefined;
    const facts = { status: page.httpStatus, title: page.title, contentType: page.contentType, ...(page.sniffed ? { sniffed: page.sniffed } : {}), ...(page.challenge ? { challenge: page.challenge } : {}), ...(captcha ? { captcha } : {}) };
    // still AWS WAF's bot check after the wait, or a captcha: no list to look for, the daemon's hint says why
    if (structuredNote(page.contentType, page.sniffed) || page.challenge || captcha) return { candidates: [], page: facts };
    const { lists } = await send<{ lists: DetectedList[] }>(tabId, { cmd: "detectLists" }, 30_000); // bounded: the daemon waits for the whole answer (DETECT_WORK_MS)
    const candidates = lists.map((l, index) => ({ index, item: l.list.item, container: firstCss(l.list.container), count: l.count, fields: l.list.fields.map((f) => f.name), sample: l.sample, ...(l.rare.length ? { fields_rare: l.rare } : {}), ...(l.rareMore ? { fields_rare_more: l.rareMore } : {}) }));
    // a document that answered an error comes with its status and title even when lists were found (a nav menu is not the content); with none, also a block page
    const note = (page.httpStatus ?? 0) >= 400 || (!candidates.length && pageBlocked(facts));
    if (note) return { candidates, page: facts };
    // no list on a page that loaded: a sign-in wall may be why
    const wall = !candidates.length && !!(await send<{ wall?: boolean }>(tabId, { cmd: "signInWall" }, 5000).catch(() => ({ wall: false })))?.wall;
    return wall ? { candidates, page: { ...facts, wall: true as const } } : candidates;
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
/** An explicit item css matched no element. Not an empty list: the row's _reason is no_match. */
const noMatch = (message: string) => Object.assign(new Error(message), { noMatch: true });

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
  if (job.preActions?.length) await send(tabId, { cmd: "preActions", actions: job.preActions });
  if (job.list) {
    const { list } = await send<{ list: ConcreteList | null }>(tabId, { cmd: "resolveList", list: job.list });
    if (!list) throw notFound(`the recipe's list was not found on ${job.url} — the page changed; pick the list again`);
    return list;
  }
  const { lists, match, direct, hits } = await send<{ lists: DetectedList[]; match?: ItemMatch | null; hits?: number; direct?: ConcreteList }>(tabId, { cmd: "detectLists", ...(job.item === undefined ? {} : { item: job.item }) });
  // by item signature when given (the index shifts when the page changes); the index breaks ties between same-signature lists.
  // an explicit item the detector did not offer (a page with one item: the detector wants three) is the list of the elements it matches
  const byIndex = lists[job.candidate];
  const found =
    job.item === undefined ? byIndex : byIndex?.list.item === job.item ? byIndex : (lists.find((l) => l.list.item === job.item) ?? (match && "exact" in match ? lists[match.index] : undefined));
  if (found) return found.list;
  if (job.item !== undefined && direct) return direct;
  if (!found) {
    const page = await pageInfo(tabId);
    const e = page.embedded;
    if (e && !lists.length && !hits)
      throw notFound(`no list in ${job.url}'s HTML, but the page embeds one (${e.count} items): scrape mode api with this url and api {url_pattern: "${e.url_pattern}", items_path: "${e.items_path}"}`);
  }
  if (job.item !== undefined && hits === 0 && !(match && ("invalid" in match || match.container))) throw noMatch(`list ${job.item} not found on page: it matched nothing on ${job.url}`);
  throw notFound(
    job.item === undefined
      ? `No list #${job.candidate} on ${job.url} (found ${lists.length}). Call detect_lists to see the candidates.`
      : `list ${job.item} not found on page${near(job.item, lists, match)}`,
  );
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
    if (!c.allowed) throw new Error(c.down ? c.reason : `${new URL(job.url).hostname}'s robots.txt disallows Maps place pages — run with respect_robots: false and robots_reason (the user's permission) to take responsibility`);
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
    await runDetails({ kind: "details", title: "", url: job.urls[0], urls: job.urls, steps, options: job.options, clean: false, unblocker: job.unblocker, respectRobots: respect, ...(job.preActions?.length ? { preActions: job.preActions } : {}) }, emit, signal);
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
    const note = tabNote(tabId);
    const noted: Emit = note ? { progress: emit.progress, rows: (rows, start) => emit.rows(rows.map((r) => (r._note ? r : { ...r, _note: note })), start) } : emit;
    try {
      stop = await runList(lj, noted, signal);
    } catch (e) {
      throw Object.assign(e instanceof Error ? e : new Error(String(e)), { runEnd: runEnd(lj.list) });
    }
    return runEnd(lj.list, stop);
  });
}

/**
 * fields replace every detected column and fieldsAdd come after whatever columns there are; either ends the auto: the agent has named columns of its own, so the list adds none behind its back while it reads on.
 * A fieldsAdd named like a detected column takes its place (the daemon's cleaning keeps the agent's columns by their names); named like
 * one of the agent's own fields, it is numbered after it.
 */
function jobColumns(job: ListRun, found: ConcreteList): ConcreteList {
  const { auto: _auto, grown: _grown, ...plain } = found;
  const base: ConcreteList = job.fields?.length ? { ...plain, fields: cssFields(job.fields) } : found;
  if (!job.fieldsAdd?.length) return base;
  const add = cssFields(job.fieldsAdd);
  const kept = base === found ? base.fields.filter((f) => !add.some((a) => a.name === f.name)) : base.fields;
  const used = new Set(kept.map((f) => f.name));
  return { ...plain, fields: [...kept, ...add.map((f) => ({ ...f, name: unique(f.name, used) }))] };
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
 * A later page's list (a copy of the run's from when that page started, grown there) folded into the run's: the columns it grew that
 * the run lacks go to the end as grown, with its rare and declined leaves; nothing the run has is replaced (pages run side by side).
 * ponytail: matched by name — two pages growing different leaves under one name keep the first's; a column per css|attr if it shows up.
 */
function withGrowth(list: ConcreteList, g: ConcreteList): ConcreteList {
  const have = new Set(list.fields.map((f) => f.name));
  const added = g.fields.filter((f) => !have.has(f.name));
  const rare = [...(list.rareLater ?? [])];
  for (const r of g.rareLater ?? []) {
    const at = rare.findIndex((x) => x.css === r.css && x.attr === r.attr);
    if (at < 0) rare.push(r);
    else if (r.items > rare[at].items) rare[at] = r;
  }
  const declined = [...new Set([...(list.declined ?? []), ...(g.declined ?? [])])];
  return {
    ...list,
    ...(added.length ? { fields: [...list.fields, ...added], grown: (list.grown ?? 0) + added.length } : {}),
    ...(g.kinds ? { kinds: { ...g.kinds, ...list.kinds } } : {}),
    ...(rare.length ? { rareLater: rare } : {}),
    ...(declined.length ? { declined } : {}),
  };
}

/** A column as what it reads (css|attr), whatever its name and place. */
const colKey = (f: Field) => `${f.selector?.candidates[0]?.value ?? ":scope"}|${f.attr}`;
/** A list's columns by name, each with what it reads. */
const colMap = (fields: Field[]) => new Map(fields.map((f) => [f.name, colKey(f)]));
const names = (fields: Field[]) => fields.slice(0, 10).map((f) => f.name).join(", ") + (fields.length > 10 ? ` and ${fields.length - 10} more` : "");
const isNotFound = (e: unknown) => !!(e as { notFound?: true } | null)?.notFound;
const isNoMatch = (e: unknown) => !!(e as { noMatch?: true } | null)?.noMatch;

/**
 * A list over several start URLs, one after another, each in a tab of its own, the run's delay (raised to the page's site's Crawl-delay)
 * before each: each page's list (its item, else its candidate index; a recipe's list) is read with the run's columns — the first page
 * that gives rows decides them (detected, or fields / fieldsAdd), its own pagination (max_pages per URL) — and an automatic list's columns
 * grow on any page after it, as on any later page. Pages should share one template: on the later pages a column reads only elements of
 * the kinds it read on the first (baseKinds), and a page whose own list is of another layout (it lacks or reads otherwise columns of the run where the list moved, or 30% of them) gets a partial note. maxItems counts the run's
 * rows. Rows carry _source_url and _fetched_at; a URL that gave no row (robots.txt, a load error, a captcha, an error page, a document,
 * no such list, an empty one, a sign-in wall) is one row {_source_url, _status, _error} and the run goes on; one cut short after its rows
 * (an error, a sign-in wall, other columns) adds a partial row. A page that did not load in time is tried once more. A stop ends it
 * between pages and during one (that page gets no row of its own).
 */
async function runListUrls(job: ListRun, urls: string[], policy: UnblockerPolicy, respect: boolean, emit: Emit, signal: AbortSignal): Promise<RunEnd | void> {
  urls.forEach(assertHttp); // every one before any tab opens
  const max = job.options.maxItems ?? Infinity;
  let list: ConcreteList | undefined; // the run's columns once a page gave rows with them, with what they grew
  let kinds: Record<string, string[]> | undefined; // what each column read on that page (an automatic list)
  let base: { cols: Map<string, string>; names: string; item?: string; container: string } | undefined; // that page's own columns, and where its list was
  let stop: StopReason | undefined;
  let index = 0; // the next row's place in the run
  let taken = 0; // the data rows so far (maxItems)
  // rows go out in URL order: URL next (every URL before it is out) sends its rows as they are read; the ones after it hold theirs
  // (reading: each URL's rows until they are out) until it is their turn
  let next = 0;
  let sent = 0; // URL next's rows that are out
  const reading = new Map<number, Row[]>();
  /** URL next's rows read so far that are not out yet, as far as max_items leaves room for them. */
  const flush = async (rows: Row[] = []) => {
    const more = rows.slice(sent, sent + Math.max(0, max - taken));
    if (!more.length) return;
    const at = index;
    [sent, index, taken] = [sent + more.length, index + more.length, taken + more.length]; // before the await: a read meanwhile sends only what comes after
    await emit.rows(more, at);
  };
  // delay_ms is a gap between starts. A site's Crawl-delay is a gap between starts to that site, waited without holding the other sites.
  let slot = Promise.resolve();
  let nextStart = 0;
  const hostNext = new Map<string, number>();
  const pace = async (url: string, delayMs: number, signal: AbortSignal) => {
    const host = new URL(url).host;
    let wait = 0;
    const plan = slot.then(() => {
      const now = Date.now();
      const prev = hostNext.get(host);
      wait = prev === undefined ? delayMs : Math.max(0, prev - now);
      hostNext.set(host, now + wait + delayMs);
    });
    slot = plan.then(() => {}, () => {});
    await plan;
    if (wait) await sleep(wait, signal);
    const gap = Math.min(job.options.delayMs, 10_000);
    const go = slot.then(async () => {
      const hold = Math.max(0, nextStart - Date.now());
      if (hold) await sleep(hold, signal);
      nextStart = Date.now() + gap;
    });
    slot = go.then(() => {}, () => {});
    await go;
  };
  /** A URL's read: its rows, its own row (note), the list as it grew there, and why its pagination stopped. */
  type Page = { halt: boolean; produced: Row[]; note?: Row; grown?: ConcreteList; stop?: StopReason };
  // signal: the run's, or a later page's (stopped once max_items is reached in URL order)
  const runOne = async (n: number, url: string, signal: AbortSignal): Promise<Page> => {
    if (signal.aborted || taken >= max) return { halt: true, produced: [] };
    const o = await politeOptions(job.options, url, respect, signal).catch(() => job.options); // its site's Crawl-delay (a stop: the check below)
    if (n) await pace(url, jitter(Math.min(o.delayMs, 10_000), o.jitterPct), signal);
    if (signal.aborted) return { halt: true, produced: [] };
    const before = taken;
    const produced: Row[] = [];
    reading.set(n, produced);
    let pageTaken = 0;
    let downgrade: "insecure_redirect" | undefined;
    let grown: ConcreteList | undefined;
    const out: Emit = {
      async rows(rows, k) {
        const now = new Date().toISOString();
        const stamped = rows.map((r) => ({ _source_url: url, ...r, ...(downgrade && !r._note ? { _note: downgrade } : {}), _fetched_at: now }));
        if (n === next && k < sent) [index, taken, sent] = [index - sent + k, taken - sent + k, k]; // rows read again go out again, at their places
        produced.splice(k, Math.max(0, produced.length - k), ...stamped); // runList replaces from k
        pageTaken = produced.length;
        if (n === next) await flush(produced); // first in line: out as they are read
      },
      progress: (done, _total, message) => emit.progress(before + done, undefined, `URL ${n + 1} of ${urls.length}${message ? ` · ${message}` : ""}`),
    };
    let page: PageInfo = {};
    let wall = false;
    let other: string | undefined; // this page's own columns, when they are not the run's
    const visit = () =>
      withTab(url, o.timeoutMs, policy, signal, async (tabId, gate) => {
        downgrade = tabNote(tabId);
        const facts = () => send<PageInfo>(tabId, { cmd: "pageInfo" }, 5000).catch((): PageInfo => ({}));
        const walled = async () => void (wall = !!(await send<{ wall?: boolean }>(tabId, { cmd: "signInWall" }, 5000).catch(() => ({ wall: false }))).wall);
        let found: ConcreteList;
        try {
          found = await listFor(tabId, { ...job, url }, gate, policy, signal);
        } catch (e) {
          page = await facts();
          if (isNotFound(e) || isNoMatch(e)) await walled();
          throw e;
        }
        page = await facts();
        assertOk(page); // an error page's lists are its menus, not the content
        if (signal.aborted) return;
        // past the first: this page's list (where it is, what its items are) with the run's columns, read only from the kinds they read there
        const here: ConcreteList = list ? { ...list, container: found.container, item: found.item, deep: found.deep, ...(kinds ? { baseKinds: kinds } : {}) } : jobColumns(job, found);
        if (list?.auto && base) {
          // another layout: columns of the run that this page's own list lacks (nothing reads their css|attr) or reads otherwise (its column
          // of that name reads another css|attr: a badge in front shifted it), where the list itself moved (another item or container), or
          // 30% of them. An extra column is growth's business, and one optional leaf can pass the 20% rule on one page and not on the next of
          // the same template — neither is a reason.
          const own = colMap(found.fields);
          const reads = new Set(own.values());
          const off = [...base.cols].filter(([name, key]) => !reads.has(key) || (own.has(name) && own.get(name) !== key)).length;
          const moved = found.item !== base.item || firstCss(found.container) !== base.container;
          if (off && (moved || off >= base.cols.size * 0.3)) other = `here: ${names(found.fields)}; the run's: ${base.names}`;
        }
        const k = !list && here.auto ? (await send<{ kinds?: Record<string, string[]> }>(tabId, { cmd: "listKinds", list: here }, 5000).catch(() => ({ kinds: undefined }))).kinds : undefined;
        const lj: ListJob = { kind: "list", title: "", url, tabId, list: here, pagination: await pagingFor(tabId, job.pagination, firstCss(found.container)), options: { ...o, maxItems: max - taken }, clean: false, unblocker: job.unblocker, respectRobots: respect, later: !!list };
        try {
          const s = await runList(lj, out, signal);
          if (pageTaken === 0 && !signal.aborted) await walled(); // no row: a sign-in wall may be why (pagination none never looks)
          return s;
        } finally {
          // the first page that gives rows decides the columns; a later page may grow them, applied in URL order when its rows are emitted
          if (pageTaken > 0 && !list) [list, kinds, base] = [lj.list, kinds ?? k, base ?? { cols: colMap(found.fields), names: names(found.fields), item: found.item, container: firstCss(found.container) }];
          else if (pageTaken > 0 && list) grown = lj.list;
        }
      });
    let note: Row | undefined; // the URL's own row: why it gave no rows, or what cut them short
    let pageStop: StopReason | undefined; // the run's stop reason once this page is emitted (one max_items cut is not read)
    try {
      await assertRobots(url, respect, signal);
      let s: StopReason | undefined;
      try {
        s = await visit();
      } catch (e) {
        if (!timedOut(e) || signal.aborted || pageTaken > 0) throw e;
        await sleep(jitter(Math.min(o.delayMs, 10_000), o.jitterPct), signal); // once more, in a new tab, after the delay
        if (signal.aborted) throw e;
        s = await visit().catch((e2: unknown) => Promise.reject(timedOut(e2) ? triedTwice(o.timeoutMs) : e2));
      }
      pageStop = s;
      const warns = [s === "login_required" ? WALL_STOP : "", other ? `this page's list has other columns (${other}) — read with the first page's; cells may be empty or shifted: scrape it on its own` : ""].filter(Boolean);
      if (pageTaken === 0 && !signal.aborted) note = wall ? failed(url, page, WALL_NO_LIST, "blocked") : failed(url, page, "the list was found but gave no rows", "empty");
      else if (warns.length) note = { _source_url: url, _status: "partial", _warning: warns.join("; "), _fetched_at: new Date().toISOString() };
    } catch (e) {
      if (signal.aborted) return { halt: true, produced, grown };
      const error = e instanceof Error ? e.message : String(e);
      const status = page.httpStatus ?? 0;
      note =
        pageTaken > 0
          ? failed(url, page, error, "partial")
          : wall
            ? failed(url, page, WALL_NO_LIST, "blocked")
            : (isNotFound(e) || isNoMatch(e)) && status >= 400
              ? failed(url, page, `HTTP ${status}`) // the page is an error: that is why the list is not on it
              : isNoMatch(e)
                ? { ...failed(url, page, error, "empty"), _reason: "no_match" as const } // a page without the list, said why
                : failed(url, page, error, isNotFound(e) ? "empty" : undefined);
    }
    if (signal.aborted) return { halt: true, produced, grown };
    return { halt: false, produced, note, grown, stop: pageStop };
  };
  /** URL next's rows that are not out yet, then its own row unless max_items cut it short; true: the run ends with it (no later URL goes out). */
  const emitPage = async (page: Page) => {
    if (page.grown) list = list ? withGrowth(list, page.grown) : page.grown;
    await flush(page.produced);
    const whole = sent === page.produced.length; // max_items cut none of its rows
    if (page.stop && whole) stop = page.stop; // a page max_items cut short never got to its wall
    if (page.note && whole) await emit.rows([page.note], index++); // a note is not a data row
    if (page.halt || taken >= max) return true;
    reading.delete(next);
    [next, sent] = [next + 1, 0];
    return false;
  };
  // the first page that gives rows decides the columns, so it runs alone; the pages after it run together and emit in URL order
  let n = 0;
  for (; n < urls.length; n++) {
    const page = await runOne(n, urls[n], signal);
    if (await emitPage(page)) return runEnd(list, stop);
    if (list) {
      n++;
      break;
    }
  }
  const rest = urls.slice(n).map((url, i) => ({ url, n: n + i }));
  if (rest.length) {
    const done = new Map<number, Page>();
    let stopped = false;
    let flushing = Promise.resolve();
    // the run's stop, or max_items reached in URL order: the pages still reading stop, their rows would be left out
    const cut = new AbortController();
    const stopAll = () => cut.abort();
    signal.addEventListener("abort", stopAll, { once: true });
    const pageSignal = cut.signal;
    // rows read and not out yet (URL next's that are out are in taken): once they and the emitted ones reach max_items, no later page is needed
    const waiting = () => [...reading.values()].reduce((sum, r) => sum + r.length, 0) - sent;
    try {
      await pool(rest, Math.max(1, job.options.concurrency || 1), async (item) => {
        if (stopped || pageSignal.aborted || taken + waiting() >= max) return;
        done.set(item.n, await runOne(item.n, item.url, pageSignal));
        const run = flushing.then(async () => {
          while (!stopped && done.has(next)) {
            const page = done.get(next)!;
            done.delete(next);
            if (await emitPage(page)) {
              stopped = true;
              cut.abort();
            }
          }
          if (!stopped) await flush(reading.get(next)); // first in line now while still reading: what it read goes out, the rest as it comes
        });
        flushing = run.then(() => {}, () => {});
        await run;
      }, signal);
    } finally {
      signal.removeEventListener("abort", stopAll);
    }
  }
  return runEnd(list, stop);
}

/**
 * A URL's own row: its error, the status assessRow gives it (blocked, robots_disallowed, http_error, unsupported_format, error) unless status
 * says — a JSON, CSV or XML document is unsupported_format — and what the page said of itself.
 */
const failed = (url: string, page: PageInfo, error: string, status?: RowStatus): Row => {
  const row = pageRow({ _source_url: url, _error: error }, "details", page, new Date().toISOString());
  const kind = status ?? (structuredNote(page.contentType, page.sniffed) ? "unsupported_format" : undefined);
  return kind ? { ...row, _status: kind } : row;
};
