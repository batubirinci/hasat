# scraper61 Phase 3 — Recipes & Automation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Recipes become first-class. The daemon stores them, runs them now or on a schedule, diffs consecutive runs and delivers rows to sinks. Agents manage them through MCP; people manage them in the side panel (RECIPES tab, "Save as recipe"). Old Ultimate Web Scraper recipes can be imported. Agents also get network/API capture (`capture_api` + `scrape mode:"api"`) and URL discovery (`discover_urls`). Headless runs can borrow the user's logged-in session (after the user allows it) and go through a configured proxy.

**Architecture:** DOM work stays in the extension, and the daemon still never touches a page.
- **Recipes** live in the daemon's SQLite (`recipes` table) because the scheduler runs there. A recipe becomes an ordinary `RemoteJob`. A list job can now carry a picked list (`list`, full SelectorSets) and a picked next button (`pagination.next`). The extension then skips detection: a new content command `resolveList` turns the recipe list into a concrete list on the page.
- **Scheduler:** `croner` starts runs and never overlaps two runs of one recipe. Every recipe run (scheduled or `run_recipe`) delivers its rows to the recipe's sinks when it ends.
- **Sinks:** named sinks (postgres / webhook / sheets, secrets included) live only in `~/.scraper61/config.json` (0600). Recipes reference them by name, or inline secret-free file sinks.
- **capture_api:** registers a MAIN-world fetch/XHR hook for the capture tab's host, only for the duration of the capture. An ISOLATED relay forwards records to the service worker.
- **discover_urls:** `sitemap` is fetched by the daemon; `crawl` is an extension job.
- **Cookies:** the user's Chrome asks the user in a small extension window before it hands a domain's cookies to the daemon. The daemon adds them to the headless context as in-memory session cookies.

**Tech Stack:**
- Phase 2 stack, plus `croner` 10 (scheduler and cron validation) and `pg` 8 (postgres sink, loaded lazily)
- `node:crypto` for the webhook HMAC and the Google service-account JWT (no googleapis)
- `chrome.scripting.registerContentScripts` (world MAIN, document_start)
- `chrome.cookies` as an optional permission

**Spec:** `docs/superpowers/specs/2026-10-19-scraper61-design.md` §3.2, §3.3, §4, §4.2, §5–§8, §11 phase 3.

**Deviations from spec, decided here:**
- (a) Recipe validation (zod) lives only in the daemon; `shared` has the TS types. The legacy importer lives in the daemon too, not in `shared` (§3.1): its only user is `import_recipe`, and the panel imports through the daemon.
- (b) Phase 3 recipe modes are `list`, `details` and `api`. Legacy `EXTRACT_PAGES_EMAIL`, `EXTRACT_PAGES_TEXT` and `EXTRACT_PAGES_GOOGLE_MAPS` are import errors until Phase 4. Legacy `EXTRACT_PAGES` element steps are import errors too: their format is undocumented, so the fields have to be re-picked in the panel.
- (c) Recipe `start` has `urls` only. `urlsFrom` and `start.sitemap` are skipped: `discover_urls` plus `run_recipe {urls}` cover them. There is no per-recipe `proxy` (the proxy is global, headless only) and no `unblocker` (Phase 4).
- (d) Recipes never hold secrets. A recipe names sinks from `config.json` or inlines a file sink (`csv|json|jsonl|xlsx|sqlite`). The `sqlite` sink writes one `<recipe>.db` per recipe in the exports dir (no path). `images_dir` is Phase 4.
- (e) `run_recipe` delivers to the recipe's sinks too, not only scheduled runs, because a recipe's sinks are its outputs.
- (f) A scheduled run that cannot start (it needs a session and no Chrome is connected) is recorded as a `failed` run with error `skipped: …`, on browser `none`. There is no new run status.
- (g) `discover_urls source:"crawl"` is a run (job mode `crawl`, rows `{url, depth}`), so it waits ≤ wait_seconds like `scrape` and continues in the background. `source:"sitemap"` is fetched by the daemon synchronously, bounded to 50 files, 10 MB and 10 s each.
- (h) Tool arguments stay snake_case: `scrape api:{url_pattern, items_path}`, and `capture_api` returns `url_pattern` and `items_path`. The stored Recipe keeps the spec's camelCase (`api:{urlPattern, itemsPath}`, `pagination.nextCss`).
- (i) Headless cookies are added as session cookies (no expiry). Chromium therefore keeps them in memory and never writes them to the headless profile, and they are cleared from the context when the run ends. The registrable domain is a heuristic: no Public Suffix List.
- (j) `diff_runs` counts rows without a key value (`unkeyed`) but does not compare them. When a key repeats within a run, its last row wins.

---

## File structure

```
shared/src/recipe.ts              Recipe, RecipeList, SinkRef (TS types only)
shared/src/protocol.ts            RemoteJob: list.list, details.steps, pagination.next/delays; modes api, crawl;
                                  capture/cookies requests; CaptureAction, Endpoint, SessionCookie
extension/src/core/autodetect.ts  + concreteList (a recipe list → the concrete list on this page)
extension/src/core/netapi.ts      pathTemplate, findItemsPath, flatten, apiRows, summarize
extension/src/core/nethook.ts     installNetHook (MAIN-world fetch/XHR hook)
extension/src/content/nethook.ts  registered MAIN-world script
extension/src/content/netrelay.ts registered ISOLATED relay → service worker
extension/src/content/index.ts    + resolveList, links
extension/src/messages.ts         + resolveList, links
extension/src/sw/paging.ts        pagingFor (a job's pagination on the open page)
extension/src/sw/list.ts          paginate (shared by list and api runs)
extension/src/sw/remote.ts        recipe lists, recipe detail steps, api/crawl dispatch
extension/src/sw/capture.ts       withCapture, captureRemote, runApi, recordNet, clearStaleCaptures
extension/src/sw/crawl.ts         runCrawl
extension/src/sw/cookies.ts       askCookies, cookieAnswer
extension/src/sw/tabs.ts          + assertHttp (moved from remote.ts)
extension/src/sw/bridge.ts        reply helper; capture and cookies requests
extension/src/sw/index.ts         net / cookieAnswer messages; stale capture cleanup
extension/src/ui/daemon.ts        daemonConnected, daemonCall, downloadRecipe
extension/src/ui/sidepanel/RecipesView.tsx, SaveRecipe.tsx; App.tsx (RECIPES), ListTool.tsx, PageTool.tsx (Save as recipe)
extension/src/ui/confirm.ts, extension/static/confirm.html   session confirmation window
extension/static/manifest.json    optional_permissions ["cookies"], version 0.3.0
extension/build.mjs               + nethook, netrelay (iife), confirm (esm)
daemon/src/recipe.ts              recipeObject / recipeSchema (zod), recipeToJob
daemon/src/legacy.ts              importLegacy (ultimate-web-scraper/recipe v1)
daemon/src/store.ts               recipes table; runs.recipe_id, runs.sink_errors
daemon/src/diff.ts                diffRows
daemon/src/config.ts              + loadFileConfig (config.json: sinks, headless.proxy)
daemon/src/sinks.ts               file, sqlite, webhook, postgres, sheets sinks; deliver, deliverAll
daemon/src/scheduler.ts           createScheduler (croner)
daemon/src/sitemap.ts             sitemapUrls, pathTree
daemon/src/hub.ts                 request() for any request/reply message
daemon/src/headless.ts            launchOptions (proxy), session cookies
daemon/src/api.ts, schemas.ts, mcp.ts, daemon.ts   tools and wiring
daemon/test/*.test.ts, extension/test/*.test.ts     unit tests
daemon/e2e/fixtures.ts, daemon/e2e/mcp.e2e.test.ts  catalog that changes, webhook receiver, JSON-API page, sitemaps
README.md, docs/superpowers/specs/2026-10-19-scraper61-design.md
```

Every commit ends with `-m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`. Run commands from the repo root.

---

# Milestone A — Recipes, scheduler, diffs, sinks

### Task 1: Recipe types and job extensions in `shared`

**Files:**
- Create: `shared/src/recipe.ts`
- Modify: `shared/src/protocol.ts`, `shared/src/index.ts`

This task has no runtime behaviour, so the compiler is the test.

- [ ] **Step 1: Recipe types**

`shared/src/recipe.ts`:
```ts
import type { CleanOptions } from "./clean";
import type { DetailsStep, Field, RunOptions, SelectorSet } from "./index";
import type { CssField, RemotePagination } from "./protocol";

/** A list in a recipe. item omitted (legacy import) = the container's most common child signature; fields "auto" = detected on the page at run time. */
export type RecipeList = { container: SelectorSet; item?: string; fields: Field[] | "auto"; deep?: boolean };
export type RecipeMode = "list" | "details" | "api";
export type FileSinkType = "csv" | "json" | "jsonl" | "xlsx" | "sqlite";
/** A sink name from ~/.scraper61/config.json (where secrets live), or an inline file sink: a recipe never holds secrets. */
export type SinkRef = string | { type: FileSinkType };

/**
 * Stored in the daemon's SQLite (the scheduler runs there). A list recipe is either panel-picked (list + pagination.next)
 * or agent-style (item/candidate re-detect the list, optional CSS fields, pagination "auto").
 */
export type Recipe = {
  kind: "scraper61/recipe";
  schemaVersion: 1;
  id: string;
  name: string;
  mode: RecipeMode;
  start: { urls?: string[] };
  list?: RecipeList;
  item?: string;
  candidate?: number;
  fields?: CssField[];
  pagination?: RemotePagination;
  details?: { steps: DetailsStep[] };
  api?: { urlPattern: string; itemsPath: string };
  options: RunOptions;
  cleaning?: Partial<CleanOptions> | false;
  key?: string;
  requiresSession?: boolean;
  browser?: "auto" | "chrome" | "headless";
  sinks?: SinkRef[];
  schedule?: { cron: string; enabled: boolean };
};
```

- [ ] **Step 2: Jobs carry a recipe list, a picked next button and detail steps**

In `shared/src/protocol.ts` replace
```ts
import type { DetailsAction, PaginationMethod, Row, RunOptions } from "./index";
```
with
```ts
import type { DetailsAction, DetailsStep, PaginationDelays, PaginationMethod, Row, RunOptions, SelectorSet } from "./index";
import type { RecipeList } from "./recipe";
```
and replace
```ts
export type RemotePagination = { method: PaginationMethod | "auto"; nextCss?: string; maxPages?: number };
export type RemoteJob =
  /** item (from detect_lists) picks the list by its item signature; candidate (index) is the fallback and the tiebreak. */
  | { mode: "list"; url: string; candidate: number; item?: string; fields?: CssField[]; pagination: RemotePagination; options: RunOptions }
  | { mode: "details"; urls: string[]; fields?: CssField[]; actions: DetailsAction[]; options: RunOptions };
```
with
```ts
/** next = a picked SelectorSet (panel recipes, legacy imports); nextCss = an agent's CSS. */
export type RemotePagination = { method: PaginationMethod | "auto"; nextCss?: string; next?: SelectorSet; maxPages?: number; delays?: Partial<PaginationDelays> };
export type RemoteJob =
  /**
   * list (recipes) = use this list, no detection. Otherwise item (from detect_lists) picks the list by its item signature;
   * candidate (index) is the fallback and the tiebreak.
   */
  | { mode: "list"; url: string; candidate: number; item?: string; list?: RecipeList; fields?: CssField[]; pagination: RemotePagination; options: RunOptions }
  /** steps (recipes) come first, then fields, then actions. */
  | { mode: "details"; urls: string[]; fields?: CssField[]; actions: DetailsAction[]; steps?: DetailsStep[]; options: RunOptions };
```

In `shared/src/index.ts` replace
```ts
export * from "./protocol";
```
with
```ts
export * from "./protocol";
export * from "./recipe";
```

- [ ] **Step 3: Verify**

Run: `npm run typecheck && npm test`
Expected: typecheck exits 0; every existing test still passes.

- [ ] **Step 4: Commit**

```bash
git add shared/src
git commit -m "feat(shared): Recipe type; list jobs can carry a recipe list and a picked next button" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: The extension runs recipe lists and detail steps

**Files:**
- Create: `extension/src/sw/paging.ts`
- Modify: `extension/src/core/autodetect.ts`, `extension/src/messages.ts`, `extension/src/content/index.ts`, `extension/src/sw/remote.ts`
- Test: `extension/test/autodetect.test.ts`, `extension/test/remote.test.ts`

- [ ] **Step 1: Write the failing tests**

In `extension/test/autodetect.test.ts` replace
```ts
import { detectLists, findNextButton } from "../src/core/autodetect";
```
with
```ts
import { concreteList, detectLists, findNextButton } from "../src/core/autodetect";
```
and append at the end of the file:
```ts

describe("concreteList", () => {
  const set = (css: string) => ({ candidates: [{ type: "css" as const, value: css }] });

  it("derives the item and the fields of an imported list from its container", () => {
    document.body.innerHTML = `<main><div class="grid">${cards(5)}<div class="ad">Ad</div></div></main>`;
    const l = concreteList(document, { container: set("div.grid"), fields: "auto" });
    expect(l).toMatchObject({ item: "div.card", container: set("div.grid") });
    expect(l!.fields.map((f) => f.name)).toContain("price");
    expect(extractList(document, l!)).toHaveLength(5);
  });

  it("keeps a picked item and fields; null when the container or its items are gone", () => {
    document.body.innerHTML = `<div class="grid">${cards(3)}</div>`;
    const fields = [{ name: "t", selector: set("h3"), attr: "text", type: "text" as const }];
    expect(concreteList(document, { container: set("div.grid"), item: "div.card", fields })).toEqual({ container: set("div.grid"), item: "div.card", fields });
    expect(concreteList(document, { container: set("#nope"), fields: "auto" })).toBeNull();
    expect(concreteList(document, { container: set("div.grid"), item: "li.x", fields })).toBeNull();
  });
});
```

In `extension/test/remote.test.ts` replace
```ts
import { DEFAULT_OPTIONS, type RemoteJob } from "@scraper61/shared";

const runList = vi.fn(async (..._a: unknown[]) => {});
vi.mock("../src/sw/list", () => ({ runList: (...a: unknown[]) => runList(...a) }));
```
with
```ts
import { DEFAULT_OPTIONS, type DetailsStep, type RemoteJob } from "@scraper61/shared";

const runList = vi.fn(async (..._a: unknown[]) => {});
vi.mock("../src/sw/list", () => ({ runList: (...a: unknown[]) => runList(...a) }));
const runDetails = vi.fn(async (..._a: unknown[]) => {});
vi.mock("../src/sw/details", () => ({ runDetails: (...a: unknown[]) => runDetails(...a) }));
```
replace
```ts
const tabs = { create: vi.fn(async () => ({ id: 7 })), get: async () => ({ status: "complete", url: "x" }), remove: vi.fn(async () => {}), sendMessage: async (_t: number, m: { cmd: string }) => (sent.push(m), m.cmd === "detectLists" ? { lists } : { next: null }) };
```
with
```ts
let resolved: unknown = null; // the content script's answer to resolveList
const answer = (cmd: string) => (cmd === "detectLists" ? { lists } : cmd === "resolveList" ? { list: resolved } : { next: null });
const tabs = { create: vi.fn(async () => ({ id: 7 })), get: async () => ({ status: "complete", url: "x" }), remove: vi.fn(async () => {}), sendMessage: async (_t: number, m: { cmd: string }) => (sent.push(m), answer(m.cmd)) };
```
replace
```ts
  beforeEach(() => {
    runList.mockClear();
```
with
```ts
  beforeEach(() => {
    runList.mockClear();
    runDetails.mockClear();
```
and replace the last test and the end of the file
```ts
  it("tracks its tab in session storage while open", async () => {
    await detectRemote("https://a.test");
    expect(tabs.remove).toHaveBeenCalledWith(7);
    expect(session).toEqual({});
  });
});
```
with
```ts
  it("tracks its tab in session storage while open", async () => {
    await detectRemote("https://a.test");
    expect(tabs.remove).toHaveBeenCalledWith(7);
    expect(session).toEqual({});
  });

  it("runs a recipe list as is: no detection, its picked next button and delays", async () => {
    resolved = { container: { candidates: [{ type: "css", value: "#r" }] }, item: "li.r", fields: [] };
    const next = { candidates: [{ type: "xpath" as const, value: "//a[.='›']" }], byteSize: 40 };
    await run(job({ list: { container: { candidates: [{ type: "css", value: "#r" }] }, fields: "auto" }, pagination: { method: "navigate", next, delays: { pageLoadMs: 5 } } }));
    expect(sent.map((m) => m.cmd)).toEqual(["resolveList"]);
    expect(runList.mock.calls[0][0]).toMatchObject({ list: { item: "li.r" }, pagination: { method: "navigate", next, delays: { pageLoadMs: 5 } } });
  });

  it("fails clearly when a recipe's list is gone", async () => {
    resolved = null;
    await expect(run(job({ list: { container: { candidates: [{ type: "css", value: "#gone" }] }, fields: "auto" } }))).rejects.toThrow(/recipe's list was not found/);
  });

  it("puts a recipe's detail steps before fields and actions", async () => {
    const step: DetailsStep = { kind: "elements", fields: [{ name: "t", selector: null, attr: "text", type: "text" }] };
    await run({ mode: "details", urls: ["https://a.test/1"], steps: [step], fields: [{ name: "h", css: "h1" }], actions: ["json_ld"], options: DEFAULT_OPTIONS });
    expect(runDetails.mock.calls[0][0]).toMatchObject({ steps: [step, { kind: "elements", fields: [{ name: "h" }] }, { kind: "action", action: "json_ld" }] });
  });
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `npm test -- extension/test/autodetect.test.ts extension/test/remote.test.ts`
Expected: FAIL — `concreteList` is not exported, and the recipe-list tests call `detectLists` instead of `resolveList`.

- [ ] **Step 3: `concreteList`**

In `extension/src/core/autodetect.ts` replace
```ts
import type { Row, SelectorSet } from "@scraper61/shared";
import { deepItemsOf, isRich, levelAt, type ListPick } from "./detect";
```
with
```ts
import type { RecipeList, Row, SelectorSet } from "@scraper61/shared";
import { deepItemsOf, isRich, itemsOf, levelAt, type ListPick } from "./detect";
```
replace
```ts
import { queryAll, selectorSetFor } from "./selectors";
```
with
```ts
import { queryAll, resolve, selectorSetFor } from "./selectors";
```
and append at the end of the file:
```ts

/**
 * A recipe's list on this page, or null when its container (or every item) is gone. item omitted (legacy imports) = the most
 * common item signature among the container's children; fields "auto" = detected now.
 */
export function concreteList(doc: Document, l: RecipeList): ConcreteList | null {
  const container = resolve(doc, l.container);
  if (!container) return null;
  const item = l.item ?? [...container.children].map((c) => levelAt(c)).sort((a, b) => (b?.items.length ?? 0) - (a?.items.length ?? 0))[0]?.item;
  if (!item) return null;
  const items = l.deep ? deepItemsOf(container, item) : itemsOf(container, item);
  if (!items.length) return null;
  return { container: l.container, item, fields: l.fields === "auto" ? autoFields(items) : l.fields, ...(l.deep ? { deep: true } : {}) };
}
```

- [ ] **Step 4: The `resolveList` content command**

In `extension/src/messages.ts` replace
```ts
import type { DetailsStep, Field, Row, SelectorSet } from "@scraper61/shared";
```
with
```ts
import type { DetailsStep, Field, RecipeList, Row, SelectorSet } from "@scraper61/shared";
```
and replace
```ts
  | { cmd: "findNext"; container?: string };
```
with
```ts
  | { cmd: "findNext"; container?: string }
  | { cmd: "resolveList"; list: RecipeList };
```

In `extension/src/content/index.ts` replace
```ts
import { detectLists, findNextButton } from "../core/autodetect";
```
with
```ts
import { concreteList, detectLists, findNextButton } from "../core/autodetect";
```
and replace
```ts
    case "extractPage":
      return { row: await extractPage(m.steps) };
```
with
```ts
    case "resolveList":
      await waitForContent(document, 8000, 400, 2);
      return { list: concreteList(document, m.list) };
    case "extractPage":
      return { row: await extractPage(m.steps) };
```

- [ ] **Step 5: Pagination of a daemon job**

`extension/src/sw/paging.ts`:
```ts
import type { PaginationSpec, RemotePagination, SelectorSet } from "@scraper61/shared";
import type { NextButton } from "../core/autodetect";
import { send } from "./tabs";

export const cssSet = (css: string): SelectorSet => ({ candidates: [{ type: "css", value: css }] });

/** A daemon job's pagination on the open page: a picked next (recipes), CSS (agents), or "auto": the next/load-more control after container, else scroll. */
export async function pagingFor(tabId: number, p: RemotePagination, container?: string): Promise<PaginationSpec> {
  const base = { maxPages: p.maxPages, delays: p.delays };
  if (p.method !== "auto") return { ...base, method: p.method, next: p.next ?? (p.nextCss ? cssSet(p.nextCss) : undefined) };
  const { next } = await send<{ next: NextButton | null }>(tabId, { cmd: "findNext", container });
  // no next/load-more control: try infinite scroll (it stops by itself after two scrolls without new rows)
  return next ? { ...base, method: next.navigates ? "navigate" : "click_button", next: next.selector } : { ...base, method: "scroll" };
}
```

- [ ] **Step 6: `runRemote` uses the recipe list and steps**

Replace the whole of `extension/src/sw/remote.ts` with:
```ts
import type { Candidate, DetailsStep, RemoteJob, SelectorSet, ToDaemon } from "@scraper61/shared";
import type { DetectedList } from "../core/autodetect";
import type { ConcreteList } from "../core/extract";
import { cssFields } from "../core/fields";
import type { Emit } from "../jobs";
import { runDetails } from "./details";
import { runList } from "./list";
import { pagingFor } from "./paging";
import { closeTab, inject, openTab, send, waitLoaded } from "./tabs";

const firstCss = (s: SelectorSet) => s.candidates.find((c) => c.type === "css")?.value ?? "";

/** Agent-supplied URLs are opened in the user's browser: only http(s), never file:, chrome:, javascript:… */
function assertHttp(url: string): void {
  let ok = false;
  try {
    ok = /^https?:$/.test(new URL(url).protocol);
  } catch {
    // not a URL
  }
  if (!ok) throw new Error(`refusing to open ${url}: only http(s) URLs are allowed`);
}

/** Opens url in a background tab, runs fn with the content script injected, always closes the tab. */
async function withTab<T>(url: string, timeoutMs: number, fn: (tabId: number) => Promise<T>): Promise<T> {
  assertHttp(url);
  const tabId = await openTab(url);
  try {
    await waitLoaded(tabId, timeoutMs);
    await inject(tabId);
    return await fn(tabId);
  } finally {
    await closeTab(tabId);
  }
}

export function detectRemote(url: string): Promise<Candidate[]> {
  return withTab(url, 30000, async (tabId) => {
    const { lists } = await send<{ lists: DetectedList[] }>(tabId, { cmd: "detectLists" });
    return lists.map((l, index) => ({ index, item: l.list.item, container: firstCss(l.list.container), count: l.count, fields: l.list.fields.map((f) => f.name), sample: l.sample }));
  });
}

/** The job's list on the open page: a recipe's list as is, else the detected candidate (by item signature, then index). */
async function listFor(tabId: number, job: Extract<RemoteJob, { mode: "list" }>): Promise<ConcreteList> {
  if (job.list) {
    const { list } = await send<{ list: ConcreteList | null }>(tabId, { cmd: "resolveList", list: job.list });
    if (!list) throw new Error(`the recipe's list was not found on ${job.url} — the page changed; pick the list again`);
    return list;
  }
  const { lists } = await send<{ lists: DetectedList[] }>(tabId, { cmd: "detectLists" });
  // by item signature when given (the index shifts when the page changes); the index breaks ties between same-signature lists
  const byIndex = lists[job.candidate];
  const found = job.item === undefined ? byIndex : byIndex?.list.item === job.item ? byIndex : lists.find((l) => l.list.item === job.item);
  if (!found)
    throw new Error(
      job.item === undefined
        ? `No list #${job.candidate} on ${job.url} (found ${lists.length}). Call detect_lists to see the candidates.`
        : `list ${job.item} not found on page; call detect_lists again`,
    );
  return found.list;
}

/** Runs a daemon job with the Phase-1 runners; rows/progress are streamed in batches of ≤50. Throws on failure; returns early when cancelled. */
export async function runRemote(runId: string, job: RemoteJob, out: (m: ToDaemon) => void, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  const emit: Emit = {
    async rows(rows, startIdx) {
      for (let k = 0; k < rows.length; k += 50) out({ type: "rows", runId, startIdx: startIdx + k, rows: rows.slice(k, k + 50) });
    },
    progress(done, total, message) {
      out({ type: "progress", runId, done, total, message });
    },
  };
  if (job.mode === "details") {
    job.urls.forEach(assertHttp);
    const steps: DetailsStep[] = [...(job.steps ?? [])];
    if (job.fields?.length) steps.push({ kind: "elements", fields: cssFields(job.fields) });
    for (const action of job.actions) steps.push({ kind: "action", action });
    await runDetails({ kind: "details", title: "", url: job.urls[0], urls: job.urls, steps, options: job.options, clean: false }, emit, signal);
    return;
  }
  await withTab(job.url, job.options.timeoutMs, async (tabId) => {
    const found = await listFor(tabId, job);
    if (signal.aborted) return;
    const list: ConcreteList = job.fields?.length ? { ...found, fields: cssFields(job.fields) } : found;
    const pagination = await pagingFor(tabId, job.pagination, firstCss(found.container));
    await runList({ kind: "list", title: "", url: job.url, tabId, list, pagination, options: job.options, clean: false }, emit, signal);
  });
}
```

- [ ] **Step 7: Run the tests**

Run: `npm test -- extension/test && npm run typecheck`
Expected: PASS (the earlier remote tests included: `findNext` is still sent with the chosen list's container).

- [ ] **Step 8: Commit**

```bash
git add extension/src extension/test/autodetect.test.ts extension/test/remote.test.ts
git commit -m "feat(ext): run recipe lists as picked (resolveList), picked next buttons and recipe detail steps" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Store — recipes table, run ↔ recipe, sink errors

**Files:**
- Modify: `daemon/src/store.ts`
- Test: `daemon/test/store.test.ts`

- [ ] **Step 1: Write the failing tests**

In `daemon/test/store.test.ts` replace
```ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openStore } from "../src/store";
```
with
```ts
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_OPTIONS, type Recipe } from "@scraper61/shared";
import { openStore } from "../src/store";
```
and replace the end of the file
```ts
    expect(s2.getRun("b")).toMatchObject({ status: "failed", row_count: 0 });
  });
});
```
with
```ts
    expect(s2.getRun("b")).toMatchObject({ status: "failed", row_count: 0 });
  });

  it("keeps recipes and links runs to them", () => {
    const s = openStore(file());
    const r = { kind: "scraper61/recipe", schemaVersion: 1, id: "rcp1", name: "A", mode: "list", start: { urls: ["https://a.test"] }, options: DEFAULT_OPTIONS } as Recipe;
    s.saveRecipe(r);
    s.saveRecipe({ ...r, name: "B" });
    expect(s.listRecipes()).toEqual([{ ...r, name: "B" }]);
    s.createRun("x", "headless", "{}", "rcp1");
    s.finishRun("x", "completed", null);
    s.createRun("y", "headless", "{}", "rcp1");
    expect(s.recipeRuns("rcp1", 5).map((x) => x.id)).toEqual(["y", "x"]);
    expect(s.recipeRuns("rcp1", 5, "running").map((x) => x.id)).toEqual(["y"]);
    s.setSinkErrors("x", ["hook: HTTP 500"]);
    expect(s.getRun("x")).toMatchObject({ recipe_id: "rcp1", sink_errors: '["hook: HTTP 500"]' });
    expect(s.deleteRecipe("rcp1")).toBe(true);
    expect(s.deleteRecipe("rcp1")).toBe(false);
    expect(s.getRecipe("rcp1")).toBeUndefined();
  });

  it("adds the recipe columns to a Phase-2 database", () => {
    const f = file();
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
    const old = new DatabaseSync(f);
    old.exec(
      "CREATE TABLE runs (id TEXT PRIMARY KEY, status TEXT NOT NULL, browser TEXT NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER, row_count INTEGER NOT NULL DEFAULT 0, error TEXT, spec TEXT NOT NULL)",
    );
    old.close();
    const s = openStore(f);
    s.createRun("r", "chrome", "{}", "rcp");
    expect(s.getRun("r")).toMatchObject({ recipe_id: "rcp", sink_errors: null });
  });
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `npm test -- daemon/test/store.test.ts`
Expected: FAIL — `s.saveRecipe is not a function`.

- [ ] **Step 3: Implement**

Replace the whole of `daemon/src/store.ts` with:
```ts
import { createRequire } from "node:module";
import type { Recipe, Row } from "@scraper61/shared";

// loaded via require: Vite 5 (vitest 2) doesn't know node:sqlite and strips the "node:" prefix on a static import
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export type RunStatus = "running" | "completed" | "partial" | "failed" | "cancelled";
export type RunRecord = {
  id: string;
  status: RunStatus;
  browser: string;
  started_at: number;
  finished_at: number | null;
  row_count: number;
  error: string | null;
  spec: string;
  recipe_id: string | null;
  /** JSON string[] of failed sink deliveries */
  sink_errors: string | null;
};

export function openStore(file: string) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, status TEXT NOT NULL, browser TEXT NOT NULL, started_at INTEGER NOT NULL,
      finished_at INTEGER, row_count INTEGER NOT NULL DEFAULT 0, error TEXT, spec TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS rows (run_id TEXT NOT NULL, idx INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (run_id, idx));
    CREATE TABLE IF NOT EXISTS recipes (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL);`);
  // databases created by Phase 2 lack the Phase-3 run columns
  const cols = (db.prepare("PRAGMA table_info(runs)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("recipe_id")) db.exec("ALTER TABLE runs ADD COLUMN recipe_id TEXT");
  if (!cols.includes("sink_errors")) db.exec("ALTER TABLE runs ADD COLUMN sink_errors TEXT");
  const insert = db.prepare("INSERT OR REPLACE INTO rows (run_id, idx, data) VALUES (?, ?, ?)");
  const tx = (fn: () => void) => {
    db.exec("BEGIN");
    try {
      fn();
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };
  const countRows = (runId: string) => Number((db.prepare("SELECT count(*) AS n FROM rows WHERE run_id = ?").get(runId) as { n: number }).n);
  const rows = (runId: string, offset = 0, limit = -1): Row[] =>
    (db.prepare("SELECT data FROM rows WHERE run_id = ? ORDER BY idx LIMIT ? OFFSET ?").all(runId, limit, offset) as { data: string }[]).map((r) => JSON.parse(r.data));

  return {
    /** Call only once this daemon owns the port: then nothing else can be running, and anything still "running" was orphaned. */
    recoverOrphans() {
      db.prepare(
        `UPDATE runs SET row_count = (SELECT count(*) FROM rows WHERE run_id = runs.id),
           status = CASE WHEN (SELECT count(*) FROM rows WHERE run_id = runs.id) > 0 THEN 'partial' ELSE 'failed' END,
           finished_at = ?, error = coalesce(error, 'daemon restarted during the run') WHERE status = 'running'`,
      ).run(Date.now());
    },
    createRun(id: string, browser: string, spec: string, recipeId: string | null = null) {
      db.prepare("INSERT INTO runs (id, status, browser, started_at, spec, recipe_id) VALUES (?, 'running', ?, ?, ?, ?)").run(id, browser, Date.now(), spec, recipeId);
    },
    addRows(runId: string, startIdx: number, batch: Row[]) {
      tx(() => batch.forEach((r, k) => insert.run(runId, startIdx + k, JSON.stringify(r))));
    },
    replaceRows(runId: string, all: Row[]) {
      tx(() => {
        db.prepare("DELETE FROM rows WHERE run_id = ?").run(runId);
        all.forEach((r, k) => insert.run(runId, k, JSON.stringify(r)));
      });
    },
    rows,
    countRows,
    finishRun(id: string, status: RunStatus, error: string | null) {
      db.prepare("UPDATE runs SET status = ?, error = ?, finished_at = ?, row_count = ? WHERE id = ?").run(status, error, Date.now(), countRows(id), id);
    },
    setSinkErrors(id: string, errors: string[]) {
      db.prepare("UPDATE runs SET sink_errors = ? WHERE id = ?").run(errors.length ? JSON.stringify(errors) : null, id);
    },
    getRun(id: string): RunRecord | undefined {
      return db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as unknown as RunRecord | undefined;
    },
    listRuns(limit: number): RunRecord[] {
      return db.prepare("SELECT * FROM runs ORDER BY started_at DESC, rowid DESC LIMIT ?").all(limit) as unknown as RunRecord[];
    },
    /** A recipe's runs, newest first, optionally of one status. */
    recipeRuns(recipeId: string, limit: number, status?: RunStatus): RunRecord[] {
      const where = status ? "recipe_id = ? AND status = ?" : "recipe_id = ?";
      const args = status ? [recipeId, status, limit] : [recipeId, limit];
      return db.prepare(`SELECT * FROM runs WHERE ${where} ORDER BY started_at DESC, rowid DESC LIMIT ?`).all(...args) as unknown as RunRecord[];
    },
    saveRecipe(r: Recipe) {
      db.prepare("INSERT OR REPLACE INTO recipes (id, data, updated_at) VALUES (?, ?, ?)").run(r.id, JSON.stringify(r), Date.now());
    },
    getRecipe(id: string): Recipe | undefined {
      const r = db.prepare("SELECT data FROM recipes WHERE id = ?").get(id) as { data: string } | undefined;
      return r && (JSON.parse(r.data) as Recipe);
    },
    listRecipes(): Recipe[] {
      return (db.prepare("SELECT data FROM recipes ORDER BY updated_at DESC, rowid DESC").all() as { data: string }[]).map((r) => JSON.parse(r.data) as Recipe);
    },
    deleteRecipe(id: string): boolean {
      return Number(db.prepare("DELETE FROM recipes WHERE id = ?").run(id).changes) > 0;
    },
    close: () => db.close(),
  };
}
export type Store = ReturnType<typeof openStore>;
```

- [ ] **Step 4: Run the tests**

Run: `npm test -- daemon/test/store.test.ts && npm run typecheck`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add daemon/src/store.ts daemon/test/store.test.ts
git commit -m "feat(daemon): recipes table; runs remember their recipe and sink errors" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 4: Recipe schema (zod) and recipe → job

**Files:**
- Create: `daemon/src/recipe.ts`
- Modify: `daemon/src/schemas.ts`, `daemon/package.json` (croner), `daemon/build.mjs`
- Test: `daemon/test/recipe.test.ts`

- [ ] **Step 1: Add croner**

```bash
npm install croner@^10.0.1 -w @scraper61/daemon
```
Expected: `daemon/package.json` dependencies gain `"croner": "^10.0.1"`.

In `daemon/build.mjs` replace
```js
  external: ["@modelcontextprotocol/sdk", "playwright", "playwright-core", "ws", "xlsx", "zod"],
```
with
```js
  external: ["@modelcontextprotocol/sdk", "croner", "playwright", "playwright-core", "ws", "xlsx", "zod"],
```

- [ ] **Step 2: Write the failing test**

`daemon/test/recipe.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import { DEFAULT_OPTIONS, type Recipe } from "@scraper61/shared";
import { recipeSchema, recipeToJob } from "../src/recipe";

const base = { name: "Laptops", mode: "list", start: { urls: ["https://a.test/list"] } };
const parse = (x: object) => recipeSchema.parse({ ...base, ...x }) as Recipe;
const issues = (x: object) => {
  const r = recipeSchema.safeParse({ ...base, ...x });
  return r.success ? "" : r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
};

describe("recipeSchema", () => {
  it("fills kind, version and run options", () => {
    expect(parse({})).toMatchObject({ kind: "scraper61/recipe", schemaVersion: 1, options: DEFAULT_OPTIONS });
    expect(parse({ options: { concurrency: 5 } }).options).toEqual({ ...DEFAULT_OPTIONS, concurrency: 5 });
  });

  it("accepts 5-field and seconds cron, rejects garbage", () => {
    expect(parse({ schedule: { cron: "0 8 * * *", enabled: true } }).schedule!.cron).toBe("0 8 * * *");
    expect(parse({ schedule: { cron: "*/2 * * * * *", enabled: true } }).schedule!.cron).toBe("*/2 * * * * *");
    expect(issues({ schedule: { cron: "every day", enabled: true } })).toMatch(/schedule\.cron: invalid cron/);
  });

  it("keeps secrets out: sinks are config names or secret-free file sinks", () => {
    expect(parse({ sinks: ["warehouse", { type: "csv" }] }).sinks).toEqual(["warehouse", { type: "csv" }]);
    expect(issues({ sinks: [{ type: "webhook", url: "https://h.test", secret: "s" }] })).toMatch(/^sinks/);
    expect(issues({ sinks: [{ type: "csv", path: "/etc/x" }] })).toMatch(/^sinks/);
  });

  it("only http(s) start urls; a list recipe has exactly one", () => {
    expect(issues({ start: { urls: ["file:///etc/passwd"] } })).toMatch(/http/);
    expect(issues({ start: { urls: ["https://a.test/1", "https://a.test/2"] } })).toMatch(/exactly one/);
    expect(issues({ start: {} })).toMatch(/exactly one/);
  });

  it("navigate/click_button need a next button; list and item exclude each other", () => {
    expect(issues({ pagination: { method: "navigate" } })).toMatch(/needs next/);
    expect(parse({ pagination: { method: "navigate", nextCss: "a.next" } }).pagination).toMatchObject({ nextCss: "a.next" });
    expect(issues({ item: "div.card", list: { container: { candidates: [{ type: "css", value: "#g" }] }, fields: "auto" } })).toMatch(/either list/);
  });
});

describe("recipeToJob", () => {
  const picked = { container: { candidates: [{ type: "css" as const, value: "#grid" }], byteSize: 900 }, item: "div.card", fields: "auto" as const };
  const next = { candidates: [{ type: "xpath" as const, value: '//a[.="›"]' }], text: "›" };

  it("a picked list runs as is with its picked next button", () => {
    expect(recipeToJob(parse({ list: picked, pagination: { method: "navigate", next } }))).toMatchObject({
      mode: "list",
      url: "https://a.test/list",
      list: picked,
      pagination: { method: "navigate", next },
    });
  });

  it("an agent list re-detects by item; no pagination by default", () => {
    expect(recipeToJob(parse({ item: "div.card", fields: [{ name: "t", css: "h3" }] }))).toEqual({
      mode: "list",
      url: "https://a.test/list",
      candidate: 0,
      item: "div.card",
      list: undefined,
      fields: [{ name: "t", css: "h3" }],
      pagination: { method: "none" },
      options: DEFAULT_OPTIONS,
    });
  });

  it("details: json_ld by default, picked steps when given, urls at run time", () => {
    const d = parse({ mode: "details", start: {} });
    expect(() => recipeToJob(d)).toThrow(/no start urls/);
    expect(recipeToJob(d, ["https://a.test/1"])).toMatchObject({ mode: "details", urls: ["https://a.test/1"], actions: ["json_ld"] });
    const steps = [{ kind: "action", action: "phone" }];
    expect(recipeToJob(parse({ mode: "details", start: { urls: ["https://a.test/1"] }, details: { steps } }))).toMatchObject({ actions: [], steps });
  });
});
```

- [ ] **Step 3: Run it to see it fail**

Run: `npm test -- daemon/test/recipe.test.ts`
Expected: FAIL — cannot resolve `../src/recipe`.

- [ ] **Step 4: Export the reusable bits of `schemas.ts`**

In `daemon/src/schemas.ts` replace
```ts
const field = z.object({ name: z.string().min(1), css: z.string().min(1), attr: z.string().min(1).optional().describe('"text" (default), "href", "src" or any attribute') });
```
with
```ts
export const field = z.object({ name: z.string().min(1), css: z.string().min(1), attr: z.string().min(1).optional().describe('"text" (default), "href", "src" or any attribute') });
```
and replace
```ts
const httpUrl = z
```
with
```ts
export const httpUrl = z
```

- [ ] **Step 5: Implement**

`daemon/src/recipe.ts`:
```ts
import { Cron } from "croner";
import { z } from "zod";
import { DEFAULT_OPTIONS, type DetailsAction, type Recipe, type RemoteJob } from "@scraper61/shared";
import { field as cssField, httpUrl } from "./schemas";

const ms = z.number().int().min(0).max(60_000);
const selectorSet = z.object({
  candidates: z.array(z.object({ type: z.enum(["css", "xpath"]), value: z.string().min(1).max(2000) })).min(1).max(20),
  byteSize: z.number().int().positive().optional(),
  text: z.string().max(500).optional(),
});
/** A field picked in the side panel: a full SelectorSet (null = the item itself). */
const pickedField = z.object({
  name: z.string().min(1).max(100),
  selector: selectorSet.nullable(),
  attr: z.string().min(1).max(100).default("text"),
  type: z.enum(["text", "number", "price", "link", "image", "date", "email", "phone"]).default("text"),
});
const cron = z.string().refine((c) => {
  try {
    new Cron(c, { paused: true }).stop();
    return true;
  } catch {
    return false;
  }
}, "invalid cron expression (5 fields, or 6 with seconds first)");

/** The recipe's fields (MCP save_recipe publishes this shape); recipeSchema adds the cross-field rules. */
export const recipeObject = z.object({
  kind: z.literal("scraper61/recipe").default("scraper61/recipe"),
  schemaVersion: z.literal(1).default(1),
  id: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/, "letters, digits, _ and - only").optional().describe("omit to create; pass an existing id to replace that recipe"),
  name: z.string().min(1).max(200),
  mode: z.enum(["list", "details"]),
  start: z.object({ urls: z.array(httpUrl).min(1).max(5000).optional() }).default({}).describe("list: [the page]; details: the pages (or pass urls to run_recipe)"),
  list: z
    .object({ container: selectorSet, item: z.string().min(1).optional(), fields: z.union([z.literal("auto"), z.array(pickedField).min(1)]), deep: z.boolean().optional() })
    .optional()
    .describe("a list picked in the side panel or imported; agents use item instead"),
  item: z.string().min(1).optional().describe("list mode: the item signature from detect_lists"),
  candidate: z.number().int().min(0).optional().describe("list mode: the candidate index from detect_lists (default 0)"),
  fields: z.array(cssField).optional().describe("CSS fields: relative to each list item (list) or to the page (details)"),
  pagination: z
    .object({
      method: z.enum(["none", "auto", "scroll", "navigate", "click_button"]),
      next: selectorSet.optional(),
      nextCss: z.string().min(1).optional(),
      maxPages: z.number().int().positive().optional(),
      delays: z.object({ navigationMs: ms, pageLoadMs: ms, contentLoadMs: ms }).partial().optional(),
    })
    .optional(),
  details: z
    .object({
      steps: z
        .array(z.union([z.object({ kind: z.literal("elements"), fields: z.array(pickedField).min(1) }), z.object({ kind: z.literal("action"), action: z.enum(["json_ld", "page_metadata", "phone"]) })]))
        .min(1),
    })
    .optional(),
  options: z
    .object({
      concurrency: z.number().int().min(1).max(10),
      delayMs: ms,
      jitterPct: z.number().int().min(0).max(100),
      timeoutMs: z.number().int().min(1000).max(120_000),
      maxItems: z.number().int().positive(),
    })
    .partial()
    .default({})
    .transform((o) => ({ ...DEFAULT_OPTIONS, ...o })),
  cleaning: z
    .union([
      z.literal(false),
      z
        .object({
          removeEmptyRows: z.boolean(),
          removeEmptyColumns: z.boolean(),
          removeDuplicateColumns: z.boolean(),
          removeSparseColumns: z.boolean(),
          removeRepeatingColumns: z.boolean(),
          sortColumnsByDensity: z.boolean(),
          sparseThreshold: z.number().min(0).max(1),
          repeatingThreshold: z.number().min(0).max(1),
        })
        .partial()
        .strict(),
    ])
    .optional()
    .describe("false keeps rows as scraped; default drops empty rows/columns and duplicate columns"),
  key: z.string().min(1).optional().describe("the column that identifies an item, for diff_runs (e.g. title_url)"),
  requiresSession: z.boolean().optional().describe("needs the user's logged-in Chrome"),
  browser: z.enum(["auto", "chrome", "headless"]).optional(),
  // a name refers to ~/.scraper61/config.json (secrets live only there); an inline sink is a secret-free file (strict: no url/secret/path keys)
  sinks: z
    .array(z.union([z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), z.object({ type: z.enum(["csv", "json", "jsonl", "xlsx", "sqlite"]) }).strict()]))
    .max(10)
    .optional()
    .describe('sink names from ~/.scraper61/config.json, or {type: "csv"|"json"|"jsonl"|"xlsx"|"sqlite"} written to ~/.scraper61/exports'),
  schedule: z.object({ cron, enabled: z.boolean() }).optional().describe('e.g. {cron: "0 8 * * *", enabled: true}'),
});

export const recipeSchema = recipeObject.superRefine((r, ctx) => {
  const bad = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });
  if (r.mode === "list" && r.start.urls?.length !== 1) bad("list recipes need exactly one start url (start.urls)");
  const p = r.pagination;
  if (p && (p.method === "navigate" || p.method === "click_button") && !p.next && !p.nextCss) bad(`pagination ${p.method} needs next (picked) or nextCss`);
  if (r.list && (r.item !== undefined || r.candidate !== undefined)) bad("give either list (picked) or item/candidate (detect_lists), not both");
});

/** The job for one run of r; urls (run_recipe) replace start.urls. */
export function recipeToJob(r: Recipe, urls?: string[]): RemoteJob {
  const u = urls ?? r.start.urls ?? [];
  if (!u.length) throw new Error(`recipe "${r.name}" has no start urls — pass urls to run_recipe`);
  if (r.mode === "details") {
    const actions: DetailsAction[] = r.details || r.fields?.length ? [] : ["json_ld"];
    return { mode: "details", urls: u, fields: r.fields, actions, steps: r.details?.steps, options: r.options };
  }
  if (u.length !== 1) throw new Error(`${r.mode} recipes run on one url (got ${u.length})`);
  const pagination = r.pagination ?? { method: "none" as const };
  return { mode: "list", url: u[0], candidate: r.candidate ?? 0, item: r.item, list: r.list, fields: r.fields, pagination, options: r.options };
}
```

- [ ] **Step 6: Run the tests**

Run: `npm test -- daemon/test/recipe.test.ts && npm run typecheck`
Expected: PASS (8 tests).

- [ ] **Step 7: Commit**

```bash
git add daemon/src/recipe.ts daemon/src/schemas.ts daemon/test/recipe.test.ts daemon/package.json daemon/build.mjs package-lock.json
git commit -m "feat(daemon): recipe schema (secret-free sinks, cron via croner) and recipe → job" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Legacy recipe import

**Files:**
- Create: `daemon/src/legacy.ts`
- Test: `daemon/test/legacy.test.ts`

- [ ] **Step 1: Write the failing test**

`daemon/test/legacy.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import { importLegacy } from "../src/legacy";
import { recipeSchema } from "../src/recipe";

const legacy = (actions: object[], extra: object = {}) => ({
  kind: "ultimate-web-scraper/recipe",
  schemaVersion: 1,
  id: "rcp_lx3k_ab12",
  name: "Laptops",
  toolType: "listExtractor",
  context: { url: "https://shop.test/laptops", title: "Laptops" },
  automation: { runnerType: "listExtractor", actions, metadata: {} },
  ...extra,
});
// the original's recorded payloads (docs/research, "Exact runtime payloads")
const LIST = {
  type: "EXTRACT_LIST",
  extractionMethod: "automatic",
  allSelectors: [
    { type: "selector", value: "div.col-lg-9 > div.row", byteSize: 154398 },
    { type: "xpath", value: "//div[3]/div[1]/div[2]/div[1]", byteSize: 154398 },
  ],
  selector: "div.col-lg-9 > div.row",
};
const NEXT = {
  type: "LOAD_MORE",
  method: "navigate",
  attempts: -1,
  buttonSelectors: ['//a[contains(string(),"›")]', { type: "selector", value: "a.page-link[rel=next]" }],
  expectedByteSize: 164,
  navigationDelay: 1000,
  contentLoadDelay: 1000,
  pageLoadDelay: 1500,
  urlChangeTimeout: 5000,
};
const SCROLL = { type: "LOAD_MORE", method: "scroll", attempts: 3, maxNoChanges: 2, contentLoadDelay: 1000 };

describe("importLegacy", () => {
  it("list + next page → a picked list (fields auto) and its next button", () => {
    const { raw, warnings } = importLegacy(legacy([LIST, NEXT]));
    const r = recipeSchema.parse(raw);
    expect(r).toMatchObject({ id: "rcp_lx3k_ab12", name: "Laptops", mode: "list", start: { urls: ["https://shop.test/laptops"] } });
    expect(r.list).toEqual({
      container: { candidates: [{ type: "css", value: "div.col-lg-9 > div.row" }, { type: "xpath", value: "//div[3]/div[1]/div[2]/div[1]" }], byteSize: 154398 },
      fields: "auto",
    });
    expect(r.pagination).toEqual({
      method: "navigate",
      next: { candidates: [{ type: "xpath", value: '//a[contains(string(),"›")]' }, { type: "css", value: "a.page-link[rel=next]" }], byteSize: 164 },
      delays: { navigationMs: 1000, pageLoadMs: 1500, contentLoadMs: 1000 },
    });
    expect(warnings).toEqual([]);
  });

  it("scroll attempts become maxPages", () => {
    expect(recipeSchema.parse(importLegacy(legacy([LIST, SCROLL])).raw).pagination).toEqual({ method: "scroll", maxPages: 4, delays: { contentLoadMs: 1000 } });
  });

  it("page extractor → details with its actions and options; urls come at run time", () => {
    const pages = {
      type: "EXTRACT_PAGES",
      config: { maxConcurrentTabs: 5, delayBetweenRequests: 1000, timeoutPerPage: 30000, randomizeDelays: true, delayRandomizationRange: 50 },
      steps: [{ kind: "action", actionId: "json_ld" }, { kind: "action", actionId: "page_metadata" }],
    };
    const { raw, warnings } = importLegacy(legacy([pages], { toolType: "pageExtractor" }));
    expect(recipeSchema.parse(raw)).toMatchObject({
      mode: "details",
      start: {},
      details: { steps: [{ kind: "action", action: "json_ld" }, { kind: "action", action: "page_metadata" }] },
      options: { concurrency: 5, delayMs: 1000, jitterPct: 50, timeoutMs: 30000 },
    });
    expect(warnings).toEqual([expect.stringMatching(/run_recipe/)]);
  });

  it("lists everything it cannot convert in one error", () => {
    expect(() =>
      importLegacy(legacy([LIST, { type: "LOAD_MORE", method: "event" }, { type: "LOAD_MORE", method: "bulk_extraction" }, { type: "EXTRACT_PAGES_EMAIL" }])),
    ).toThrow(/unsupported: LOAD_MORE method "event"; LOAD_MORE method "bulk_extraction"; EXTRACT_PAGES_EMAIL \(arrives in phase 4\)/);
    expect(() => importLegacy(legacy([{ type: "EXTRACT_PAGES", steps: [{ kind: "elements", elements: [] }] }]))).toThrow(/element steps/);
    expect(() => importLegacy(legacy([]))).toThrow(/no EXTRACT_LIST or EXTRACT_PAGES/);
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `npm test -- daemon/test/legacy.test.ts`
Expected: FAIL — cannot resolve `../src/legacy`.

- [ ] **Step 3: Implement**

`daemon/src/legacy.ts`:
```ts
import type { SelectorCandidate, SelectorSet } from "@scraper61/shared";

// legacy files are untyped JSON
type Json = Record<string, any>;

const LOAD_MORE: Record<string, "scroll" | "navigate" | "click_button"> = { scroll: "scroll", infinite_scroll: "scroll", navigate: "navigate", click_button: "click_button" };
const ACTIONS = ["json_ld", "page_metadata", "phone"];
const PHASE4 = ["EXTRACT_PAGES_EMAIL", "EXTRACT_PAGES_TEXT", "EXTRACT_PAGES_GOOGLE_MAPS"];

/** A legacy selector: {type: "selector" | "xpath", value} or a bare string (an XPath when it starts with / or (). */
function candidate(s: unknown): SelectorCandidate | null {
  const o: Json | null = typeof s === "string" ? { value: s } : s && typeof s === "object" ? (s as Json) : null;
  const value = typeof o?.value === "string" ? o.value.trim() : "";
  if (!o || !value) return null;
  return { type: o.type === "xpath" || (o.type === undefined && /^[/(]/.test(value)) ? "xpath" : "css", value };
}

function selectorSet(list: unknown, byteSize: unknown): SelectorSet | null {
  const candidates = (Array.isArray(list) ? list : []).map(candidate).filter((c): c is SelectorCandidate => c !== null);
  if (!candidates.length) return null;
  return typeof byteSize === "number" && byteSize > 0 ? { candidates, byteSize } : { candidates };
}

const clamp = (v: unknown, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : undefined);
const defined = (o: Json): Json => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/**
 * Converts an `ultimate-web-scraper/recipe` v1 file (spec §4.2) into input for recipeSchema.
 * Throws one error that lists every part it cannot convert.
 */
export function importLegacy(j: Json): { raw: Json; warnings: string[] } {
  const actions: Json[] = Array.isArray(j.automation?.actions) ? j.automation.actions : [];
  const raw: Json = { name: typeof j.name === "string" && j.name.trim() ? j.name.trim().slice(0, 200) : "Imported recipe", start: {} };
  if (typeof j.id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(j.id)) raw.id = j.id;
  const unsupported: string[] = [];
  const warnings: string[] = [];
  for (const a of actions) {
    const type = String(a?.type);
    if (type === "EXTRACT_LIST") {
      const container = selectorSet(Array.isArray(a.allSelectors) ? a.allSelectors : [a.selector], a.allSelectors?.[0]?.byteSize);
      if (!container) unsupported.push("EXTRACT_LIST without selectors");
      else {
        raw.mode = "list";
        raw.list = { container, fields: "auto" }; // the original detects the fields automatically too
        if (typeof j.context?.url === "string") raw.start = { urls: [j.context.url] };
      }
    } else if (type === "LOAD_MORE") {
      const method = LOAD_MORE[a.method];
      const next = selectorSet(a.buttonSelectors, a.expectedByteSize);
      if (!method) unsupported.push(`LOAD_MORE method "${a.method}"`);
      else if (method !== "scroll" && !next) unsupported.push(`LOAD_MORE ${a.method} without buttonSelectors`);
      else {
        const delays = defined({ navigationMs: clamp(a.navigationDelay, 0, 60_000), pageLoadMs: clamp(a.pageLoadDelay, 0, 60_000), contentLoadMs: clamp(a.contentLoadDelay, 0, 60_000) });
        raw.pagination = defined({
          method,
          next: method === "scroll" ? undefined : next,
          maxPages: typeof a.attempts === "number" && a.attempts > 0 ? a.attempts + 1 : undefined, // attempts = extra pages; -1 = unlimited
          delays: Object.keys(delays).length ? delays : undefined,
        });
      }
    } else if (type === "EXTRACT_PAGES") {
      raw.mode = "details";
      const steps: Json[] = [];
      for (const s of Array.isArray(a.steps) ? a.steps : [])
        if (s?.kind === "action" && ACTIONS.includes(s.actionId)) steps.push({ kind: "action", action: s.actionId });
        else unsupported.push(s?.kind === "action" ? `EXTRACT_PAGES action "${s.actionId}"` : "EXTRACT_PAGES element steps (re-pick the fields in the side panel)");
      if (steps.length) raw.details = { steps };
      const c: Json = a.config ?? {};
      raw.options = defined({
        concurrency: clamp(c.maxConcurrentTabs, 1, 10),
        delayMs: clamp(c.delayBetweenRequests, 0, 60_000),
        jitterPct: c.randomizeDelays === false ? 0 : clamp(c.delayRandomizationRange, 0, 100),
        timeoutMs: clamp(c.timeoutPerPage, 1000, 120_000),
      });
      warnings.push("page extractor recipes carry no URLs: pass urls to run_recipe");
    } else unsupported.push(PHASE4.includes(type) ? `${type} (arrives in phase 4)` : type);
  }
  if (!raw.mode && !unsupported.length) unsupported.push("no EXTRACT_LIST or EXTRACT_PAGES action");
  if (unsupported.length) throw new Error(`cannot import this recipe — unsupported: ${unsupported.join("; ")}`);
  return { raw, warnings };
}
```

- [ ] **Step 4: Run the tests**

Run: `npm test -- daemon/test/legacy.test.ts && npm run typecheck`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add daemon/src/legacy.ts daemon/test/legacy.test.ts
git commit -m "feat(daemon): import Ultimate Web Scraper v1 recipes (list, pagination, page extractor)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Recipe tools — save, list, get, delete, import, run

**Files:**
- Modify: `daemon/src/api.ts` (whole file), `daemon/src/schemas.ts`, `daemon/src/mcp.ts`
- Test: `daemon/test/api.test.ts`

- [ ] **Step 1: Write the failing tests**

In `daemon/test/api.test.ts` replace
```ts
import { describe, expect, it } from "vitest";
import { cancelRun, exportRun, getRun, listRuns, scrape, toRemoteJob, type Deps } from "../src/api";
import type { Hub, HubConn, RunEvent } from "../src/hub";
import { detectArgs, scrapeArgs } from "../src/schemas";
import { openStore } from "../src/store";

const cancelled: string[] = [];
function deps(events: RunEvent[], delayMs = 0): Deps {
  const home = mkdtempSync(join(tmpdir(), "s61-api-"));
  const store = openStore(join(home, "t.db"));
  const conn = { id: "c1", kind: "headless" } as HubConn;
  const hub = {
    run: (_c: HubConn, _id: string, _job: unknown, on: (e: RunEvent) => void) => void setTimeout(() => events.forEach(on), delayMs),
    detect: async () => [],
    cancel: (id: string) => cancelled.push(id),
  } as unknown as Hub;
  return { cfg: { home, port: 0, token: "t", extensionDir: "" }, store, hub, instance: async () => conn };
}
```
with
```ts
import { describe, expect, it } from "vitest";
import { DEFAULT_OPTIONS, type RemoteJob } from "@scraper61/shared";
import { cancelRun, deleteRecipe, exportRun, getRecipe, getRun, importRecipe, listRecipes, listRuns, runRecipe, saveRecipe, scrape, toRemoteJob, type Deps } from "../src/api";
import type { Hub, HubConn, RunEvent } from "../src/hub";
import { detectArgs, scrapeArgs } from "../src/schemas";
import { openStore } from "../src/store";

const cancelled: string[] = [];
const jobs: RemoteJob[] = [];
function deps(events: RunEvent[], delayMs = 0, hubExtra: object = {}): Deps {
  const home = mkdtempSync(join(tmpdir(), "s61-api-"));
  const store = openStore(join(home, "t.db"));
  const conn = { id: "c1", kind: "headless" } as HubConn;
  const hub = {
    run: (_c: HubConn, _id: string, job: RemoteJob, on: (e: RunEvent) => void) => {
      jobs.push(job);
      setTimeout(() => events.forEach(on), delayMs);
    },
    detect: async () => [],
    cancel: (id: string) => cancelled.push(id),
    pick: () => undefined,
    ...hubExtra,
  } as unknown as Hub;
  return { cfg: { home, port: 0, token: "t", extensionDir: "" }, store, hub, instance: async () => conn };
}
const listRecipe = { name: "Laptops", mode: "list", start: { urls: ["https://a.test/list"] }, item: "div.card", key: "title_url" };
```
and append at the end of the file:
```ts

describe("recipes", () => {
  it("save_recipe assigns an id; get/list return it; delete removes it", () => {
    const d = deps([]);
    const { recipe } = saveRecipe(d, listRecipe);
    expect(recipe).toMatchObject({ kind: "scraper61/recipe", schemaVersion: 1, id: expect.stringMatching(/^rcp_/), options: DEFAULT_OPTIONS });
    expect(getRecipe(d, { id: recipe.id }).recipe).toEqual(recipe);
    expect(listRecipes(d, {}).recipes).toEqual([expect.objectContaining({ id: recipe.id, name: "Laptops", mode: "list", url: "https://a.test/list", key: "title_url" })]);
    expect(saveRecipe(d, { ...recipe, name: "Renamed" }).recipe.id).toBe(recipe.id);
    expect(listRecipes(d, {}).recipes).toHaveLength(1);
    expect(deleteRecipe(d, { id: recipe.id })).toEqual({ deleted: true });
    expect(() => getRecipe(d, { id: recipe.id })).toThrow(/unknown recipe id/);
  });

  it("import_recipe saves our format and converts legacy files", () => {
    const d = deps([]);
    expect(importRecipe(d, { json: JSON.stringify({ kind: "scraper61/recipe", schemaVersion: 1, ...listRecipe }) }).recipe).toMatchObject({ name: "Laptops", item: "div.card" });
    const legacy = {
      kind: "ultimate-web-scraper/recipe",
      schemaVersion: 1,
      name: "Old",
      context: { url: "https://a.test/l" },
      automation: { actions: [{ type: "EXTRACT_LIST", allSelectors: [{ type: "selector", value: "div.grid" }] }] },
    };
    expect(importRecipe(d, { json: legacy }).recipe).toMatchObject({ name: "Old", mode: "list", list: { fields: "auto" } });
    expect(() => importRecipe(d, { json: { kind: "other" } })).toThrow(/not a recipe/);
    expect(listRecipes(d, {}).recipes).toHaveLength(2);
  });

  it("run_recipe runs the recipe's job, links the run and cleans as the recipe says", async () => {
    const d = deps([{ type: "rows", startIdx: 0, rows: [{ a: "1", e: "" }] }, { type: "done", status: "completed" }]);
    const { recipe } = saveRecipe(d, { ...listRecipe, cleaning: false });
    const v = await runRecipe(d, { id: recipe.id });
    expect(v).toMatchObject({ status: "completed", recipe_id: recipe.id, columns: ["a", "e"] });
    expect(jobs.at(-1)).toMatchObject({ mode: "list", url: "https://a.test/list", item: "div.card" });
    expect(listRuns(d, {}).runs[0]).toMatchObject({ recipe_id: recipe.id, mode: "list", url: "https://a.test/list" });
    await expect(runRecipe(d, { id: "nope" })).rejects.toThrow(/unknown recipe id/);
  });

  it("a recipe that needs a session runs in the user's Chrome", async () => {
    const d = deps([{ type: "done", status: "completed" }]);
    const asked: string[] = [];
    d.instance = async (b) => (asked.push(b), { id: "c2", kind: "chrome" } as HubConn);
    const { recipe } = saveRecipe(d, { ...listRecipe, requiresSession: true, browser: "auto" });
    await runRecipe(d, { id: recipe.id });
    expect(asked).toEqual(["chrome"]);
  });
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `npm test -- daemon/test/api.test.ts`
Expected: FAIL — `saveRecipe` is not exported.

- [ ] **Step 3: Tool schemas**

In `daemon/src/schemas.ts` replace
```ts
  clean: z.boolean().optional().describe("drop empty and duplicate columns (default true)"),
  wait_seconds: z.number().int().min(0).max(240).optional().describe("how long to wait before returning (default 25, max 240); the run continues — poll get_run with the run_id"),
};
```
with
```ts
  clean: z.boolean().optional().describe("drop empty and duplicate columns (default true)"),
  wait_seconds: waitSeconds,
};
```
replace
```ts
export const detectShape = { url: httpUrl, browser };
```
with
```ts
const waitSeconds = z.number().int().min(0).max(240).optional().describe("how long to wait before returning (default 25, max 240); the run continues — poll get_run with the run_id");
const recipeId = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/, "a recipe id from list_recipes");

export const detectShape = { url: httpUrl, browser };
```
and replace
```ts
export const runIdShape = { run_id: z.string().uuid() };
export const listRunsShape = {};
```
with
```ts
export const runIdShape = { run_id: z.string().uuid() };
export const listRunsShape = {};
export const recipeIdShape = { id: recipeId };
export const runRecipeShape = {
  id: recipeId,
  urls: z.array(httpUrl).min(1).max(5000).optional().describe("replace the recipe's start.urls for this run (details recipes)"),
  browser,
  wait_seconds: waitSeconds,
};
export const importShape = { json: z.union([z.string().min(2).max(5_000_000), z.record(z.unknown())]).describe("the recipe file: its JSON text or the parsed object") };
export const recipeIdArgs = z.object(recipeIdShape);
export const runRecipeArgs = z.object(runRecipeShape);
export const importArgs = z.object(importShape);
```

- [ ] **Step 4: Implement the tools**

Replace the whole of `daemon/src/api.ts` with:
```ts
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { clean, DEFAULT_OPTIONS, type CleanOptions, type DetailsAction, type Recipe, type RemoteJob, type RemoteStatus, type Row } from "@scraper61/shared";
import type { Config } from "./config";
import { writeExport } from "./exportfile";
import type { Hub, HubConn } from "./hub";
import { importLegacy } from "./legacy";
import { recipeSchema, recipeToJob } from "./recipe";
import { detectArgs, exportArgs, getRunArgs, importArgs, recipeIdArgs, runIdArgs, runRecipeArgs, scrapeArgs, type ScrapeArgs } from "./schemas";
import type { Store } from "./store";

type Browser = "auto" | "chrome" | "headless";
export type Deps = { cfg: Config; store: Store; hub: Hub; instance(browser: Browser): Promise<HubConn> };

const progress = new Map<string, { done: number; total?: number; message?: string }>();
const MAX_RESPONSE_BYTES = 1_000_000; // rows per response; the rest via next_offset
const EMPTY_HINT = "No rows — call detect_lists to see the lists on this page and pass item";
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function toRemoteJob(a: ScrapeArgs): RemoteJob {
  const options = { ...DEFAULT_OPTIONS, ...(a.concurrency ? { concurrency: a.concurrency } : {}), ...(a.max_items ? { maxItems: a.max_items } : {}) };
  if (a.mode === "details") {
    const urls = a.urls ?? (a.url ? [a.url] : []);
    if (!urls.length) throw new Error("details mode needs urls (or url)");
    const actions: DetailsAction[] = a.actions ?? (a.fields?.length ? [] : ["json_ld"]);
    return { mode: "details", urls, fields: a.fields, actions, options };
  }
  if (!a.url) throw new Error("list mode needs url");
  const p = a.pagination ?? { method: "none" as const };
  if ((p.method === "navigate" || p.method === "click_button") && !p.next_css)
    throw new Error(`pagination.next_css is required for method "${p.method}" — or use method "auto" to detect the next/load-more control`);
  return { mode: "list", url: a.url, candidate: a.candidate ?? 0, item: a.item, fields: a.fields, pagination: { method: p.method, nextCss: p.next_css, maxPages: p.max_pages }, options };
}

function finish(d: Deps, runId: string, status: RemoteStatus, error: string | undefined, cleaning: Partial<CleanOptions> | false | undefined) {
  const n = d.store.countRows(runId);
  if (cleaning !== false && n) d.store.replaceRows(runId, clean(d.store.rows(runId), { ...clean.defaults, ...cleaning }).rows);
  d.store.finishRun(runId, status === "failed" && n > 0 ? "partial" : status, error ?? null);
}

type Started = { runId: string; done: Promise<void> };
type RunOpts = { cleaning?: Partial<CleanOptions> | false; recipeId?: string; after?: (runId: string) => Promise<void> };

/** Creates the run and streams its rows into SQLite. done resolves once the run has ended and `after` (sinks, cleanup) has run. */
function startRun(d: Deps, conn: HubConn, job: RemoteJob, spec: object, o: RunOpts = {}): Started {
  const runId = randomUUID();
  d.store.createRun(runId, conn.kind, JSON.stringify(spec), o.recipeId ?? null);
  const ended = new Promise<void>((resolve) =>
    d.hub.run(conn, runId, job, (e) => {
      if (e.type === "rows") d.store.addRows(runId, e.startIdx, e.rows);
      else if (e.type === "progress") progress.set(runId, e);
      else {
        finish(d, runId, e.status, e.error, o.cleaning);
        progress.delete(runId);
        resolve();
      }
    }),
  );
  const after = o.after;
  return { runId, done: after ? ended.then(() => after(runId)).catch((e) => console.error(`scraper61: after run ${runId}: ${errorText(e)}`)) : ended };
}

/** Waits up to wait_seconds for the run, then returns its view (the run continues in the background). */
async function waitView(d: Deps, s: Started, waitSeconds = 25) {
  await Promise.race([s.done, new Promise((r) => setTimeout(r, waitSeconds * 1000).unref())]);
  return view(d, s.runId, 0, 20);
}

function view(d: Deps, runId: string, offset: number, limit: number) {
  const r = d.store.getRun(runId);
  if (!r) throw new Error(`unknown run_id ${runId}`);
  const rowCount = r.status === "running" ? d.store.countRows(runId) : r.row_count;
  const rows: Row[] = [];
  let bytes = 0;
  let truncated: true | undefined;
  for (const row of d.store.rows(runId, offset, limit)) {
    bytes += Buffer.byteLength(JSON.stringify(row));
    if (rows.length && bytes > MAX_RESPONSE_BYTES) {
      truncated = true;
      break;
    }
    rows.push(row);
  }
  const listMode = (JSON.parse(r.spec) as { mode?: string }).mode !== "details";
  return {
    run_id: runId,
    status: r.status,
    browser: r.browser,
    row_count: rowCount,
    error: r.error ?? undefined,
    recipe_id: r.recipe_id ?? undefined,
    sink_errors: r.sink_errors ? (JSON.parse(r.sink_errors) as string[]) : undefined,
    progress: progress.get(runId),
    columns: [...new Set(rows.flatMap((x) => Object.keys(x)))],
    rows,
    next_offset: offset + rows.length < rowCount ? offset + rows.length : null,
    truncated,
    hint: listMode && rowCount === 0 && r.status !== "running" && r.status !== "cancelled" ? EMPTY_HINT : undefined,
  };
}

export async function detectLists(d: Deps, raw: unknown) {
  const a = detectArgs.parse(raw);
  const conn = await d.instance(a.browser ?? "auto");
  return { url: a.url, browser: conn.kind, candidates: await d.hub.detect(conn, a.url) };
}

export async function scrape(d: Deps, raw: unknown) {
  const a = scrapeArgs.parse(raw);
  const job = toRemoteJob(a);
  const conn = await d.instance(a.browser ?? "auto");
  return waitView(d, startRun(d, conn, job, a, { cleaning: a.clean === false ? false : undefined }), a.wait_seconds);
}

export function getRun(d: Deps, raw: unknown) {
  const a = getRunArgs.parse(raw);
  return view(d, a.run_id, a.offset, a.limit);
}

export function exportRun(d: Deps, raw: unknown) {
  const a = exportArgs.parse(raw);
  if (!d.store.getRun(a.run_id)) throw new Error(`unknown run_id ${a.run_id}`);
  const rows = d.store.rows(a.run_id);
  const path = writeExport(rows, a.format, join(d.cfg.home, "exports"), a.path ?? `${a.run_id}.${a.format}`);
  return { run_id: a.run_id, format: a.format, path, rows: rows.length };
}

/** The latest 20 runs: lets an agent recover a run_id it lost (client timeout, new session). */
export function listRuns(d: Deps, _raw: unknown) {
  return {
    runs: d.store.listRuns(20).map((r) => {
      const spec = JSON.parse(r.spec) as { mode?: string; url?: string; urls?: string[] };
      return {
        run_id: r.id,
        status: r.status,
        row_count: r.status === "running" ? d.store.countRows(r.id) : r.row_count,
        started_at: new Date(r.started_at).toISOString(),
        mode: spec.mode ?? "list",
        url: spec.url ?? spec.urls?.[0],
        url_count: spec.urls?.length,
        recipe_id: r.recipe_id ?? undefined,
      };
    }),
  };
}

/** Asks the browser running it to stop; the run ends as cancelled (rows so far are kept). */
export function cancelRun(d: Deps, raw: unknown) {
  const a = runIdArgs.parse(raw);
  const v = view(d, a.run_id, 0, 20);
  if (v.status === "running") d.hub.cancel(a.run_id);
  return v;
}

/** Creates or replaces (same id) a recipe. */
export function saveRecipe(d: Deps, raw: unknown) {
  const p = recipeSchema.parse(raw);
  const recipe = { ...p, id: p.id ?? `rcp_${randomUUID()}` } as Recipe;
  d.store.saveRecipe(recipe);
  const warnings: string[] = [];
  return { recipe, warnings };
}

export function listRecipes(d: Deps, _raw: unknown) {
  return {
    recipes: d.store.listRecipes().map((r) => {
      const last = d.store.recipeRuns(r.id, 1)[0];
      return {
        id: r.id,
        name: r.name,
        mode: r.mode,
        url: r.start.urls?.[0],
        url_count: r.start.urls?.length,
        key: r.key,
        schedule: r.schedule,
        sinks: r.sinks,
        last_run: last && { run_id: last.id, status: last.status, row_count: last.row_count, started_at: new Date(last.started_at).toISOString() },
      };
    }),
  };
}

export function getRecipe(d: Deps, raw: unknown) {
  const a = recipeIdArgs.parse(raw);
  const recipe = d.store.getRecipe(a.id);
  if (!recipe) throw new Error(`unknown recipe id ${a.id} — list_recipes shows the saved ones`);
  return { recipe };
}

/** Its runs are kept. */
export function deleteRecipe(d: Deps, raw: unknown) {
  const a = recipeIdArgs.parse(raw);
  return { deleted: d.store.deleteRecipe(a.id) };
}

/** A scraper61 recipe or an Ultimate Web Scraper v1 file → saved recipe + warnings. */
export function importRecipe(d: Deps, raw: unknown) {
  const a = importArgs.parse(raw);
  const j = (typeof a.json === "string" ? JSON.parse(a.json) : a.json) as Record<string, unknown> | null;
  let input: unknown = j;
  let warnings: string[] = [];
  if (j?.kind === "ultimate-web-scraper/recipe") {
    if (j.schemaVersion !== 1) throw new Error(`unsupported Ultimate Web Scraper recipe version ${String(j.schemaVersion)} (v1 only)`);
    ({ raw: input, warnings } = importLegacy(j));
  } else if (j?.kind !== "scraper61/recipe") throw new Error('not a recipe: kind must be "scraper61/recipe" or "ultimate-web-scraper/recipe"');
  const saved = saveRecipe(d, input);
  return { recipe: saved.recipe, warnings: [...warnings, ...saved.warnings] };
}

/** One run of r (run_recipe, the scheduler). A recipe that needs a session runs in the user's Chrome. */
export async function launchRecipe(d: Deps, r: Recipe, o: { urls?: string[]; browser?: Browser } = {}): Promise<Started> {
  const job = recipeToJob(r, o.urls);
  const conn = await d.instance(r.requiresSession ? "chrome" : (o.browser ?? r.browser ?? "auto"));
  const spec = { mode: r.mode, recipe: r.name, ...(job.mode === "details" ? { urls: job.urls } : { url: job.url }) };
  return startRun(d, conn, job, spec, { cleaning: r.cleaning, recipeId: r.id });
}

export async function runRecipe(d: Deps, raw: unknown) {
  const a = runRecipeArgs.parse(raw);
  const { recipe } = getRecipe(d, { id: a.id });
  return waitView(d, await launchRecipe(d, recipe, { urls: a.urls, browser: a.browser }), a.wait_seconds);
}

export const TOOLS: Record<string, (d: Deps, raw: unknown) => unknown> = {
  detect_lists: detectLists,
  scrape,
  get_run: getRun,
  export_run: exportRun,
  list_runs: listRuns,
  cancel_run: cancelRun,
  save_recipe: saveRecipe,
  list_recipes: listRecipes,
  get_recipe: getRecipe,
  delete_recipe: deleteRecipe,
  import_recipe: importRecipe,
  run_recipe: runRecipe,
};
```

- [ ] **Step 5: Register the MCP tools**

In `daemon/src/mcp.ts` replace
```ts
import { detectShape, exportShape, getRunShape, listRunsShape, runIdShape, scrapeShape } from "./schemas";
```
with
```ts
import { recipeObject } from "./recipe";
import { detectShape, exportShape, getRunShape, importShape, listRunsShape, recipeIdShape, runIdShape, runRecipeShape, scrapeShape } from "./schemas";
```
replace
```ts
  const server = new McpServer({ name: "scraper61", version: "0.2.0" });
```
with
```ts
  const server = new McpServer({ name: "scraper61", version: "0.3.0" });
```
and replace
```ts
  await server.connect(new StdioServerTransport());
```
with
```ts
  server.tool(
    "save_recipe",
    'Save a recipe (create, or replace by id) that the daemon can run now (run_recipe) and on a schedule. mode "list": start.urls = [the page] and either item/candidate from detect_lists (+ optional fields [{name, css, attr?}] and pagination {method: "auto"}) or a list picked in the side panel. mode "details": details.steps or fields; the urls may also be given to run_recipe. key = the column that identifies an item (for diff_runs). schedule = {cron, enabled} (5 fields, or 6 with seconds first). sinks = names from ~/.scraper61/config.json (webhook, postgres, sheets: their secrets live only there) or inline files {type: "csv"|"json"|"jsonl"|"xlsx"|"sqlite"} written to ~/.scraper61/exports. Returns the recipe with its id, plus warnings.',
    recipeObject.shape,
    (a) => call("save_recipe", a),
  );
  server.tool("list_recipes", "All saved recipes: id, name, mode, start url, key, schedule, sinks and the last run.", {}, (a) => call("list_recipes", a));
  server.tool("get_recipe", "The full recipe JSON by id.", recipeIdShape, (a) => call("get_recipe", a));
  server.tool("delete_recipe", "Delete a recipe and its schedule; its runs are kept.", recipeIdShape, (a) => call("delete_recipe", a));
  server.tool(
    "import_recipe",
    'Import a recipe file and save it: scraper61 (kind "scraper61/recipe") or Ultimate Web Scraper v1 (kind "ultimate-web-scraper/recipe": list extractor with scroll / next page / load more, page extractor with json_ld / page_metadata / phone). Returns the recipe and warnings; parts it cannot convert are listed in the error.',
    importShape,
    (a) => call("import_recipe", a),
  );
  server.tool(
    "run_recipe",
    "Run a saved recipe now, in the recipe's browser (default auto) or the one given. urls replaces start.urls for this run. Waits up to wait_seconds (default 25) like scrape, then poll get_run. When the run ends its rows go to the recipe's sinks; failures show as sink_errors on the run.",
    runRecipeShape,
    (a) => call("run_recipe", a),
  );

  await server.connect(new StdioServerTransport());
```

- [ ] **Step 6: Run the tests**

Run: `npm test -- daemon/test && npm run typecheck`
Expected: PASS — the earlier api tests unchanged in behaviour, plus 4 recipe tests.

- [ ] **Step 7: Commit**

```bash
git add daemon/src/api.ts daemon/src/schemas.ts daemon/src/mcp.ts daemon/test/api.test.ts
git commit -m "feat(daemon): save/list/get/delete/import/run recipe tools" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: `diff_runs`

**Files:**
- Create: `daemon/src/diff.ts`
- Modify: `daemon/src/api.ts`, `daemon/src/schemas.ts`, `daemon/src/mcp.ts`
- Test: `daemon/test/diff.test.ts`, `daemon/test/api.test.ts`

- [ ] **Step 1: Write the failing tests**

`daemon/test/diff.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import type { Row } from "@scraper61/shared";
import { diffRows } from "../src/diff";

describe("diffRows", () => {
  it("added, removed and field-level changes by key", () => {
    const a: Row[] = [{ u: "1", p: "10" }, { u: "2", p: "20", s: "in" }, { u: "", p: "x" }];
    const b = [{ u: "2", p: "25" }, { u: "3", p: "30" }];
    expect(diffRows(a, b, "u")).toEqual({
      added: [{ u: "3", p: "30" }],
      removed: [{ u: "1", p: "10" }],
      changed: [{ key: "2", changes: { p: { from: "20", to: "25" }, s: { from: "in", to: "" } } }],
      unkeyed: 1,
    });
  });

  it("identical runs have no differences; a repeated key keeps its last row", () => {
    expect(diffRows([{ u: "1", p: "a" }, { u: "1", p: "b" }], [{ u: "1", p: "b" }], "u")).toEqual({ added: [], removed: [], changed: [], unkeyed: 0 });
  });
});
```

In `daemon/test/api.test.ts` replace
```ts
import { cancelRun, deleteRecipe, exportRun, getRecipe, getRun, importRecipe, listRecipes, listRuns, runRecipe, saveRecipe, scrape, toRemoteJob, type Deps } from "../src/api";
```
with
```ts
import { cancelRun, deleteRecipe, diffRuns, exportRun, getRecipe, getRun, importRecipe, listRecipes, listRuns, runRecipe, saveRecipe, scrape, toRemoteJob, type Deps } from "../src/api";
```
and append at the end of the file:
```ts

describe("diff_runs", () => {
  it("compares the last two completed runs of a recipe by its key", async () => {
    const events: RunEvent[] = [{ type: "rows", startIdx: 0, rows: [{ u: "1", p: "a" }, { u: "2", p: "b" }] }, { type: "done", status: "completed" }];
    const d = deps(events);
    const { recipe } = saveRecipe(d, { ...listRecipe, key: "u" });
    const first = await runRecipe(d, { id: recipe.id });
    events[0] = { type: "rows", startIdx: 0, rows: [{ u: "2", p: "B" }, { u: "3", p: "c" }] };
    const second = await runRecipe(d, { id: recipe.id });
    expect(diffRuns(d, { recipe_id: recipe.id })).toEqual({
      run_a: first.run_id,
      run_b: second.run_id,
      key: "u",
      counts: { added: 1, removed: 1, changed: 1, unkeyed: 0 },
      added: [{ u: "3", p: "c" }],
      removed: [{ u: "1", p: "a" }],
      changed: [{ key: "2", changes: { p: { from: "b", to: "B" } } }],
    });
  });

  it("needs two runs and a key column; key can be given for ad-hoc runs", async () => {
    const d = deps([{ type: "rows", startIdx: 0, rows: [{ x: "1" }] }, { type: "done", status: "completed" }]);
    const { recipe } = saveRecipe(d, { ...listRecipe, key: undefined });
    expect(() => diffRuns(d, { recipe_id: recipe.id })).toThrow(/fewer than two/);
    const a = await runRecipe(d, { id: recipe.id });
    const b = await runRecipe(d, { id: recipe.id });
    expect(() => diffRuns(d, { run_a: a.run_id, run_b: b.run_id })).toThrow(/no key column/);
    expect(diffRuns(d, { run_a: a.run_id, run_b: b.run_id, key: "x" }).counts).toEqual({ added: 0, removed: 0, changed: 0, unkeyed: 0 });
    expect(() => diffRuns(d, { run_a: a.run_id })).toThrow(/run_a and run_b, or recipe_id/);
  });
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `npm test -- daemon/test/diff.test.ts daemon/test/api.test.ts`
Expected: FAIL — cannot resolve `../src/diff`; `diffRuns` is not exported.

- [ ] **Step 3: Implement the diff**

`daemon/src/diff.ts`:
```ts
import type { Row } from "@scraper61/shared";

export type Change = { key: string; changes: Record<string, { from: string; to: string }> };

/**
 * Two runs' rows matched by their key column: added (only in b), removed (only in a), changed (field-level).
 * ponytail: a key that repeats within a run keeps its last row; rows without a key are only counted (unkeyed).
 */
export function diffRows(a: Row[], b: Row[], key: string) {
  const index = (rows: Row[]) => new Map(rows.filter((r) => r[key]).map((r) => [r[key], r]));
  const A = index(a);
  const B = index(b);
  const changed: Change[] = [];
  for (const [k, rb] of B) {
    const ra = A.get(k);
    if (!ra) continue;
    const changes: Change["changes"] = {};
    for (const c of new Set([...Object.keys(ra), ...Object.keys(rb)])) if ((ra[c] ?? "") !== (rb[c] ?? "")) changes[c] = { from: ra[c] ?? "", to: rb[c] ?? "" };
    if (Object.keys(changes).length) changed.push({ key: k, changes });
  }
  return {
    added: [...B.values()].filter((r) => !A.has(r[key])),
    removed: [...A.values()].filter((r) => !B.has(r[key])),
    changed,
    unkeyed: [...a, ...b].filter((r) => !r[key]).length,
  };
}
```

- [ ] **Step 4: Schema, tool and MCP registration**

In `daemon/src/schemas.ts` replace
```ts
export const recipeIdArgs = z.object(recipeIdShape);
```
with
```ts
export const diffShape = {
  run_a: z.string().uuid().optional().describe("the older run"),
  run_b: z.string().uuid().optional().describe("the newer run"),
  recipe_id: recipeId.optional().describe("instead of run_a/run_b: the recipe's last two completed runs"),
  key: z.string().min(1).optional().describe("the column that identifies an item (default: the recipe's key)"),
  limit: z.number().int().min(1).max(500).default(100).describe("max rows per list (counts are complete)"),
};
export const diffArgs = z.object(diffShape);
export const recipeIdArgs = z.object(recipeIdShape);
```

In `daemon/src/api.ts` replace
```ts
import type { Config } from "./config";
```
with
```ts
import type { Config } from "./config";
import { diffRows } from "./diff";
```
replace
```ts
import { detectArgs, exportArgs, getRunArgs, importArgs, recipeIdArgs, runIdArgs, runRecipeArgs, scrapeArgs, type ScrapeArgs } from "./schemas";
```
with
```ts
import { detectArgs, diffArgs, exportArgs, getRunArgs, importArgs, recipeIdArgs, runIdArgs, runRecipeArgs, scrapeArgs, type ScrapeArgs } from "./schemas";
```
replace
```ts
export const TOOLS: Record<string, (d: Deps, raw: unknown) => unknown> = {
```
with
```ts
/** What changed between two runs, by a key column (the recipe's key unless given). */
export function diffRuns(d: Deps, raw: unknown) {
  const a = diffArgs.parse(raw);
  let runA = a.run_a;
  let runB = a.run_b;
  if (a.recipe_id) {
    const [newer, older] = d.store.recipeRuns(a.recipe_id, 2, "completed");
    if (!older) throw new Error(`recipe ${a.recipe_id} has fewer than two completed runs`);
    [runA, runB] = [older.id, newer.id];
  }
  if (!runA || !runB) throw new Error("pass run_a and run_b, or recipe_id");
  const A = d.store.getRun(runA);
  const B = d.store.getRun(runB);
  if (!A || !B) throw new Error(`unknown run_id ${A ? runB : runA}`);
  const recipeId = a.recipe_id ?? B.recipe_id ?? A.recipe_id;
  const key = a.key ?? (recipeId ? d.store.getRecipe(recipeId)?.key : undefined);
  if (!key) throw new Error("no key column: pass key, or save the recipe with key (a column that identifies an item, e.g. title_url)");
  const r = diffRows(d.store.rows(runA), d.store.rows(runB), key);
  const lists = [r.added, r.removed, r.changed];
  return {
    run_a: runA,
    run_b: runB,
    key,
    counts: { added: r.added.length, removed: r.removed.length, changed: r.changed.length, unkeyed: r.unkeyed },
    added: r.added.slice(0, a.limit),
    removed: r.removed.slice(0, a.limit),
    changed: r.changed.slice(0, a.limit),
    truncated: lists.some((l) => l.length > a.limit) || undefined,
  };
}

export const TOOLS: Record<string, (d: Deps, raw: unknown) => unknown> = {
  diff_runs: diffRuns,
```

In `daemon/src/mcp.ts` replace
```ts
import { detectShape, exportShape, getRunShape, importShape, listRunsShape, recipeIdShape, runIdShape, runRecipeShape, scrapeShape } from "./schemas";
```
with
```ts
import { detectShape, diffShape, exportShape, getRunShape, importShape, listRunsShape, recipeIdShape, runIdShape, runRecipeShape, scrapeShape } from "./schemas";
```
and replace
```ts
  await server.connect(new StdioServerTransport());
```
with
```ts
  server.tool(
    "diff_runs",
    "Compare two runs by a key column: added and removed rows, and changed rows with field-level from → to. Pass recipe_id for its last two completed runs, or run_a (older) and run_b; key defaults to the recipe's key. Lists are cut at limit (default 100); counts are complete.",
    diffShape,
    (a) => call("diff_runs", a),
  );

  await server.connect(new StdioServerTransport());
```

- [ ] **Step 5: Run the tests**

Run: `npm test -- daemon/test && npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add daemon/src/diff.ts daemon/src/api.ts daemon/src/schemas.ts daemon/src/mcp.ts daemon/test/diff.test.ts daemon/test/api.test.ts
git commit -m "feat(daemon): diff_runs by key (added/removed/changed), recipe's last two runs" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 8: `config.json`, file / sqlite / webhook sinks, delivery after recipe runs

**Files:**
- Create: `daemon/src/sinks.ts`
- Modify: `daemon/src/config.ts`, `daemon/src/daemon.ts`, `daemon/src/api.ts`, `daemon/src/schemas.ts`, `daemon/src/mcp.ts`
- Test: `daemon/test/config.test.ts`, `daemon/test/sinks.test.ts`, `daemon/test/api.test.ts`

- [ ] **Step 1: Write the failing tests**

In `daemon/test/config.test.ts` replace
```ts
import { loadConfig } from "../src/config";
```
with
```ts
import { loadConfig, loadFileConfig } from "../src/config";
```
and append at the end of the file:
```ts

describe("loadFileConfig", () => {
  it("is optional; reads named sinks and tightens the mode to 0600", () => {
    const home = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    expect(loadFileConfig(home)).toEqual({ sinks: {} });
    const sinks = { hook: { type: "webhook", url: "https://h.test/x", secret: "s" }, out: { type: "csv" } };
    writeFileSync(join(home, "config.json"), JSON.stringify({ sinks }), { mode: 0o644 });
    expect(loadFileConfig(home)).toEqual({ sinks });
    expect(statSync(join(home, "config.json")).mode & 0o777).toBe(0o600);
  });

  it("names what is wrong without echoing secrets", () => {
    const home = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    const file = join(home, "config.json");
    writeFileSync(file, JSON.stringify({ sinks: { hook: { type: "webhook", url: "ftp://TOPSECRET@h.test", secret: "TOPSECRET" } } }));
    expect(() => loadFileConfig(home)).toThrow(/sinks\.hook/);
    expect(() => loadFileConfig(home)).not.toThrow(/TOPSECRET/);
    writeFileSync(file, '{"sinks": {"x": "TOPSECRET"');
    expect(() => loadFileConfig(home)).toThrow(/not valid JSON/);
    expect(() => loadFileConfig(home)).not.toThrow(/TOPSECRET/);
  });
});
```

`daemon/test/sinks.test.ts`:
```ts
import { createHmac } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deliver, deliverAll, slug, type SinkTarget } from "../src/sinks";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ i: String(i), name: `n${i}` }));
const target = (n = 2): SinkTarget => ({ runId: "run-1", rows: rows(n), exportsDir: join(mkdtempSync(join(tmpdir(), "s61-sink-")), "exports"), base: "laptops" });

// a local webhook receiver
const got: { headers: IncomingHttpHeaders; body: string }[] = [];
let status = 204;
let url = "";
const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    got.push({ headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
    res.writeHead(status).end();
  });
});
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook?k=v`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("file sinks", () => {
  it("write timestamped files into the exports dir and never overwrite", async () => {
    const t = target();
    const a = await deliver({ type: "csv" }, t);
    await new Promise((r) => setTimeout(r, 5));
    const b = await deliver({ type: "csv" }, t);
    expect(a).not.toBe(b);
    expect(readdirSync(t.exportsDir).filter((f) => /^laptops-.*\.csv$/.test(f))).toHaveLength(2);
    expect(readFileSync(a, "utf8")).toContain("n1");
  });

  it("sqlite appends each run once to <recipe>.db and refuses a symlink", async () => {
    const t = target();
    const file = await deliver({ type: "sqlite" }, t);
    await deliver({ type: "sqlite" }, t); // the same run again: nothing twice
    await deliver({ type: "sqlite" }, { ...t, runId: "run-2" });
    const db = new DatabaseSync(file);
    expect(db.prepare("SELECT run_id, count(*) AS n FROM rows GROUP BY run_id ORDER BY run_id").all()).toEqual([
      { run_id: "run-1", n: 2 },
      { run_id: "run-2", n: 2 },
    ]);
    db.close();
    const victim = join(t.exportsDir, "..", "victim.db");
    writeFileSync(victim, "");
    symlinkSync(victim, join(t.exportsDir, "evil.db"));
    await expect(deliver({ type: "sqlite" }, { ...t, base: "evil" })).rejects.toThrow(/regular file/);
  });

  it("slug keeps file names plain", () => {
    expect(slug("Laptops / Deals ../x")).toBe("laptops-deals-x");
    expect(slug("…")).toBe("run");
  });
});

describe("webhook sink", () => {
  it("posts batches of ≤500 rows signed with HMAC-SHA256 of the body; the secret itself is never sent", async () => {
    got.length = 0;
    expect(await deliver({ type: "webhook", url, secret: "s3cret" }, target(1001))).toBe(`1001 rows → ${new URL(url).origin}`);
    expect(got.map((g) => JSON.parse(g.body).rows.length)).toEqual([500, 500, 1]);
    for (const g of got) {
      expect(g.headers["x-scraper61-signature"]).toBe(`sha256=${createHmac("sha256", "s3cret").update(g.body).digest("hex")}`);
      expect(JSON.stringify(g)).not.toContain("s3cret");
    }
    expect(JSON.parse(got[2].body)).toMatchObject({ run_id: "run-1", offset: 1000, total: 1001 });
  });

  it("fails on a non-2xx answer; deliverAll records it and still delivers the other sinks", async () => {
    status = 500;
    const t = target();
    const errors = await deliverAll({ hook: { type: "webhook", url } }, ["hook", "missing", { type: "json" }], t);
    status = 204;
    expect(errors).toEqual(["hook: HTTP 500 at offset 0", 'missing: no sink named "missing" in ~/.scraper61/config.json']);
    expect(readdirSync(t.exportsDir).some((f) => f.endsWith(".json"))).toBe(true);
  });
});
```

In `daemon/test/api.test.ts` replace
```ts
import { mkdtempSync } from "node:fs";
```
with
```ts
import { mkdtempSync, readdirSync } from "node:fs";
```
replace
```ts
    expect(exportRun(d, { run_id: r.run_id })).toMatchObject({ path: join(d.cfg.home, "exports", `${r.run_id}.csv`), rows: 1 });
    expect(exportRun(d, { run_id: r.run_id, format: "json", path: "laptops.json" }).path).toBe(join(d.cfg.home, "exports", "laptops.json"));
    expect(() => exportRun(d, { run_id: r.run_id, path: "/tmp/x.csv" })).toThrow(/file name/);
    expect(() => exportRun(d, { run_id: r.run_id, path: "../x.csv" })).toThrow(/file name/);
```
with
```ts
    await expect(exportRun(d, { run_id: r.run_id })).resolves.toMatchObject({ path: join(d.cfg.home, "exports", `${r.run_id}.csv`), rows: 1 });
    await expect(exportRun(d, { run_id: r.run_id, format: "json", path: "laptops.json" })).resolves.toMatchObject({ path: join(d.cfg.home, "exports", "laptops.json") });
    await expect(exportRun(d, { run_id: r.run_id, path: "/tmp/x.csv" })).rejects.toThrow(/file name/);
    await expect(exportRun(d, { run_id: r.run_id, path: "../x.csv" })).rejects.toThrow(/file name/);
```
and append at the end of the file:
```ts

describe("sinks", () => {
  it("run_recipe delivers to the recipe's sinks and records failures on the run", async () => {
    const d = deps([{ type: "rows", startIdx: 0, rows: [{ a: "1" }] }, { type: "done", status: "completed" }]);
    const { recipe, warnings } = saveRecipe(d, { ...listRecipe, name: "Deals", sinks: [{ type: "jsonl" }, "missing"] });
    expect(warnings).toEqual(['sink "missing" is not defined in ~/.scraper61/config.json']);
    const v = await runRecipe(d, { id: recipe.id });
    expect(v.sink_errors).toEqual(['missing: no sink named "missing" in ~/.scraper61/config.json']);
    expect(readdirSync(join(d.cfg.home, "exports")).filter((f) => /^deals-.*\.jsonl$/.test(f))).toHaveLength(1);
  });

  it("export_run re-delivers to a named sink", async () => {
    const d = deps([{ type: "rows", startIdx: 0, rows: [{ a: "1" }] }, { type: "done", status: "completed" }]);
    d.cfg.sinks = { files: { type: "json" } };
    const r = await scrape(d, { url: "https://a.test" });
    await expect(exportRun(d, { run_id: r.run_id, sink: "files" })).resolves.toMatchObject({ sink: "files", rows: 1, result: expect.stringMatching(/\.json$/) });
    await expect(exportRun(d, { run_id: r.run_id, sink: "nope" })).rejects.toThrow(/no sink named "nope"/);
  });
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `npm test -- daemon/test/config.test.ts daemon/test/sinks.test.ts daemon/test/api.test.ts`
Expected: FAIL — `loadFileConfig` is not exported; cannot resolve `../src/sinks`.

- [ ] **Step 3: `config.json`**

In `daemon/src/config.ts` replace
```ts
import { fileURLToPath } from "node:url";
import { DEFAULT_PORT } from "@scraper61/shared";

export type Config = { home: string; port: number; token: string; extensionDir: string };
```
with
```ts
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { DEFAULT_PORT } from "@scraper61/shared";
import { httpUrl } from "./schemas";

/** A named sink in config.json. Secrets (DB URLs, webhook secrets, key files) live only here; recipes only name the sink. */
export const sinkDef = z.union([
  z.object({ type: z.enum(["csv", "json", "jsonl", "xlsx", "sqlite"]) }).strict(),
  z.object({ type: z.literal("webhook"), url: httpUrl, secret: z.string().min(1).optional() }).strict(),
]);
export type SinkDef = z.infer<typeof sinkDef>;
const fileConfig = z.object({ sinks: z.record(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), sinkDef).default({}) }).strict();

/** sinks come from config.json, which only the daemon reads (loadFileConfig): `token` and `stop` never fail on a bad config. */
export type Config = { home: string; port: number; token: string; extensionDir: string; sinks?: Record<string, SinkDef> };
```
and append at the end of the file:
```ts

/** ~/.scraper61/config.json (optional, kept 0600): named sinks. They hold secrets, so errors name keys, never values. */
export function loadFileConfig(home: string): Pick<Config, "sinks"> {
  const file = join(home, "config.json");
  if (!existsSync(file)) return { sinks: {} };
  chmodSync(file, 0o600);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error(`${file}: not valid JSON`); // V8's parse message quotes the text, which may hold a secret
  }
  const r = fileConfig.safeParse(raw);
  if (!r.success) throw new Error(`${file}: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return { sinks: r.data.sinks };
}
```

In `daemon/src/daemon.ts` replace
```ts
import type { Config } from "./config";
```
with
```ts
import { loadFileConfig, type Config } from "./config";
```
and replace
```ts
export async function startDaemon(cfg: Config): Promise<{ close(): Promise<void> }> {
  const store = openStore(join(cfg.home, "scraper61.db"));
```
with
```ts
export async function startDaemon(base: Config): Promise<{ close(): Promise<void> }> {
  const cfg: Config = { ...base, ...loadFileConfig(base.home) }; // a bad config.json stops the start with a clear error
  const store = openStore(join(cfg.home, "scraper61.db"));
```

- [ ] **Step 4: The sinks**

`daemon/src/sinks.ts`:
```ts
import { createHmac } from "node:crypto";
import { lstatSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import type { Row, SinkRef } from "@scraper61/shared";
import type { SinkDef } from "./config";
import { writeExport } from "./exportfile";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** One run's rows for a sink; base names the files (the recipe's name, slugged). */
export type SinkTarget = { runId: string; rows: Row[]; exportsDir: string; base: string };
const BATCH = 500;
const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");
export const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "run";

/** Writes the rows to one sink and says where they went. Throws on failure; the rows stay in the run either way. */
export async function deliver(def: SinkDef, t: SinkTarget): Promise<string> {
  switch (def.type) {
    case "csv":
    case "json":
    case "jsonl":
    case "xlsx":
      return writeExport(t.rows, def.type, t.exportsDir, `${t.base}-${stamp()}.${def.type}`);
    case "sqlite":
      return toSqlite(t);
    case "webhook":
      return toWebhook(def, t);
  }
}

/** Every sink gets all rows; a failure becomes "<sink>: <error>" and never stops the other sinks. */
export async function deliverAll(named: Record<string, SinkDef>, refs: SinkRef[], t: SinkTarget): Promise<string[]> {
  const errors: string[] = [];
  for (const ref of refs) {
    const label = typeof ref === "string" ? ref : ref.type;
    try {
      const def = typeof ref === "string" ? named[ref] : ref;
      if (!def) throw new Error(`no sink named "${label}" in ~/.scraper61/config.json`);
      await deliver(def, t);
    } catch (e) {
      errors.push(`${label}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return errors;
}

/** One <recipe>.db per recipe in the exports dir; each run appends (run_id, idx, data JSON, scraped_at), never twice. */
function toSqlite(t: SinkTarget): string {
  const root = resolve(t.exportsDir);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!lstatSync(root).isDirectory()) throw new Error(`${root} must be a directory, not a symlink`);
  const file = join(root, `${t.base}.db`);
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (st && !st.isFile()) throw new Error(`${file} is not a regular file`); // a symlink is refused
  const db = new DatabaseSync(file);
  try {
    db.exec("CREATE TABLE IF NOT EXISTS rows (run_id TEXT NOT NULL, idx INTEGER NOT NULL, data TEXT NOT NULL, scraped_at TEXT NOT NULL, PRIMARY KEY (run_id, idx))");
    const insert = db.prepare("INSERT OR IGNORE INTO rows (run_id, idx, data, scraped_at) VALUES (?, ?, ?, ?)");
    const at = new Date().toISOString();
    db.exec("BEGIN");
    t.rows.forEach((r, i) => insert.run(t.runId, i, JSON.stringify(r), at));
    db.exec("COMMIT");
  } finally {
    db.close(); // an uncommitted transaction is rolled back
  }
  return file;
}

/** POSTs {run_id, offset, total, rows} in batches of ≤500. With a secret: x-scraper61-signature: sha256=HMAC(secret, body); the secret is never sent. */
async function toWebhook(def: { url: string; secret?: string }, t: SinkTarget): Promise<string> {
  for (let i = 0; i < Math.max(1, t.rows.length); i += BATCH) {
    const body = JSON.stringify({ run_id: t.runId, offset: i, total: t.rows.length, rows: t.rows.slice(i, i + BATCH) });
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (def.secret) headers["x-scraper61-signature"] = `sha256=${createHmac("sha256", def.secret).update(body).digest("hex")}`;
    // no redirects: a redirect would hand the rows to another host
    const r = await fetch(def.url, { method: "POST", headers, body, redirect: "error", signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status} at offset ${i}`);
  }
  return `${t.rows.length} rows → ${new URL(def.url).origin}`; // the origin only: a URL may carry a token
}
```

- [ ] **Step 5: Deliver after recipe runs; `export_run` re-delivers**

In `daemon/src/api.ts` replace
```ts
import { recipeSchema, recipeToJob } from "./recipe";
```
with
```ts
import { recipeSchema, recipeToJob } from "./recipe";
import { deliver, deliverAll, slug } from "./sinks";
```
replace
```ts
export function exportRun(d: Deps, raw: unknown) {
  const a = exportArgs.parse(raw);
  if (!d.store.getRun(a.run_id)) throw new Error(`unknown run_id ${a.run_id}`);
  const rows = d.store.rows(a.run_id);
  const path = writeExport(rows, a.format, join(d.cfg.home, "exports"), a.path ?? `${a.run_id}.${a.format}`);
```
with
```ts
/** Writes a file into the exports dir, or (sink) delivers again to a sink named in config.json, e.g. after sink_errors. */
export async function exportRun(d: Deps, raw: unknown) {
  const a = exportArgs.parse(raw);
  const run = d.store.getRun(a.run_id);
  if (!run) throw new Error(`unknown run_id ${a.run_id}`);
  const rows = d.store.rows(a.run_id);
  if (a.sink) {
    const def = d.cfg.sinks?.[a.sink];
    if (!def) throw new Error(`no sink named "${a.sink}" in ~/.scraper61/config.json`);
    const recipe = run.recipe_id ? d.store.getRecipe(run.recipe_id) : undefined;
    const result = await deliver(def, { runId: a.run_id, rows, exportsDir: join(d.cfg.home, "exports"), base: slug(recipe?.name ?? a.run_id) });
    return { run_id: a.run_id, sink: a.sink, result, rows: rows.length };
  }
  const path = writeExport(rows, a.format, join(d.cfg.home, "exports"), a.path ?? `${a.run_id}.${a.format}`);
```
replace
```ts
  d.store.saveRecipe(recipe);
  const warnings: string[] = [];
  return { recipe, warnings };
```
with
```ts
  d.store.saveRecipe(recipe);
  const warnings = (recipe.sinks ?? [])
    .filter((s): s is string => typeof s === "string" && !d.cfg.sinks?.[s])
    .map((s) => `sink "${s}" is not defined in ~/.scraper61/config.json`);
  return { recipe, warnings };
```
and replace
```ts
  return startRun(d, conn, job, spec, { cleaning: r.cleaning, recipeId: r.id });
}
```
with
```ts
  return startRun(d, conn, job, spec, { cleaning: r.cleaning, recipeId: r.id, after: (runId) => deliverSinks(d, runId, r) });
}

/** After a recipe run with a result (completed or partial): every sink gets the rows; failures are recorded on the run. */
async function deliverSinks(d: Deps, runId: string, r: Recipe): Promise<void> {
  const run = d.store.getRun(runId);
  if (!r.sinks?.length || !run || (run.status !== "completed" && run.status !== "partial")) return;
  const t = { runId, rows: d.store.rows(runId), exportsDir: join(d.cfg.home, "exports"), base: slug(r.name) };
  d.store.setSinkErrors(runId, await deliverAll(d.cfg.sinks ?? {}, r.sinks, t));
}
```

In `daemon/src/schemas.ts` replace
```ts
  path: z.string().optional().describe("file NAME only, e.g. laptops.csv — no folders; must end with .<format>; written to ~/.scraper61/exports/, never overwrites (default <run_id>.<format>)"),
};
```
with
```ts
  path: z.string().optional().describe("file NAME only, e.g. laptops.csv — no folders; must end with .<format>; written to ~/.scraper61/exports/, never overwrites (default <run_id>.<format>)"),
  sink: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional().describe("instead of a file: deliver to this sink from ~/.scraper61/config.json (retry after sink_errors)"),
};
```

In `daemon/src/mcp.ts` replace
```ts
    "Write all rows of a run to a file: csv (UTF-8 BOM, formula-safe), json, jsonl or xlsx. Files go to ~/.scraper61/exports/: path is an optional file name (no folders, must end with .<format>, default <run_id>.<format>); an existing file is never overwritten.",
```
with
```ts
    "Write all rows of a run to a file: csv (UTF-8 BOM, formula-safe), json, jsonl or xlsx. Files go to ~/.scraper61/exports/: path is an optional file name (no folders, must end with .<format>, default <run_id>.<format>); an existing file is never overwritten. Or pass sink (a name from ~/.scraper61/config.json) to deliver the rows there, e.g. again after sink_errors.",
```

- [ ] **Step 6: Run the tests**

Run: `npm test -- daemon/test && npm run typecheck`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add daemon/src daemon/test
git commit -m "feat(daemon): config.json named sinks; csv/json/jsonl/xlsx/sqlite/webhook delivery after recipe runs; export_run sink" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: Postgres and Google Sheets sinks

**Files:**
- Modify: `daemon/src/config.ts`, `daemon/src/sinks.ts`, `daemon/package.json`, `package.json`, `daemon/build.mjs`
- Test: `daemon/test/sinks.test.ts`

- [ ] **Step 1: Add pg**

```bash
npm install pg@^8.23.1 -w @scraper61/daemon
npm install -D @types/pg@^8.23.1
```
Expected: `daemon/package.json` gains `"pg": "^8.23.1"`; the root `devDependencies` gain `"@types/pg": "^8.23.1"`.

In `daemon/build.mjs` replace
```js
  external: ["@modelcontextprotocol/sdk", "croner", "playwright", "playwright-core", "ws", "xlsx", "zod"],
```
with
```js
  external: ["@modelcontextprotocol/sdk", "croner", "pg", "playwright", "playwright-core", "ws", "xlsx", "zod"],
```

- [ ] **Step 2: Write the failing tests**

In `daemon/test/sinks.test.ts` replace
```ts
import { createHmac } from "node:crypto";
```
with
```ts
import { createHmac, createVerify, generateKeyPairSync } from "node:crypto";
```
replace
```ts
import { deliver, deliverAll, slug, type SinkTarget } from "../src/sinks";
```
with
```ts
import { sinkDef } from "../src/config";
import { deliver, deliverAll, slug, toPostgres, toSheets, type SinkTarget } from "../src/sinks";
```
and append at the end of the file:
```ts

describe("postgres sink", () => {
  it("creates the table and inserts parameterized batches of ≤500, idempotently", async () => {
    const queries: { text: string; values?: unknown[] }[] = [];
    let ended = 0;
    const connect = async (u: string) => {
      expect(u).toBe("postgres://u:p@db.test/x");
      return { query: async (text: string, values?: unknown[]) => void queries.push({ text, values }), end: async () => void ended++ };
    };
    const evil = { name: "x'); DROP TABLE t; --" };
    const t = { ...target(), rows: [evil, ...rows(500)] };
    expect(await toPostgres({ url: "postgres://u:p@db.test/x", table: "public.items" }, t, connect)).toBe("501 rows → public.items");
    expect(queries).toHaveLength(3);
    expect(queries[0].text).toMatch(/^CREATE TABLE IF NOT EXISTS "public"\."items" \(.*data JSONB.*UNIQUE \(run_id, idx\)\)$/);
    expect(queries[1].text).toMatch(/^INSERT INTO "public"\."items" \(run_id, idx, data\) VALUES \(\$1, \$2, \$3\), .* ON CONFLICT \(run_id, idx\) DO NOTHING$/);
    expect(queries[1].text).not.toContain("DROP");
    expect(queries[1].values!.slice(0, 3)).toEqual(["run-1", 0, JSON.stringify(evil)]);
    expect(queries[2].values).toEqual(["run-1", 500, JSON.stringify(rows(500)[499])]);
    expect(ended).toBe(1);
  });

  it("config accepts only a plain [schema.]table name", () => {
    expect(sinkDef.safeParse({ type: "postgres", url: "postgres://x", table: 'a"; drop' }).success).toBe(false);
    expect(sinkDef.safeParse({ type: "postgres", url: "postgres://x", table: "public.items" }).success).toBe(true);
  });
});

describe("sheets sink", () => {
  it("signs a service-account JWT, writes the header once and appends rows in the sheet's column order", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    let header: string[] = [];
    const appended: string[][][] = [];
    // a fake Google: token endpoint + values get/append
    const fake = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
        res.setHeader("content-type", "application/json");
        if (path === "/token") {
          const [h, c, s] = (new URLSearchParams(body).get("assertion") ?? "").split(".");
          const signed = createVerify("RSA-SHA256").update(`${h}.${c}`).verify(publicKey, Buffer.from(s, "base64url"));
          const claims = JSON.parse(Buffer.from(c, "base64url").toString("utf8"));
          if (!signed || claims.iss !== "bot@p.iam.gserviceaccount.com" || claims.scope !== "https://www.googleapis.com/auth/spreadsheets") return void res.writeHead(401).end("{}");
          return void res.end(JSON.stringify({ access_token: "tok" }));
        }
        if (req.headers.authorization !== "Bearer tok") return void res.writeHead(401).end("{}");
        if (path === "/v4/spreadsheets/sheet_id_123/values/Data!1:1") return void res.end(JSON.stringify(header.length ? { values: [header] } : {}));
        if (path === "/v4/spreadsheets/sheet_id_123/values/Data!A1:append") {
          const values = JSON.parse(body).values as string[][];
          if (!header.length) header = values[0];
          appended.push(values);
          return void res.end("{}");
        }
        res.writeHead(404).end("{}");
      });
    });
    await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
    const api = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
    const keyFile = join(mkdtempSync(join(tmpdir(), "s61-sa-")), "sa.json");
    writeFileSync(keyFile, JSON.stringify({ client_email: "bot@p.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }), token_uri: `${api}/token` }));
    const def = { serviceAccountFile: keyFile, spreadsheetId: "sheet_id_123", sheet: "Data" };
    try {
      expect(await toSheets(def, { ...target(), rows: [{ a: "1", b: "=2" }] }, api)).toBe("1 rows → sheet Data");
      await toSheets(def, { ...target(), rows: [{ b: "3", a: "4", c: "new" }] }, api);
      expect(appended).toEqual([[["a", "b"], ["1", "=2"]], [["4", "3"]]]);
    } finally {
      await new Promise<void>((r) => fake.close(() => r()));
    }
  });
});
```

- [ ] **Step 3: Run them to see them fail**

Run: `npm test -- daemon/test/sinks.test.ts`
Expected: FAIL — `toPostgres` / `toSheets` are not exported.

- [ ] **Step 4: Config entries**

In `daemon/src/config.ts` replace
```ts
import { join } from "node:path";
```
with
```ts
import { isAbsolute, join } from "node:path";
```
and replace
```ts
  z.object({ type: z.literal("webhook"), url: httpUrl, secret: z.string().min(1).optional() }).strict(),
]);
```
with
```ts
  z.object({ type: z.literal("webhook"), url: httpUrl, secret: z.string().min(1).optional() }).strict(),
  z
    .object({
      type: z.literal("postgres"),
      url: z.string().regex(/^postgres(ql)?:\/\//, "a postgres:// connection URL"),
      table: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}(\.[A-Za-z_][A-Za-z0-9_]{0,62})?$/, "[schema.]table: letters, digits and _"),
    })
    .strict(),
  z
    .object({
      type: z.literal("sheets"),
      serviceAccountFile: z.string().refine(isAbsolute, "an absolute path to the service-account JSON key"),
      spreadsheetId: z.string().regex(/^[A-Za-z0-9_-]{10,100}$/),
      sheet: z.string().min(1).max(100).default("Sheet1"),
    })
    .strict(),
]);
```

- [ ] **Step 5: Implement**

In `daemon/src/sinks.ts` replace
```ts
import { createHmac } from "node:crypto";
import { lstatSync, mkdirSync } from "node:fs";
```
with
```ts
import { createHmac, createSign } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync } from "node:fs";
```
replace
```ts
    case "webhook":
      return toWebhook(def, t);
  }
}
```
with
```ts
    case "webhook":
      return toWebhook(def, t);
    case "postgres":
      return toPostgres(def, t);
    case "sheets":
      return toSheets(def, t);
  }
}
```
and append at the end of the file:
```ts

export type PgClient = { query(text: string, values?: unknown[]): Promise<unknown>; end(): Promise<void> };

async function pgConnect(url: string): Promise<PgClient> {
  const { Client } = await import("pg"); // loaded only when a postgres sink is used
  const c = new Client({ connectionString: url, connectionTimeoutMillis: 10_000 });
  await c.connect();
  return { query: (text, values) => c.query(text, values), end: () => c.end() };
}

/** Auto-creates [schema.]table (id, run_id, idx, data JSONB, scraped_at); parameterized inserts; delivering a run again adds nothing. */
export async function toPostgres(def: { url: string; table: string }, t: SinkTarget, connect: (url: string) => Promise<PgClient> = pgConnect): Promise<string> {
  const table = def.table
    .split(".")
    .map((p) => `"${p}"`) // parts are plain identifiers (config schema)
    .join(".");
  const c = await connect(def.url);
  try {
    await c.query(
      `CREATE TABLE IF NOT EXISTS ${table} (id BIGSERIAL PRIMARY KEY, run_id TEXT NOT NULL, idx INTEGER NOT NULL, data JSONB NOT NULL, scraped_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (run_id, idx))`,
    );
    for (let i = 0; i < t.rows.length; i += BATCH) {
      const batch = t.rows.slice(i, i + BATCH);
      const tuples = batch.map((_, k) => `($${3 * k + 1}, $${3 * k + 2}, $${3 * k + 3})`).join(", ");
      await c.query(`INSERT INTO ${table} (run_id, idx, data) VALUES ${tuples} ON CONFLICT (run_id, idx) DO NOTHING`, batch.flatMap((r, k) => [t.runId, i + k, JSON.stringify(r)]));
    }
  } finally {
    await c.end();
  }
  return `${t.rows.length} rows → ${def.table}`;
}

type ServiceAccount = { client_email: string; private_key: string; token_uri?: string };
const b64url = (s: string | Buffer) => Buffer.from(s).toString("base64url");

/** Service-account JWT (RS256, signed with node:crypto) → OAuth access token. */
async function sheetsToken(sa: ServiceAccount): Promise<string> {
  const tokenUri = sa.token_uri ?? "https://oauth2.googleapis.com/token";
  if (!/^https?:\/\//.test(tokenUri)) throw new Error("token_uri must be http(s)");
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: sa.client_email, scope: "https://www.googleapis.com/auth/spreadsheets", aud: tokenUri, iat: now, exp: now + 3600 };
  const unsigned = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(JSON.stringify(claims))}`;
  const jwt = `${unsigned}.${b64url(createSign("RSA-SHA256").update(unsigned).sign(sa.private_key))}`;
  const r = await fetch(tokenUri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await r.json().catch(() => ({}))) as { access_token?: string; error?: string };
  if (!r.ok || !body.access_token) throw new Error(`token request failed: HTTP ${r.status}${body.error ? ` ${body.error}` : ""}`);
  return body.access_token;
}

/** Appends rows to a sheet (Sheets REST values:append, RAW: nothing is evaluated as a formula); the header row is written when the sheet is empty. */
export async function toSheets(def: { serviceAccountFile: string; spreadsheetId: string; sheet: string }, t: SinkTarget, api = "https://sheets.googleapis.com"): Promise<string> {
  const sa = JSON.parse(readFileSync(def.serviceAccountFile, "utf8")) as ServiceAccount;
  const auth = { authorization: `Bearer ${await sheetsToken(sa)}` };
  const range = (r: string) => `${api}/v4/spreadsheets/${def.spreadsheetId}/values/${encodeURIComponent(`${def.sheet}!${r}`)}`;
  const got = await fetch(range("1:1"), { headers: auth, signal: AbortSignal.timeout(30_000) });
  if (!got.ok) throw new Error(`reading the header row failed: HTTP ${got.status}`);
  let header = ((await got.json()) as { values?: string[][] }).values?.[0] ?? [];
  const values: string[][] = [];
  // ponytail: later runs follow the sheet's existing header and drop new columns — merge headers if schemas drift
  if (!header.length) values.push((header = [...new Set(t.rows.flatMap((r) => Object.keys(r)))]));
  for (const r of t.rows) values.push(header.map((c) => r[c] ?? ""));
  for (let i = 0; i < values.length; i += BATCH) {
    const r = await fetch(`${range("A1")}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ values: values.slice(i, i + BATCH) }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!r.ok) throw new Error(`append failed: HTTP ${r.status}`);
  }
  return `${t.rows.length} rows → sheet ${def.sheet}`;
}
```

- [ ] **Step 6: Run the tests**

Run: `npm test -- daemon/test && npm run typecheck && npm run build`
Expected: PASS; the daemon bundle keeps `pg` external.

- [ ] **Step 7: Commit**

```bash
git add daemon/src daemon/test daemon/package.json daemon/build.mjs package.json package-lock.json
git commit -m "feat(daemon): postgres (pg, JSONB, idempotent) and Google Sheets (service-account JWT) sinks" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 10: Scheduler

**Files:**
- Create: `daemon/src/scheduler.ts`
- Modify: `daemon/src/api.ts`, `daemon/src/daemon.ts`
- Test: `daemon/test/scheduler.test.ts`, `daemon/test/api.test.ts`

- [ ] **Step 1: Write the failing tests**

`daemon/test/scheduler.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import { DEFAULT_OPTIONS, type Recipe } from "@scraper61/shared";
import { createScheduler } from "../src/scheduler";

const recipe = (id: string, schedule?: Recipe["schedule"]): Recipe => ({ kind: "scraper61/recipe", schemaVersion: 1, id, name: id, mode: "list", start: { urls: ["https://a.test"] }, options: DEFAULT_OPTIONS, schedule });

describe("scheduler", () => {
  it("fires enabled schedules only, and stops a recipe that is unscheduled", async () => {
    const fired: string[] = [];
    const s = createScheduler(async (id) => void fired.push(id));
    s.sync("a", recipe("a", { cron: "* * * * * *", enabled: true }));
    s.sync("b", recipe("b", { cron: "* * * * * *", enabled: false }));
    s.sync("c", recipe("c"));
    expect(s.scheduled()).toEqual(["a"]);
    await new Promise((r) => setTimeout(r, 1300));
    expect(fired).toContain("a");
    expect(fired).not.toContain("b");
    s.sync("a");
    expect(s.scheduled()).toEqual([]);
    const n = fired.length;
    await new Promise((r) => setTimeout(r, 1100));
    expect(fired.length).toBe(n);
    s.stop();
  });

  it("does not fire again while the previous run is in progress", async () => {
    let started = 0;
    const s = createScheduler(() => (started++, new Promise<void>((r) => setTimeout(r, 2500))));
    s.sync("a", recipe("a", { cron: "* * * * * *", enabled: true }));
    await new Promise((r) => setTimeout(r, 2300));
    expect(started).toBe(1);
    s.stop();
  });
});
```

In `daemon/test/api.test.ts` replace
```ts
import { cancelRun, deleteRecipe, diffRuns, exportRun, getRecipe, getRun, importRecipe, listRecipes, listRuns, runRecipe, saveRecipe, scrape, toRemoteJob, type Deps } from "../src/api";
```
with
```ts
import { cancelRun, deleteRecipe, diffRuns, exportRun, getRecipe, getRun, importRecipe, listRecipes, listRuns, runRecipe, runScheduled, saveRecipe, scrape, toRemoteJob, type Deps } from "../src/api";
```
and append at the end of the file:
```ts

describe("scheduled runs", () => {
  it("record a skipped run when the recipe needs a session and no Chrome is connected", async () => {
    const d = deps([]);
    const { recipe } = saveRecipe(d, { ...listRecipe, requiresSession: true });
    await runScheduled(d, recipe.id);
    expect(d.store.recipeRuns(recipe.id, 5)).toEqual([expect.objectContaining({ status: "failed", browser: "none", error: expect.stringMatching(/^skipped: /) })]);
  });

  it("never overlap a running run of the same recipe", async () => {
    const d = deps([{ type: "done", status: "completed" }]);
    const { recipe } = saveRecipe(d, listRecipe);
    d.store.createRun("busy", "headless", "{}", recipe.id);
    await runScheduled(d, recipe.id);
    expect(d.store.recipeRuns(recipe.id, 5).map((r) => r.id)).toEqual(["busy"]);
    d.store.finishRun("busy", "completed", null);
    await runScheduled(d, recipe.id);
    expect(d.store.recipeRuns(recipe.id, 5)).toHaveLength(2);
  });

  it("save and delete keep the scheduler in sync", () => {
    const d = deps([]);
    const synced: [string, boolean][] = [];
    d.scheduler = { sync: (id, r) => void synced.push([id, !!r?.schedule?.enabled]) };
    const { recipe } = saveRecipe(d, { ...listRecipe, schedule: { cron: "0 8 * * *", enabled: true } });
    deleteRecipe(d, { id: recipe.id });
    expect(synced).toEqual([[recipe.id, true], [recipe.id, false]]);
  });
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `npm test -- daemon/test/scheduler.test.ts daemon/test/api.test.ts`
Expected: FAIL — cannot resolve `../src/scheduler`; `runScheduled` is not exported.

- [ ] **Step 3: Implement the scheduler**

`daemon/src/scheduler.ts`:
```ts
import { Cron } from "croner";
import type { Recipe } from "@scraper61/shared";

/** One croner job per recipe with an enabled schedule. protect: a fire while the previous run is still going is skipped. */
export function createScheduler(fire: (id: string) => Promise<void>) {
  const jobs = new Map<string, Cron>();
  return {
    /** (Re)schedules r, or unschedules id when r is missing or its schedule is off. */
    sync(id: string, r?: Recipe) {
      jobs.get(id)?.stop();
      jobs.delete(id);
      if (r?.schedule?.enabled)
        jobs.set(id, new Cron(r.schedule.cron, { protect: true, catch: (e) => console.error(`scraper61: schedule ${id}: ${e instanceof Error ? e.message : String(e)}`) }, () => fire(id)));
    },
    scheduled: () => [...jobs.keys()],
    stop() {
      for (const j of jobs.values()) j.stop();
      jobs.clear();
    },
  };
}
```

- [ ] **Step 4: Scheduled runs and save/delete sync**

In `daemon/src/api.ts` replace
```ts
export type Deps = { cfg: Config; store: Store; hub: Hub; instance(browser: Browser): Promise<HubConn> };
```
with
```ts
export type Deps = {
  cfg: Config;
  store: Store;
  hub: Hub;
  instance(browser: Browser): Promise<HubConn>;
  /** set by the daemon: re-schedules a recipe after save/delete */
  scheduler?: { sync(id: string, r?: Recipe): void };
};
```
replace
```ts
  d.store.saveRecipe(recipe);
  const warnings = (recipe.sinks ?? [])
```
with
```ts
  d.store.saveRecipe(recipe);
  d.scheduler?.sync(recipe.id, recipe);
  const warnings = (recipe.sinks ?? [])
```
replace
```ts
  const a = recipeIdArgs.parse(raw);
  return { deleted: d.store.deleteRecipe(a.id) };
```
with
```ts
  const a = recipeIdArgs.parse(raw);
  d.scheduler?.sync(a.id);
  return { deleted: d.store.deleteRecipe(a.id) };
```
and replace
```ts
export async function runRecipe(d: Deps, raw: unknown) {
```
with
```ts
/** The scheduler's run: never overlaps a running run of the recipe; recorded as skipped when it needs a session and no Chrome is connected. */
export async function runScheduled(d: Deps, id: string): Promise<void> {
  const r = d.store.getRecipe(id);
  if (!r || d.store.recipeRuns(id, 1, "running").length) return;
  if (r.requiresSession && !d.hub.pick("chrome")) {
    const runId = randomUUID();
    d.store.createRun(runId, "none", JSON.stringify({ mode: r.mode, recipe: r.name, url: r.start.urls?.[0] }), id);
    d.store.finishRun(runId, "failed", "skipped: the recipe needs a logged-in session and no Chrome with scraper61 is connected");
    return;
  }
  await (await launchRecipe(d, r)).done;
}

export async function runRecipe(d: Deps, raw: unknown) {
```

- [ ] **Step 5: Wire it into the daemon**

In `daemon/src/daemon.ts` replace
```ts
import type { Deps } from "./api";
```
with
```ts
import { runScheduled, type Deps } from "./api";
```
replace
```ts
import { createHub } from "./hub";
```
with
```ts
import { createHub } from "./hub";
import { createScheduler } from "./scheduler";
```
replace
```ts
  let closing: Promise<void> | null = null;
  let server: Awaited<ReturnType<typeof startServer>>;
  const close = () =>
    (closing ??= (async () => {
      await headless.close();
```
with
```ts
  const scheduler = createScheduler((id) => runScheduled(deps, id));
  deps.scheduler = scheduler;
  let closing: Promise<void> | null = null;
  let server: Awaited<ReturnType<typeof startServer>>;
  const close = () =>
    (closing ??= (async () => {
      scheduler.stop();
      await headless.close();
```
and replace
```ts
  store.recoverOrphans(); // only now: a second daemon that fails to bind must not touch the live one's runs
  return { close };
```
with
```ts
  store.recoverOrphans(); // only now: a second daemon that fails to bind must not touch the live one's runs
  for (const r of store.listRecipes()) scheduler.sync(r.id, r); // after recoverOrphans: an orphaned "running" run would block its recipe
  return { close };
```

- [ ] **Step 6: Run the tests**

Run: `npm test -- daemon/test && npm run typecheck`
Expected: PASS (the scheduler tests take ~4 s).

- [ ] **Step 7: Commit**

```bash
git add daemon/src/scheduler.ts daemon/src/api.ts daemon/src/daemon.ts daemon/test/scheduler.test.ts daemon/test/api.test.ts
git commit -m "feat(daemon): croner scheduler for recipes; no overlapping runs; skipped runs recorded" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 11: Side panel — RECIPES tab and "Save as recipe"

**Files:**
- Create: `extension/src/ui/daemon.ts`, `extension/src/ui/sidepanel/RecipesView.tsx`, `extension/src/ui/sidepanel/SaveRecipe.tsx`
- Modify: `extension/src/ui/sidepanel/App.tsx`, `extension/src/ui/sidepanel/ListTool.tsx`, `extension/src/ui/sidepanel/PageTool.tsx`
- Test: `extension/test/daemonclient.test.ts`

The panel talks to the daemon's HTTP API directly. Extension pages bypass CORS through the `<all_urls>` host permission, and the daemon's Host check accepts `127.0.0.1:<port>`. The bearer token is sent only while the bridge reports `connected`, which means the daemon has proved, through the HMAC handshake, that it knows the token.

- [ ] **Step 1: Write the failing test**

`extension/test/daemonclient.test.ts`:
```ts
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { daemonCall } from "../src/ui/daemon";

const TOKEN = "ab".repeat(32);
let status = "connected";
const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ recipes: [] }), { status: 200 }));
vi.stubGlobal("chrome", {
  runtime: { sendMessage: async () => ({ status }) },
  storage: { local: { get: async () => ({ daemonToken: TOKEN, daemonPort: 17878 }) } },
});
vi.stubGlobal("fetch", fetchMock);

describe("daemonCall", () => {
  beforeEach(() => {
    status = "connected";
    fetchMock.mockClear();
  });
  afterAll(() => void vi.unstubAllGlobals());

  it("posts to the local API with the bearer token", async () => {
    expect(await daemonCall("list_recipes")).toEqual({ recipes: [] });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:17878/api/list_recipes");
    expect(init).toMatchObject({ method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: "{}" });
  });

  it("never sends the token before the bridge has verified the daemon", async () => {
    status = "unauthorized";
    await expect(daemonCall("list_recipes")).rejects.toThrow(/DAEMON tab/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("surfaces the daemon's error", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: "unknown recipe id x" }), { status: 400 }));
    await expect(daemonCall("get_recipe", { id: "x" })).rejects.toThrow("unknown recipe id x");
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `npm test -- extension/test/daemonclient.test.ts`
Expected: FAIL — cannot resolve `../src/ui/daemon`.

- [ ] **Step 3: The daemon client**

`extension/src/ui/daemon.ts`:
```ts
import { DEFAULT_PORT, type Recipe } from "@scraper61/shared";

/** True once the bridge has verified the daemon (mutual HMAC): only then does the panel send it the token over HTTP. */
export const daemonConnected = (): Promise<boolean> =>
  chrome.runtime.sendMessage({ type: "bridgeStatus" }).then(
    (r: { status?: string } | undefined) => r?.status === "connected",
    () => false,
  );

/** Calls a daemon tool over its local HTTP API (extension pages are exempt from CORS through the host permission). */
export async function daemonCall<T = unknown>(tool: string, args: object = {}): Promise<T> {
  if (!(await daemonConnected())) throw new Error("Not connected to the daemon — pair it in the DAEMON tab.");
  const { daemonToken, daemonPort } = await chrome.storage.local.get(["daemonToken", "daemonPort"]);
  const r = await fetch(`http://127.0.0.1:${Number(daemonPort) || DEFAULT_PORT}/api/${tool}`, {
    method: "POST",
    headers: { authorization: `Bearer ${daemonToken}`, "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  const body = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
  return body;
}

/** "Save as recipe" without a daemon: a .recipe.json download (import it in RECIPES later). */
export function downloadRecipe(r: Recipe): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(r, null, 2)], { type: "application/json" }));
  a.download = `${r.name.replace(/[^\w.-]+/g, "_") || "recipe"}.recipe.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
```

- [ ] **Step 4: Run the test**

Run: `npm test -- extension/test/daemonclient.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: "Save as recipe"**

`extension/src/ui/sidepanel/SaveRecipe.tsx`:
```tsx
import { useState } from "react";
import type { Recipe } from "@scraper61/shared";
import { daemonCall, daemonConnected, downloadRecipe } from "../daemon";
import { errMsg } from "../shared";

/** What a tool contributes to a recipe; name, key, schedule and id are filled in here. */
export type RecipeDraft = Omit<Recipe, "kind" | "schemaVersion" | "id" | "name" | "key" | "schedule">;

/** Saves to the daemon when connected (name, optional cron schedule, key column), otherwise downloads a .recipe.json file. */
export function SaveRecipe({ draft, columns, defaultName }: { draft: () => RecipeDraft | null; columns: string[]; defaultName: string }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [cron, setCron] = useState("");
  const [key, setKey] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  async function save() {
    const d = draft();
    if (!d) return setErr("Select what to extract first.");
    setErr("");
    const recipe: Recipe = {
      kind: "scraper61/recipe",
      schemaVersion: 1,
      id: `rcp_${crypto.randomUUID()}`,
      name: name.trim() || defaultName,
      ...d,
      ...(key ? { key } : {}),
      ...(cron.trim() ? { schedule: { cron: cron.trim(), enabled: true } } : {}),
    };
    try {
      if (await daemonConnected()) {
        await daemonCall("save_recipe", recipe);
        setMsg(`Saved “${recipe.name}” — see RECIPES.`);
      } else {
        downloadRecipe(recipe);
        setMsg("Not connected to the daemon: downloaded a .recipe.json file instead (import it in RECIPES once paired).");
      }
      setOpen(false);
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  if (!open)
    return (
      <>
        <button
          onClick={() => {
            setName(defaultName);
            setMsg("");
            setOpen(true);
          }}
        >
          Save as recipe
        </button>
        {msg && <div className="muted">{msg}</div>}
      </>
    );
  return (
    <div className="card">
      <input placeholder="Recipe name" value={name} onChange={(e) => setName(e.target.value)} />
      <input placeholder="Schedule (cron, optional) — e.g. 0 8 * * *" value={cron} onChange={(e) => setCron(e.target.value)} />
      <select value={key} onChange={(e) => setKey(e.target.value)}>
        <option value="">Key column for diffs (optional)</option>
        {columns.map((c) => (
          <option key={c}>{c}</option>
        ))}
      </select>
      {err && <div className="error">{err}</div>}
      <div className="row">
        <button className="primary" onClick={() => void save()}>
          Save
        </button>
        <button onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </div>
  );
}
```

In `extension/src/ui/sidepanel/ListTool.tsx` replace
```tsx
import { activeTab, cancelPick, errMsg, pick, type ActiveTab } from "../shared";
```
with
```tsx
import { activeTab, cancelPick, errMsg, pick, type ActiveTab } from "../shared";
import { SaveRecipe, type RecipeDraft } from "./SaveRecipe";
```
replace
```tsx
  function start() {
    if (!list || !tab) return;
    const nextSel: SelectorSet | undefined = needsNext ? next?.selector : undefined;
    onRun({
      kind: "list",
      title: tab.title || "List",
      url: tab.url ?? "",
      tabId: tab.id,
      list: { ...list.list, fields: fields.map(({ from: _, ...f }) => f) },
      pagination: { method, next: nextSel },
      options: { ...DEFAULT_OPTIONS, maxItems: Number(maxItems) > 0 ? Math.floor(Number(maxItems)) || undefined : undefined },
      clean,
    });
  }
```
with
```tsx
  const nextSel: SelectorSet | undefined = needsNext ? next?.selector : undefined;
  const options = { ...DEFAULT_OPTIONS, maxItems: Number(maxItems) > 0 ? Math.floor(Number(maxItems)) || undefined : undefined };
  const picked = () => (list ? { ...list.list, fields: fields.map(({ from: _, ...f }) => f) } : null);

  function start() {
    const l = picked();
    if (!l || !tab) return;
    onRun({ kind: "list", title: tab.title || "List", url: tab.url ?? "", tabId: tab.id, list: l, pagination: { method, next: nextSel }, options, clean });
  }

  /** The same extraction as a recipe: the picked list and next button as is. */
  function draft(): RecipeDraft | null {
    const l = picked();
    if (!l || !tab?.url) return null;
    return { mode: "list", start: { urls: [tab.url] }, list: l, pagination: { method, next: nextSel }, options, ...(clean ? {} : { cleaning: false as const }) };
  }
```
and replace
```tsx
      <button className="primary" disabled={!ready} onClick={start}>
        Start extraction
      </button>
```
with
```tsx
      <button className="primary" disabled={!ready} onClick={start}>
        Start extraction
      </button>
      {ready && <SaveRecipe draft={draft} columns={fields.map((f) => f.name)} defaultName={tab?.title || "List"} />}
```

In `extension/src/ui/sidepanel/PageTool.tsx` replace
```tsx
import { activeTab, cancelPick, errMsg, pick } from "../shared";
```
with
```tsx
import { activeTab, cancelPick, errMsg, pick } from "../shared";
import { SaveRecipe, type RecipeDraft } from "./SaveRecipe";
```
replace
```tsx
      options: { ...DEFAULT_OPTIONS, concurrency, delayMs },
      clean,
    });
  }
```
with
```tsx
      options: { ...DEFAULT_OPTIONS, concurrency, delayMs },
      clean,
    });
  }

  const draft = (): RecipeDraft => ({ mode: "details", start: { urls }, details: { steps }, options: { ...DEFAULT_OPTIONS, concurrency, delayMs }, ...(clean ? {} : { cleaning: false as const }) });
```
and replace
```tsx
      <button className="primary" disabled={!ready} onClick={start}>
        Start extraction · {urls.length} URLs
      </button>
```
with
```tsx
      <button className="primary" disabled={!ready} onClick={start}>
        Start extraction · {urls.length} URLs
      </button>
      {ready && <SaveRecipe draft={draft} columns={["_url", ...fields.map((f) => f.name)]} defaultName="Pages" />}
```

- [ ] **Step 6: The RECIPES tab**

`extension/src/ui/sidepanel/RecipesView.tsx`:
```tsx
import { useEffect, useState } from "react";
import type { Recipe } from "@scraper61/shared";
import { daemonCall, daemonConnected } from "../daemon";
import { errMsg } from "../shared";

type Summary = { id: string; name: string; mode: string; url?: string; schedule?: Recipe["schedule"]; last_run?: { status: string; row_count: number } };
type RunView = { status: string; row_count: number; error?: string; sink_errors?: string[] };

/** Recipes live in the daemon (it runs their schedules): list, run now in this Chrome, toggle the schedule, delete, import. */
export function RecipesView() {
  const [connected, setConnected] = useState<boolean | null>(null);
  const [recipes, setRecipes] = useState<Summary[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [armed, setArmed] = useState<string | null>(null); // delete needs a second click
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  async function load() {
    const ok = await daemonConnected();
    setConnected(ok);
    if (ok) setRecipes((await daemonCall<{ recipes: Summary[] }>("list_recipes")).recipes);
  }
  useEffect(() => void load().catch((e: unknown) => setErr(errMsg(e))), []);

  async function act(id: string, fn: () => Promise<string | void>) {
    setBusy(id);
    setErr("");
    setMsg("");
    setArmed(null);
    try {
      const m = await fn();
      if (m) setMsg(m);
      await load();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  const runNow = (r: Summary) =>
    act(r.id, async () => {
      const v = await daemonCall<RunView>("run_recipe", { id: r.id, browser: "chrome", wait_seconds: 60 });
      const sinks = v.sink_errors?.length ? ` · sink errors: ${v.sink_errors.join("; ")}` : "";
      return `${r.name}: ${v.status}, ${v.row_count} rows${v.error ? ` (${v.error})` : ""}${sinks}`;
    });
  const toggle = (r: Summary) =>
    act(r.id, async () => {
      const { recipe } = await daemonCall<{ recipe: Recipe }>("get_recipe", { id: r.id });
      if (recipe.schedule) await daemonCall("save_recipe", { ...recipe, schedule: { ...recipe.schedule, enabled: !recipe.schedule.enabled } });
    });
  const remove = (r: Summary) =>
    act(r.id, async () => {
      await daemonCall("delete_recipe", { id: r.id });
    });
  const importFile = (f: File) =>
    act("import", async () => {
      const { recipe, warnings } = await daemonCall<{ recipe: Recipe; warnings: string[] }>("import_recipe", { json: await f.text() });
      return `Imported “${recipe.name}”${warnings.length ? ` — ${warnings.join("; ")}` : ""}`;
    });

  if (connected === false)
    return (
      <div className="card">
        <h3>Recipes</h3>
        <p className="muted">Recipes live in the local daemon, which also runs their schedules. Pair it in the DAEMON tab. Without the daemon, “Save as recipe” downloads a .recipe.json file.</p>
      </div>
    );
  return (
    <div className="card">
      <h3>Recipes</h3>
      <label className="button-like">
        <input
          type="file"
          accept=".json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void importFile(f);
          }}
        />
        Import .recipe.json (scraper61 or Ultimate Web Scraper)
      </label>
      {connected && recipes.length === 0 && <div className="muted">No recipes yet — use “Save as recipe” in a tool.</div>}
      {recipes.map((r) => (
        <div key={r.id} className="card">
          <b>{r.name}</b>
          <span className="muted">
            {r.mode} · {r.url ?? "URLs given at run time"}
            {r.last_run ? ` · last run: ${r.last_run.status}, ${r.last_run.row_count} rows` : ""}
          </span>
          {r.schedule && (
            <label className="row">
              <input type="checkbox" style={{ width: "auto" }} checked={r.schedule.enabled} disabled={busy !== null} onChange={() => void toggle(r)} />
              Schedule <code>{r.schedule.cron}</code>
            </label>
          )}
          <div className="row">
            <button disabled={busy !== null || !r.url} onClick={() => void runNow(r)}>
              {busy === r.id ? "Running…" : "Run now"}
            </button>
            <button disabled={busy !== null} onClick={() => (armed === r.id ? void remove(r) : setArmed(r.id))}>
              {armed === r.id ? "Confirm delete" : "Delete"}
            </button>
          </div>
        </div>
      ))}
      {msg && <div className="muted">{msg}</div>}
      {err && <div className="error">{err}</div>}
    </div>
  );
}
```

In `extension/src/ui/sidepanel/App.tsx` replace
```tsx
import { PageTool } from "./PageTool";
```
with
```tsx
import { PageTool } from "./PageTool";
import { RecipesView } from "./RecipesView";
```
replace
```tsx
type View = "menu" | "list" | "page" | "running" | "result" | "daemon";
```
with
```tsx
type View = "menu" | "list" | "page" | "running" | "result" | "recipes" | "daemon";
```
replace
```tsx
          <button onClick={() => view !== "running" && setView("daemon")}>DAEMON</button>
```
with
```tsx
          <button onClick={() => view !== "running" && setView("recipes")}>RECIPES</button>
          <button onClick={() => view !== "running" && setView("daemon")}>DAEMON</button>
```
and replace
```tsx
      {view === "daemon" && <DaemonView />}
```
with
```tsx
      {view === "recipes" && <RecipesView />}
      {view === "daemon" && <DaemonView />}
```

- [ ] **Step 7: Verify**

Run: `npm test && npm run typecheck && npm run build`
Expected: all pass; `extension/dist` builds.

Manual check:
1. Reload the extension and start the daemon (`node daemon/dist/cli.mjs daemon`), paired as in Phase 2.
2. Pick a list in LIST EXTRACTOR, then **Save as recipe** with name "Laptops", cron `0 8 * * *` and key `title_url`. Expected: "Saved … — see RECIPES".
3. In RECIPES the recipe appears with its schedule checked. **Run now** opens a background tab in this Chrome; expected: "Laptops: completed, N rows".
4. Unchecking the schedule persists after reopening the tab. **Delete** then **Confirm delete** removes the recipe.
5. Unpair, then **Save as recipe**. Expected: a `.recipe.json` file downloads.
6. Pair again and import that file in RECIPES. Expected: it reappears.

- [ ] **Step 8: Commit**

```bash
git add extension/src/ui extension/test/daemonclient.test.ts
git commit -m "feat(ext): RECIPES tab (run now, schedule toggle, delete, import) and Save as recipe" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 12: End-to-end — recipes, legacy import, diff, sinks, scheduler (Milestone A checkpoint)

**Files:**
- Modify: `daemon/e2e/fixtures.ts` (whole file), `daemon/e2e/mcp.e2e.test.ts`

- [ ] **Step 1: Fixtures — a catalog that changes, a webhook receiver**

Replace the whole of `daemon/e2e/fixtures.ts` with:
```ts
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

const card = (i: number) =>
  `<div class="col card-item"><div class="thumb"><img src="/img/${i}.png" alt=""><h4 class="price">$${(100 + i).toFixed(2)}</h4>` +
  `<h4><a class="title" href="/product/${i}">Laptop ${i}</a></h4><p class="description">Model ${i}, 15.6"</p></div></div>`;
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, k) => a + k);
const js = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");
const page = (title: string, body: string, head = "") =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>.card-item{height:400px}</style>${head}</head><body>` +
  `<nav><ul><li><a href="/">Home</a></li><li><a href="/a">A</a></li><li><a href="/b">B</a></li></ul></nav>${body}</body></html>`;

// /catalog changes between runs (diff_runs): version 2 drops item 1, adds item 5 and reprices item 3
const state = { v: 1 };
const priced = (i: number) => (state.v === 2 && i === 3 ? card(i).replace("$103.00", "$999.00") : card(i));

function route(path: string, query: URLSearchParams): string | null {
  if (path === "/list") {
    const n = Math.min(3, Math.max(1, Number(query.get("page")) || 1));
    const next = n < 3 ? `<ul class="pager"><li><a rel="next" href="/list?page=${n + 1}">›</a></li></ul>` : "";
    return page(`List ${n}`, `<div class="grid">${range(4 * n - 3, 4 * n).map(card).join("")}</div>${next}`);
  }
  if (path === "/scroll")
    return page(
      "Scroll",
      `<div class="grid">${range(1, 4).map(card).join("")}</div><script>const more=${js(range(5, 12).map(card))};let busy=false;` +
        `addEventListener("scroll",()=>{if(busy||!more.length)return;if(scrollY+innerHeight<document.documentElement.scrollHeight-2)return;busy=true;` +
        `setTimeout(()=>{const g=document.querySelector(".grid");for(const h of more.splice(0,4))g.insertAdjacentHTML("beforeend",h);busy=false},100)})</script>`,
    );
  if (path === "/more")
    return page(
      "More",
      `<div class="grid">${range(1, 4).map(card).join("")}</div><button class="load">Load more</button><script>const more=${js(range(5, 12).map(card))};` +
        `document.querySelector(".load").addEventListener("click",e=>setTimeout(()=>{const g=document.querySelector(".grid");` +
        `for(const h of more.splice(0,4))g.insertAdjacentHTML("beforeend",h);if(!more.length)e.target.remove()},100))</script>`,
    );
  if (path === "/catalog") return page("Catalog", `<div class="grid">${(state.v === 1 ? [1, 2, 3, 4] : [2, 3, 4, 5]).map(priced).join("")}</div>`);
  const m = /^\/product\/(\d+)$/.exec(path);
  if (m) {
    const ld = { "@context": "https://schema.org", "@type": "Product", name: `Laptop ${m[1]}`, offers: { "@type": "Offer", price: String(100 + Number(m[1])), priceCurrency: "USD" } };
    return page(`Laptop ${m[1]}`, `<h1>Laptop ${m[1]}</h1>`, `<script type="application/ld+json">${js(ld)}</script>`);
  }
  return null;
}

export type Hook = { headers: IncomingHttpHeaders; body: string };

export async function fixtureServer() {
  const hooks: Hook[] = [];
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    if (req.method === "POST" && u.pathname === "/hook") {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        hooks.push({ headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
        res.writeHead(204).end();
      });
      return;
    }
    const html = route(u.pathname, u.searchParams);
    res.writeHead(html ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
    res.end(html ?? "not found");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    hooks,
    setVersion: (v: number) => void (state.v = v),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
```

- [ ] **Step 2: Tests**

In `daemon/e2e/mcp.e2e.test.ts` replace
```ts
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
```
with
```ts
import { createHmac } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
```
replace
```ts
let base = "";
let stopFixtures: () => Promise<void> = async () => {};
```
with
```ts
let base = "";
let fx: Awaited<ReturnType<typeof fixtureServer>> | undefined;
```
replace
```ts
  ({ base, close: stopFixtures } = await fixtureServer());
```
with
```ts
  fx = await fixtureServer();
  base = fx.base;
  // named sinks live in config.json, which the daemon reads when it starts: a signed webhook to the fixture server
  writeFileSync(join(home, "config.json"), JSON.stringify({ sinks: { hook: { type: "webhook", url: `${base}/hook`, secret: "e2e-secret" } } }), { mode: 0o600 });
```
replace
```ts
  await stopFixtures();
```
with
```ts
  await fx?.close();
```
replace
```ts
  it("exposes the six tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["cancel_run", "detect_lists", "export_run", "get_run", "list_runs", "scrape"]);
  });
```
with
```ts
  it("exposes the tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "cancel_run",
      "delete_recipe",
      "detect_lists",
      "diff_runs",
      "export_run",
      "get_recipe",
      "get_run",
      "import_recipe",
      "list_recipes",
      "list_runs",
      "run_recipe",
      "save_recipe",
      "scrape",
    ]);
  });
```
and append at the end of the file:
```ts

describe("recipes over MCP (headless)", () => {
  let catalog = "";

  it("saves an agent-style recipe and runs it; its sinks get the rows", async () => {
    const { recipe } = await call("save_recipe", {
      name: "Catalog",
      mode: "list",
      start: { urls: [`${base}/catalog`] },
      item: "div.card-item.col",
      key: "title_url",
      browser: "headless",
      sinks: ["hook", { type: "csv" }],
    });
    catalog = recipe.id;
    const r = await call("run_recipe", { id: catalog });
    expect(r).toMatchObject({ status: "completed", row_count: 4, recipe_id: catalog });
    expect(r.sink_errors).toBeUndefined();
    const hook = fx!.hooks.at(-1)!;
    expect(hook.headers["x-scraper61-signature"]).toBe(`sha256=${createHmac("sha256", "e2e-secret").update(hook.body).digest("hex")}`);
    expect(JSON.parse(hook.body)).toMatchObject({ run_id: r.run_id, offset: 0, total: 4 });
    expect(readdirSync(join(home, "exports")).some((f) => /^catalog-.*\.csv$/.test(f))).toBe(true);
  });

  it("diffs the recipe's last two runs after the page changed", async () => {
    fx!.setVersion(2);
    expect(await call("run_recipe", { id: catalog })).toMatchObject({ status: "completed", row_count: 4 });
    const d = await call("diff_runs", { recipe_id: catalog });
    expect(d.counts).toEqual({ added: 1, removed: 1, changed: 1, unkeyed: 0 });
    expect(d.added[0].title_url).toMatch(/\/product\/5$/);
    expect(d.removed[0].title_url).toMatch(/\/product\/1$/);
    expect(d.changed[0]).toMatchObject({ key: expect.stringMatching(/\/product\/3$/), changes: { price: { from: "$103.00", to: "$999.00" } } });
  });

  it("imports an Ultimate Web Scraper recipe and runs it", async () => {
    const legacy = {
      kind: "ultimate-web-scraper/recipe",
      schemaVersion: 1,
      id: "rcp_e2e_legacy",
      name: "Legacy list",
      toolType: "listExtractor",
      context: { url: `${base}/list?page=1` },
      automation: {
        runnerType: "listExtractor",
        actions: [
          { type: "EXTRACT_LIST", extractionMethod: "automatic", allSelectors: [{ type: "selector", value: "div.grid" }], selector: "div.grid" },
          {
            type: "LOAD_MORE",
            method: "navigate",
            attempts: -1,
            buttonSelectors: ['//a[normalize-space(string())="›"]', { type: "selector", value: "a[rel=next]" }],
            navigationDelay: 300,
            pageLoadDelay: 300,
            contentLoadDelay: 300,
          },
        ],
      },
    };
    const { recipe } = await call("import_recipe", { json: JSON.stringify(legacy) });
    expect(recipe).toMatchObject({ id: "rcp_e2e_legacy", mode: "list", list: { fields: "auto" }, pagination: { method: "navigate" } });
    expect(await call("run_recipe", { id: recipe.id, browser: "headless" })).toMatchObject({ status: "completed", row_count: 12 });
  });

  it("refuses legacy parts it cannot run, listing them", async () => {
    const bad = {
      kind: "ultimate-web-scraper/recipe",
      schemaVersion: 1,
      name: "x",
      context: { url: `${base}/list` },
      automation: { actions: [{ type: "EXTRACT_LIST", allSelectors: [{ type: "selector", value: "div.grid" }] }, { type: "LOAD_MORE", method: "event" }, { type: "EXTRACT_PAGES_EMAIL" }] },
    };
    await expect(call("import_recipe", { json: bad })).rejects.toThrow(/LOAD_MORE method "event".*EXTRACT_PAGES_EMAIL/);
  });

  it("runs a recipe on its schedule", async () => {
    const { recipe } = await call("save_recipe", { name: "Every 2 s", mode: "list", start: { urls: [`${base}/catalog`] }, browser: "headless", schedule: { cron: "*/2 * * * * *", enabled: true } });
    const done = (runs: { recipe_id?: string; status: string }[]) => runs.some((r) => r.recipe_id === recipe.id && r.status === "completed");
    let runs: { recipe_id?: string; status: string }[] = [];
    for (let i = 0; i < 60 && !done(runs); i++) {
      await new Promise((r) => setTimeout(r, 500));
      runs = (await call("list_runs", {})).runs;
    }
    await call("save_recipe", { ...recipe, schedule: { cron: "*/2 * * * * *", enabled: false } });
    expect(done(runs)).toBe(true);
  });
});
```

- [ ] **Step 3: Milestone A checkpoint — everything green**

Run: `npm test && npm run typecheck && npm run build && npm run test:e2e`
Expected: unit tests pass, typecheck exits 0, both packages build, and e2e reports the Phase-2 tests plus 5 recipe tests passing.

If an e2e test fails, check the stage first:
- **Scheduler:** `list_runs` shows the recipe's runs and their errors.
- **Sinks:** `get_run` → `sink_errors`.
- **Legacy:** run `import_recipe`, then `get_recipe`, and compare with `daemon/test/legacy.test.ts`.

- [ ] **Step 4: Commit**

```bash
git add daemon/e2e
git commit -m "test(e2e): recipes — save/run, sinks (signed webhook, csv), diff across runs, legacy import, schedule" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

**Checkpoint A:** recipes, legacy import, panel RECIPES and Save, the scheduler, `diff_runs` and all sinks work, and all four commands are green. Stop here for review before Milestone B.

---
# Milestone B — API capture, URL discovery, sessions, proxy

### Task 13: Generic extension requests in the hub; capture protocol

**Files:**
- Modify: `shared/src/protocol.ts`, `daemon/src/hub.ts`
- Test: `daemon/test/hub.test.ts`

- [ ] **Step 1: Write the failing test**

In `daemon/test/hub.test.ts` replace the end of the file
```ts
    await expect(hub.waitFor("chrome", 20)).rejects.toThrow(/no chrome browser/);
  });
});
```
with
```ts
    await expect(hub.waitFor("chrome", 20)).rejects.toThrow(/no chrome browser/);
  });

  it("request sends any request type, resolves its reply and times out", async () => {
    const hub = createHub();
    const s = new FakeSock();
    const c = hub.attach(s, "chrome", "m");
    const p = hub.request<{ ok: number }>(c, { type: "capture", url: "https://a.test", actions: [{ type: "scroll" }] });
    const req = s.sent.find((m) => m.type === "capture")!;
    expect(req).toMatchObject({ url: "https://a.test", actions: [{ type: "scroll" }], reqId: expect.any(String) });
    s.reply({ type: "reply", reqId: req.reqId, ok: true, result: { ok: 1 } });
    await expect(p).resolves.toEqual({ ok: 1 });
    await expect(hub.request(c, { type: "capture", url: "https://a.test", actions: [] }, 10)).rejects.toThrow(/capture timed out/);
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `npm test -- daemon/test/hub.test.ts`
Expected: FAIL — `hub.request is not a function`.

- [ ] **Step 3: Protocol**

In `shared/src/protocol.ts` replace
```ts
export type RemoteStatus = "completed" | "failed" | "cancelled";
```
with
```ts
export type RemoteStatus = "completed" | "failed" | "cancelled";
/** capture_api: page interactions before the endpoints are summarised. */
export type CaptureAction = { type: "scroll" } | { type: "click"; css: string } | { type: "wait"; ms: number };
/** One JSON endpoint a page called (capture_api). url_pattern = origin + path with numeric/uuid segments as :id, no query. */
export type Endpoint = {
  url_pattern: string;
  method: string;
  count: number;
  status: number;
  items_path: string | null;
  item_count: number;
  item_shape: Record<string, string>;
  sample: Row[];
};
```
and replace
```ts
  | { type: "detect"; reqId: string; url: string }
```
with
```ts
  | { type: "detect"; reqId: string; url: string }
  | { type: "capture"; reqId: string; url: string; actions: CaptureAction[] }
```

- [ ] **Step 4: `hub.request`**

In `daemon/src/hub.ts` replace
```ts
export type HubConn = { id: string; kind: Instance; sock: Sock; runs: Set<string> };
```
with
```ts
export type HubConn = { id: string; kind: Instance; sock: Sock; runs: Set<string> };
type WithoutReqId<T> = T extends unknown ? Omit<T, "reqId"> : never;
/** A request to an extension (detect, capture, cookies); the hub adds the reqId. */
export type Req = WithoutReqId<Extract<ToExtension, { reqId: string }>>;
```
replace
```ts
  return {
    /** mac = the daemon's handshake proof, sent in the welcome. */
```
with
```ts
  /** Sends a request and resolves with the extension's reply; rejects on an error reply, a timeout or a disconnect. */
  function request<T>(conn: HubConn, m: Req, timeoutMs = 60000): Promise<T> {
    const reqId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(reqId);
        reject(new Error(`${m.type} timed out`));
      }, timeoutMs);
      pending.set(reqId, { conn: conn.id, resolve: resolve as (v: unknown) => void, reject, timer });
      send(conn, { ...m, reqId } as ToExtension);
    });
  }

  return {
    /** mac = the daemon's handshake proof, sent in the welcome. */
```
and replace
```ts
    detect(conn: HubConn, url: string, timeoutMs = 60000): Promise<Candidate[]> {
      const reqId = randomUUID();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(reqId);
          reject(new Error("detect timed out"));
        }, timeoutMs);
        pending.set(reqId, { conn: conn.id, resolve: resolve as (v: unknown) => void, reject, timer });
        send(conn, { type: "detect", reqId, url });
      });
    },
```
with
```ts
    request,
    detect: (conn: HubConn, url: string, timeoutMs = 60000) => request<Candidate[]>(conn, { type: "detect", url }, timeoutMs),
```

- [ ] **Step 5: Run the tests**

Run: `npm test -- daemon/test/hub.test.ts && npm run typecheck`
Expected: PASS (6 tests, the detect test unchanged).

- [ ] **Step 6: Commit**

```bash
git add shared/src/protocol.ts daemon/src/hub.ts daemon/test/hub.test.ts
git commit -m "feat(daemon): hub.request for any extension request; capture message" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 14: Network records — the MAIN-world hook and the JSON helpers

**Files:**
- Create: `extension/src/core/netapi.ts`, `extension/src/core/nethook.ts`
- Test: `extension/test/netapi.test.ts`, `extension/test/nethook.test.ts`

- [ ] **Step 1: Write the failing tests**

`extension/test/netapi.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import { apiRows, findItemsPath, flatten, getPath, pathTemplate, summarize, type NetRecord } from "../src/core/netapi";

const rec = (url: string, body: unknown, method = "GET"): NetRecord => ({ url, method, status: 200, body });
const items = (n: number, from = 1) => Array.from({ length: n }, (_, k) => ({ id: from + k, name: `Item ${from + k}`, meta: { sku: `S${from + k}`, tags: ["a"] }, price: null }));

describe("netapi", () => {
  it("pathTemplate drops the query and generalises ids", () => {
    expect(pathTemplate("https://s.test/api/items?page=2")).toBe("https://s.test/api/items");
    expect(pathTemplate("https://s.test/api/users/123/orders/6f1c2b9e-1d2a-4c3b-9e8f-0a1b2c3d4e5f")).toBe("https://s.test/api/users/:id/orders/:id");
  });

  it("findItemsPath picks the largest array of objects", () => {
    expect(findItemsPath({ meta: { tags: [{ a: 1 }] }, data: { items: items(3) } })).toBe("$.data.items");
    expect(findItemsPath(items(2))).toBe("$");
    expect(findItemsPath({ ids: [1, 2, 3] })).toBeNull();
    expect(getPath({ data: { items: [1] } }, "$.data.items")).toEqual([1]);
  });

  it("flatten goes one level deep", () => {
    expect(flatten({ id: 1, meta: { sku: "S1", tags: ["a"] }, price: null, ok: true })).toEqual({ id: "1", "meta.sku": "S1", "meta.tags": '["a"]', price: "", ok: "true" });
  });

  it("apiRows keeps the matching responses only", () => {
    const recs = [rec("https://s.test/api/items?page=1", { data: { items: items(2) } }), rec("https://s.test/api/other", { data: { items: items(5) } })];
    expect(apiRows(recs, { urlPattern: "https://s.test/api/items", itemsPath: "$.data.items" }).map((r) => r.id)).toEqual(["1", "2"]);
    expect(apiRows(recs, { urlPattern: "/api/items", itemsPath: "$.data.items" })).toHaveLength(2); // a plain substring works too
  });

  it("summarize groups by method + pattern, most items first", () => {
    const eps = summarize([
      rec("https://s.test/api/me", { name: "x" }),
      rec("https://s.test/api/items?page=1", { data: { items: items(4) } }),
      rec("https://s.test/api/items?page=2", { data: { items: items(4, 5) } }),
    ]);
    expect(eps[0]).toEqual({
      url_pattern: "https://s.test/api/items",
      method: "GET",
      count: 2,
      status: 200,
      items_path: "$.data.items",
      item_count: 4,
      item_shape: { id: "number", name: "string", meta: "object", price: "null" },
      sample: [flatten(items(1)[0]), flatten(items(1, 2)[0])],
    });
    expect(eps[1]).toMatchObject({ url_pattern: "https://s.test/api/me", items_path: null, item_count: 0 });
  });
});
```

`extension/test/nethook.test.ts`:
```ts
import { afterAll, describe, expect, it, vi } from "vitest";
import { installNetHook, NET_TAG } from "../src/core/nethook";

describe("installNetHook", () => {
  const replies: Record<string, string> = {
    "https://shop.test/api/items?page=1": '{"data":{"items":[{"id":1}]}}',
    "https://shop.test/page.html": "<html></html>",
    "https://shop.test/api/huge": `{"a":"${"x".repeat(1_100_000)}"}`,
  };
  const realFetch = window.fetch;
  afterAll(() => {
    window.fetch = realFetch;
  });

  it("reports JSON fetch responses (≤ 1 MB) once and hands the page its response untouched", async () => {
    window.fetch = (async (input: RequestInfo | URL) => new Response(replies[String(input)] ?? "", { status: 200 })) as typeof fetch;
    const posted = vi.spyOn(window, "postMessage").mockImplementation(() => {});
    installNetHook(window);
    installNetHook(window); // registered twice (two captures): must not report twice
    const res = await window.fetch("https://shop.test/api/items?page=1");
    expect(await res.json()).toEqual({ data: { items: [{ id: 1 }] } });
    await window.fetch("https://shop.test/page.html");
    await window.fetch("https://shop.test/api/huge", { method: "post" });
    await vi.waitFor(() => expect(posted).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(posted.mock.calls.map((c) => c[0])).toEqual([{ [NET_TAG]: true, url: "https://shop.test/api/items?page=1", method: "GET", status: 200, body: { data: { items: [{ id: 1 }] } } }]);
    posted.mockRestore();
  });
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `npm test -- extension/test/netapi.test.ts extension/test/nethook.test.ts`
Expected: FAIL — cannot resolve `../src/core/netapi` / `../src/core/nethook`.

- [ ] **Step 3: Implement the JSON helpers**

`extension/src/core/netapi.ts`:
```ts
import type { Endpoint, Row } from "@scraper61/shared";

/** A JSON response recorded on a page by the MAIN-world hook. */
export type NetRecord = { url: string; method: string; status: number; body: unknown };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const ID = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** origin + path with numeric/uuid segments as :id, without the query: /api/items?page=2 groups with ?page=1. */
export function pathTemplate(url: string): string {
  try {
    const u = new URL(url);
    return u.origin + u.pathname.split("/").map((s) => (ID.test(s) ? ":id" : s)).join("/");
  } catch {
    return url;
  }
}

/** A capture_api url_pattern, or any substring of the URL. */
export const urlMatches = (url: string, pattern: string) => pathTemplate(url) === pattern || url.includes(pattern);

/** "$" or "$.a.b" (object keys only). */
export function getPath(body: unknown, path: string): unknown {
  return path
    .replace(/^\$\.?/, "")
    .split(".")
    .filter(Boolean)
    .reduce<unknown>((v, k) => (isObj(v) ? v[k] : undefined), body);
}

/** The path of the largest array of objects in body (≤ 5 levels deep, through objects only), or null. */
export function findItemsPath(body: unknown): string | null {
  const best = { path: null as string | null, n: 0 };
  const walk = (v: unknown, path: string, depth: number) => {
    if (Array.isArray(v)) {
      const n = v.filter(isObj).length;
      if (n > best.n && n >= v.length / 2) Object.assign(best, { path, n });
    } else if (isObj(v) && depth < 5) for (const [k, x] of Object.entries(v)) if (!k.includes(".")) walk(x, `${path}.${k}`, depth + 1);
  };
  walk(body, "$", 0);
  return best.path;
}

/** One level flat: nested object keys become "parent.child"; deeper values and arrays become JSON. */
export function flatten(item: Record<string, unknown>): Row {
  const str = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
  const row: Row = {};
  for (const [k, v] of Object.entries(item)) {
    if (isObj(v)) for (const [k2, v2] of Object.entries(v)) row[`${k}.${k2}`] = str(v2);
    else row[k] = str(v);
  }
  return row;
}

/** mode "api": the items at itemsPath of the responses matching urlPattern, flattened. */
export function apiRows(records: NetRecord[], api: { urlPattern: string; itemsPath: string }): Row[] {
  return records
    .filter((r) => urlMatches(r.url, api.urlPattern))
    .flatMap((r) => {
      const items = getPath(r.body, api.itemsPath);
      return Array.isArray(items) ? items.filter(isObj).map(flatten) : [];
    });
}

/** capture_api: responses grouped by method + url pattern, the endpoint with the most items first. */
export function summarize(records: NetRecord[]): Endpoint[] {
  const groups = new Map<string, NetRecord[]>();
  for (const r of records) {
    const k = `${r.method} ${pathTemplate(r.url)}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups.values()]
    .map((rs) => {
      const first = rs[0];
      const items_path = findItemsPath(first.body);
      const items = items_path ? (getPath(first.body, items_path) as unknown[]).filter(isObj) : [];
      const item_shape = Object.fromEntries(Object.entries(items[0] ?? {}).map(([k, v]) => [k, Array.isArray(v) ? "array" : v === null ? "null" : typeof v]));
      return { url_pattern: pathTemplate(first.url), method: first.method, count: rs.length, status: first.status, items_path, item_count: items.length, item_shape, sample: items.slice(0, 2).map(flatten) };
    })
    .sort((a, b) => b.item_count - a.item_count);
}
```

- [ ] **Step 4: Implement the hook**

`extension/src/core/nethook.ts`:
```ts
/** Marks the hook's postMessage records, and a window that is already hooked. */
export const NET_TAG = "__scraper61net";
const MAX_BODY = 1_000_000;
const MAX_RECORDS = 200;

/**
 * Wraps the page's fetch and XMLHttpRequest and posts each JSON response (≤ 1 MB, ≤ 200 per page) with window.postMessage
 * for the ISOLATED relay (content/netrelay.ts). Runs in the MAIN world at document_start, before the page's own scripts.
 * The page gets its responses unchanged: fetch hands it the original and reads a clone.
 */
export function installNetHook(win: Window & typeof globalThis): void {
  const flags = win as unknown as Record<string, boolean>;
  if (flags[NET_TAG]) return;
  flags[NET_TAG] = true;
  let n = 0;
  const report = (url: string, method: string, status: number, text: string) => {
    if (n >= MAX_RECORDS || text.length > MAX_BODY || !/^\s*[[{]/.test(text)) return;
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return;
    }
    n++;
    win.postMessage({ [NET_TAG]: true, url, method, status, body }, "*");
  };
  const abs = (u: string) => {
    try {
      return new URL(u, win.location.href).href;
    } catch {
      return u;
    }
  };

  const fetch0 = win.fetch;
  win.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await fetch0.call(win, input, init);
    const req = typeof input === "object" && "method" in input ? input : null; // a Request
    const method = (init?.method ?? req?.method ?? "GET").toUpperCase();
    const url = res.url || abs(typeof input === "string" ? input : req ? req.url : String(input));
    if (Number(res.headers.get("content-length") ?? 0) <= MAX_BODY)
      res
        .clone()
        .text()
        .then((t) => report(url, method, res.status, t), () => {});
    return res;
  }) as typeof fetch;

  const proto = win.XMLHttpRequest.prototype;
  const open0 = proto.open;
  const send0 = proto.send;
  const meta = new WeakMap<XMLHttpRequest, { method: string; url: string }>();
  proto.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
    meta.set(this, { method: String(method).toUpperCase(), url: abs(String(url)) });
    return (open0 as (...a: unknown[]) => void).call(this, method, url, ...rest);
  } as typeof proto.open;
  proto.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
    this.addEventListener("loadend", () => {
      const m = meta.get(this);
      if (!m) return;
      const t = this.responseType === "" || this.responseType === "text" ? this.responseText : this.responseType === "json" ? JSON.stringify(this.response) : "";
      report(this.responseURL || m.url, m.method, this.status, t ?? "");
    });
    return send0.call(this, body);
  };
}
```

- [ ] **Step 5: Run the tests**

Run: `npm test -- extension/test/netapi.test.ts extension/test/nethook.test.ts && npm run typecheck`
Expected: PASS (6 tests). The XHR path runs end-to-end in Task 21 (the fixture page uses XHR with `responseType: "json"`).

- [ ] **Step 6: Commit**

```bash
git add extension/src/core/netapi.ts extension/src/core/nethook.ts extension/test/netapi.test.ts extension/test/nethook.test.ts
git commit -m "feat(ext): MAIN-world fetch/XHR JSON hook and endpoint helpers (path templates, items path, flatten)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 15: Capture in the extension — `captureRemote`, `runApi`

**Files:**
- Create: `extension/src/sw/capture.ts`, `extension/src/content/nethook.ts`, `extension/src/content/netrelay.ts`
- Modify: `shared/src/protocol.ts`, `extension/src/sw/list.ts` (whole file), `extension/src/sw/tabs.ts`, `extension/src/sw/remote.ts`, `extension/src/sw/bridge.ts`, `extension/src/sw/index.ts`, `extension/build.mjs`
- Test: `extension/test/capture.test.ts`, `extension/test/bridge.test.ts`

- [ ] **Step 1: The api job**

In `shared/src/protocol.ts` replace
```ts
  /** steps (recipes) come first, then fields, then actions. */
  | { mode: "details"; urls: string[]; fields?: CssField[]; actions: DetailsAction[]; steps?: DetailsStep[]; options: RunOptions };
```
with
```ts
  /** steps (recipes) come first, then fields, then actions. */
  | { mode: "details"; urls: string[]; fields?: CssField[]; actions: DetailsAction[]; steps?: DetailsStep[]; options: RunOptions }
  /** rows = the items at api.itemsPath of the page's JSON responses whose URL matches api.urlPattern (from capture_api) */
  | { mode: "api"; url: string; api: { urlPattern: string; itemsPath: string }; pagination: RemotePagination; options: RunOptions };
```

- [ ] **Step 2: Write the failing tests**

`extension/test/capture.test.ts`:
```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, type Row } from "@scraper61/shared";
import { captureRemote, recordNet, runApi } from "../src/sw/capture";

const TAB = 9;
let url = "about:blank";
let next = 1; // the API page the next request loads
const page = (n: number) => ({ url: `https://shop.test/api/items?page=${n}`, method: "GET", status: 200, body: { data: { items: [{ id: n * 10 + 1 }, { id: n * 10 + 2 }] } } });
const registered: chrome.scripting.RegisteredContentScript[] = [];
const unregistered: string[][] = [];
vi.stubGlobal("chrome", {
  scripting: {
    registerContentScripts: vi.fn(async (s: chrome.scripting.RegisteredContentScript[]) => void registered.push(...s)),
    unregisterContentScripts: vi.fn(async (f: { ids: string[] }) => void unregistered.push(f.ids)),
    executeScript: async () => [],
  },
  tabs: {
    create: async () => ({ id: TAB }),
    get: async () => ({ status: "complete", url }),
    update: async (_id: number, p: { url: string }) => {
      url = p.url;
      recordNet(TAB, page(next++)); // the page's first request
      recordNet(TAB + 1, page(99)); // another tab on the same host: ignored
    },
    remove: async () => {},
    sendMessage: async (_id: number, m: { cmd: string }) => {
      if (m.cmd === "scrollBottom") recordNet(TAB, page(next++));
      return m.cmd === "findNext" ? { next: null } : { ok: true };
    },
  },
  storage: { session: { set: async () => {}, remove: async () => {} } },
});

describe("capture", () => {
  beforeEach(() => {
    url = "about:blank";
    next = 1;
    registered.length = 0;
    unregistered.length = 0;
  });

  it("runApi: rows from the matching responses, paged by scrolling; the hook is registered for the host only while it runs", async () => {
    const rows: Row[] = [];
    const emit = { rows: async (r: Row[]) => void rows.push(...r), progress: () => {} };
    const delays = { pageLoadMs: 0, contentLoadMs: 0 };
    await runApi(
      { mode: "api", url: "https://shop.test/spa", api: { urlPattern: "https://shop.test/api/items", itemsPath: "$.data.items" }, pagination: { method: "scroll", maxPages: 3, delays }, options: DEFAULT_OPTIONS },
      emit,
      new AbortController().signal,
    );
    expect(rows.map((r) => r.id)).toEqual(["11", "12", "21", "22", "31", "32"]);
    expect(registered).toEqual([
      expect.objectContaining({ js: ["nethook.js"], matches: ["https://shop.test/*"], runAt: "document_start", world: "MAIN", persistAcrossSessions: false }),
      expect.objectContaining({ js: ["netrelay.js"], matches: ["https://shop.test/*"], runAt: "document_start", persistAcrossSessions: false }),
    ]);
    expect(unregistered).toEqual([registered.map((s) => s.id)]);
  });

  it("captureRemote: the endpoints after the actions", async () => {
    const eps = await captureRemote("https://shop.test/spa", [{ type: "scroll" }]);
    expect(eps).toEqual([expect.objectContaining({ url_pattern: "https://shop.test/api/items", count: 2, items_path: "$.data.items", item_count: 2 })]);
  });

  it("refuses non-http(s) pages before registering anything", async () => {
    await expect(captureRemote("file:///etc/passwd", [])).rejects.toThrow(/http/);
    expect(registered).toEqual([]);
  });
});
```

In `extension/test/bridge.test.ts` replace
```ts
vi.mock("../src/sw/remote", () => ({ detectRemote: vi.fn(async () => []), runRemote: (...a: unknown[]) => runRemote(...a) }));
```
with
```ts
vi.mock("../src/sw/remote", () => ({ detectRemote: vi.fn(async () => []), runRemote: (...a: unknown[]) => runRemote(...a) }));
vi.mock("../src/sw/capture", () => ({ captureRemote: vi.fn(async (url: string) => [{ url_pattern: `${url}/api` }]) }));
```
and replace the end of the file
```ts
      { type: "done", runId: "d", status: "failed", error: "busy: too many concurrent runs" },
    ]);
  });
});
```
with
```ts
      { type: "done", runId: "d", status: "failed", error: "busy: too many concurrent runs" },
    ]);
  });

  it("answers capture requests with a reply", async () => {
    const { ws } = await fresh();
    await ws.recv({ type: "challenge", nonce: "n3" });
    await ws.recv({ type: "welcome", instanceId: "i", mac: mac("daemon|n3") });
    await ws.recv({ type: "capture", reqId: "q1", url: "https://a.test", actions: [] });
    expect(ws.sent.at(-1)).toEqual({ type: "reply", reqId: "q1", ok: true, result: [{ url_pattern: "https://a.test/api" }] });
  });
});
```

- [ ] **Step 3: Run them to see them fail**

Run: `npm test -- extension/test/capture.test.ts extension/test/bridge.test.ts`
Expected: FAIL — cannot resolve `../src/sw/capture`.

- [ ] **Step 4: `assertHttp` moves to `tabs.ts`; `paginate` is shared by list and api runs**

Append to `extension/src/sw/tabs.ts`:
```ts

/** Agent-supplied URLs are opened in the user's browser: only http(s), never file:, chrome:, javascript:… */
export function assertHttp(url: string): void {
  let ok = false;
  try {
    ok = /^https?:$/.test(new URL(url).protocol);
  } catch {
    // not a URL
  }
  if (!ok) throw new Error(`refusing to open ${url}: only http(s) URLs are allowed`);
}
```

In `extension/src/sw/remote.ts` replace
```ts
import { runDetails } from "./details";
import { runList } from "./list";
import { pagingFor } from "./paging";
import { closeTab, inject, openTab, send, waitLoaded } from "./tabs";

const firstCss = (s: SelectorSet) => s.candidates.find((c) => c.type === "css")?.value ?? "";

/** Agent-supplied URLs are opened in the user's browser: only http(s), never file:, chrome:, javascript:… */
function assertHttp(url: string): void {
  let ok = false;
  try {
    ok = /^https?:$/.test(new URL(url).protocol);
  } catch {
    // not a URL
  }
  if (!ok) throw new Error(`refusing to open ${url}: only http(s) URLs are allowed`);
}
```
with
```ts
import { runApi } from "./capture";
import { runDetails } from "./details";
import { runList } from "./list";
import { pagingFor } from "./paging";
import { assertHttp, closeTab, inject, openTab, send, waitLoaded } from "./tabs";

const firstCss = (s: SelectorSet) => s.candidates.find((c) => c.type === "css")?.value ?? "";
```
and replace
```ts
  if (job.mode === "details") {
    job.urls.forEach(assertHttp);
```
with
```ts
  if (job.mode === "api") return runApi(job, emit, signal);
  if (job.mode === "details") {
    job.urls.forEach(assertHttp);
```

Replace the whole of `extension/src/sw/list.ts` with:
```ts
import { DEFAULT_DELAYS, type PaginationSpec, type Row, type RunOptions } from "@scraper61/shared";
import { sleep } from "../core/pool";
import type { Emit, ListJob } from "../jobs";
import { inject, send, waitLoaded } from "./tabs";

export function runList(job: ListJob, emit: Emit, signal: AbortSignal): Promise<void> {
  return paginate(job.tabId, job.pagination, job.options, async () => (await send<{ rows: Row[] }>(job.tabId, { cmd: "extractList", list: job.list })).rows, emit, signal);
}

/** Reads rows, then pages (scroll / click next) until a page adds nothing, maxPages or maxItems; each distinct row is emitted once. */
export async function paginate(tabId: number, p: PaginationSpec, o: RunOptions, read: () => Promise<Row[]>, emit: Emit, signal: AbortSignal): Promise<void> {
  const d = { ...DEFAULT_DELAYS, ...p.delays };
  const max = o.maxItems ?? Infinity;
  // ponytail: dedupe by full row — two genuinely identical items collapse into one; add a position key if that matters
  const seen = new Set<string>();
  let count = 0;
  let page = 1;

  async function extract(): Promise<number> {
    await inject(tabId);
    const fresh = (await read())
      .filter((r) => {
        const k = JSON.stringify(r);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, max - count);
    if (fresh.length) {
      await emit.rows(fresh, count);
      count += fresh.length;
    }
    emit.progress(count, undefined, p.method === "none" ? "" : `${p.method === "scroll" ? "Scroll" : "Page"} ${page}`);
    return fresh.length;
  }

  await extract();
  const maxSteps = p.maxPages ?? (p.method === "scroll" ? 50 : 1000);
  let misses = 0;
  while (p.method !== "none" && page < maxSteps && count < max && !signal.aborted) {
    page++;
    if (p.method === "scroll") {
      await send(tabId, { cmd: "scrollBottom" });
      await sleep(d.contentLoadMs);
    } else {
      if (!p.next) throw new Error("This pagination mode needs a selected button.");
      const before = (await chrome.tabs.get(tabId)).url;
      // a click that navigates can drop the reply; treat that as a successful click
      const { ok } = await send<{ ok: boolean }>(tabId, { cmd: "click", target: p.next }).catch(() => ({ ok: true }));
      if (!ok) break; // button gone or disabled → last page
      if (p.method === "navigate") {
        await sleep(d.navigationMs);
        await waitLoaded(tabId, o.timeoutMs, before);
        await sleep(d.pageLoadMs);
      } else await sleep(d.contentLoadMs);
    }
    misses = (await extract()) ? 0 : misses + 1;
    if (misses >= (p.method === "navigate" ? 1 : 2)) break;
  }
}
```

- [ ] **Step 5: Capture**

`extension/src/sw/capture.ts`:
```ts
import { DEFAULT_DELAYS, type CaptureAction, type Endpoint, type RemoteJob } from "@scraper61/shared";
import { apiRows, summarize, type NetRecord } from "../core/netapi";
import { sleep } from "../core/pool";
import type { Emit } from "../jobs";
import { paginate } from "./list";
import { cssSet, pagingFor } from "./paging";
import { assertHttp, closeTab, inject, navigateTo, openTab, send } from "./tabs";

const MAX_RECORDS = 200;
const PREFIX = "s61net-";
const buffers = new Map<number, NetRecord[]>();

/** {type: "net"} from the relay: kept only for tabs under capture (other tabs on the same host are ignored). */
export function recordNet(tabId: number | undefined, rec: NetRecord): void {
  const b = tabId === undefined ? undefined : buffers.get(tabId);
  if (b && b.length < MAX_RECORDS) b.push(rec);
}

/** Worker startup: a capture the previous worker died in left its hook registered. */
export async function clearStaleCaptures(): Promise<void> {
  const ids = (await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id).filter((id) => id.startsWith(PREFIX));
  if (ids.length) await chrome.scripting.unregisterContentScripts({ ids });
}

/**
 * Opens url in a background tab with the fetch/XHR hook registered (MAIN world, document_start) for its host only while
 * fn runs; take() drains the JSON responses recorded so far.
 * ponytail: the registration covers every tab on that host for the duration (recordNet ignores the others); a per-tab hook
 * would need the "debugger" permission.
 */
export async function withCapture<T>(url: string, timeoutMs: number, fn: (tabId: number, take: () => NetRecord[]) => Promise<T>): Promise<T> {
  assertHttp(url);
  const u = new URL(url);
  const id = `${PREFIX}${crypto.randomUUID()}`;
  const matches = [`${u.protocol}//${u.hostname}/*`]; // no port in a match pattern: it covers every port
  await chrome.scripting.registerContentScripts([
    { id: `${id}-main`, js: ["nethook.js"], matches, runAt: "document_start", world: "MAIN", persistAcrossSessions: false },
    { id: `${id}-relay`, js: ["netrelay.js"], matches, runAt: "document_start", persistAcrossSessions: false },
  ]);
  let tabId: number | undefined;
  try {
    tabId = await openTab("about:blank"); // the buffer exists before the page's first request
    const t = tabId;
    buffers.set(t, []);
    await navigateTo(t, url, timeoutMs);
    await inject(t);
    return await fn(t, () => buffers.get(t)?.splice(0) ?? []);
  } finally {
    if (tabId !== undefined) {
      buffers.delete(tabId);
      await closeTab(tabId);
    }
    await chrome.scripting.unregisterContentScripts({ ids: [`${id}-main`, `${id}-relay`] }).catch(() => {});
  }
}

/** capture_api: load the page, replay the actions, summarise the JSON endpoints it called. */
export function captureRemote(url: string, actions: CaptureAction[]): Promise<Endpoint[]> {
  return withCapture(url, 30000, async (tabId, take) => {
    await sleep(DEFAULT_DELAYS.pageLoadMs); // the first requests land after load
    for (const a of actions) {
      if (a.type === "wait") await sleep(Math.min(a.ms, 10000));
      else {
        await inject(tabId); // a click may have navigated
        if (a.type === "scroll") await send(tabId, { cmd: "scrollBottom" });
        else await send(tabId, { cmd: "click", target: cssSet(a.css) }).catch(() => {}); // a click that navigates drops the reply
      }
      await sleep(DEFAULT_DELAYS.contentLoadMs);
    }
    return summarize(take());
  });
}

/** mode "api": the items of the page's JSON responses that match api.urlPattern, paged like a list (scroll / click / navigate). */
export async function runApi(job: Extract<RemoteJob, { mode: "api" }>, emit: Emit, signal: AbortSignal): Promise<void> {
  await withCapture(job.url, job.options.timeoutMs, async (tabId, take) => {
    await sleep(job.pagination.delays?.pageLoadMs ?? DEFAULT_DELAYS.pageLoadMs); // the first requests land after load
    const pagination = await pagingFor(tabId, job.pagination);
    await paginate(tabId, pagination, job.options, async () => apiRows(take(), job.api), emit, signal);
  });
}
```

`extension/src/content/nethook.ts`:
```ts
import { installNetHook } from "../core/nethook";

// Registered by sw/capture.ts in the MAIN world at document_start, for the capture tab's host and only while it captures.
installNetHook(window);
```

`extension/src/content/netrelay.ts`:
```ts
import { NET_TAG } from "../core/nethook";

// ISOLATED world, registered next to nethook.js: forwards its records to the service worker, which keeps the capture tab's only.
const w = window as unknown as Record<string, boolean>;
if (!w.__scraper61relay) {
  w.__scraper61relay = true;
  addEventListener("message", (e: MessageEvent) => {
    const d = e.data as Record<string, unknown> | null;
    if (e.source !== window || !d || d[NET_TAG] !== true) return;
    void chrome.runtime.sendMessage({ type: "net", rec: { url: String(d.url), method: String(d.method), status: Number(d.status), body: d.body } }).catch(() => {});
  });
}
```

In `extension/build.mjs` replace
```js
  { ...common, format: "iife", entryPoints: { content: "src/content/index.ts" } },
```
with
```js
  { ...common, format: "iife", entryPoints: { content: "src/content/index.ts", nethook: "src/content/nethook.ts", netrelay: "src/content/netrelay.ts" } },
```

- [ ] **Step 6: The bridge answers capture requests; the worker collects records**

In `extension/src/sw/bridge.ts` replace
```ts
import { hmac } from "./hmac";
```
with
```ts
import { captureRemote } from "./capture";
import { hmac } from "./hmac";
```
and replace
```ts
async function handle(m: ToExtension, out: (m: ToDaemon) => void): Promise<void> {
  if (m.type === "cancel") runs.get(m.runId)?.abort();
  else if (m.type === "detect") {
    try {
      out({ type: "reply", reqId: m.reqId, ok: true, result: await detectRemote(m.url) });
    } catch (e) {
      out({ type: "reply", reqId: m.reqId, ok: false, error: errorText(e) });
    }
  } else if (m.type === "run") {
```
with
```ts
/** Answers a daemon request with its result or its error. */
async function reply(out: (m: ToDaemon) => void, reqId: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    out({ type: "reply", reqId, ok: true, result: await fn() });
  } catch (e) {
    out({ type: "reply", reqId, ok: false, error: errorText(e) });
  }
}

async function handle(m: ToExtension, out: (m: ToDaemon) => void): Promise<void> {
  if (m.type === "cancel") runs.get(m.runId)?.abort();
  else if (m.type === "detect") await reply(out, m.reqId, () => detectRemote(m.url));
  else if (m.type === "capture") await reply(out, m.reqId, () => captureRemote(m.url, m.actions));
  else if (m.type === "run") {
```

In `extension/src/sw/index.ts` replace
```ts
import { bridgeStatus, connectBridge, reconnectBridge } from "./bridge";
```
with
```ts
import type { NetRecord } from "../core/netapi";
import { bridgeStatus, connectBridge, reconnectBridge } from "./bridge";
import { clearStaleCaptures, recordNet } from "./capture";
```
replace
```ts
// Background tabs of runs the previous worker was killed in the middle of.
closeOrphanTabs().catch(() => {});
```
with
```ts
// Background tabs and network hooks of runs the previous worker was killed in the middle of.
closeOrphanTabs().catch(() => {});
clearStaleCaptures().catch(() => {});
```
and replace
```ts
chrome.runtime.onMessage.addListener((m: { type?: string; tableId?: number }, _sender, reply) => {
  if (m?.type === "bridgeStatus") return void reply({ status: bridgeStatus() });
```
with
```ts
chrome.runtime.onMessage.addListener((m: { type?: string; tableId?: number; rec?: NetRecord }, sender, reply) => {
  if (m?.type === "net" && m.rec) return void recordNet(sender.tab?.id, m.rec);
  if (m?.type === "bridgeStatus") return void reply({ status: bridgeStatus() });
```

- [ ] **Step 7: Run the tests**

Run: `npm test -- extension/test && npm run typecheck && npm run build`
Expected: PASS (the capture tests take ~3 s); `extension/dist` contains `nethook.js` and `netrelay.js`.

- [ ] **Step 8: Commit**

```bash
git add shared/src/protocol.ts extension/src extension/build.mjs extension/test/capture.test.ts extension/test/bridge.test.ts
git commit -m "feat(ext): capture JSON responses (registered MAIN-world hook, host-scoped, temporary) and run api jobs" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 16: `capture_api` and `scrape mode:"api"` in the daemon

**Files:**
- Modify: `daemon/src/schemas.ts`, `daemon/src/api.ts`, `daemon/src/recipe.ts`, `daemon/src/mcp.ts`
- Test: `daemon/test/api.test.ts`, `daemon/test/recipe.test.ts`

- [ ] **Step 1: Write the failing tests**

In `daemon/test/api.test.ts` replace
```ts
import { cancelRun, deleteRecipe, diffRuns, exportRun, getRecipe, getRun, importRecipe, listRecipes, listRuns, runRecipe, runScheduled, saveRecipe, scrape, toRemoteJob, type Deps } from "../src/api";
```
with
```ts
import { cancelRun, captureApi, deleteRecipe, diffRuns, exportRun, getRecipe, getRun, importRecipe, listRecipes, listRuns, runRecipe, runScheduled, saveRecipe, scrape, toRemoteJob, type Deps } from "../src/api";
```
and append at the end of the file:
```ts

describe("capture_api / api mode", () => {
  it("capture_api asks the browser for the endpoints", async () => {
    const asked: unknown[] = [];
    const d = deps([], 0, { request: async (_c: HubConn, m: unknown) => (asked.push(m), [{ url_pattern: "https://a.test/api/items" }]) });
    expect(await captureApi(d, { url: "https://a.test/spa", actions: [{ type: "scroll" }] })).toEqual({ url: "https://a.test/spa", browser: "headless", endpoints: [{ url_pattern: "https://a.test/api/items" }] });
    expect(asked).toEqual([{ type: "capture", url: "https://a.test/spa", actions: [{ type: "scroll" }] }]);
    await expect(captureApi(d, { url: "file:///x" })).rejects.toThrow(/http/);
  });

  it("scrape mode api needs an endpoint; an empty api run hints at capture_api", async () => {
    const a = scrapeArgs.parse({ mode: "api", url: "https://a.test/spa", api: { url_pattern: "https://a.test/api/items", items_path: "$.data.items" }, pagination: { method: "scroll" } });
    expect(toRemoteJob(a)).toEqual({
      mode: "api",
      url: "https://a.test/spa",
      api: { urlPattern: "https://a.test/api/items", itemsPath: "$.data.items" },
      pagination: { method: "scroll", nextCss: undefined, maxPages: undefined },
      options: DEFAULT_OPTIONS,
    });
    expect(() => toRemoteJob(scrapeArgs.parse({ mode: "api", url: "https://a.test/spa" }))).toThrow(/capture_api/);
    const r = await scrape(deps([{ type: "done", status: "completed" }]), { mode: "api", url: "https://a.test/spa", api: { url_pattern: "x", items_path: "$" } });
    expect(r.hint).toMatch(/capture_api/);
  });
});
```

In `daemon/test/recipe.test.ts` replace
```ts
    expect(recipeToJob(parse({ mode: "details", start: { urls: ["https://a.test/1"] }, details: { steps } }))).toMatchObject({ actions: [], steps });
  });
});
```
with
```ts
    expect(recipeToJob(parse({ mode: "details", start: { urls: ["https://a.test/1"] }, details: { steps } }))).toMatchObject({ actions: [], steps });
  });

  it("api recipes need one url and an endpoint", () => {
    expect(issues({ mode: "api" })).toMatch(/api recipes need api/);
    const r = parse({ mode: "api", api: { urlPattern: "https://a.test/api/items", itemsPath: "$.data.items" }, pagination: { method: "scroll" } });
    expect(recipeToJob(r)).toEqual({ mode: "api", url: "https://a.test/list", api: r.api, pagination: { method: "scroll" }, options: DEFAULT_OPTIONS });
  });
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `npm test -- daemon/test/api.test.ts daemon/test/recipe.test.ts`
Expected: FAIL — `captureApi` is not exported; mode `"api"` is rejected by both schemas.

- [ ] **Step 3: Schemas**

In `daemon/src/schemas.ts` replace
```ts
  mode: z.enum(["list", "details"]).default("list"),
```
with
```ts
  mode: z.enum(["list", "details", "api"]).default("list"),
```
replace
```ts
  actions: z.array(z.enum(["json_ld", "page_metadata", "phone"])).optional().describe("details mode extractors (default json_ld when no fields)"),
```
with
```ts
  actions: z.array(z.enum(["json_ld", "page_metadata", "phone"])).optional().describe("details mode extractors (default json_ld when no fields)"),
  api: z.object({ url_pattern: z.string().min(1), items_path: z.string().min(1) }).optional().describe("api mode: url_pattern and items_path of an endpoint from capture_api"),
```
and replace
```ts
export const diffArgs = z.object(diffShape);
```
with
```ts
export const diffArgs = z.object(diffShape);
export const captureShape = {
  url: httpUrl,
  actions: z
    .array(z.union([z.object({ type: z.literal("scroll") }), z.object({ type: z.literal("click"), css: z.string().min(1) }), z.object({ type: z.literal("wait"), ms: z.number().int().min(0).max(10_000) })]))
    .max(20)
    .default([])
    .describe("before summarising: scroll (loads more), click a CSS selector, wait ms"),
  browser,
};
export const captureArgs = z.object(captureShape);
```

- [ ] **Step 4: The tool and the api job**

In `daemon/src/api.ts` replace
```ts
import { clean, DEFAULT_OPTIONS, type CleanOptions, type DetailsAction, type Recipe, type RemoteJob, type RemoteStatus, type Row } from "@scraper61/shared";
```
with
```ts
import { clean, DEFAULT_OPTIONS, type CleanOptions, type DetailsAction, type Endpoint, type Recipe, type RemoteJob, type RemoteStatus, type Row } from "@scraper61/shared";
```
replace
```ts
import { detectArgs, diffArgs, exportArgs, getRunArgs, importArgs, recipeIdArgs, runIdArgs, runRecipeArgs, scrapeArgs, type ScrapeArgs } from "./schemas";
```
with
```ts
import { captureArgs, detectArgs, diffArgs, exportArgs, getRunArgs, importArgs, recipeIdArgs, runIdArgs, runRecipeArgs, scrapeArgs, type ScrapeArgs } from "./schemas";
```
replace
```ts
const EMPTY_HINT = "No rows — call detect_lists to see the lists on this page and pass item";
```
with
```ts
const HINTS: Record<string, string> = {
  list: "No rows — call detect_lists to see the lists on this page and pass item",
  api: "No rows — call capture_api to see the JSON endpoints this page calls and pass their url_pattern and items_path",
};
```
replace
```ts
  if (!a.url) throw new Error("list mode needs url");
  const p = a.pagination ?? { method: "none" as const };
  if ((p.method === "navigate" || p.method === "click_button") && !p.next_css)
    throw new Error(`pagination.next_css is required for method "${p.method}" — or use method "auto" to detect the next/load-more control`);
  return { mode: "list", url: a.url, candidate: a.candidate ?? 0, item: a.item, fields: a.fields, pagination: { method: p.method, nextCss: p.next_css, maxPages: p.max_pages }, options };
```
with
```ts
  if (!a.url) throw new Error(`${a.mode} mode needs url`);
  const p = a.pagination ?? { method: "none" as const };
  if ((p.method === "navigate" || p.method === "click_button") && !p.next_css)
    throw new Error(`pagination.next_css is required for method "${p.method}" — or use method "auto" to detect the next/load-more control`);
  const pagination = { method: p.method, nextCss: p.next_css, maxPages: p.max_pages };
  if (a.mode === "api") {
    if (!a.api) throw new Error("api mode needs api {url_pattern, items_path} — call capture_api first");
    return { mode: "api", url: a.url, api: { urlPattern: a.api.url_pattern, itemsPath: a.api.items_path }, pagination, options };
  }
  return { mode: "list", url: a.url, candidate: a.candidate ?? 0, item: a.item, fields: a.fields, pagination, options };
```
replace
```ts
  const listMode = (JSON.parse(r.spec) as { mode?: string }).mode !== "details";
```
with
```ts
  const mode = (JSON.parse(r.spec) as { mode?: string }).mode ?? "list";
  const empty = rowCount === 0 && r.status !== "running" && r.status !== "cancelled";
```
replace
```ts
    hint: listMode && rowCount === 0 && r.status !== "running" && r.status !== "cancelled" ? EMPTY_HINT : undefined,
```
with
```ts
    hint: empty ? HINTS[mode] : undefined,
```
replace
```ts
/** What changed between two runs, by a key column (the recipe's key unless given). */
```
with
```ts
/** The JSON endpoints a page calls (fetch/XHR), for scrape mode "api". */
export async function captureApi(d: Deps, raw: unknown) {
  const a = captureArgs.parse(raw);
  const conn = await d.instance(a.browser ?? "auto");
  return { url: a.url, browser: conn.kind, endpoints: await d.hub.request<Endpoint[]>(conn, { type: "capture", url: a.url, actions: a.actions }, 120_000) };
}

/** What changed between two runs, by a key column (the recipe's key unless given). */
```
and replace
```ts
  diff_runs: diffRuns,
```
with
```ts
  capture_api: captureApi,
  diff_runs: diffRuns,
```

In `daemon/src/recipe.ts` replace
```ts
  mode: z.enum(["list", "details"]),
```
with
```ts
  mode: z.enum(["list", "details", "api"]),
```
replace
```ts
  options: z
    .object({
      concurrency: z.number().int().min(1).max(10),
```
with
```ts
  api: z
    .object({ urlPattern: z.string().min(1), itemsPath: z.string().min(1) })
    .optional()
    .describe("api mode: an endpoint from capture_api (urlPattern = its url_pattern, itemsPath = its items_path)"),
  options: z
    .object({
      concurrency: z.number().int().min(1).max(10),
```
replace
```ts
  if (r.mode === "list" && r.start.urls?.length !== 1) bad("list recipes need exactly one start url (start.urls)");
```
with
```ts
  if ((r.mode === "list" || r.mode === "api") && r.start.urls?.length !== 1) bad(`${r.mode} recipes need exactly one start url (start.urls)`);
  if (r.mode === "api" && !r.api) bad("api recipes need api {urlPattern, itemsPath} (from capture_api)");
```
and replace
```ts
  const pagination = r.pagination ?? { method: "none" as const };
  return { mode: "list", url: u[0], candidate: r.candidate ?? 0, item: r.item, list: r.list, fields: r.fields, pagination, options: r.options };
```
with
```ts
  const pagination = r.pagination ?? { method: "none" as const };
  if (r.mode === "api") {
    if (!r.api) throw new Error(`recipe "${r.name}" has no api endpoint`);
    return { mode: "api", url: u[0], api: r.api, pagination, options: r.options };
  }
  return { mode: "list", url: u[0], candidate: r.candidate ?? 0, item: r.item, list: r.list, fields: r.fields, pagination, options: r.options };
```

- [ ] **Step 5: MCP**

In `daemon/src/mcp.ts` replace
```ts
import { detectShape, diffShape, exportShape, getRunShape, importShape, listRunsShape, recipeIdShape, runIdShape, runRecipeShape, scrapeShape } from "./schemas";
```
with
```ts
import { captureShape, detectShape, diffShape, exportShape, getRunShape, importShape, listRunsShape, recipeIdShape, runIdShape, runRecipeShape, scrapeShape } from "./schemas";
```
replace
```ts
and/or fields with page-level CSS. Returns the run_id quickly
```
with
```ts
and/or fields with page-level CSS. mode "api": the items of the JSON responses the page at url fetches — pass api {url_pattern, items_path} from capture_api; pagination (e.g. "scroll") triggers more requests. Returns the run_id quickly
```
and replace
```ts
  await server.connect(new StdioServerTransport());
```
with
```ts
  server.tool(
    "capture_api",
    'Open a page and record the JSON responses it fetches (fetch and XHR, ≤ 1 MB each, ≤ 200), optionally after actions (scroll, click css, wait ms). Returns endpoints grouped by url_pattern (numeric/uuid path segments → :id, no query) with method, count, items_path (the largest array of objects, e.g. $.data.items), item_shape and 2 flattened sample items. Then call scrape with mode "api" and api {url_pattern, items_path}. Use it for SPAs whose DOM is empty or hard to select.',
    captureShape,
    (a) => call("capture_api", a),
  );

  await server.connect(new StdioServerTransport());
```

- [ ] **Step 6: Run the tests**

Run: `npm test -- daemon/test && npm run typecheck`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add daemon/src daemon/test/api.test.ts daemon/test/recipe.test.ts
git commit -m "feat(daemon): capture_api tool, scrape and recipes in api mode" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 17: `discover_urls` — sitemaps

**Files:**
- Create: `daemon/src/sitemap.ts`
- Modify: `daemon/src/schemas.ts`, `daemon/src/api.ts`, `daemon/src/mcp.ts`
- Test: `daemon/test/sitemap.test.ts`

- [ ] **Step 1: Write the failing test**

`daemon/test/sitemap.test.ts`:
```ts
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchText, pathTree, sitemapUrls } from "../src/sitemap";

let base = "";
const routes: Record<string, () => string> = {
  "/robots.txt": () => `User-agent: *\nSitemap: ${base}/index.xml\nSitemap: ${base}/old.xml.gz\n`,
  "/index.xml": () => `<?xml version="1.0"?><sitemapindex><sitemap><loc>${base}/a.xml</loc></sitemap><sitemap><loc><![CDATA[${base}/b.xml]]></loc></sitemap></sitemapindex>`,
  "/a.xml": () => `<urlset>${[1, 2, 3].map((i) => `<url><loc>${base}/product/${i}?c=1&amp;d=2</loc></url>`).join("")}</urlset>`,
  "/b.xml": () => `<urlset><url><loc>${base}/blog/x</loc></url><url><loc>javascript:alert(1)</loc></url></urlset>`,
  "/huge.xml": () => "x".repeat(11 * 1024 * 1024),
};
const server = createServer((req, res) => {
  const body = routes[new URL(req.url ?? "/", "http://x").pathname]?.();
  res.on("error", () => {}); // the client hangs up on /huge.xml
  res.writeHead(body === undefined ? 404 : 200).end(body ?? "not found");
});
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("sitemapUrls", () => {
  it("follows robots.txt and sitemap indexes, decodes entities, keeps http(s) only, filters and caps", async () => {
    const r = await sitemapUrls(`${base}/any/page`, 100);
    expect(r.sitemaps).toEqual([`${base}/index.xml`, `${base}/a.xml`, `${base}/b.xml`]);
    expect(r.urls).toEqual([1, 2, 3].map((i) => `${base}/product/${i}?c=1&d=2`).concat(`${base}/blog/x`));
    expect(r.warnings).toEqual([`${base}/old.xml.gz: gzip sitemaps are not supported`, `${base}/sitemap.xml: HTTP 404`]);
    expect((await sitemapUrls(base, 100, /\/product\//)).urls).toHaveLength(3);
    expect((await sitemapUrls(base, 2)).urls).toHaveLength(2);
    expect(pathTree(r.urls)).toEqual({ "/product": 3, "/blog": 1 });
  });

  it("stops reading a response past 10 MB and refuses non-http(s) URLs", async () => {
    await expect(fetchText(`${base}/huge.xml`)).rejects.toThrow(/larger than 10 MB/);
    await expect(fetchText("file:///etc/passwd")).rejects.toThrow(/not http/);
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `npm test -- daemon/test/sitemap.test.ts`
Expected: FAIL — cannot resolve `../src/sitemap`.

- [ ] **Step 3: Implement**

`daemon/src/sitemap.ts`:
```ts
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 50;

/** GET with a 10 s timeout and a 10 MB cap; http(s) only (fetch follows redirects to http(s) only). */
export async function fetchText(url: string): Promise<string> {
  if (!/^https?:\/\//i.test(url)) throw new Error(`${url}: not http(s)`);
  const r = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok || !r.body) throw new Error(`${url}: HTTP ${r.status}`);
  const reader = r.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new Error(`${url}: larger than 10 MB`);
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

const decode = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
// ponytail: a regex instead of an XML parser — sitemaps are flat <loc> lists
const locs = (xml: string) => [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*(.*?)\s*(?:\]\]>)?\s*<\/loc>/gis)].map((m) => decode(m[1]));
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** URLs from robots.txt Sitemap: lines and /sitemap.xml, following sitemap indexes (≤ 50 files; .gz is skipped). */
export async function sitemapUrls(start: string, max: number, pattern?: RegExp): Promise<{ urls: string[]; sitemaps: string[]; warnings: string[] }> {
  const origin = new URL(start).origin;
  const warnings: string[] = [];
  const queue: string[] = [];
  try {
    for (const m of (await fetchText(`${origin}/robots.txt`)).matchAll(/^\s*sitemap:\s*(\S+)/gim)) queue.push(m[1]);
  } catch (e) {
    warnings.push(message(e));
  }
  queue.push(`${origin}/sitemap.xml`);
  const seen = new Set<string>();
  const sitemaps: string[] = [];
  const urls = new Set<string>();
  while (queue.length && seen.size < MAX_FILES && urls.size < max) {
    const sm = queue.shift()!;
    if (seen.has(sm)) continue;
    seen.add(sm);
    if (/\.gz($|\?)/i.test(sm)) {
      warnings.push(`${sm}: gzip sitemaps are not supported`);
      continue;
    }
    let xml: string;
    try {
      xml = await fetchText(sm);
    } catch (e) {
      warnings.push(message(e));
      continue;
    }
    sitemaps.push(sm);
    if (/<sitemapindex[\s>]/i.test(xml)) queue.push(...locs(xml));
    else for (const u of locs(xml)) if (urls.size < max && /^https?:\/\//i.test(u) && (!pattern || pattern.test(u))) urls.add(u);
  }
  return { urls: [...urls], sitemaps, warnings };
}

/** URL counts by first path segment ("/product": 12). */
export function pathTree(urls: string[]): Record<string, number> {
  const tree: Record<string, number> = {};
  for (const u of urls) {
    const seg = `/${new URL(u).pathname.split("/")[1] ?? ""}`;
    tree[seg] = (tree[seg] ?? 0) + 1;
  }
  return tree;
}
```

- [ ] **Step 4: Schema, tool, MCP**

In `daemon/src/schemas.ts` replace
```ts
export const captureArgs = z.object(captureShape);
```
with
```ts
export const captureArgs = z.object(captureShape);
const isRegex = (s: string) => {
  try {
    new RegExp(s);
    return true;
  } catch {
    return false;
  }
};
export const discoverShape = {
  url: httpUrl.describe("any page of the site"),
  source: z.enum(["sitemap"]).describe('"sitemap": robots.txt Sitemap: lines and /sitemap.xml'),
  pattern: z.string().max(500).refine(isRegex, "pattern must be a valid regular expression").optional().describe("keep only URLs matching this regex"),
  max: z.number().int().min(1).max(10_000).optional().describe("max URLs (default 1000)"),
};
export const discoverArgs = z.object(discoverShape);
```

In `daemon/src/api.ts` replace
```ts
import { captureArgs, detectArgs, diffArgs, exportArgs, getRunArgs, importArgs, recipeIdArgs, runIdArgs, runRecipeArgs, scrapeArgs, type ScrapeArgs } from "./schemas";
```
with
```ts
import { captureArgs, detectArgs, diffArgs, discoverArgs, exportArgs, getRunArgs, importArgs, recipeIdArgs, runIdArgs, runRecipeArgs, scrapeArgs, type ScrapeArgs } from "./schemas";
```
replace
```ts
import { deliver, deliverAll, slug } from "./sinks";
```
with
```ts
import { deliver, deliverAll, slug } from "./sinks";
import { pathTree, sitemapUrls } from "./sitemap";
```
replace
```ts
/** What changed between two runs, by a key column (the recipe's key unless given). */
```
with
```ts
/** A site's URLs from its sitemaps. */
export async function discoverUrls(d: Deps, raw: unknown) {
  const a = discoverArgs.parse(raw);
  const r = await sitemapUrls(a.url, a.max ?? 1000, a.pattern ? new RegExp(a.pattern) : undefined);
  return { url: a.url, source: a.source, count: r.urls.length, tree: pathTree(r.urls), urls: r.urls, sitemaps: r.sitemaps, warnings: r.warnings.length ? r.warnings : undefined };
}

/** What changed between two runs, by a key column (the recipe's key unless given). */
```
and replace
```ts
  diff_runs: diffRuns,
```
with
```ts
  diff_runs: diffRuns,
  discover_urls: discoverUrls,
```

In `daemon/src/mcp.ts` replace
```ts
import { captureShape, detectShape, diffShape, exportShape, getRunShape, importShape, listRunsShape, recipeIdShape, runIdShape, runRecipeShape, scrapeShape } from "./schemas";
```
with
```ts
import { captureShape, detectShape, diffShape, discoverShape, exportShape, getRunShape, importShape, listRunsShape, recipeIdShape, runIdShape, runRecipeShape, scrapeShape } from "./schemas";
```
and replace
```ts
  await server.connect(new StdioServerTransport());
```
with
```ts
  server.tool(
    "discover_urls",
    'Find a site\'s URLs. source "sitemap": robots.txt Sitemap: lines and /sitemap.xml, sitemap indexes followed (not .gz). pattern = a regex filter; max default 1000. Returns urls, count and a tree of counts by first path segment. Feed the urls to scrape mode "details".',
    discoverShape,
    (a) => call("discover_urls", a),
  );

  await server.connect(new StdioServerTransport());
```

- [ ] **Step 5: Run the tests**

Run: `npm test -- daemon/test && npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add daemon/src/sitemap.ts daemon/src/schemas.ts daemon/src/api.ts daemon/src/mcp.ts daemon/test/sitemap.test.ts
git commit -m "feat(daemon): discover_urls from robots.txt and sitemaps (indexes, size/time caps)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 18: `discover_urls` — crawl in the browser

**Files:**
- Create: `extension/src/sw/crawl.ts`
- Modify: `shared/src/protocol.ts`, `extension/src/messages.ts`, `extension/src/content/index.ts`, `extension/src/sw/remote.ts`, `daemon/src/schemas.ts`, `daemon/src/api.ts`, `daemon/src/mcp.ts`
- Test: `extension/test/crawl.test.ts`, `daemon/test/api.test.ts`

- [ ] **Step 1: The crawl job**

In `shared/src/protocol.ts` replace
```ts
  | { mode: "api"; url: string; api: { urlPattern: string; itemsPath: string }; pagination: RemotePagination; options: RunOptions };
```
with
```ts
  | { mode: "api"; url: string; api: { urlPattern: string; itemsPath: string }; pagination: RemotePagination; options: RunOptions }
  /** discover_urls crawl: rows {url, depth} of same-origin links, breadth-first */
  | { mode: "crawl"; url: string; depth: number; max: number; pattern?: string; options: RunOptions };
```

- [ ] **Step 2: Write the failing tests**

`extension/test/crawl.test.ts`:
```ts
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, type Row } from "@scraper61/shared";
import { runCrawl } from "../src/sw/crawl";

const B = "https://s.test";
const site: Record<string, string[]> = {
  [`${B}/`]: [`${B}/a`, `${B}/b#top`, `${B}/a`, "https://other.test/x", "mailto:x@s.test", `${B}/logo.png`],
  [`${B}/a`]: [`${B}/a/1`, `${B}/a/2`, `${B}/`],
  [`${B}/b`]: [`${B}/b/1`],
  [`${B}/a/1`]: [`${B}/deep`],
};
let url = "";
const opened: string[] = [];
vi.stubGlobal("chrome", {
  tabs: {
    create: async (p: { url: string }) => ((url = p.url), opened.push(p.url), { id: 3 }),
    get: async () => ({ status: "complete", url }),
    update: async (_id: number, p: { url: string }) => void ((url = p.url), opened.push(p.url)),
    remove: async () => {},
    sendMessage: async () => ({ links: site[url] ?? [] }),
  },
  scripting: { executeScript: async () => [] },
  storage: { session: { set: async () => {}, remove: async () => {} } },
});

async function crawl(extra: object): Promise<Row[]> {
  const rows: Row[] = [];
  opened.length = 0;
  const job = { mode: "crawl" as const, url: `${B}/`, depth: 1, max: 100, options: { ...DEFAULT_OPTIONS, delayMs: 0 }, ...extra };
  await runCrawl(job, { rows: async (r) => void rows.push(...r), progress: () => {} }, new AbortController().signal);
  return rows;
}

describe("runCrawl", () => {
  it("depth 1: the start page's same-origin links, once each, without hashes", async () => {
    expect((await crawl({})).map((r) => r.url)).toEqual([`${B}/a`, `${B}/b`, `${B}/logo.png`]);
    expect(opened).toEqual([`${B}/`]);
  });

  it("depth 2 opens those pages (not assets) and filters by pattern", async () => {
    expect(await crawl({ depth: 2, pattern: "/\\d+$" })).toEqual([
      { url: `${B}/a/1`, depth: "2" },
      { url: `${B}/a/2`, depth: "2" },
      { url: `${B}/b/1`, depth: "2" },
    ]);
    expect(opened).toEqual([`${B}/`, `${B}/a`, `${B}/b`]);
  });

  it("stops at max", async () => {
    expect(await crawl({ depth: 2, max: 2 })).toHaveLength(2);
    expect(opened).toEqual([`${B}/`]);
  });
});
```

In `daemon/test/api.test.ts` replace
```ts
import { cancelRun, captureApi, deleteRecipe, diffRuns, exportRun, getRecipe, getRun, importRecipe, listRecipes, listRuns, runRecipe, runScheduled, saveRecipe, scrape, toRemoteJob, type Deps } from "../src/api";
```
with
```ts
import { cancelRun, captureApi, deleteRecipe, diffRuns, discoverUrls, exportRun, getRecipe, getRun, importRecipe, listRecipes, listRuns, runRecipe, runScheduled, saveRecipe, scrape, toRemoteJob, type Deps } from "../src/api";
```
and append at the end of the file:
```ts

describe("discover_urls crawl", () => {
  it("runs a crawl job in the browser and returns its urls", async () => {
    const d = deps([{ type: "rows", startIdx: 0, rows: [{ url: "https://a.test/p/1", depth: "1" }, { url: "https://a.test/blog", depth: "1" }] }, { type: "done", status: "completed" }]);
    expect(await discoverUrls(d, { url: "https://a.test/", source: "crawl", depth: 2, pattern: "/p/" })).toMatchObject({
      status: "completed",
      count: 2,
      tree: { "/p": 1, "/blog": 1 },
      urls: ["https://a.test/p/1", "https://a.test/blog"],
    });
    expect(jobs.at(-1)).toMatchObject({ mode: "crawl", url: "https://a.test/", depth: 2, max: 200, pattern: "/p/" });
    await expect(discoverUrls(d, { url: "https://a.test/", source: "crawl", max: 501 })).rejects.toThrow(/500/);
    await expect(discoverUrls(d, { url: "https://a.test/", source: "sitemap", pattern: "(" })).rejects.toThrow(/regular expression/);
  });
});
```

- [ ] **Step 3: Run them to see them fail**

Run: `npm test -- extension/test/crawl.test.ts daemon/test/api.test.ts`
Expected: FAIL — cannot resolve `../src/sw/crawl`; `source: "crawl"` is rejected.

- [ ] **Step 4: Extension — links command and crawler**

In `extension/src/messages.ts` replace
```ts
  | { cmd: "resolveList"; list: RecipeList };
```
with
```ts
  | { cmd: "resolveList"; list: RecipeList }
  | { cmd: "links" };
```

In `extension/src/content/index.ts` replace
```ts
    case "resolveList":
```
with
```ts
    case "links":
      return { links: [...document.querySelectorAll("a[href]")].map((a) => (a as HTMLAnchorElement).href) };
    case "resolveList":
```

`extension/src/sw/crawl.ts`:
```ts
import type { RemoteJob, Row } from "@scraper61/shared";
import { jitter, sleep } from "../core/pool";
import type { Emit } from "../jobs";
import { assertHttp, closeTab, inject, navigateTo, openTab, send, waitLoaded } from "./tabs";

// discovered, never opened
const ASSET = /\.(jpe?g|png|gif|webp|svg|ico|pdf|zip|gz|mp4|mp3|css|js|json|xml)(\?|$)/i;

/**
 * discover_urls crawl: breadth-first over same-origin a[href] in one background tab. Pages fewer than `depth` hops from the
 * start are opened; every new same-origin URL (≤ max, hash dropped) is emitted once as {url, depth} when it matches pattern.
 */
export async function runCrawl(job: Extract<RemoteJob, { mode: "crawl" }>, emit: Emit, signal: AbortSignal): Promise<void> {
  assertHttp(job.url);
  const origin = new URL(job.url).origin;
  const pattern = job.pattern ? new RegExp(job.pattern) : null;
  const noHash = (u: string) => {
    const x = new URL(u);
    x.hash = "";
    return x.href;
  };
  const start = noHash(job.url);
  const seen = new Set([start]);
  const queue = [{ url: start, depth: 0 }];
  let found = 0; // discovered URLs, the start excluded
  let emitted = 0;
  let tabId: number | undefined;
  try {
    while (queue.length && found < job.max && !signal.aborted) {
      const page = queue.shift()!;
      if (page.depth >= job.depth || ASSET.test(page.url)) continue;
      let links: string[] = [];
      try {
        if (tabId === undefined) {
          tabId = await openTab(page.url);
          await waitLoaded(tabId, job.options.timeoutMs);
        } else await navigateTo(tabId, page.url, job.options.timeoutMs);
        await inject(tabId);
        links = (await send<{ links: string[] }>(tabId, { cmd: "links" })).links;
      } catch {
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
        if (found >= job.max || seen.has(u) || new URL(u).origin !== origin) continue;
        seen.add(u);
        found++;
        queue.push({ url: u, depth: page.depth + 1 });
        if (!pattern || pattern.test(u)) fresh.push({ url: u, depth: String(page.depth + 1) });
      }
      if (fresh.length) {
        await emit.rows(fresh, emitted);
        emitted += fresh.length;
      }
      emit.progress(found, job.max, page.url);
      if (queue.length && !signal.aborted) await sleep(jitter(Math.min(job.options.delayMs, 10000), job.options.jitterPct));
    }
  } finally {
    if (tabId !== undefined) await closeTab(tabId);
  }
}
```

In `extension/src/sw/remote.ts` replace
```ts
import { runApi } from "./capture";
```
with
```ts
import { runApi } from "./capture";
import { runCrawl } from "./crawl";
```
and replace
```ts
  if (job.mode === "api") return runApi(job, emit, signal);
```
with
```ts
  if (job.mode === "api") return runApi(job, emit, signal);
  if (job.mode === "crawl") return runCrawl(job, emit, signal);
```

- [ ] **Step 5: Daemon — crawl source**

In `daemon/src/schemas.ts` replace
```ts
  source: z.enum(["sitemap"]).describe('"sitemap": robots.txt Sitemap: lines and /sitemap.xml'),
  pattern: z.string().max(500).refine(isRegex, "pattern must be a valid regular expression").optional().describe("keep only URLs matching this regex"),
  max: z.number().int().min(1).max(10_000).optional().describe("max URLs (default 1000)"),
};
```
with
```ts
  source: z.enum(["sitemap", "crawl"]).describe('"sitemap": robots.txt Sitemap: lines and /sitemap.xml; "crawl": the browser follows same-origin links'),
  pattern: z.string().max(500).refine(isRegex, "pattern must be a valid regular expression").optional().describe("keep only URLs matching this regex"),
  max: z.number().int().min(1).max(10_000).optional().describe("max URLs (sitemap: default 1000; crawl: default 200, at most 500)"),
  depth: z.number().int().min(1).max(2).optional().describe("crawl: link hops from url (default 1)"),
  browser,
  wait_seconds: waitSeconds,
};
```

In `daemon/src/api.ts` replace
```ts
/** A site's URLs from its sitemaps. */
export async function discoverUrls(d: Deps, raw: unknown) {
  const a = discoverArgs.parse(raw);
  const r = await sitemapUrls(a.url, a.max ?? 1000, a.pattern ? new RegExp(a.pattern) : undefined);
  return { url: a.url, source: a.source, count: r.urls.length, tree: pathTree(r.urls), urls: r.urls, sitemaps: r.sitemaps, warnings: r.warnings.length ? r.warnings : undefined };
}
```
with
```ts
/** A site's URLs: from its sitemaps (fetched here), or by crawling links in the browser (a run: it continues past wait_seconds). */
export async function discoverUrls(d: Deps, raw: unknown) {
  const a = discoverArgs.parse(raw);
  if (a.source === "sitemap") {
    const r = await sitemapUrls(a.url, a.max ?? 1000, a.pattern ? new RegExp(a.pattern) : undefined);
    return { url: a.url, source: a.source, count: r.urls.length, tree: pathTree(r.urls), urls: r.urls, sitemaps: r.sitemaps, warnings: r.warnings.length ? r.warnings : undefined };
  }
  const max = a.max ?? 200;
  if (max > 500) throw new Error("crawl max is 500 — use source sitemap for more");
  const conn = await d.instance(a.browser ?? "auto");
  const job: RemoteJob = { mode: "crawl", url: a.url, depth: a.depth ?? 1, max, pattern: a.pattern, options: { ...DEFAULT_OPTIONS, delayMs: 500 } };
  const v = await waitView(d, startRun(d, conn, job, { mode: "crawl", url: a.url }, { cleaning: false }), a.wait_seconds);
  const urls = d.store.rows(v.run_id).map((r) => r.url);
  return { url: a.url, source: a.source, run_id: v.run_id, status: v.status, count: urls.length, tree: pathTree(urls), urls };
}
```

In `daemon/src/mcp.ts` replace
```ts
    'Find a site\'s URLs. source "sitemap": robots.txt Sitemap: lines and /sitemap.xml, sitemap indexes followed (not .gz). pattern = a regex filter; max default 1000. Returns urls, count and a tree of counts by first path segment. Feed the urls to scrape mode "details".',
```
with
```ts
    'Find a site\'s URLs. source "sitemap": robots.txt Sitemap: lines and /sitemap.xml, sitemap indexes followed (not .gz); max default 1000. source "crawl": the browser follows same-origin links breadth-first up to depth hops (1–2), max default 200 (≤ 500); it is a run (run_id) that waits up to wait_seconds (default 25). pattern = a regex filter. Returns urls, count and a tree of counts by first path segment. Feed the urls to scrape mode "details".',
```

- [ ] **Step 6: Run the tests**

Run: `npm test && npm run typecheck && npm run build`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add shared/src/protocol.ts extension/src extension/test/crawl.test.ts daemon/src daemon/test/api.test.ts
git commit -m "feat: discover_urls crawl — breadth-first same-origin links in a background tab" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 19: The user's session for headless runs (cookie transfer with confirmation)

**Files:**
- Create: `extension/src/sw/cookies.ts`, `extension/src/ui/confirm.ts`, `extension/static/confirm.html`, `daemon/test/headless.test.ts`, `extension/test/cookies.test.ts`
- Modify: `shared/src/protocol.ts`, `extension/static/manifest.json`, `extension/build.mjs`, `extension/src/sw/bridge.ts`, `extension/src/sw/index.ts`, `daemon/src/headless.ts`, `daemon/src/daemon.ts`, `daemon/src/api.ts`, `daemon/src/schemas.ts`
- Test: `extension/test/cookies.test.ts`, `extension/test/identity.test.ts`, `daemon/test/api.test.ts`, `daemon/test/headless.test.ts`

Flow:
1. `scrape`/`run_recipe` with `use_session: true` (or a recipe with `requiresSession` told to run headless) asks the connected Chrome for the cookies of the target's registrable domain.
2. The Chrome extension opens `confirm.html`. **Allow once** requests the optional `cookies` permission (the click is the user gesture) and returns the cookies.
3. The daemon adds them to the headless context as session cookies (memory only) and clears them when the run ends.

Cookies are never written to SQLite, files or logs, and the run's stored spec holds only `use_session: true`.

- [ ] **Step 1: Protocol**

In `shared/src/protocol.ts` replace
```ts
  sample: Row[];
};
```
with
```ts
  sample: Row[];
};
/** A cookie of the user's Chrome handed to one headless run (use_session); the daemon keeps it in memory only. */
export type SessionCookie = { name: string; value: string; domain: string; path: string; secure: boolean; httpOnly: boolean; sameSite: "no_restriction" | "lax" | "strict" | "unspecified" };
```
and replace
```ts
  | { type: "capture"; reqId: string; url: string; actions: CaptureAction[] }
```
with
```ts
  | { type: "capture"; reqId: string; url: string; actions: CaptureAction[] }
  | { type: "cookies"; reqId: string; domain: string }
```

- [ ] **Step 2: Write the failing tests**

`extension/test/cookies.test.ts`:
```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { askCookies, cookieAnswer } from "../src/sw/cookies";

const created: { url?: string }[] = [];
let onRemoved: ((id: number) => void) | undefined;
let granted = true;
const getAll = vi.fn(async () => [{ name: "sid", value: "v", domain: ".shop.test", path: "/", secure: true, httpOnly: true, sameSite: "lax", hostOnly: false, session: false, storeId: "0", expirationDate: 2e9 }]);
vi.stubGlobal("chrome", {
  runtime: { getURL: (p: string) => `chrome-extension://id/${p}` },
  windows: {
    create: async (d: { url?: string }) => (created.push(d), { id: 5 }),
    remove: async () => {},
    onRemoved: { addListener: (f: (id: number) => void) => void (onRemoved = f), removeListener: () => void (onRemoved = undefined) },
  },
  permissions: { contains: async () => granted },
  cookies: { getAll },
});
const idOf = () => new URLSearchParams(created.at(-1)!.url!.split("#")[1]).get("id")!;

describe("askCookies", () => {
  beforeEach(() => {
    created.length = 0;
    getAll.mockClear();
    granted = true;
  });

  it("asks in a window and returns the domain's cookies after Allow once", async () => {
    const p = askCookies("shop.test");
    await vi.waitFor(() => expect(created).toHaveLength(1));
    expect(created[0].url).toMatch(/^chrome-extension:\/\/id\/confirm\.html#id=.+&domain=shop\.test$/);
    cookieAnswer(idOf(), true);
    await expect(p).resolves.toEqual({ granted: true, cookies: [{ name: "sid", value: "v", domain: ".shop.test", path: "/", secure: true, httpOnly: true, sameSite: "lax" }] });
    expect(getAll).toHaveBeenCalledWith({ domain: "shop.test" });
  });

  it("Deny, closing the window or a refused permission → not granted, nothing read", async () => {
    const denied = askCookies("shop.test");
    await vi.waitFor(() => expect(created).toHaveLength(1));
    cookieAnswer(idOf(), false);
    await expect(denied).resolves.toEqual({ granted: false });
    const closed = askCookies("shop.test");
    await vi.waitFor(() => expect(created).toHaveLength(2));
    onRemoved!(5);
    await expect(closed).resolves.toEqual({ granted: false });
    granted = false;
    const refused = askCookies("shop.test");
    await vi.waitFor(() => expect(created).toHaveLength(3));
    cookieAnswer(idOf(), true);
    await expect(refused).resolves.toEqual({ granted: false });
    expect(getAll).not.toHaveBeenCalled();
  });

  it("refuses a malformed domain before asking", async () => {
    await expect(askCookies("evil.test/<script>")).rejects.toThrow(/invalid domain/);
    expect(created).toHaveLength(0);
  });
});
```

In `extension/test/identity.test.ts` replace
```ts
    expect(Number(manifest.minimum_chrome_version)).toBeGreaterThanOrEqual(120); // 30-s alarms
  });
});
```
with
```ts
    expect(Number(manifest.minimum_chrome_version)).toBeGreaterThanOrEqual(120); // 30-s alarms
  });
  it("cookies only as an optional permission, asked when the user allows a session", () => {
    expect(manifest.permissions).not.toContain("cookies");
    expect(manifest.optional_permissions).toEqual(["cookies"]);
  });
});
```

`daemon/test/headless.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import { toPlaywrightCookie } from "../src/headless";

describe("headless", () => {
  it("session cookies have no expiry (memory only) and Playwright's sameSite", () => {
    expect(toPlaywrightCookie({ name: "a", value: "v", domain: ".s.test", path: "/", secure: false, httpOnly: true, sameSite: "no_restriction" })).toEqual({
      name: "a",
      value: "v",
      domain: ".s.test",
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "None",
      expires: -1,
    });
    expect(toPlaywrightCookie({ name: "b", value: "v", domain: "s.test", path: "/x", secure: true, httpOnly: false, sameSite: "unspecified" }).sameSite).toBe("Lax");
  });
});
```

In `daemon/test/api.test.ts` replace
```ts
import { cancelRun, captureApi, deleteRecipe, diffRuns, discoverUrls, exportRun, getRecipe, getRun, importRecipe, listRecipes, listRuns, runRecipe, runScheduled, saveRecipe, scrape, toRemoteJob, type Deps } from "../src/api";
```
with
```ts
import {
  cancelRun,
  captureApi,
  deleteRecipe,
  diffRuns,
  discoverUrls,
  exportRun,
  getRecipe,
  getRun,
  importRecipe,
  listRecipes,
  listRuns,
  registrableDomain,
  runRecipe,
  runScheduled,
  saveRecipe,
  scrape,
  toRemoteJob,
  type Deps,
} from "../src/api";
```
and append at the end of the file:
```ts

describe("use_session", () => {
  const cookie = { name: "sid", value: "SECRETVALUE", domain: ".shop.test", path: "/", secure: true, httpOnly: true, sameSite: "lax" as const };
  const chromeConn = { id: "c2", kind: "chrome" } as HubConn;

  it("borrows the site's cookies from Chrome for a headless run, then drops them", async () => {
    const requests: unknown[] = [];
    const d = deps([{ type: "rows", startIdx: 0, rows: [{ a: "1" }] }, { type: "done", status: "completed" }], 0, {
      pick: (k: string) => (k === "chrome" ? chromeConn : undefined),
      request: async (_c: HubConn, m: unknown) => (requests.push(m), { granted: true, cookies: [cookie] }),
    });
    const added: unknown[] = [];
    const cleared: string[] = [];
    d.session = { add: async (c) => void added.push(...c), clear: async (dm) => void cleared.push(dm) };
    const r = await scrape(d, { url: "https://www.shop.test/account/orders", use_session: true });
    expect(r.status).toBe("completed");
    expect(requests).toEqual([{ type: "cookies", domain: "shop.test" }]);
    expect(added).toEqual([cookie]);
    expect(cleared).toEqual(["shop.test"]);
    expect(JSON.stringify(d.store.getRun(r.run_id))).not.toContain("SECRETVALUE");
  });

  it("needs a connected Chrome and the user's yes", async () => {
    const none = deps([]);
    none.session = { add: async () => {}, clear: async () => {} };
    await expect(scrape(none, { url: "https://shop.test", use_session: true })).rejects.toThrow(/Chrome with scraper61 connected/);
    const denied = deps([], 0, { pick: () => chromeConn, request: async () => ({ granted: false }) });
    denied.session = { add: async () => {}, clear: async () => {} };
    await expect(scrape(denied, { url: "https://shop.test", use_session: true })).rejects.toThrow(/did not allow/);
  });

  it("registrableDomain (heuristic)", () => {
    expect(registrableDomain("www.shop.test")).toBe("shop.test");
    expect(registrableDomain("a.b.example.co.uk")).toBe("example.co.uk");
    expect(registrableDomain("shop.com.tr")).toBe("shop.com.tr");
    expect(registrableDomain("x.y.io")).toBe("y.io");
    expect(registrableDomain("127.0.0.1")).toBe("127.0.0.1");
    expect(registrableDomain("localhost")).toBe("localhost");
  });
});
```

- [ ] **Step 3: Run them to see them fail**

Run: `npm test -- extension/test/cookies.test.ts extension/test/identity.test.ts daemon/test/headless.test.ts daemon/test/api.test.ts`
Expected: FAIL — cannot resolve `../src/sw/cookies`; no `optional_permissions`; `toPlaywrightCookie` and `registrableDomain` are not exported.

- [ ] **Step 4: Extension — ask, then hand over**

`extension/src/sw/cookies.ts`:
```ts
import type { SessionCookie } from "@scraper61/shared";

const DOMAIN = /^(localhost|(?:[a-z0-9-]+\.)+[a-z0-9-]+)$/i;
const answers = new Map<string, (allow: boolean) => void>();

/** confirm.html's answer for request id. */
export function cookieAnswer(id: string, allow: boolean): void {
  answers.get(id)?.(allow);
}

/**
 * Asks the user in a small extension window whether the headless scraper may use their session on domain. "Allow once"
 * requests the optional cookies permission (the click is the gesture) and returns the domain's cookies. Deny, closing the
 * window or no answer within 2 minutes → granted: false. Nothing is stored.
 */
export async function askCookies(domain: string): Promise<{ granted: boolean; cookies?: SessionCookie[] }> {
  if (!DOMAIN.test(domain)) throw new Error(`invalid domain ${domain}`);
  const id = crypto.randomUUID();
  const url = chrome.runtime.getURL(`confirm.html#id=${id}&domain=${encodeURIComponent(domain)}`);
  const win = await chrome.windows.create({ url, type: "popup", width: 460, height: 260, focused: true });
  const allow = await new Promise<boolean>((resolve) => {
    const closed = (wid: number) => {
      if (wid === win?.id) done(false);
    };
    const timer = setTimeout(() => done(false), 120_000);
    function done(v: boolean) {
      answers.delete(id);
      chrome.windows.onRemoved.removeListener(closed);
      clearTimeout(timer);
      resolve(v);
    }
    answers.set(id, done);
    chrome.windows.onRemoved.addListener(closed);
  });
  if (win?.id !== undefined) await chrome.windows.remove(win.id).catch(() => {});
  if (!allow || !(await chrome.permissions.contains({ permissions: ["cookies"] }))) return { granted: false };
  const cookies = await chrome.cookies.getAll({ domain });
  return { granted: true, cookies: cookies.map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite })) };
}
```

`extension/static/confirm.html`:
```html
<!doctype html>
<html><head><meta charset="utf-8"><title>scraper61 · Allow session</title><link rel="stylesheet" href="style.css"></head>
<body><div class="app"><h3>scraper61</h3>
<p>Allow the headless scraper to use your <b id="domain"></b> session?</p>
<p class="muted">This browser's cookies for that site go to the local scraper61 daemon for this one run. They are kept in memory only and never saved.</p>
<div class="row"><button id="allow" class="primary">Allow once</button><button id="deny">Deny</button></div></div>
<script type="module" src="confirm.js"></script></body></html>
```

`extension/src/ui/confirm.ts`:
```ts
// Opened by the service worker (sw/cookies.ts) when the daemon asks for a site's cookies for a headless run.
const hash = new URLSearchParams(location.hash.slice(1)); // not "p": pair.ts is a script too, and they would share globals
const id = hash.get("id") ?? "";
document.getElementById("domain")!.textContent = hash.get("domain") ?? ""; // text, never HTML
const answer = (allow: boolean) =>
  void chrome.runtime
    .sendMessage({ type: "cookieAnswer", id, allow })
    .catch(() => {})
    .finally(() => window.close());
// the click is the user gesture permissions.request needs; the optional "cookies" permission is asked only here
document.getElementById("allow")!.addEventListener("click", () => void chrome.permissions.request({ permissions: ["cookies"] }).then(answer, () => answer(false)));
document.getElementById("deny")!.addEventListener("click", () => answer(false));
```

In `extension/static/manifest.json` replace
```json
  "permissions": ["sidePanel", "scripting", "storage", "clipboardWrite", "alarms"],
```
with
```json
  "permissions": ["sidePanel", "scripting", "storage", "clipboardWrite", "alarms"],
  "optional_permissions": ["cookies"],
```

In `extension/build.mjs` replace
```js
  { ...common, format: "esm", entryPoints: { sw: "src/sw/index.ts", sidepanel: "src/ui/sidepanel/main.tsx", table: "src/ui/table/main.tsx", pair: "src/ui/pair.ts" } },
```
with
```js
  { ...common, format: "esm", entryPoints: { sw: "src/sw/index.ts", sidepanel: "src/ui/sidepanel/main.tsx", table: "src/ui/table/main.tsx", pair: "src/ui/pair.ts", confirm: "src/ui/confirm.ts" } },
```

In `extension/src/sw/bridge.ts` replace
```ts
import { captureRemote } from "./capture";
```
with
```ts
import { captureRemote } from "./capture";
import { askCookies } from "./cookies";
```
and replace
```ts
  else if (m.type === "capture") await reply(out, m.reqId, () => captureRemote(m.url, m.actions));
```
with
```ts
  else if (m.type === "capture") await reply(out, m.reqId, () => captureRemote(m.url, m.actions));
  else if (m.type === "cookies") await reply(out, m.reqId, () => askCookies(m.domain));
```

In `extension/src/sw/index.ts` replace
```ts
import { clearStaleCaptures, recordNet } from "./capture";
```
with
```ts
import { clearStaleCaptures, recordNet } from "./capture";
import { cookieAnswer } from "./cookies";
```
and replace
```ts
chrome.runtime.onMessage.addListener((m: { type?: string; tableId?: number; rec?: NetRecord }, sender, reply) => {
  if (m?.type === "net" && m.rec) return void recordNet(sender.tab?.id, m.rec);
```
with
```ts
chrome.runtime.onMessage.addListener((m: { type?: string; tableId?: number; rec?: NetRecord; id?: string; allow?: boolean }, sender, reply) => {
  if (m?.type === "net" && m.rec) return void recordNet(sender.tab?.id, m.rec);
  // only the confirmation window may answer (content scripts message the worker too)
  if (m?.type === "cookieAnswer") return void (sender.url?.startsWith(chrome.runtime.getURL("confirm.html")) && cookieAnswer(String(m.id), m.allow === true));
```

- [ ] **Step 5: Daemon — session cookies in the headless context**

In `daemon/src/headless.ts` replace
```ts
import { EXTENSION_ID } from "@scraper61/shared";
```
with
```ts
import { EXTENSION_ID, type SessionCookie } from "@scraper61/shared";
```
replace
```ts
/** Chromium with the scraper61 extension, paired via pair.html; closes itself after an idle period. */
```
with
```ts
const SAME_SITE = { no_restriction: "None", lax: "Lax", strict: "Strict", unspecified: "Lax" } as const;
/** A Chrome cookie as a Playwright session cookie: no expiry, so Chromium keeps it in memory and never writes it to the profile. */
export const toPlaywrightCookie = (c: SessionCookie) => ({
  name: c.name,
  value: c.value,
  domain: c.domain,
  path: c.path,
  secure: c.secure || c.sameSite === "no_restriction",
  httpOnly: c.httpOnly,
  sameSite: SAME_SITE[c.sameSite] ?? "Lax",
  expires: -1,
});

/** Chromium with the scraper61 extension, paired via pair.html; closes itself after an idle period. */
```
and replace
```ts
    close,
  };
}
```
with
```ts
    /** use_session: the user's cookies for one run, in memory only (see toPlaywrightCookie). */
    async addCookies(cookies: SessionCookie[]) {
      if (!ctx) throw new Error("the headless browser is not running");
      await ctx.addCookies(cookies.map(toPlaywrightCookie));
    },
    /** Drops domain's (and its subdomains') cookies from the context after the run. */
    async clearCookies(domain: string) {
      await ctx?.clearCookies({ domain: new RegExp(`(^|\\.)${domain.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) });
    },
    close,
  };
}
```

In `daemon/src/daemon.ts` replace
```ts
  const deps: Deps = {
    cfg,
    store,
    hub,
```
with
```ts
  const deps: Deps = {
    cfg,
    store,
    hub,
    session: { add: (c) => headless.addCookies(c), clear: (domain) => headless.clearCookies(domain) },
```

In `daemon/src/schemas.ts` replace
```ts
  clean: z.boolean().optional().describe("drop empty and duplicate columns (default true)"),
```
with
```ts
  clean: z.boolean().optional().describe("drop empty and duplicate columns (default true)"),
  use_session: useSession,
```
replace
```ts
const recipeId = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/, "a recipe id from list_recipes");
```
with
```ts
const recipeId = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/, "a recipe id from list_recipes");
const useSession = z
  .boolean()
  .optional()
  .describe("headless runs: borrow the user's logged-in session for this site from their Chrome (the user is asked to allow it; the cookies stay in memory for this run)");
```
and replace
```ts
  urls: z.array(httpUrl).min(1).max(5000).optional().describe("replace the recipe's start.urls for this run (details recipes)"),
  browser,
  wait_seconds: waitSeconds,
};
```
with
```ts
  urls: z.array(httpUrl).min(1).max(5000).optional().describe("replace the recipe's start.urls for this run (details recipes)"),
  browser,
  use_session: useSession,
  wait_seconds: waitSeconds,
};
```

In `daemon/src/api.ts` replace
```ts
import { clean, DEFAULT_OPTIONS, type CleanOptions, type DetailsAction, type Endpoint, type Recipe, type RemoteJob, type RemoteStatus, type Row } from "@scraper61/shared";
```
with
```ts
import { clean, DEFAULT_OPTIONS, type CleanOptions, type DetailsAction, type Endpoint, type Recipe, type RemoteJob, type RemoteStatus, type Row, type SessionCookie } from "@scraper61/shared";
```
replace
```ts
  /** set by the daemon: re-schedules a recipe after save/delete */
  scheduler?: { sync(id: string, r?: Recipe): void };
};
```
with
```ts
  /** set by the daemon: re-schedules a recipe after save/delete */
  scheduler?: { sync(id: string, r?: Recipe): void };
  /** set by the daemon: in-memory session cookies for the headless browser (use_session) */
  session?: { add(cookies: SessionCookie[]): Promise<void>; clear(domain: string): Promise<void> };
};
```
replace
```ts
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
```
with
```ts
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const NO_SESSION = 'use_session borrows cookies from the user\'s Chrome with scraper61 connected (side panel → DAEMON) — none is connected; or run with browser: "chrome"';
const jobUrl = (job: RemoteJob) => (job.mode === "details" ? job.urls[0] : job.url);
const SLD = /^(co|com|net|org|gov|edu|ac|or|ne|go)$/;

/** ponytail: the registrable domain without the Public Suffix List — the last two labels, three after a co.uk-style suffix. */
export function registrableDomain(host: string): string {
  if (!host.includes(".") || /^[\d.]+$/.test(host)) return host;
  const parts = host.split(".");
  return parts.slice(parts.length > 2 && parts.at(-1)!.length === 2 && SLD.test(parts.at(-2)!) ? -3 : -2).join(".");
}

/**
 * use_session for a headless run: the connected Chrome asks the user, then hands over the site's cookies. They go into the
 * headless context in memory only (never SQLite, files or logs). Returns the cleanup that drops them after the run.
 */
async function useSession(d: Deps, url: string): Promise<() => Promise<void>> {
  const chrome = d.hub.pick("chrome");
  const session = d.session;
  if (!chrome || !session) throw new Error(NO_SESSION);
  const domain = registrableDomain(new URL(url).hostname);
  const r = await d.hub.request<{ granted: boolean; cookies?: SessionCookie[] }>(chrome, { type: "cookies", domain }, 150_000);
  if (!r.granted) throw new Error(`the user did not allow using the ${domain} session (or did not answer within 2 minutes)`);
  await session.add(r.cookies ?? []);
  return () => session.clear(domain);
}
```
replace
```ts
  const conn = await d.instance(a.browser ?? "auto");
  return waitView(d, startRun(d, conn, job, a, { cleaning: a.clean === false ? false : undefined }), a.wait_seconds);
```
with
```ts
  const conn = await d.instance(a.browser ?? "auto");
  const cleanup = a.use_session && conn.kind === "headless" ? await useSession(d, jobUrl(job)) : undefined;
  return waitView(d, startRun(d, conn, job, a, { cleaning: a.clean === false ? false : undefined, after: cleanup }), a.wait_seconds);
```
replace
```ts
/** One run of r (run_recipe, the scheduler). A recipe that needs a session runs in the user's Chrome. */
export async function launchRecipe(d: Deps, r: Recipe, o: { urls?: string[]; browser?: Browser } = {}): Promise<Started> {
  const job = recipeToJob(r, o.urls);
  const conn = await d.instance(r.requiresSession ? "chrome" : (o.browser ?? r.browser ?? "auto"));
  const spec = { mode: r.mode, recipe: r.name, ...(job.mode === "details" ? { urls: job.urls } : { url: job.url }) };
  return startRun(d, conn, job, spec, { cleaning: r.cleaning, recipeId: r.id, after: (runId) => deliverSinks(d, runId, r) });
}
```
with
```ts
/**
 * One run of r (run_recipe, the scheduler). A recipe that needs a session runs in the user's Chrome, or, when told to run
 * headless, with the user's cookies for the site (use_session: the user is asked).
 */
export async function launchRecipe(d: Deps, r: Recipe, o: { urls?: string[]; browser?: Browser; useSession?: boolean } = {}): Promise<Started> {
  const job = recipeToJob(r, o.urls);
  const browser = o.browser ?? r.browser ?? "auto";
  const conn = await d.instance(r.requiresSession && browser !== "headless" ? "chrome" : browser);
  const cleanup = (o.useSession || r.requiresSession) && conn.kind === "headless" ? await useSession(d, jobUrl(job)) : undefined;
  const spec = { mode: r.mode, recipe: r.name, ...(job.mode === "details" ? { urls: job.urls } : { url: job.url }) };
  const after = async (runId: string) => {
    await cleanup?.();
    await deliverSinks(d, runId, r);
  };
  return startRun(d, conn, job, spec, { cleaning: r.cleaning, recipeId: r.id, after });
}
```
and replace
```ts
  return waitView(d, await launchRecipe(d, recipe, { urls: a.urls, browser: a.browser }), a.wait_seconds);
```
with
```ts
  return waitView(d, await launchRecipe(d, recipe, { urls: a.urls, browser: a.browser, useSession: a.use_session }), a.wait_seconds);
```

- [ ] **Step 6: Run the tests**

Run: `npm test && npm run typecheck && npm run build`
Expected: PASS; `extension/dist` contains `confirm.html` and `confirm.js`.

Manual check:
1. Reload the extension and pair Chrome. Log in to a site.
2. Call: `curl -s -X POST http://127.0.0.1:7878/api/scrape -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{"url":"https://<site>/account","browser":"headless","use_session":true,"pagination":{"method":"none"}}'`
3. Expected: a small "Allow the headless scraper to use your <site> session?" window opens in Chrome, and Chrome asks for the cookies permission the first time. **Allow once** → the run completes with logged-in content.
4. **Deny** → `the user did not allow …`.
5. `grep -r SECRET ~/.scraper61` (any cookie value) finds nothing.

- [ ] **Step 7: Commit**

```bash
git add shared/src/protocol.ts extension/src extension/static extension/build.mjs extension/test/cookies.test.ts extension/test/identity.test.ts daemon/src daemon/test/api.test.ts daemon/test/headless.test.ts
git commit -m "feat: use_session — the user allows, Chrome hands a site's cookies to the headless run (memory only)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 20: Headless proxy from `config.json`

**Files:**
- Modify: `daemon/src/config.ts`, `daemon/src/headless.ts`
- Test: `daemon/test/config.test.ts`, `daemon/test/headless.test.ts`

- [ ] **Step 1: Write the failing tests**

In `daemon/test/config.test.ts` replace
```ts
  it("names what is wrong without echoing secrets", () => {
```
with
```ts
  it("reads the headless proxy", () => {
    const home = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    const proxy = { server: "http://p.test:3128", username: "u", password: "pw" };
    writeFileSync(join(home, "config.json"), JSON.stringify({ headless: { proxy } }));
    expect(loadFileConfig(home)).toEqual({ sinks: {}, proxy });
    writeFileSync(join(home, "config.json"), JSON.stringify({ headless: { proxy: { server: "p.test:3128" } } }));
    expect(() => loadFileConfig(home)).toThrow(/headless\.proxy\.server/);
  });

  it("names what is wrong without echoing secrets", () => {
```

In `daemon/test/headless.test.ts` replace
```ts
import { toPlaywrightCookie } from "../src/headless";
```
with
```ts
import { launchOptions, toPlaywrightCookie } from "../src/headless";
```
and replace the end of the file
```ts
    expect(toPlaywrightCookie({ name: "b", value: "v", domain: "s.test", path: "/x", secure: true, httpOnly: false, sameSite: "unspecified" }).sameSite).toBe("Lax");
  });
});
```
with
```ts
    expect(toPlaywrightCookie({ name: "b", value: "v", domain: "s.test", path: "/x", secure: true, httpOnly: false, sameSite: "unspecified" }).sameSite).toBe("Lax");
  });

  it("passes the config.json proxy to Chromium", () => {
    const cfg = { home: "/h", port: 1, token: "t", extensionDir: "/ext" };
    expect(launchOptions(cfg)).not.toHaveProperty("proxy");
    const proxy = { server: "socks5://p.test:1080", username: "u", password: "pw" };
    expect(launchOptions({ ...cfg, proxy }).proxy).toEqual(proxy);
  });
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `npm test -- daemon/test/config.test.ts daemon/test/headless.test.ts`
Expected: FAIL — `headless` is an unrecognized key in config.json; `launchOptions` is not exported.

- [ ] **Step 3: Implement**

In `daemon/src/config.ts` replace
```ts
const fileConfig = z.object({ sinks: z.record(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), sinkDef).default({}) }).strict();

/** sinks come from config.json, which only the daemon reads (loadFileConfig): `token` and `stop` never fail on a bad config. */
export type Config = { home: string; port: number; token: string; extensionDir: string; sinks?: Record<string, SinkDef> };
```
with
```ts
const proxy = z
  .object({
    server: z.string().regex(/^(https?|socks5):\/\/[^\s/]+$/, "server: http://host:port, https://host:port or socks5://host:port"),
    username: z.string().optional(),
    password: z.string().optional(),
  })
  .strict();
export type ProxyConfig = z.infer<typeof proxy>;
const fileConfig = z
  .object({
    sinks: z.record(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), sinkDef).default({}),
    headless: z.object({ proxy: proxy.optional() }).strict().default({}),
  })
  .strict();

/** sinks and proxy come from config.json, which only the daemon reads (loadFileConfig): `token` and `stop` never fail on a bad config. */
export type Config = { home: string; port: number; token: string; extensionDir: string; sinks?: Record<string, SinkDef>; proxy?: ProxyConfig };
```
replace
```ts
/** ~/.scraper61/config.json (optional, kept 0600): named sinks. They hold secrets, so errors name keys, never values. */
export function loadFileConfig(home: string): Pick<Config, "sinks"> {
```
with
```ts
/** ~/.scraper61/config.json (optional, kept 0600): named sinks and the headless proxy. They hold secrets, so errors name keys, never values. */
export function loadFileConfig(home: string): Pick<Config, "sinks" | "proxy"> {
```
and replace
```ts
  return { sinks: r.data.sinks };
```
with
```ts
  return { sinks: r.data.sinks, proxy: r.data.headless.proxy };
```

In `daemon/src/headless.ts` replace
```ts
/** Chromium with the scraper61 extension, paired via pair.html; closes itself after an idle period. */
```
with
```ts
/**
 * Playwright options for the headless profile. The proxy (config.json headless.proxy) is read when the daemon starts, so
 * changing it needs `scraper61 stop`. Chromium sends loopback (the daemon's WebSocket) around the proxy.
 */
export function launchOptions(cfg: Config) {
  return {
    channel: "chromium", // full Chromium in new headless mode: the headless shell cannot load extensions
    headless: true,
    chromiumSandbox: true,
    args: [`--disable-extensions-except=${cfg.extensionDir}`, `--load-extension=${cfg.extensionDir}`],
    ...(cfg.proxy ? { proxy: cfg.proxy } : {}),
  };
}

/** Chromium with the scraper61 extension, paired via pair.html; closes itself after an idle period. */
```
and replace
```ts
    const c = await chromium.launchPersistentContext(join(cfg.home, "headless-profile"), {
      channel: "chromium", // full Chromium in new headless mode: the headless shell cannot load extensions
      headless: true,
      chromiumSandbox: true,
      args: [`--disable-extensions-except=${cfg.extensionDir}`, `--load-extension=${cfg.extensionDir}`],
    });
```
with
```ts
    const c = await chromium.launchPersistentContext(join(cfg.home, "headless-profile"), launchOptions(cfg));
```

- [ ] **Step 4: Run the tests**

Run: `npm test -- daemon/test && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add daemon/src/config.ts daemon/src/headless.ts daemon/test/config.test.ts daemon/test/headless.test.ts
git commit -m "feat(daemon): headless proxy from config.json (applied at launch)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 21: End-to-end — capture_api + api mode, discover_urls (sitemap, crawl)

**Files:**
- Modify: `daemon/e2e/fixtures.ts`, `daemon/e2e/mcp.e2e.test.ts`

- [ ] **Step 1: Fixtures — a JSON-API page and sitemaps**

In `daemon/e2e/fixtures.ts` replace
```ts
  if (path === "/catalog") return page("Catalog", `<div class="grid">${(state.v === 1 ? [1, 2, 3, 4] : [2, 3, 4, 5]).map(priced).join("")}</div>`);
```
with
```ts
  if (path === "/catalog") return page("Catalog", `<div class="grid">${(state.v === 1 ? [1, 2, 3, 4] : [2, 3, 4, 5]).map(priced).join("")}</div>`);
  // an SPA: page 1 by fetch, the next pages by XHR (responseType json) on scroll — capture_api / mode "api"
  if (path === "/spa")
    return page(
      "SPA",
      `<div id="out"></div><script>let n=1,busy=false;const out=document.getElementById("out");` +
        `const render=d=>{for(const it of d.data.items)out.insertAdjacentHTML("beforeend","<p>"+it.name+"</p>")};` +
        `fetch("/api/items?page=1").then(r=>r.json()).then(render);` +
        `addEventListener("scroll",()=>{if(busy||n>=3)return;busy=true;const x=new XMLHttpRequest();x.open("GET","/api/items?page="+(++n));` +
        `x.responseType="json";x.onload=()=>{render(x.response);busy=false};x.send()})</script>`,
    );
```
replace
```ts
export type Hook = { headers: IncomingHttpHeaders; body: string };
```
with
```ts
/** Non-HTML routes as [content-type, body]: the SPA's JSON API, robots.txt and sitemaps. */
function data(path: string, query: URLSearchParams, base: string): [string, string] | null {
  if (path === "/api/items") {
    const n = Math.min(3, Math.max(1, Number(query.get("page")) || 1));
    const items = range(4 * n - 3, 4 * n).map((i) => ({ id: i, name: `Item ${i}`, price: 10 + i, meta: { sku: `SKU-${i}` } }));
    return ["application/json", JSON.stringify({ data: { items }, page: n })];
  }
  const xml = (s: string): [string, string] => ["application/xml", `<?xml version="1.0" encoding="UTF-8"?>${s}`];
  const urlset = (urls: string[]) => xml(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${u}</loc></url>`).join("")}</urlset>`);
  if (path === "/robots.txt") return ["text/plain", `User-agent: *\nAllow: /\nSitemap: ${base}/sitemap_index.xml\n`];
  if (path === "/sitemap_index.xml")
    return xml(
      `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>${base}/sitemap-products.xml</loc></sitemap>` +
        `<sitemap><loc>${base}/sitemap-pages.xml</loc></sitemap></sitemapindex>`,
    );
  if (path === "/sitemap-products.xml") return urlset(range(1, 12).map((i) => `${base}/product/${i}`));
  if (path === "/sitemap-pages.xml") return urlset(["/list", "/scroll", "/more"].map((p) => `${base}${p}`));
  return null;
}

export type Hook = { headers: IncomingHttpHeaders; body: string };
```
and replace
```ts
    const html = route(u.pathname, u.searchParams);
```
with
```ts
    const d = data(u.pathname, u.searchParams, `http://${req.headers.host}`);
    if (d) return void res.writeHead(200, { "content-type": d[0] }).end(d[1]);
    const html = route(u.pathname, u.searchParams);
```

- [ ] **Step 2: Tests**

In `daemon/e2e/mcp.e2e.test.ts` replace
```ts
    expect(tools.map((t) => t.name).sort()).toEqual([
      "cancel_run",
      "delete_recipe",
      "detect_lists",
      "diff_runs",
```
with
```ts
    expect(tools.map((t) => t.name).sort()).toEqual([
      "cancel_run",
      "capture_api",
      "delete_recipe",
      "detect_lists",
      "diff_runs",
      "discover_urls",
```
and append at the end of the file:
```ts

describe("capture and discovery over MCP (headless)", () => {
  it("captures a page's JSON API and scrapes it in api mode", async () => {
    const c = await call("capture_api", { url: `${base}/spa`, actions: [{ type: "scroll" }], browser: "headless" });
    expect(c.endpoints[0]).toMatchObject({ url_pattern: `${base}/api/items`, method: "GET", count: 2, items_path: "$.data.items", item_count: 4 });
    const ep = c.endpoints[0];
    const r = await call("scrape", {
      mode: "api",
      url: `${base}/spa`,
      api: { url_pattern: ep.url_pattern, items_path: ep.items_path },
      pagination: { method: "scroll", max_pages: 3 },
      browser: "headless",
    });
    expect(r).toMatchObject({ status: "completed", row_count: 12 });
    expect(r.rows[0]).toMatchObject({ id: "1", name: "Item 1", "meta.sku": "SKU-1" });
  });

  it("discovers URLs from the sitemap index", async () => {
    const r = await call("discover_urls", { url: `${base}/list`, source: "sitemap", pattern: "/product/" });
    expect(r).toMatchObject({ count: 12, tree: { "/product": 12 } });
    expect(r.sitemaps).toEqual([`${base}/sitemap_index.xml`, `${base}/sitemap-products.xml`, `${base}/sitemap-pages.xml`]);
  });

  it("discovers URLs by crawling same-origin links", async () => {
    // depth 2 from list page 1: products 1–4 (linked from it) and 5–8 (from list page 2, opened at depth 1)
    const r = await call("discover_urls", { url: `${base}/list?page=1`, source: "crawl", depth: 2, pattern: "/product/\\d+$", browser: "headless", wait_seconds: 120 });
    expect(r).toMatchObject({ status: "completed", count: 8, tree: { "/product": 8 } });
  });
});
```

- [ ] **Step 3: Run**

Run: `npm run test:e2e`
Expected: every e2e test passes (Phase 2, recipes, capture and discovery).

If one fails, check the stage first:
- **Capture:** in a headed run (`SCRAPER61_HEADLESS_IDLE_MS` unchanged; temporarily set `headless: false` in `launchOptions`), open the SPA's service-worker console and check for `net` messages.
- **Crawl:** `get_run` on the returned run_id shows each discovered URL with its depth.

- [ ] **Step 4: Commit**

```bash
git add daemon/e2e
git commit -m "test(e2e): capture_api + api mode on an SPA (fetch + XHR), discover_urls sitemap index and crawl" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 22: Docs, versions, spec notes (Milestone B checkpoint)

**Files:**
- Modify: `README.md`, `docs/superpowers/specs/2026-10-19-scraper61-design.md`, `extension/static/manifest.json`, `daemon/package.json`

- [ ] **Step 1: Versions**

In `extension/static/manifest.json` and in `daemon/package.json` replace
```json
  "version": "0.2.0",
```
with
```json
  "version": "0.3.0",
```

- [ ] **Step 2: README**

In `README.md` replace
```markdown
Tools: `detect_lists`, `scrape` (list + pagination or detail pages), `get_run`, `list_runs`, `cancel_run`, `export_run`. The MCP server starts the daemon (`127.0.0.1:7878`) when needed.
```
with
```markdown
Tools:
- **scraping:** `detect_lists`, `scrape` (list + pagination, detail pages, or a page's JSON API), `get_run`, `list_runs`, `cancel_run`, `export_run`
- **discovery:** `capture_api`, `discover_urls`
- **recipes:** `save_recipe`, `list_recipes`, `get_recipe`, `run_recipe`, `delete_recipe`, `import_recipe`, `diff_runs`

The MCP server starts the daemon (`127.0.0.1:7878`) when needed.
```
replace
```markdown
`node daemon/dist/cli.mjs stop` stops the daemon. Data lives in `~/.scraper61` (SQLite + exports).
```
with
````markdown
`node daemon/dist/cli.mjs stop` stops the daemon. Data lives in `~/.scraper61` (SQLite + exports).

## Recipes, schedules and sinks

A recipe is a saved extraction that the daemon can run again: now (`run_recipe`, or **Run now** in the side panel's RECIPES tab) or on a cron schedule.
- **From the side panel:** after picking a list or fields, **Save as recipe** stores it in the daemon. Without a daemon it downloads a `.recipe.json` file.
- **From an agent:** `save_recipe` takes the `item` from `detect_lists`.
- **Imports:** recipe files from Ultimate Web Scraper (list extractor, page extractor) import via `import_recipe` or RECIPES → Import.

`diff_runs` compares a recipe's last two runs by its `key` column (added, removed and changed rows).

Sinks receive a recipe run's rows when the run ends. Secrets never go into recipes. Named sinks live in `~/.scraper61/config.json`, which is kept at mode 0600 and read when the daemon starts:

```json
{
  "sinks": {
    "warehouse": { "type": "postgres", "url": "postgres://user:pass@localhost/db", "table": "public.items" },
    "hook": { "type": "webhook", "url": "https://example.com/hook", "secret": "…" },
    "sheet": { "type": "sheets", "serviceAccountFile": "/abs/path/key.json", "spreadsheetId": "…", "sheet": "Sheet1" }
  },
  "headless": { "proxy": { "server": "http://proxy.example:3128", "username": "…", "password": "…" } }
}
```

A recipe names its sinks (`"sinks": ["warehouse", {"type": "csv"}]`):
- Inline sinks can only be files (`csv`, `json`, `jsonl`, `xlsx`, `sqlite`), written to `~/.scraper61/exports/`.
- Webhooks are POSTed in batches of ≤ 500 rows. With a secret, the header `x-scraper61-signature: sha256=HMAC(secret, body)` is added.
- Postgres auto-creates the table: `id, run_id, idx, data JSONB, scraped_at`.

A failed delivery shows up as `sink_errors` on the run. `export_run {run_id, sink}` delivers again.

## API capture and URL discovery

- `capture_api {url, actions?}` lists the JSON endpoints a page calls. Then `scrape {mode: "api", url, api: {url_pattern, items_path}, pagination}` turns those responses into rows. Use this for SPAs.
- `discover_urls {url, source: "sitemap" | "crawl", pattern?}` returns a site's URLs:
  - `sitemap` reads robots.txt and the sitemaps.
  - `crawl` follows same-origin links in the browser, up to 2 hops and 500 URLs.

## Logged-in sites and proxies

- `browser: "chrome"` runs in your own Chrome, with its sessions.
- For a headless run on a logged-in site, pass `use_session: true`, or save the recipe with `requiresSession`. Your Chrome then asks: "Allow the headless scraper to use your example.com session?" With **Allow once**, the cookies for that site go to the daemon. They are kept in memory for that run only and never written to disk.
- A proxy applies to headless runs only (`headless.proxy` in `config.json`). After changing it, run `node daemon/dist/cli.mjs stop`; the next MCP call starts the daemon again.
````
and replace
```markdown
- Cleaning removes empty rows, empty columns and duplicate columns. It keeps constant and sparse columns.
```
with
```markdown
- Cleaning removes empty rows, empty columns and duplicate columns. It keeps constant and sparse columns.
- `capture_api` hooks every tab of the captured site for the few seconds the capture runs (only the capture tab's responses are kept).
- `use_session` picks the site's cookies by its registrable domain, found with a heuristic (no Public Suffix List).
- The Google Sheets sink writes the header row once. Later runs follow that header and drop new columns.
```

- [ ] **Step 3: Spec notes**

In `docs/superpowers/specs/2026-10-19-scraper61-design.md` replace
```markdown
`LOAD_MORE` methods `event` and `bulk_extraction` produce an import error. They are not supported in v1.
```
with
```markdown
`LOAD_MORE` methods `event` and `bulk_extraction` produce an import error. They are not supported in v1.

### 4.3 Phase 3 implementation notes

- Implemented modes: `list`, `details`, `api`. `start` has `urls` only. `urlsFrom`, `start.sitemap`, per-recipe `proxy` and `unblocker` are not implemented; use `discover_urls` plus `run_recipe {urls}` instead.
- A list recipe is either picked (`list` with full SelectorSets plus `pagination.next`) or agent-style (`item`/`candidate` re-detect the list, optional CSS `fields`, `pagination.method: "auto"`). `list.item` may be omitted (legacy imports): the container's most common child signature is then used.
- `sinks` are names of sinks in `~/.scraper61/config.json` (0600) or inline secret-free file sinks. A recipe never holds a secret.
- Recipes are validated by zod in the daemon (`shared` holds the TS types). The legacy importer lives in the daemon. Legacy `EXTRACT_PAGES_EMAIL`, `EXTRACT_PAGES_TEXT`, `EXTRACT_PAGES_GOOGLE_MAPS` and `EXTRACT_PAGES` element steps are import errors until Phase 4.
- Every recipe run, scheduled or `run_recipe`, delivers to the recipe's sinks. A scheduled run that cannot start (it needs a session and no Chrome is connected) is recorded as `failed` with `skipped: …`.
- `discover_urls source:"crawl"` is a run (job mode `crawl`). `source:"sitemap"` is fetched by the daemon (≤ 50 files, 10 MB and 10 s each).
- `use_session` cookies are added to the headless context as session cookies (no expiry), so Chromium never writes them to the profile, and are cleared when the run ends.
```
replace
```markdown
d→ext  capture { reqId, url, actions? }  ext→d reply { … endpoints[] }           (capture_api, later phase)
d→ext  cookies { reqId, domain }    ext→d  reply { … granted, cookies? }          (later phase)
```
with
```markdown
d→ext  capture { reqId, url, actions }   ext→d reply { … endpoints[] }           (capture_api)
d→ext  cookies { reqId, domain }    ext→d  reply { … granted, cookies? }          (use_session; the user confirms in an extension window)
```
replace
```markdown
| `proxy.ts` | Headless only: `proxy: {server, username?, password?}` per recipe or as a global default. |
```
with
```markdown
| `proxy` | Headless only: `headless.proxy {server, username?, password?}` in `~/.scraper61/config.json`, applied when Chromium launches (restart the daemon to change it). No per-recipe or per-run proxy. |
```
and replace
```markdown
| `diff_runs` | `run_a`, `run_b` (or `recipe_id` = last two runs) | added / removed / changed |
```
with
```markdown
| `diff_runs` | `run_a`, `run_b` (or `recipe_id` = last two completed runs), `key?`, `limit?` | counts + added / removed / changed (field-level from → to) |
```

- [ ] **Step 4: Milestone B checkpoint — everything green**

Run: `npm test && npm run typecheck && npm run build && npm run test:e2e`
Expected: all unit tests pass, typecheck exits 0, both builds succeed, every e2e test passes.

Manual check in the user's Chrome (Phase-2 setup):
1. RECIPES: Save, Run now, the schedule toggle, Delete and Import (scraper61 and Ultimate Web Scraper files) work.
2. `capture_api` on a real SPA (for example a product search page) lists an endpoint with an `items_path`, and `scrape mode:"api"` returns rows.
3. `use_session` shows the confirmation window and works as in Task 19.

- [ ] **Step 5: Commit**

```bash
git add README.md docs/superpowers/specs/2026-10-19-scraper61-design.md extension/static/manifest.json daemon/package.json
git commit -m "docs: recipes, sinks, capture, discovery, sessions and proxy; spec phase-3 notes; v0.3.0" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

**Checkpoint B:** Phase 3 is complete.

---

## Coverage vs spec §11 phase 3 and the controller's decisions

| Item | Task |
|---|---|
| `Recipe` type in shared, zod in the daemon, recipes table | 1, 4, 3 |
| List recipes: picked list + picked next (a), agent item/candidate + CSS fields + pagination auto (b); `RemoteJob.list`, `pagination.next` | 1, 2, 4 |
| `save_recipe`, `list_recipes`, `get_recipe`, `run_recipe`, `delete_recipe` | 6 |
| `import_recipe` (scraper61 + legacy v1, §4.2 mapping, unsupported parts listed) | 5, 6 |
| `diff_runs` (key, added/removed/changed, field-level, recipe's last two runs) | 7 |
| Side panel RECIPES tab over HTTP with the bearer token; Save as recipe (daemon or .recipe.json download) | 11 |
| Scheduler (croner): auto browser, requiresSession → skipped run, no overlap, sinks after each run | 10, 8 |
| Sinks: config.json named sinks (0600), inline secret-free files, sqlite in exports, webhook batches + HMAC signature | 8 |
| Sinks: postgres (pg, JSONB, parameterized, auto-create), sheets (JWT RS256 via node:crypto, values:append) | 9 |
| Sink failures → `sink_errors`, rows kept; `export_run {sink}` re-delivers | 8 |
| `capture_api` (MAIN-world hook registered for the host while capturing, ≤ 1 MB, ≤ 200, grouped endpoints, items_path) | 13, 14, 15, 16 |
| `scrape mode:"api"` (+ api recipes) | 15, 16 |
| `discover_urls` sitemap (robots + /sitemap.xml + indexes, limits, http(s)) and crawl (BFS, depth ≤ 2, max ≤ 500, pattern) | 17, 18 |
| Cookie transfer with user confirmation, optional `cookies` permission, never persisted | 19 |
| Headless proxy from config.json, restart to change | 20 |
| E2E: recipes, legacy, diff, file + webhook sinks, scheduler | 12 |
| E2E: capture_api + api, discover sitemap + crawl | 21 |
| Unit with fakes: pg client, sheets token/append server, cookie confirmation | 9, 19 |
| Docs | 22 |

## Self-review notes

- **Placeholder scan:** every step has the full code, or exact old → new snippets copied from the current files and from earlier tasks' code. No TODO/TBD.
- **Type and name consistency:**
  - `Recipe`, `RecipeList`, `SinkRef`, `RemotePagination.next/delays`, `RemoteJob` modes `list/details/api/crawl`, `CaptureAction`, `Endpoint`, `SessionCookie` (shared).
  - `recipeObject`/`recipeSchema`/`recipeToJob` (recipe.ts); `importLegacy` (legacy.ts); `diffRows` (diff.ts).
  - `deliver`/`deliverAll`/`slug`/`toPostgres`/`toSheets`/`SinkTarget` (sinks.ts); `sinkDef`/`SinkDef`/`loadFileConfig`/`ProxyConfig` (config.ts); `createScheduler` (scheduler.ts); `sitemapUrls`/`pathTree`/`fetchText` (sitemap.ts).
  - `hub.request`/`Req` (hub.ts); `launchOptions`/`toPlaywrightCookie`/`addCookies`/`clearCookies` (headless.ts).
  - `startRun`/`waitView`/`launchRecipe`/`runScheduled`/`registrableDomain` (api.ts).
  - Extension: `concreteList`, `pagingFor`/`cssSet`, `paginate`, `withCapture`/`captureRemote`/`runApi`/`recordNet`/`clearStaleCaptures`, `runCrawl`, `askCookies`/`cookieAnswer`, `installNetHook`/`NET_TAG`, `pathTemplate`/`findItemsPath`/`flatten`/`apiRows`/`summarize`, `daemonCall`/`daemonConnected`/`downloadRecipe`, `SaveRecipe`/`RecipeDraft`, `RecipesView`.
  - These names are used identically across tasks.
- **Snippet chain:** later tasks edit `api.ts`, `schemas.ts`, `mcp.ts`, `remote.ts`, `protocol.ts`, `config.ts` and `headless.ts` against the text that earlier tasks of this plan leave there (the Task 6 `api.ts`, the Task 2 `remote.ts`, the Task 8 `config.ts`), so tasks must run in order.
- **Security:**
  - http(s)-only URLs are enforced at every boundary: zod `httpUrl`, `assertHttp` before tabs and capture registrations, sitemap fetches, webhook URLs, the token_uri.
  - Secrets live only in `config.json`: strict inline sinks, and config errors never echo values.
  - Exports stay confined: `writeExport` "wx", the sqlite symlink refusal, slugged names.
  - Cookies are confirmed by the user, use an optional permission, stay in memory as session cookies, are cleared after the run, and are absent from the stored spec. The confirmation answer is accepted only from `confirm.html`.
  - The panel sends the token only after the bridge has verified the daemon.
