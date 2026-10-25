import { pageBlocked, structuredNote, type Candidate, type DetailsStep, type DetectReply, type Field, type PageInfo, type RemoteJob, type RunEnd, type SelectorSet, type ToDaemon } from "@hasat/shared";
import type { DetectedList } from "../core/autodetect";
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
import { assertRobots, respectsRobots, robotsCheck } from "./robots";
import { assertHttp, closeTab, explainDownload, inject, openTab, pageInfo, send, waitLoaded } from "./tabs";

const firstCss = (s: SelectorSet) => s.candidates.find((c) => c.type === "css")?.value ?? "";

/** Opens url in a background tab, runs fn with the content script injected, always closes the tab. */
async function withTab<T>(url: string, timeoutMs: number, fn: (tabId: number) => Promise<T>): Promise<T> {
  assertHttp(url);
  const tabId = await openTab(url);
  try {
    try {
      await waitLoaded(tabId, timeoutMs);
      await inject(tabId);
    } catch (e) {
      throw await explainDownload(e, url); // a download (a CSV) closes the tab: say what the URL is
    }
    return await fn(tabId);
  } finally {
    await closeTab(tabId);
  }
}

export async function detectRemote(url: string, respectRobots = true, timeoutMs = 30000): Promise<DetectReply> {
  assertHttp(url);
  await assertRobots(url, respectRobots);
  return withTab(url, timeoutMs, async (tabId) => {
    // what the document is, first: a JSON, CSV or XML document is no list page — the lines of Chrome's XML viewer would be "lists" — so its
    // answer is no candidates and the note, and the lists are not even looked for
    const page = await send<PageInfo>(tabId, { cmd: "pageInfo" }, 5000).catch(() => ({}) as PageInfo);
    const facts = { status: page.httpStatus, title: page.title, contentType: page.contentType, ...(page.sniffed ? { sniffed: page.sniffed } : {}) };
    if (structuredNote(page.contentType, page.sniffed)) return { candidates: [], page: facts };
    const { lists } = await send<{ lists: DetectedList[] }>(tabId, { cmd: "detectLists" }, 30_000); // bounded: the daemon waits for the whole answer (DETECT_WORK_MS)
    const candidates = lists.map((l, index) => ({ index, item: l.list.item, container: firstCss(l.list.container), count: l.count, fields: l.list.fields.map((f) => f.name), sample: l.sample, ...(l.rare.length ? { fields_rare: l.rare } : {}), ...(l.rareMore ? { fields_rare_more: l.rareMore } : {}) }));
    // a document that answered an error comes with its status and title even when lists were found (a nav menu is not the content); with none, also a block page
    const note = (page.httpStatus ?? 0) >= 400 || (!candidates.length && pageBlocked(facts));
    return note ? { candidates, page: facts } : candidates;
  });
}

/** The job's list on the open page: a recipe's list as is, else the detected candidate (by item signature, then index). */
async function listFor(tabId: number, job: Extract<RemoteJob, { mode: "list" }>): Promise<ConcreteList> {
  // a JSON, CSV or XML document is no list page, whatever its DOM holds (the lines of Chrome's XML viewer would be read as rows)
  const doc = await send<PageInfo>(tabId, { cmd: "pageInfo" }, 5000).catch(() => ({}) as PageInfo);
  const kind = structuredNote(doc.contentType, doc.sniffed);
  if (kind) throw new Error(`${job.url}: ${kind}`);
  if (job.list) {
    const { list } = await send<{ list: ConcreteList | null }>(tabId, { cmd: "resolveList", list: job.list });
    if (!list) throw new Error(`the recipe's list was not found on ${job.url} — the page changed; pick the list again`);
    return list;
  }
  const { lists } = await send<{ lists: DetectedList[] }>(tabId, { cmd: "detectLists" });
  // by item signature when given (the index shifts when the page changes); the index breaks ties between same-signature lists
  const byIndex = lists[job.candidate];
  const found = job.item === undefined ? byIndex : byIndex?.list.item === job.item ? byIndex : lists.find((l) => l.list.item === job.item);
  if (!found) {
    const page = await pageInfo(tabId);
    const e = page.embedded;
    if (e && !lists.length)
      throw new Error(`no list in ${job.url}'s HTML, but the page embeds one (${e.count} items): scrape mode api with this url and api {url_pattern: "${e.url_pattern}", items_path: "${e.items_path}"}`);
  }
  if (!found)
    throw new Error(
      job.item === undefined
        ? `No list #${job.candidate} on ${job.url} (found ${lists.length}). Call detect_lists to see the candidates.`
        : `list ${job.item} not found on page; call detect_lists again`,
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
  if (job.mode === "list" && tabId === undefined) await assertRobots(job.url, respect, signal);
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
  return withTab(job.url, job.options.timeoutMs, async (tabId): Promise<RunEnd | undefined> => {
    const found = await listFor(tabId, job);
    if (signal.aborted) return;
    // fields replace every detected column and fieldsAdd come after whatever columns there are; either ends the auto: the agent has named
    // columns of its own, so the list adds none behind its back while it reads on
    const { auto: _auto, grown: _grown, ...plain } = found;
    const base: ConcreteList = job.fields?.length ? { ...plain, fields: cssFields(job.fields) } : found;
    const used = new Set(base.fields.map((f) => f.name));
    const list: ConcreteList = job.fieldsAdd?.length ? { ...plain, fields: [...base.fields, ...cssFields(job.fieldsAdd).map((f) => ({ ...f, name: unique(f.name, used) }))] } : base;
    const pagination = await pagingFor(tabId, job.pagination, firstCss(found.container));
    const lj: ListJob = { kind: "list", title: "", url: job.url, tabId, list, pagination, options: job.options, clean: false, unblocker: job.unblocker, respectRobots: respect };
    // runList leaves on lj.list the columns grown on later pages, the last lj.list.grown fields (the daemon leaves them out of
    // columns_changed; [] says none grew), and the tally of later leaves that never became columns (fields_rare_later). A run that
    // fails part way carries them on its error (runEnd): its rows are in, and the bridge sends them with the failed done.
    const end = (): RunEnd => {
      const fields: Field[] = lj.list.fields;
      return { grown: lj.list.grown ? fields.slice(-lj.list.grown).map((f) => f.name) : [], ...(lj.list.rareLater?.length ? { rareLater: lj.list.rareLater } : {}) };
    };
    try {
      await runList(lj, emit, signal);
    } catch (e) {
      throw Object.assign(e instanceof Error ? e : new Error(String(e)), { runEnd: end() });
    }
    return end();
  });
}
