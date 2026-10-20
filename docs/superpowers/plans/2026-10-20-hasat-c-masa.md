# Hasat Milestone C Implementation Plan — Hasat masası

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the Hasat masası — a full-page extension app (`masa.html`) with Çalıştırmalar (panel and daemon runs in one list), the run view (the data grid moved out of the table page, restyled, editable for panel runs, read-only for daemon runs, with a diff summary under recipe runs), Tarifler (schedules in words, next runs, run history with diffs), Bağlantılar and Ayarlar — and move the panel's recipes, connection and settings views into it, keeping `npm test`, `npm run typecheck` and `npm run build` green after every commit.

**Architecture:** The masa is one React page routed by the URL hash (`ui/masa/route.ts`, pure). Panel runs come from IndexedDB (`db.ts`, unchanged storage), daemon runs and recipes from the daemon's HTTP API through the existing `daemonCall` (an extension page with the `<all_urls>` host permission is exempt from CORS; verified in Chrome 155 against a scratch daemon). Pure, tested modules carry the logic — `route.ts`, `cron.ts` (cron → words), `runs.ts` (both stores → one list, source, filters, diff text) — and thin components render it: `RunList`, `RunView` (+ `DiffSummary`), `Recipes`, `RecipePage`, `Connections`, `Settings`, `App` (header, search, nav). The grid lives in `ui/grid/` (`DataGrid` is presentational: the owner loads rows and saves edits; `ExportMenu`). The daemon gains only what the masa needs: `list_runs` paging (`offset`/`limit`/`total`, §6.4) with a recipe filter and each run's `source`/`finished_at`/recipe name (also in `get_run`), next fire times on recipes, and an HTTP-only `daemon_info` (sink names and types, proxy set). The service worker's pairing accepts any of our pages (a masa tab has `sender.tab`), still never a content script.

**Tech Stack:** React 18 + plain CSS (`theme.css` tokens and kit from milestone B, `masa.css` for the masa), esbuild, TypeScript 5, Vitest 2 (jsdom; render tests with `react-dom/client` + `act` through `extension/test/render.tsx`; `fake-indexeddb`), `@tanstack/react-virtual` (grid), `xlsx` (Excel export), croner (daemon only: next runs), Node 22+ `node:sqlite` (daemon store), real Chrome over CDP for the final check.

Spec: [docs/superpowers/specs/2026-10-19-hasat-redesign-design.md](../specs/2026-10-19-hasat-redesign-design.md) §6 (masa, `list_runs` paging §6.4), the rest of §7 (`ui/masa/`, `ui/grid/`, hash routing, `table.html` redirect), §8, §9 for C. Builds on [milestone B](2026-10-20-hasat-b-panel.md) and its hand-off notes.

---

## Decisions where the spec was open

| Question | Decision | Why |
|---|---|---|
| Run sources (Panel / MCP / Tarif / Zamanlama) | Panel = IndexedDB. Daemon runs: no `recipe_id` → MCP (scrape, discover_urls — agents and HTTP calls); `run_recipe` → Tarif; the scheduler → Zamanlama, recorded as `scheduled: true` in the run's stored spec. `list_runs` and `get_run` return `source`. Runs from before this change (no flag) read as Tarif. | The only information missing was "scheduled or on request"; one field in the stored spec, no schema change. |
| Paging and merge of the run list | Daemon runs 50 per page with "Daha fazla yükle (N kaldı)" from `total`; all panel runs; one list newest first. MCP's `list_runs {}` still returns the newest 20. | §6.4. ponytail: older panel runs show between loaded daemon pages only; loading more fills in. |
| Next run times | Computed in the daemon with croner (`next_run` on `list_recipes`, `next_runs` ×3 on `get_recipe`). | croner is already a daemon dependency and runs the schedules — the same parser decides; nothing new in the extension bundle. |
| Cron in words | `masa/cron.ts`: every minute / N minutes / hour / N hours, daily, weekdays, weekends, named weekdays, a day of the month (Intl for times and day names); anything else shows the raw cron. 6-field crons with seconds 0 are read like 5-field ones. | Covers what people type; lists of hours (`0 8,18 * * *`) fall back to raw (marked `ponytail:`). |
| Previous run for the diff | `list_runs {recipe_id}` + the first completed run after this one, then `diff_runs {run_a, run_b}`. | `diff_runs {recipe_id}` only compares the *last* two runs; the run view can show any run. No new daemon API. |
| Sinks list without secrets | `daemon_info` (HTTP only, `PAGE_TOOLS`): `{ sinks: [{ name, type }], proxy: boolean }`; a test checks that no URL, secret, key path, spreadsheet id or proxy address leaks. | §6.3; not an MCP tool, so the skill's tool list is unchanged. |
| "Tarif yap" in the run view | Panel runs keep the tool's recipe draft (`TableMeta.recipe`, written by the panel's `RunStep` when a run ends); the masa offers "Tarif yap" (the panel's `SaveRecipe`) for runs that have one. Daemon recipe runs get "Tarife git"; MCP runs none (an agent saves recipes with `save_recipe`). | A run's rows say nothing about selectors or pagination; only the tool knows them. Panel runs from before C have no draft and no button. |
| Delete | Panel runs only (two clicks, like recipes). Daemon runs are read only. | Spec §6.1. |
| Running runs | Panel runs refresh every 2 s with "Durdur" (the old table list's Cancel); daemon runs refresh every 3 s. | Keeps the old table page's ability; a running panel run is not editable (the job's final write would overwrite edits), as before. |
| Header search | Reads panel runs, daemon runs (200) and recipes when it gets focus; up to six of each, as links; Esc closes. | Spec §6: "search"; no search API needed. |
| The panel's "Diğer" | Removed (Task 13); the daemon dot opens the masa's Bağlantılar; "Masa", "Masada aç", recent runs and "Tümü" open masa routes. | Spec §5.1, B hand-off. |
| `pairFromPage` | Accepts a sender whose URL starts with `chrome.runtime.getURL("")` and whose `origin` (when given) is the extension's, tab or not. | B hand-off; content scripts carry the page's URL and origin. |
| Rows of a daemon run | Fetched in pages of 500 until `next_offset` is null; export runs client-side on those rows (same code as panel runs). | One export path; `export_run` writes files into `~/.hasat/exports`, not a download. |

### Found in passing (fixed in Task 2)

The daemon looked HTTP tools up with `TOOLS[name]`: with a valid token, `POST /api/constructor` reached `Object` and answered the whole `Deps` object (token, config) as JSON. Only a token holder could do it, but the lookup now takes own keys only (a test covers `constructor`, `__proto__`).

## Before you start: environment and gotchas

- **Safety:** run every npm/node command with a scratch `HOME` and `TMPDIR` (the daemon migrates `~/.scraper61` → `~/.hasat` on start) and never use your real Chrome profile. Define once per shell:

  ```bash
  SP=<your scratch dir>; mkdir -p $SP/home $SP/tmp
  PWB=$HOME/Library/Caches/ms-playwright   # the real Playwright browser cache (read only); a fake HOME hides it
  safe() { HOME=$SP/home TMPDIR=$SP/tmp PLAYWRIGHT_BROWSERS_PATH=$PWB npm_config_update_notifier=false "$@"; }
  ```

  `git` runs with your normal `HOME`; `npm`, `npx` and `node` go through `safe`. Shells with an output-rewriting hook (rtk) summarise test output: use `safe rtk proxy npx vitest run …` to see it raw, `rtk proxy git …` for raw git.
- **Case-insensitive file system (macOS):** `masa/runs.ts` (the model) must never get a sibling `Runs.tsx` — `import "./Runs"` would load the model ("Element type is invalid"). The list component is `RunList.tsx`.
- **zsh:** `$t:e…` is a history modifier (`"c-$t:extension/…"` breaks) and `|` in `${p%%|*}` is a pattern; write `${t}` and keep loops with such expansions in bash scripts (as Task 15 does).
- **Render tests** follow milestone B: `extension/test/render.tsx` (`render`, `click`, `key`, `byText`), `setLang("tr")` in `beforeEach`, `chrome` and `fetch` stubbed with `vi.stubGlobal`. A daemon call is `fetch("http://127.0.0.1:<port>/api/<tool>")` after `chrome.runtime.sendMessage({type:"bridgeStatus"})` answers `connected`. Components that render `Settings` need `chrome.runtime.getManifest` in the stub (About). The grid's virtualizer needs `Element.prototype.clientHeight` mocked in jsdom.
- **Dictionaries:** each task appends its keys to `en.ts` (before `} as const;`) and `tr.ts` (before the closing `};`); `tr.ts` is typed `Record<Key, string>`, so a missing Turkish key is a type error, and the i18n test checks equal keys, non-empty values and the same `{variables}`. Data (column names, rows, daemon errors) is never translated.
- **Real-Chrome check (Task 15):** Chrome ≥ 137 loads unpacked extensions only over `--remote-debugging-pipe` (milestone B's `launchB.mjs`). After rebuilding `dist`, relaunch Chrome (the same scratch profile keeps IndexedDB; never `chrome.runtime.reload()`). The masa talks to a scratch daemon (`HASAT_HOME` in the scratch dir, port 7979).

## File structure

| File | Responsibility | Task |
|---|---|---|
| `daemon/src/schemas.ts`, `daemon/src/store.ts` | `list_runs` args (`offset`, `limit` ≤ 200, `recipe_id`); paged `listRuns`, `countRuns` | 1 |
| `daemon/src/api.ts` | run `summary` (source, finished_at, recipe_name) for `list_runs`/`get_run`; scheduled flag (1); `next_run(s)`, `daemon_info`, `PAGE_TOOLS` (2); hint texts (14) | 1, 2, 14 |
| `daemon/src/mcp.ts` | `list_runs` description | 1 |
| `daemon/src/server.ts` | own-key tool lookup, `PAGE_TOOLS` | 2 |
| `daemon/src/daemon.ts`, `daemon/src/native.ts`, `skill/SKILL.md`, `README.md` | hints point at the masa | 14 |
| `extension/src/sw/bridge.ts` | `fromOurPage`, `pairFromPage` | 3 |
| `extension/src/ui/masa/route.ts` | hash routes, `sectionOf`, `fromTablePage` | 4 |
| `extension/src/ui/i18n/index.ts` | `clock`, `weekday`, `andList` | 5 |
| `extension/src/ui/masa/cron.ts` | `cronWords` | 5 |
| `extension/src/ui/masa/runs.ts` | `RunItem`, `fromPanel`, `fromDaemon`, `mergeRuns`, `filterRuns`, `diffSummary` (6), `previousCompleted` (9) | 6, 9 |
| `shared/src/export.ts`, `extension/src/core/export.ts` | `toJSONL` | 7 |
| `extension/src/ui/icons.tsx` | runs, search, copy, chevron, up, down | 7 |
| `extension/src/ui/grid/DataGrid.tsx`, `extension/src/ui/grid/ExportMenu.tsx` | the grid (from `table/TableView.tsx`), "Dışa aktar ▾" | 7 |
| `extension/static/masa.css` | grid (7), run view (8), diff (9), lists (10), shell (11), recipe (12), settings (13) | 7–13 |
| `extension/src/db.ts`, `extension/src/ui/sidepanel/{RunStep,SaveRecipe}.tsx` | `RecipeDraft` on `TableMeta`; the panel keeps it on a finished run | 8 |
| `extension/src/ui/daemon.ts`, `extension/src/ui/sidepanel/Header.tsx` | `useBridgeStatus` (nullable) moves to `ui/daemon.ts` | 8, 13 |
| `extension/src/ui/masa/RunView.tsx` | run view, `NeedDaemon` | 8, 9 |
| `extension/src/ui/masa/DiffSummary.tsx` | `diffWithPrevious`, `DiffSummary` | 9 |
| `extension/src/ui/masa/RunList.tsx` | Çalıştırmalar | 10 |
| `extension/static/masa.html`, `extension/src/ui/masa/{main.tsx,App.tsx,table.ts}`, `extension/build.mjs`, `extension/static/table.html` | the page, shell, search, nav; `table.html` redirect | 11 |
| `extension/src/ui/shared.ts`, `extension/src/ui/sidepanel/Home.tsx` | `openMasa(route?)` | 11 |
| `extension/src/ui/table/*` | removed (`TableView` in 8, `main`/`TableList` in 11) | 8, 11 |
| `extension/src/ui/masa/Recipes.tsx` (from `sidepanel/RecipesView.tsx`), `RecipePage.tsx` | Tarifler, recipe page | 12 |
| `extension/src/ui/masa/Connections.tsx` (from `sidepanel/DaemonView.tsx`), `Settings.tsx` (from `sidepanel/SettingsView.tsx`) | Bağlantılar, Ayarlar + About | 13 |
| `extension/src/ui/sidepanel/App.tsx`, `extension/static/sidepanel.css` | the panel without Diğer | 12, 13 |
| `extension/test/{route,cron,runs}.test.ts`, `{grid,runview,diffsummary,runslist,masaapp,recipes,masasettings}.test.tsx` | tests | 4–13 |

---

### Task 1: Daemon: `list_runs` paging, recipe filter, source and finish time (§6.4)

**Files:**
- Modify: `daemon/src/api.ts`
- Modify: `daemon/src/mcp.ts`
- Modify: `daemon/src/schemas.ts`
- Modify: `daemon/src/store.ts`
- Modify: `daemon/test/api.test.ts`

`list_runs` takes `offset` (default 0), `limit` (default 20, max 200) and an optional `recipe_id`, and answers `{ total, runs }`. Each run says where it came from (`source`: `mcp` without a recipe, `recipe` for `run_recipe`, `schedule` for the scheduler — recorded as `scheduled: true` in the run's stored spec), when it finished and its recipe's name. `get_run` returns the same summary plus its rows (the masa's run view needs the title, source and times of a run it opens by URL). MCP's defaults are unchanged: `list_runs {}` is still the newest 20.

- [ ] **Step 1: Write the failing tests**

- [ ] Edit `daemon/test/api.test.ts`:

Replace:

```ts
    expect(runs[0]).toMatchObject({ mode: "details", url: "https://a.test/1", url_count: 2 });
  });

  it("cancel_run asks the browser to stop and returns the run", async () => {
    const d = deps([], 0);
    const r = await scrape(d, { url: "https://a.test", wait_seconds: 0 });
```

with:

```ts
    expect(runs[0]).toMatchObject({ mode: "details", url: "https://a.test/1", url_count: 2 });
  });

  it("pages with offset/limit (default 20, at most 200), says the total and filters by recipe", () => {
    const d = deps([]);
    for (let i = 0; i < 23; i++) d.store.createRun(`r${i}`, "headless", JSON.stringify({ mode: "list" }), i % 2 ? "rcp_x" : null);
    const first = listRuns(d, {});
    expect(first.total).toBe(23);
    expect(first.runs).toHaveLength(20);
    expect(first.runs[0].run_id).toBe("r22");
    expect(listRuns(d, { offset: 20 }).runs.map((r) => r.run_id)).toEqual(["r2", "r1", "r0"]);
    expect(listRuns(d, { limit: 200 }).runs).toHaveLength(23);
    expect(() => listRuns(d, { limit: 201 })).toThrow();
    expect(listRuns(d, { recipe_id: "rcp_x", limit: 3 })).toMatchObject({ total: 11, runs: [{ run_id: "r21" }, { run_id: "r19" }, { run_id: "r17" }] });
  });

  it("says where a run came from (mcp, recipe, schedule), its recipe and when it finished", async () => {
    const d = deps([{ type: "done", status: "completed" }]);
    await scrape(d, { url: "https://a.test/list" });
    const { recipe } = saveRecipe(d, listRecipe);
    const asked = await runRecipe(d, { id: recipe.id });
    await runScheduled(d, recipe.id);
    const { runs } = listRuns(d, {});
    expect(runs.map((r) => r.source)).toEqual(["schedule", "recipe", "mcp"]);
    expect(runs[1]).toMatchObject({ run_id: asked.run_id, recipe_name: "Laptops", finished_at: expect.stringMatching(/^\d{4}-/) });
    expect(runs[2].recipe_name).toBeUndefined();
    expect(getRun(d, { run_id: asked.run_id })).toMatchObject({ ...runs[1], browser: "headless", rows: [] }); // get_run: the same summary, plus rows
  });

  it("cancel_run asks the browser to stop and returns the run", async () => {
    const d = deps([], 0);
    const r = await scrape(d, { url: "https://a.test", wait_seconds: 0 });
```


- [ ] **Step 2: Run them and watch them fail**

```bash
safe npx vitest run daemon/test/api.test.ts
```

Expected: FAIL — `expected undefined to be 23` (no `total`) and `expected [ undefined, … ] to deeply equal [ 'schedule', 'recipe', 'mcp' ]`.

- [ ] **Step 3: Implement**

- [ ] Edit `daemon/src/api.ts`:

Replace:

```ts
import { recipeSchema, recipeToJob } from "./recipe";
import { deliver, deliverAll, namedSink, slug, type SinkTarget } from "./sinks";
import { pathTree, sitemapUrls } from "./sitemap";
import { captureArgs, detectArgs, diffArgs, discoverArgs, exportArgs, getRunArgs, importArgs, recipeIdArgs, runIdArgs, runRecipeArgs, scrapeArgs, type ScrapeArgs } from "./schemas";
import type { Store } from "./store";

type Browser = "auto" | "chrome" | "headless";
export type Deps = {
```

with:

```ts
import { recipeSchema, recipeToJob } from "./recipe";
import { deliver, deliverAll, namedSink, slug, type SinkTarget } from "./sinks";
import { pathTree, sitemapUrls } from "./sitemap";
import { captureArgs, detectArgs, diffArgs, discoverArgs, exportArgs, getRunArgs, importArgs, listRunsArgs, recipeIdArgs, runIdArgs, runRecipeArgs, scrapeArgs, type ScrapeArgs } from "./schemas";
import type { RunRecord, Store } from "./store";

type Browser = "auto" | "chrome" | "headless";
export type Deps = {
```

Replace:

```ts
  return view(d, s.runId, 0, 20);
}

function view(d: Deps, runId: string, offset: number, limit: number) {
  const r = d.store.getRun(runId);
  if (!r) throw new Error(`unknown run_id ${runId}`);
  const rowCount = r.status === "running" ? d.store.countRows(runId) : r.row_count;
  const rows: Row[] = [];
  let bytes = 0;
  let truncated: true | undefined;
```

with:

```ts
  return view(d, s.runId, 0, 20);
}

type RunSpec = { mode?: string; url?: string; urls?: string[]; recipe?: string; scheduled?: boolean };

/** Where a run came from: a recipe's schedule, a recipe run on request (run_recipe), or an agent's / API call (scrape, discover_urls). */
export const runSource = (r: Pick<RunRecord, "recipe_id" | "spec">): "schedule" | "recipe" | "mcp" =>
  !r.recipe_id ? "mcp" : (JSON.parse(r.spec) as RunSpec).scheduled ? "schedule" : "recipe";

/** What list_runs says about a run (get_run says the same, plus rows). */
function summary(d: Deps, r: RunRecord) {
  const spec = JSON.parse(r.spec) as RunSpec;
  return {
    run_id: r.id,
    status: r.status,
    source: runSource(r),
    row_count: r.status === "running" ? d.store.countRows(r.id) : r.row_count,
    started_at: new Date(r.started_at).toISOString(),
    finished_at: r.finished_at ? new Date(r.finished_at).toISOString() : undefined,
    mode: spec.mode ?? "list",
    url: spec.url ?? spec.urls?.[0],
    url_count: spec.urls?.length,
    recipe_id: r.recipe_id ?? undefined,
    recipe_name: r.recipe_id ? spec.recipe : undefined,
  };
}

function view(d: Deps, runId: string, offset: number, limit: number) {
  const r = d.store.getRun(runId);
  if (!r) throw new Error(`unknown run_id ${runId}`);
  const s = summary(d, r);
  const rows: Row[] = [];
  let bytes = 0;
  let truncated: true | undefined;
```

Replace:

```ts
    }
    rows.push(row);
  }
  const mode = (JSON.parse(r.spec) as { mode?: string }).mode ?? "list";
  const empty = rowCount === 0 && r.status !== "running" && r.status !== "cancelled";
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
    hint: empty ? HINTS[mode] : undefined,
  };
}
```

with:

```ts
    }
    rows.push(row);
  }
  const empty = s.row_count === 0 && r.status !== "running" && r.status !== "cancelled";
  return {
    ...s,
    browser: r.browser,
    error: r.error ?? undefined,
    sink_errors: r.sink_errors ? (JSON.parse(r.sink_errors) as string[]) : undefined,
    progress: progress.get(runId),
    columns: [...new Set(rows.flatMap((x) => Object.keys(x)))],
    rows,
    next_offset: offset + rows.length < s.row_count ? offset + rows.length : null,
    truncated,
    hint: empty ? HINTS[s.mode] : undefined,
  };
}
```

Replace:

```ts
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
```

with:

```ts
  return { run_id: a.run_id, format: a.format, path, rows: rows.length };
}

/** Runs newest first, a page at a time (offset/limit, total): an agent recovers a run_id it lost; the masa lists them all. */
export function listRuns(d: Deps, raw: unknown) {
  const a = listRunsArgs.parse(raw);
  return { total: d.store.countRuns(a.recipe_id), runs: d.store.listRuns(a.limit, a.offset, a.recipe_id).map((r) => summary(d, r)) };
}

/** Asks the browser running it to stop; the run ends as cancelled (rows so far are kept). */
```

Replace:

```ts
 * One run of r (run_recipe, the scheduler). A recipe that needs a session runs in the user's Chrome, or, when told to run
 * headless, with the user's cookies for the site (use_session: the user is asked).
 */
export async function launchRecipe(d: Deps, r: Recipe, o: { urls?: string[]; browser?: Browser; useSession?: boolean } = {}): Promise<Started> {
  const job = recipeToJob(r, o.urls);
  const browser = o.browser ?? r.browser ?? "auto";
  const conn = await d.instance(r.requiresSession && browser !== "headless" ? "chrome" : browser);
  const cleanup = (o.useSession || r.requiresSession) && conn.kind === "headless" ? await useSession(d, jobUrl(job)) : undefined;
  const spec = { mode: r.mode, recipe: r.name, ...("urls" in job ? { urls: job.urls } : { url: job.url }) };
  return startWithSession(d, conn, job, spec, { cleaning: defaultCleaning(r.mode, r.cleaning), recipeId: r.id, after: (runId) => deliverSinks(d, runId, r) }, cleanup);
}
```

with:

```ts
 * One run of r (run_recipe, the scheduler). A recipe that needs a session runs in the user's Chrome, or, when told to run
 * headless, with the user's cookies for the site (use_session: the user is asked).
 */
export async function launchRecipe(d: Deps, r: Recipe, o: { urls?: string[]; browser?: Browser; useSession?: boolean; scheduled?: boolean } = {}): Promise<Started> {
  const job = recipeToJob(r, o.urls);
  const browser = o.browser ?? r.browser ?? "auto";
  const conn = await d.instance(r.requiresSession && browser !== "headless" ? "chrome" : browser);
  const cleanup = (o.useSession || r.requiresSession) && conn.kind === "headless" ? await useSession(d, jobUrl(job)) : undefined;
  const spec = { mode: r.mode, recipe: r.name, ...(o.scheduled ? { scheduled: true } : {}), ...("urls" in job ? { urls: job.urls } : { url: job.url }) };
  return startWithSession(d, conn, job, spec, { cleaning: defaultCleaning(r.mode, r.cleaning), recipeId: r.id, after: (runId) => deliverSinks(d, runId, r) }, cleanup);
}
```

Replace:

```ts
  const last = d.store.recipeRuns(r.id, 1)[0];
  if (last?.status === "failed" && last.browser === "none" && last.error === error) return d.store.finishRun(last.id, "failed", error);
  const runId = randomUUID();
  d.store.createRun(runId, "none", JSON.stringify({ mode: r.mode, recipe: r.name, url: r.start.urls?.[0] }), r.id);
  d.store.finishRun(runId, "failed", error);
}
```

with:

```ts
  const last = d.store.recipeRuns(r.id, 1)[0];
  if (last?.status === "failed" && last.browser === "none" && last.error === error) return d.store.finishRun(last.id, "failed", error);
  const runId = randomUUID();
  d.store.createRun(runId, "none", JSON.stringify({ mode: r.mode, recipe: r.name, scheduled: true, url: r.start.urls?.[0] }), r.id);
  d.store.finishRun(runId, "failed", error);
}
```

Replace:

```ts
  if (skip && !d.hub.pick("chrome")) return notStarted(d, r, skip);
  let started: Started;
  try {
    started = await launchRecipe(d, r);
  } catch (e) {
    return notStarted(d, r, errorText(e));
  }
```

with:

```ts
  if (skip && !d.hub.pick("chrome")) return notStarted(d, r, skip);
  let started: Started;
  try {
    started = await launchRecipe(d, r, { scheduled: true });
  } catch (e) {
    return notStarted(d, r, errorText(e));
  }
```


- [ ] Edit `daemon/src/mcp.ts`:

Replace:

```ts
    getRunShape,
    (a) => call("get_run", a),
  );
  server.tool("list_runs", "The latest 20 runs, newest first: run_id, status, row_count, started_at, mode and url. Use it to find a run_id again.", listRunsShape, (a) => call("list_runs", a));
  server.tool("cancel_run", "Stop a running run. It ends as cancelled and keeps the rows collected so far; poll get_run for the final status.", runIdShape, (a) => call("cancel_run", a));
  server.tool(
    "export_run",
```

with:

```ts
    getRunShape,
    (a) => call("get_run", a),
  );
  server.tool(
    "list_runs",
    "Runs newest first, 20 at a time: run_id, status, source (mcp, recipe, schedule), row_count, started_at, finished_at, mode, url and the recipe. offset/limit page through them (limit ≤ 200), total says how many there are; recipe_id lists one recipe's runs. Use it to find a run_id again.",
    listRunsShape,
    (a) => call("list_runs", a),
  );
  server.tool("cancel_run", "Stop a running run. It ends as cancelled and keeps the rows collected so far; poll get_run for the final status.", runIdShape, (a) => call("cancel_run", a));
  server.tool(
    "export_run",
```


- [ ] Edit `daemon/src/schemas.ts`:

Replace:

```ts
  template: z.string().min(1).max(200).optional().describe('images_dir: file names, e.g. "{index}-{alt}" — {any column}, {index}, {name} (the URL\'s file name), {host}'),
};
export const runIdShape = { run_id: z.string().uuid() };
export const listRunsShape = {};
export const recipeIdShape = { id: recipeId };
export const runRecipeShape = {
  id: recipeId,
```

with:

```ts
  template: z.string().min(1).max(200).optional().describe('images_dir: file names, e.g. "{index}-{alt}" — {any column}, {index}, {name} (the URL\'s file name), {host}'),
};
export const runIdShape = { run_id: z.string().uuid() };
export const listRunsShape = {
  offset: z.number().int().min(0).default(0).describe("skip this many of the newest runs (paging)"),
  limit: z.number().int().min(1).max(200).default(20).describe("runs per page (default 20, max 200)"),
  recipe_id: recipeId.optional().describe("only this recipe's runs"),
};
export const recipeIdShape = { id: recipeId };
export const runRecipeShape = {
  id: recipeId,
```

Replace:

```ts
export const getRunArgs = z.object(getRunShape);
export const exportArgs = z.object(exportShape);
export const runIdArgs = z.object(runIdShape);
export type ScrapeArgs = z.infer<typeof scrapeArgs>;
```

with:

```ts
export const getRunArgs = z.object(getRunShape);
export const exportArgs = z.object(exportShape);
export const runIdArgs = z.object(runIdShape);
export const listRunsArgs = z.object(listRunsShape);
export type ScrapeArgs = z.infer<typeof scrapeArgs>;
```


- [ ] Edit `daemon/src/store.ts`:

Replace:

```ts
    getRun(id: string): RunRecord | undefined {
      return db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as unknown as RunRecord | undefined;
    },
    listRuns(limit: number): RunRecord[] {
      return db.prepare("SELECT * FROM runs ORDER BY started_at DESC, rowid DESC LIMIT ?").all(limit) as unknown as RunRecord[];
    },
    /** A recipe's runs, newest first, optionally of one status. */
    recipeRuns(recipeId: string, limit: number, status?: RunStatus): RunRecord[] {
```

with:

```ts
    getRun(id: string): RunRecord | undefined {
      return db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as unknown as RunRecord | undefined;
    },
    /** Newest first, a page at a time; recipeId = only that recipe's runs. */
    listRuns(limit: number, offset = 0, recipeId?: string): RunRecord[] {
      const [where, args] = recipeId ? ["WHERE recipe_id = ?", [recipeId]] : ["", []];
      return db.prepare(`SELECT * FROM runs ${where} ORDER BY started_at DESC, rowid DESC LIMIT ? OFFSET ?`).all(...args, limit, offset) as unknown as RunRecord[];
    },
    countRuns(recipeId?: string): number {
      const [where, args] = recipeId ? ["WHERE recipe_id = ?", [recipeId]] : ["", []];
      return Number((db.prepare(`SELECT count(*) AS n FROM runs ${where}`).get(...args) as { n: number }).n);
    },
    /** A recipe's runs, newest first, optionally of one status. */
    recipeRuns(recipeId: string, limit: number, status?: RunStatus): RunRecord[] {
```


- [ ] **Step 4: Run the tests again**

```bash
safe npx vitest run daemon/test/api.test.ts
```

Expected: PASS (every test in these files).

- [ ] **Step 5: All gates**

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

Expected: `Tests  448 passed (448)`, typecheck and build clean.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat(daemon): list_runs pages (offset, limit ≤ 200, total), filters by recipe and says each run's source and finish; get_run shares the summary" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Daemon: next fire times on recipes, `daemon_info` for Bağlantılar

**Files:**
- Modify: `daemon/src/api.ts`
- Modify: `daemon/src/server.ts`
- Modify: `daemon/test/api.test.ts`
- Modify: `daemon/test/server.test.ts`

`list_recipes` gains `next_run` and `get_recipe` gains `next_runs` (three ISO times) for an enabled schedule, computed with croner in the daemon (it is already a daemon dependency; a `Cron` without a callback schedules nothing). `daemon_info` answers `{ sinks: [{ name, type }], proxy: boolean }` — never a URL, secret, key path or proxy address. It is an HTTP-only call for the masa (`PAGE_TOOLS`), not an MCP tool, so the skill test ("SKILL.md names every MCP tool") stays as it is. Found in passing: the server looked tools up with `TOOLS[name]`, so an authorized `POST /api/constructor` reached `Object` and answered the whole `Deps` (token, config) as JSON; the lookup now takes own keys only.

- [ ] **Step 1: Write the failing tests**

- [ ] Edit `daemon/test/api.test.ts`:

Replace:

```ts
import {
  cancelRun,
  captureApi,
  deleteRecipe,
  diffRuns,
  discoverUrls,
```

with:

```ts
import {
  cancelRun,
  captureApi,
  daemonInfo,
  deleteRecipe,
  diffRuns,
  discoverUrls,
```

Replace:

```ts
    expect(() => getRecipe(d, { id: recipe.id })).toThrow(/unknown recipe id/);
  });

  it("import_recipe saves our format and converts legacy files", () => {
    const d = deps([]);
    expect(importRecipe(d, { json: JSON.stringify({ kind: "hasat/recipe", schemaVersion: 1, ...listRecipe }) }).recipe).toMatchObject({ name: "Laptops", item: "div.card" });
```

with:

```ts
    expect(() => getRecipe(d, { id: recipe.id })).toThrow(/unknown recipe id/);
  });

  it("list_recipes and get_recipe give the next fire times of an enabled schedule", () => {
    const d = deps([]);
    const { recipe } = saveRecipe(d, { ...listRecipe, schedule: { cron: "0 8 * * *", enabled: true } });
    const { next_runs } = getRecipe(d, { id: recipe.id });
    expect(next_runs).toHaveLength(3);
    for (const iso of next_runs) expect(new Date(iso)).toSatisfy((t: Date) => t.getHours() === 8 && t.getMinutes() === 0 && t.getTime() > Date.now());
    expect(new Date(next_runs[1]).getTime() - new Date(next_runs[0]).getTime()).toBeGreaterThanOrEqual(23 * 3600_000);
    expect(listRecipes(d, {}).recipes[0].next_run).toBe(next_runs[0]);
    saveRecipe(d, { ...recipe, schedule: { cron: "0 8 * * *", enabled: false } });
    expect(getRecipe(d, { id: recipe.id }).next_runs).toEqual([]);
    expect(listRecipes(d, {}).recipes[0].next_run).toBeUndefined();
  });

  it("import_recipe saves our format and converts legacy files", () => {
    const d = deps([]);
    expect(importRecipe(d, { json: JSON.stringify({ kind: "hasat/recipe", schemaVersion: 1, ...listRecipe }) }).recipe).toMatchObject({ name: "Laptops", item: "div.card" });
```

Replace:

```ts
  });
});

describe("scheduled runs", () => {
  it("record a skipped run when the recipe needs a session and no Chrome is connected", async () => {
    const d = deps([]);
```

with:

```ts
  });
});

describe("daemon_info", () => {
  it("names the sinks and their types and says whether a proxy is set — no URL, secret or path", () => {
    const d = deps([]);
    d.cfg.sinks = {
      hook: { type: "webhook", url: "https://hooks.test/SECRET-path", secret: "whsec_SECRET" },
      db: { type: "postgres", url: "postgres://u:SECRET@db.test/x", table: "rows" },
      gs: { type: "sheets", serviceAccountFile: "/keys/SECRET.json", spreadsheetId: "abcdefghijk", sheet: "S" },
      files: { type: "csv" },
    };
    d.cfg.proxy = { server: "http://proxy.test:8080", username: "bob", password: "SECRET" };
    const info = daemonInfo(d, {});
    expect(info).toEqual({
      sinks: [
        { name: "hook", type: "webhook" },
        { name: "db", type: "postgres" },
        { name: "gs", type: "sheets" },
        { name: "files", type: "csv" },
      ],
      proxy: true,
    });
    expect(JSON.stringify(info)).not.toMatch(/SECRET|hooks\.test|db\.test|proxy\.test|bob|keys|abcdefghijk/);
    expect(daemonInfo(deps([]), {})).toEqual({ sinks: [], proxy: false });
  });
});

describe("scheduled runs", () => {
  it("record a skipped run when the recipe needs a session and no Chrome is connected", async () => {
    const d = deps([]);
```


- [ ] Edit `daemon/test/server.test.ts`:

Replace:

```ts
    }
    expect((await fetch(url("/api/nope"), { method: "POST", headers: auth })).status).toBe(404);
  });
});
```

with:

```ts
    }
    expect((await fetch(url("/api/nope"), { method: "POST", headers: auth })).status).toBe(404);
  });

  it("answers the masa's daemon_info; only real tool names reach a handler", async () => {
    const r = await fetch(url("/api/daemon_info"), { method: "POST", headers: auth });
    expect(await r.json()).toEqual({ sinks: [], proxy: false });
    for (const name of ["constructor", "__proto__", "hasownproperty"]) expect((await fetch(url(`/api/${name}`), { method: "POST", headers: auth })).status, name).toBe(404);
  });
});
```


- [ ] **Step 2: Run them and watch them fail**

```bash
safe npx vitest run daemon/test/api.test.ts daemon/test/server.test.ts
```

Expected: FAIL — `daemonInfo is not a function`, `next_runs` undefined, and `/api/daemon_info` answers 404 while `/api/constructor` answers 200.

- [ ] **Step 3: Implement**

- [ ] Edit `daemon/src/api.ts`:

Replace:

```ts
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { clean, DEFAULT_CONTACTS, DEFAULT_OPTIONS, DEFAULT_SHOPIFY, DEFAULT_TEXT, type CleanOptions, type DetailsAction, type Endpoint, type Recipe, type RemoteJob, type RemoteStatus, type Row, type SessionCookie } from "@hasat/shared";
import type { Config } from "./config";
import { diffRows } from "./diff";
```

with:

```ts
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { Cron } from "croner";
import { clean, DEFAULT_CONTACTS, DEFAULT_OPTIONS, DEFAULT_SHOPIFY, DEFAULT_TEXT, type CleanOptions, type DetailsAction, type Endpoint, type Recipe, type RemoteJob, type RemoteStatus, type Row, type SessionCookie } from "@hasat/shared";
import type { Config } from "./config";
import { diffRows } from "./diff";
```

Replace:

```ts
  return { recipe, warnings };
}

export function listRecipes(d: Deps, _raw: unknown) {
  return {
    recipes: d.store.listRecipes().map((r) => {
```

with:

```ts
  return { recipe, warnings };
}

/** The next n fire times of an enabled schedule (ISO); none when it is off. A pattern croner cannot read gives none. */
function nextRuns(s: Recipe["schedule"], n: number): string[] {
  try {
    return s?.enabled ? new Cron(s.cron).nextRuns(n).map((t) => t.toISOString()) : []; // no callback: nothing is scheduled
  } catch {
    return [];
  }
}

export function listRecipes(d: Deps, _raw: unknown) {
  return {
    recipes: d.store.listRecipes().map((r) => {
```

Replace:

```ts
        url_count: r.start.urls?.length,
        key: r.key,
        schedule: r.schedule,
        sinks: r.sinks,
        last_run: last && { run_id: last.id, status: last.status, row_count: last.row_count, started_at: new Date(last.started_at).toISOString() },
      };
```

with:

```ts
        url_count: r.start.urls?.length,
        key: r.key,
        schedule: r.schedule,
        next_run: nextRuns(r.schedule, 1)[0],
        sinks: r.sinks,
        last_run: last && { run_id: last.id, status: last.status, row_count: last.row_count, started_at: new Date(last.started_at).toISOString() },
      };
```

Replace:

```ts
  const a = recipeIdArgs.parse(raw);
  const recipe = d.store.getRecipe(a.id);
  if (!recipe) throw new Error(`unknown recipe id ${a.id} — list_recipes shows the saved ones`);
  return { recipe };
}

/** Its runs are kept. */
```

with:

```ts
  const a = recipeIdArgs.parse(raw);
  const recipe = d.store.getRecipe(a.id);
  if (!recipe) throw new Error(`unknown recipe id ${a.id} — list_recipes shows the saved ones`);
  return { recipe, next_runs: nextRuns(recipe.schedule, 3) };
}

/** Its runs are kept. */
```

Replace:

```ts
  };
}

export const TOOLS: Record<string, (d: Deps, raw: unknown) => unknown> = {
  capture_api: captureApi,
  diff_runs: diffRuns,
```

with:

```ts
  };
}

/** The masa's Bağlantılar: sink names and types, whether a headless proxy is set — never a URL, secret or path. */
export function daemonInfo(d: Deps, _raw: unknown) {
  return { sinks: Object.entries(d.cfg.sinks ?? {}).map(([name, s]) => ({ name, type: s.type })), proxy: !!d.cfg.proxy };
}

export const TOOLS: Record<string, (d: Deps, raw: unknown) => unknown> = {
  capture_api: captureApi,
  diff_runs: diffRuns,
```

Replace:

```ts
  import_recipe: importRecipe,
  run_recipe: runRecipe,
};
```

with:

```ts
  import_recipe: importRecipe,
  run_recipe: runRecipe,
};

/** HTTP-only calls for the masa (not MCP tools). */
export const PAGE_TOOLS: Record<string, (d: Deps, raw: unknown) => unknown> = { daemon_info: daemonInfo };
```


- [ ] Edit `daemon/src/server.ts`:

Replace:

```ts
import { WebSocketServer } from "ws";
import { z } from "zod";
import { EXTENSION_ID, type ToDaemon } from "@hasat/shared";
import { TOOLS, type Deps } from "./api";

const MAX_BODY = 10 * 1024 * 1024;
```

with:

```ts
import { WebSocketServer } from "ws";
import { z } from "zod";
import { EXTENSION_ID, type ToDaemon } from "@hasat/shared";
import { PAGE_TOOLS, TOOLS, type Deps } from "./api";

const MAX_BODY = 10 * 1024 * 1024;
```

Replace:

```ts
        json(res, 200, { ok: true });
        return void setImmediate(onShutdown);
      }
      const tool = TOOLS[m[1]];
      if (!tool) return json(res, 404, { error: `unknown tool ${m[1]}` });
      try {
        const raw = await readBody(req);
```

with:

```ts
        json(res, 200, { ok: true });
        return void setImmediate(onShutdown);
      }
      // own keys only: "constructor" and friends must not reach Object's
      const tool = Object.hasOwn(TOOLS, m[1]) ? TOOLS[m[1]] : Object.hasOwn(PAGE_TOOLS, m[1]) ? PAGE_TOOLS[m[1]] : undefined;
      if (!tool) return json(res, 404, { error: `unknown tool ${m[1]}` });
      try {
        const raw = await readBody(req);
```


- [ ] **Step 4: Run the tests again**

```bash
safe npx vitest run daemon/test/api.test.ts daemon/test/server.test.ts
```

Expected: PASS (every test in these files).

- [ ] **Step 5: All gates**

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

Expected: `Tests  451 passed (451)`, typecheck and build clean.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat(daemon): next fire times on recipes; daemon_info (sink names and types, proxy set) for the masa; only own tool names reach a handler" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Service worker: "Otomatik eşleştir" from a masa tab

**Files:**
- Modify: `extension/src/sw/bridge.ts`
- Modify: `extension/test/bridge.test.ts`

Milestone B's hand-off: `pairFromPage` refused any sender with `sender.tab`, and a masa page is an extension page in a tab. The check becomes "one of our own pages": `sender.url` starts with `chrome.runtime.getURL("")` and, when Chrome gives it, `sender.origin` is the extension's origin. A content script carries the web page's URL and origin (never ours), so it is still refused; `web_accessible_resources` stays unset, so no web page can frame an extension page either.

- [ ] **Step 1: Write the failing tests**

- [ ] Edit `extension/test/bridge.test.ts`:

Replace:

```ts
    expect(local.daemonToken).toBe(NEW);
  });

  it("Pair automatically: only from an extension page, and it clears a stale rejection", async () => {
    const b = await boot({ daemonToken: TOKEN }, async () => ({ token: TOKEN, port: 7878 }));
    FakeWS.all[0].onclose?.({ code: 4401 });
    await tick();
    expect(b.bridgeStatus()).toBe("unauthorized");
    native.mockClear();
    for (const sender of [{ tab: { id: 1 }, url: "https://evil.test/" }, { tab: { id: 1 }, url: "chrome-extension://ext/sidepanel.html" }, {}])
      expect(await b.pairFromPage(sender as chrome.runtime.MessageSender)).toBe(false);
    expect(native).not.toHaveBeenCalled();
    expect(await b.pairFromPage({ url: "chrome-extension://ext/sidepanel.html" })).toBe(true);
    await tick();
    expect(b.bridgeStatus()).toBe("connecting");
    expect(FakeWS.all.length).toBe(2);
  });

  it("ignores a malformed answer", async () => {
```

with:

```ts
    expect(local.daemonToken).toBe(NEW);
  });

  it("Pair automatically: only from our pages (side panel, masa tab), never a content script; it clears a stale rejection", async () => {
    const b = await boot({ daemonToken: TOKEN }, async () => ({ token: TOKEN, port: 7878 }));
    FakeWS.all[0].onclose?.({ code: 4401 });
    await tick();
    expect(b.bridgeStatus()).toBe("unauthorized");
    native.mockClear();
    const refused = [
      { tab: { id: 1 }, url: "https://evil.test/", origin: "https://evil.test" }, // a content script
      { tab: { id: 1 }, url: "https://evil.test/#chrome-extension://ext/", origin: "https://evil.test" },
      { url: "chrome-extension://other/masa.html", origin: "chrome-extension://other" },
      { url: "chrome-extension://ext/masa.html", origin: "https://evil.test" },
      {},
    ];
    for (const sender of refused) expect(await b.pairFromPage(sender as chrome.runtime.MessageSender), JSON.stringify(sender)).toBe(false);
    expect(native).not.toHaveBeenCalled();
    expect(await b.pairFromPage({ url: "chrome-extension://ext/sidepanel.html", origin: "chrome-extension://ext" })).toBe(true);
    await tick();
    expect(b.bridgeStatus()).toBe("connecting");
    expect(FakeWS.all.length).toBe(2);
    // the masa is an extension page in a tab
    expect(await b.pairFromPage({ tab: { id: 2 } as chrome.tabs.Tab, url: "chrome-extension://ext/masa.html#/connections", origin: "chrome-extension://ext" })).toBe(true);
  });

  it("ignores a malformed answer", async () => {
```


- [ ] **Step 2: Run them and watch them fail**

```bash
safe npx vitest run extension/test/bridge.test.ts
```

Expected: FAIL — the masa-tab sender (`tab: { id: 2 }`, `url: chrome-extension://ext/masa.html#/connections`) gets `false`.

- [ ] **Step 3: Implement**

- [ ] Edit `extension/src/sw/bridge.ts`:

Replace:

```ts
export const pairNative = (explicit = false): Promise<boolean> =>
  explicit ? askNative(true) : (pairing ??= askNative(false).finally(() => (pairing = null)));

/** The side panel's "Pair automatically": extension pages only (content scripts message the worker too). Clears a stale rejection. */
export async function pairFromPage(sender: chrome.runtime.MessageSender): Promise<boolean> {
  if (sender.tab || !sender.url?.startsWith(chrome.runtime.getURL(""))) return false;
  const ok = await pairNative(true);
  if (ok) await reconnectBridge(); // the same token as before changes no storage, so nothing else would retry it
  return ok;
```

with:

```ts
export const pairNative = (explicit = false): Promise<boolean> =>
  explicit ? askNative(true) : (pairing ??= askNative(false).finally(() => (pairing = null)));

/**
 * A message from one of our own pages — the side panel, or a masa tab (which has sender.tab too). Content scripts message
 * the worker as well; they carry the web page's URL and origin, never ours.
 */
export function fromOurPage(sender: chrome.runtime.MessageSender): boolean {
  const base = chrome.runtime.getURL("");
  return !!sender.url?.startsWith(base) && (sender.origin === undefined || `${sender.origin}/` === base);
}

/** "Pair automatically" (the masa's Bağlantılar): our pages only. Clears a stale rejection. */
export async function pairFromPage(sender: chrome.runtime.MessageSender): Promise<boolean> {
  if (!fromOurPage(sender)) return false;
  const ok = await pairNative(true);
  if (ok) await reconnectBridge(); // the same token as before changes no storage, so nothing else would retry it
  return ok;
```


- [ ] **Step 4: Run the tests again**

```bash
safe npx vitest run extension/test/bridge.test.ts
```

Expected: PASS (every test in these files).

- [ ] **Step 5: All gates**

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

Expected: `Tests  451 passed (451)`, typecheck and build clean.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat(ext): automatic pairing from any of our pages, a masa tab included; content scripts are still refused" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Masa routing

**Files:**
- Create: `extension/src/ui/masa/route.ts`
- Create: `extension/test/route.test.ts`

Pure functions for the hash routes of §7: `#/runs`, `#/runs/panel/<id>`, `#/runs/daemon/<uuid>`, `#/recipes`, `#/recipes/<id>`, `#/connections`, `#/settings`; anything else is the runs list. `sectionOf` tells the nav which item is current; `fromTablePage` is where the old `table.html?id=N` goes.

- [ ] **Step 1: Write the failing tests**

- [ ] Create `extension/test/route.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { fromTablePage, parseRoute, routeHash, sectionOf, type Route } from "../src/ui/masa/route";

const UUID = "0b6f1c2e-8d4a-4c3b-9e1f-2a3b4c5d6e7f";

describe("masa routing", () => {
  it("reads every page from the hash and writes it back the same", () => {
    const routes: [string, Route][] = [
      ["#/runs", { page: "runs" }],
      ["#/runs/panel/12", { page: "run", source: "panel", id: 12 }],
      [`#/runs/daemon/${UUID}`, { page: "run", source: "daemon", id: UUID }],
      ["#/recipes", { page: "recipes" }],
      ["#/recipes/rcp_8f2-x", { page: "recipe", id: "rcp_8f2-x" }],
      ["#/connections", { page: "connections" }],
      ["#/settings", { page: "settings" }],
    ];
    for (const [hash, route] of routes) {
      expect(parseRoute(hash), hash).toEqual(route);
      expect(routeHash(route)).toBe(hash);
    }
  });
  it("anything unknown or malformed is the runs list", () => {
    for (const hash of ["", "#", "#/", "#/nope", "#/runs/panel/0", "#/runs/panel/-1", "#/runs/panel/1.5", "#/runs/panel/12/x", "#/runs/daemon/not-a-uuid", "#/recipes/a%2Fb", "#/recipes/x/y", "#/settings/x"])
      expect(parseRoute(hash), hash).toEqual({ page: "runs" });
  });
  it("a run lights up Çalıştırmalar in the nav, a recipe Tarifler", () => {
    expect(sectionOf({ page: "run", source: "panel", id: 1 })).toBe("runs");
    expect(sectionOf({ page: "recipe", id: "r" })).toBe("recipes");
    expect(sectionOf({ page: "connections" })).toBe("connections");
  });
  it("table.html?id=N goes to that run in the masa; without a usable id to the runs list", () => {
    expect(fromTablePage("?id=7")).toBe("masa.html#/runs/panel/7");
    expect(fromTablePage("")).toBe("masa.html#/runs");
    expect(fromTablePage("?id=abc")).toBe("masa.html#/runs");
    expect(fromTablePage("?id=0")).toBe("masa.html#/runs");
  });
});
```

- [ ] **Step 2: Run them and watch them fail**

```bash
safe npx vitest run extension/test/route.test.ts
```

Expected: FAIL — `Failed to resolve import "../src/ui/masa/route"`.

- [ ] **Step 3: Implement**

- [ ] Create `extension/src/ui/masa/route.ts`:

```ts
/** The masa's pages, addressed by the URL hash: #/runs, #/runs/panel/12, #/runs/daemon/<uuid>, #/recipes, #/recipes/<id>, #/connections, #/settings. */
export type Route =
  | { page: "runs" }
  | { page: "run"; source: "panel"; id: number }
  | { page: "run"; source: "daemon"; id: string }
  | { page: "recipes" }
  | { page: "recipe"; id: string }
  | { page: "connections" }
  | { page: "settings" };

/** The four nav sections; a run belongs to Çalıştırmalar, a recipe page to Tarifler. */
export type Section = "runs" | "recipes" | "connections" | "settings";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RECIPE_ID = /^[A-Za-z0-9_-]{1,100}$/; // the daemon's recipe id rule

/** The route of a hash; anything unknown is the runs list. */
export function parseRoute(hash: string): Route {
  const [a, b, c, ...rest] = hash.replace(/^#\/?/, "").split("/");
  if (a === "runs" && b === "panel" && /^[1-9]\d{0,15}$/.test(c ?? "") && !rest.length) return { page: "run", source: "panel", id: Number(c) };
  if (a === "runs" && b === "daemon" && UUID.test(c ?? "") && !rest.length) return { page: "run", source: "daemon", id: c.toLowerCase() };
  if (a === "recipes" && b && RECIPE_ID.test(b) && c === undefined) return { page: "recipe", id: b };
  if ((a === "recipes" || a === "connections" || a === "settings") && !b) return { page: a };
  return { page: "runs" };
}

export const routeHash = (r: Route): string => (r.page === "run" ? `#/runs/${r.source}/${r.id}` : r.page === "recipe" ? `#/recipes/${r.id}` : `#/${r.page}`);

export const sectionOf = (r: Route): Section => (r.page === "run" ? "runs" : r.page === "recipe" ? "recipes" : r.page);

/** Where the old data page (table.html?id=N) now lives in the masa. */
export function fromTablePage(search: string): string {
  const id = Number(new URLSearchParams(search).get("id"));
  return `masa.html${routeHash(Number.isSafeInteger(id) && id > 0 ? { page: "run", source: "panel", id } : { page: "runs" })}`;
}
```

- [ ] **Step 4: Run the tests again**

```bash
safe npx vitest run extension/test/route.test.ts
```

Expected: PASS (every test in these files).

- [ ] **Step 5: All gates**

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

Expected: `Tests  455 passed (455)`, typecheck and build clean.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat(ext): masa hash routes and the table.html redirect target" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Cron schedules in words

**Files:**
- Modify: `extension/src/ui/i18n/en.ts`
- Modify: `extension/src/ui/i18n/index.ts`
- Modify: `extension/src/ui/i18n/tr.ts`
- Create: `extension/src/ui/masa/cron.ts`
- Create: `extension/test/cron.test.ts`

`cronWords(cron)` reads the common patterns in the UI language — every minute / every N minutes / hourly / every N hours / daily / weekdays / weekends / named weekdays / a day of the month — and returns `null` for anything else (the caller shows the raw cron). 6-field crons with seconds `0` read like 5-field ones. Times and weekday names come from `Intl` through three small helpers in `i18n/index.ts` (`clock`, `weekday`, `andList`).

- [ ] **Step 1: Write the failing tests**

- [ ] Create `extension/test/cron.test.ts`:

```ts
import { afterEach, describe, expect, it } from "vitest";
import { setLang } from "../src/ui/i18n";
import { cronWords } from "../src/ui/masa/cron";

afterEach(() => setLang("en"));
const words = (cron: string) => cronWords(cron)?.replace(/\s/g, " "); // Intl may put a narrow no-break space before AM

describe("cron in words", () => {
  it("Turkish: the common patterns", () => {
    setLang("tr");
    const cases: [string, string][] = [
      ["0 8 * * *", "her gün 08:00"],
      ["* * * * *", "her dakika"],
      ["*/15 * * * *", "her 15 dakikada bir"],
      ["0 * * * *", "her saat başı"],
      ["30 * * * *", "her saat :30"],
      ["0 */6 * * *", "her 6 saatte bir"],
      ["30 9 * * 1-5", "hafta içi her gün 09:30"],
      ["0 10 * * 0,6", "hafta sonu her gün 10:00"],
      ["0 8 * * 1", "her pazartesi 08:00"],
      ["0 8 * * 1,3,5", "her pazartesi, çarşamba ve cuma 08:00"],
      ["0 8 * * 7", "her pazar 08:00"],
      ["0 7 1 * *", "her ayın 1. günü 07:00"],
      ["0 0 8 * * *", "her gün 08:00"],
    ];
    for (const [cron, text] of cases) expect(words(cron), cron).toBe(text);
  });
  it("English", () => {
    setLang("en");
    expect(words("0 8 * * *")).toBe("every day at 08:00 AM");
    expect(words("*/5 * * * *")).toBe("every 5 minutes");
    expect(words("30 9 * * 1-5")).toBe("weekdays at 09:30 AM");
    expect(words("0 18 * * 1,3")).toBe("every Monday and Wednesday at 06:00 PM");
    expect(words("15 7 15 * *")).toBe("every month on day 15 at 07:15 AM");
  });
  it("anything else is left to the raw cron (null)", () => {
    for (const cron of ["", "garbage", "0 8 1 1 *", "0 8 * * MON", "0 8,18 * * *", "*/2 * * * * *", "0 8 1 * 1", "61 8 * * *", "0 24 * * *", "0 8 * * 5-1", "0 8 32 * *"])
      expect(cronWords(cron), cron).toBeNull();
  });
});
```

- [ ] **Step 2: Run them and watch them fail**

```bash
safe npx vitest run extension/test/cron.test.ts
```

Expected: FAIL — `Failed to resolve import "../src/ui/masa/cron"`.

- [ ] **Step 3: Implement**

- [ ] Edit `extension/src/ui/i18n/en.ts`:

Replace:

```ts
  "blocker.recaptcha_v3": "reCAPTCHA v3",
  "blocker.datadome": "DataDome",
  "blocker.custom_captcha": "Other captcha",
} as const;

export type Key = keyof typeof en;
```

with:

```ts
  "blocker.recaptcha_v3": "reCAPTCHA v3",
  "blocker.datadome": "DataDome",
  "blocker.custom_captcha": "Other captcha",

  "cron.everyMinute": "every minute",
  "cron.everyMinutes": "every {n} minutes",
  "cron.everyHour": "every hour",
  "cron.hourAt": "every hour at :{mm}",
  "cron.everyHours": "every {n} hours",
  "cron.daily": "every day at {time}",
  "cron.weekdays": "weekdays at {time}",
  "cron.weekend": "weekends at {time}",
  "cron.weekly": "every {days} at {time}",
  "cron.monthly": "every month on day {d} at {time}",
} as const;

export type Key = keyof typeof en;
```


- [ ] Edit `extension/src/ui/i18n/index.ts`:

Replace:

```ts

export const num = (n: number): string => new Intl.NumberFormat(lang).format(n);
export const dateTime = (ms: number): string => new Intl.DateTimeFormat(lang, { dateStyle: "short", timeStyle: "short" }).format(ms);

/**
 * The text for key in the active language. `{name}` is replaced by vars.name (numbers formatted with Intl);
```

with:

```ts

export const num = (n: number): string => new Intl.NumberFormat(lang).format(n);
export const dateTime = (ms: number): string => new Intl.DateTimeFormat(lang, { dateStyle: "short", timeStyle: "short" }).format(ms);
/** A wall-clock time: "08:00" (tr), "08:00 AM" (en). */
export const clock = (h: number, m: number): string => new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit", timeZone: "UTC" }).format(Date.UTC(2023, 0, 1, h, m));
/** A weekday name, 0 = Sunday (7 too); lower case in Turkish, where it sits mid-sentence ("her pazartesi"). */
export function weekday(d: number): string {
  const s = new Intl.DateTimeFormat(lang, { weekday: "long", timeZone: "UTC" }).format(Date.UTC(2023, 0, 1 + (d % 7))); // 1 Jan 2023 was a Sunday
  return lang === "tr" ? s.toLocaleLowerCase("tr") : s;
}
/** "a, b and c" / "a, b ve c". */
export const andList = (items: string[]): string => new Intl.ListFormat(lang, { type: "conjunction" }).format(items);

/**
 * The text for key in the active language. `{name}` is replaced by vars.name (numbers formatted with Intl);
```


- [ ] Edit `extension/src/ui/i18n/tr.ts`:

Replace:

```ts
  "blocker.recaptcha_v3": "reCAPTCHA v3",
  "blocker.datadome": "DataDome",
  "blocker.custom_captcha": "Diğer captcha",
};
```

with:

```ts
  "blocker.recaptcha_v3": "reCAPTCHA v3",
  "blocker.datadome": "DataDome",
  "blocker.custom_captcha": "Diğer captcha",

  "cron.everyMinute": "her dakika",
  "cron.everyMinutes": "her {n} dakikada bir",
  "cron.everyHour": "her saat başı",
  "cron.hourAt": "her saat :{mm}",
  "cron.everyHours": "her {n} saatte bir",
  "cron.daily": "her gün {time}",
  "cron.weekdays": "hafta içi her gün {time}",
  "cron.weekend": "hafta sonu her gün {time}",
  "cron.weekly": "her {days} {time}",
  "cron.monthly": "her ayın {d}. günü {time}",
};
```


- [ ] Create `extension/src/ui/masa/cron.ts`:

```ts
import { andList, clock, t, weekday } from "../i18n";

const pad = (n: number) => String(n).padStart(2, "0");
/** A plain number in 0..max, else null. */
const int = (s: string, max: number): number | null => (/^\d{1,2}$/.test(s) && Number(s) <= max ? Number(s) : null);
/** "*\/N" → N. */
const step = (s: string): number | null => int(/^\*\/(\d{1,2})$/.exec(s)?.[1] ?? "", 59);

/** A day-of-week field of digits, ranges and lists ("1-5", "1,3,5", "0") → sorted days 0..6 (7 = Sunday); null for anything else. */
function days(s: string): number[] | null {
  const out = new Set<number>();
  for (const part of s.split(",")) {
    const m = /^(\d)(?:-(\d))?$/.exec(part);
    if (!m) return null;
    const [a, b = a] = [Number(m[1]), Number(m[2] ?? m[1])];
    if (a > 7 || b > 7 || a > b) return null;
    for (let d = a; d <= b; d++) out.add(d % 7);
  }
  return [...out].sort();
}

/**
 * A cron schedule in words for the common patterns — "her gün 08:00", "every 15 minutes", "hafta içi her gün 09:30" — or null
 * (the caller shows the raw pattern). 5 fields, or 6 with seconds first when the seconds are 0. Months other than "*" and
 * names (MON, JAN) are left to the fallback.
 * ponytail: lists of hours or minutes ("0 8,18 * * *") fall back to the raw cron; add them if people use them.
 */
export function cronWords(cron: string): string | null {
  let f = cron.trim().split(/\s+/);
  if (f.length === 6) {
    if (f[0] !== "0") return null;
    f = f.slice(1);
  }
  if (f.length !== 5) return null;
  const [mi, h, dom, mon, dow] = f;
  if (mon !== "*") return null;
  if (dom === "*" && dow === "*") {
    if (h === "*") {
      if (mi === "*" || step(mi) === 1) return t("cron.everyMinute");
      const n = step(mi);
      if (n) return t("cron.everyMinutes", { n });
      const m = int(mi, 59);
      return m === null ? null : m === 0 ? t("cron.everyHour") : t("cron.hourAt", { mm: pad(m) });
    }
    const n = step(h);
    if (n && int(mi, 59) === 0) return n === 1 ? t("cron.everyHour") : t("cron.everyHours", { n });
  }
  const [hh, mm] = [int(h, 23), int(mi, 59)];
  if (hh === null || mm === null) return null;
  const time = clock(hh, mm);
  if (dom === "*" && dow === "*") return t("cron.daily", { time });
  if (dom === "*") {
    const ds = days(dow);
    if (!ds) return null;
    const key = ds.join("");
    if (key === "0123456") return t("cron.daily", { time });
    if (key === "12345") return t("cron.weekdays", { time });
    if (key === "06") return t("cron.weekend", { time });
    return t("cron.weekly", { days: andList(ds.map(weekday)), time });
  }
  const d = int(dom, 31);
  return dow === "*" && d ? t("cron.monthly", { d, time }) : null;
}
```

- [ ] **Step 4: Run the tests again**

```bash
safe npx vitest run extension/test/cron.test.ts
```

Expected: PASS (every test in these files).

- [ ] **Step 5: All gates**

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

Expected: `Tests  458 passed (458)`, typecheck and build clean.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat(ext): cron schedules in words (tr/en) with a raw fallback" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Run list model: both stores, source, merge, filters, diff summary text

**Files:**
- Modify: `extension/src/ui/i18n/en.ts`
- Modify: `extension/src/ui/i18n/tr.ts`
- Create: `extension/src/ui/masa/runs.ts`
- Create: `extension/test/runs.test.ts`

`RunItem` is one row of the masa's run list from either store: `fromPanel` (IndexedDB `TableMeta`) and `fromDaemon` (a `list_runs` / `get_run` summary; a daemon from before this milestone sends no `source`, so recipe runs fall back to Tarif and the rest to MCP). `mergeRuns` sorts newest first, `filterRuns` filters by source, status and name, `diffSummary` writes "+3 yeni · −1 kalkan · 4 değişti" from `diff_runs` counts.

**Gotcha:** macOS file systems are case-insensitive — never put `Runs.tsx` next to this `runs.ts` (Task 10's list is `RunList.tsx`): an import of `./Runs` would load the model and React reports "Element type is invalid".

- [ ] **Step 1: Write the failing tests**

- [ ] Create `extension/test/runs.test.ts`:

```ts
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TableMeta } from "../src/db";
import { setLang } from "../src/ui/i18n";
import { diffSummary, filterRuns, fromDaemon, fromPanel, mergeRuns, type DaemonRun } from "../src/ui/masa/runs";

beforeEach(() => setLang("tr"));
afterEach(() => setLang("en"));

const panel = (id: number, createdAt: number, extra: Partial<TableMeta> = {}) =>
  fromPanel({ id, name: `p${id}`, url: "https://shop.test/", kind: "list", createdAt, columns: [], rowCount: 5, status: "completed", ms: 1200, ...extra });
const daemon = (run_id: string, started: number, extra: Partial<DaemonRun> = {}) =>
  fromDaemon({ run_id, status: "completed", row_count: 3, started_at: new Date(started).toISOString(), mode: "list", url: "https://a.test/x", ...extra });

describe("masa run list", () => {
  it("panel runs: route, rows, duration (none while running)", () => {
    expect(panel(4, 1000)).toEqual({ key: "p4", source: "panel", route: { page: "run", source: "panel", id: 4 }, name: "p4", status: "completed", rows: 5, started: 1000, ms: 1200 });
    expect(panel(5, 1000, { status: "running" }).ms).toBeUndefined();
  });
  it("daemon runs: source, a name from the recipe or the tool and host, duration from finished_at", () => {
    const r = daemon("d1", 10_000, { source: "schedule", recipe_id: "rcp_1", recipe_name: "Kahve", finished_at: new Date(12_500).toISOString() });
    expect(r).toMatchObject({ key: "dd1", source: "schedule", route: { page: "run", source: "daemon", id: "d1" }, name: "Kahve", started: 10_000, ms: 2500, recipeId: "rcp_1" });
    expect(daemon("d2", 0, { source: "mcp" }).name).toBe("Liste · a.test");
    expect(daemon("d3", 0, { mode: "details", url_count: 3 }).name).toBe("Sayfalar · a.test +2");
    expect(daemon("d4", 0, { mode: "crawl", url: undefined }).name).toBe("crawl");
    expect(daemon("d5", 0).ms).toBeUndefined();
  });
  it("a daemon from before the masa (no source): recipe runs count as Tarif, the rest as MCP", () => {
    expect(daemon("d6", 0, { recipe_id: "rcp_1" }).source).toBe("recipe");
    expect(daemon("d7", 0).source).toBe("mcp");
  });
  it("merges both stores newest first and filters by source, status and name", () => {
    const all = mergeRuns([panel(1, 100), panel(2, 300, { status: "failed" })], [daemon("a", 200, { source: "mcp" }), daemon("b", 400, { source: "recipe", recipe_name: "Kahve" })]);
    expect(all.map((r) => r.key)).toEqual(["db", "p2", "da", "p1"]);
    expect(filterRuns(all, { source: "panel", status: "all" }).map((r) => r.key)).toEqual(["p2", "p1"]);
    expect(filterRuns(all, { source: "all", status: "failed" }).map((r) => r.key)).toEqual(["p2"]);
    expect(filterRuns(all, { source: "all", status: "all", q: " kah" }).map((r) => r.key)).toEqual(["db"]);
  });
  it("diff summary: the non-zero parts, or no changes", () => {
    expect(diffSummary({ added: 3, removed: 1, changed: 4 })).toBe("+3 yeni · −1 kalkan · 4 değişti");
    expect(diffSummary({ added: 0, removed: 2, changed: 0 })).toBe("−2 kalkan");
    expect(diffSummary({ added: 0, removed: 0, changed: 0 })).toBe("Değişiklik yok");
    setLang("en");
    expect(diffSummary({ added: 1, removed: 0, changed: 12 })).toBe("+1 new · 12 changed");
  });
});
```

- [ ] **Step 2: Run them and watch them fail**

```bash
safe npx vitest run extension/test/runs.test.ts
```

Expected: FAIL — `Failed to resolve import "../src/ui/masa/runs"`.

- [ ] **Step 3: Implement**

- [ ] Edit `extension/src/ui/i18n/en.ts`:

Replace:

```ts
  "cron.weekend": "weekends at {time}",
  "cron.weekly": "every {days} at {time}",
  "cron.monthly": "every month on day {d} at {time}",
} as const;

export type Key = keyof typeof en;
```

with:

```ts
  "cron.weekend": "weekends at {time}",
  "cron.weekly": "every {days} at {time}",
  "cron.monthly": "every month on day {d} at {time}",

  "source.panel": "Panel",
  "source.mcp": "MCP",
  "source.recipe": "Recipe",
  "source.schedule": "Schedule",
  "diff.added": "+{count} new",
  "diff.removed": "−{count} removed",
  "diff.changed": "{count} changed",
  "diff.none": "No changes",
} as const;

export type Key = keyof typeof en;
```


- [ ] Edit `extension/src/ui/i18n/tr.ts`:

Replace:

```ts
  "cron.weekend": "hafta sonu her gün {time}",
  "cron.weekly": "her {days} {time}",
  "cron.monthly": "her ayın {d}. günü {time}",
};
```

with:

```ts
  "cron.weekend": "hafta sonu her gün {time}",
  "cron.weekly": "her {days} {time}",
  "cron.monthly": "her ayın {d}. günü {time}",

  "source.panel": "Panel",
  "source.mcp": "MCP",
  "source.recipe": "Tarif",
  "source.schedule": "Zamanlama",
  "diff.added": "+{count} yeni",
  "diff.removed": "−{count} kalkan",
  "diff.changed": "{count} değişti",
  "diff.none": "Değişiklik yok",
};
```


- [ ] Create `extension/src/ui/masa/runs.ts`:

```ts
import type { TableMeta, TableStatus } from "../../db";
import { t } from "../i18n";
import type { Route } from "./route";

/** Where a run came from: this browser's side panel, an agent over MCP, a recipe run on request, or a recipe's schedule. */
export type Source = "panel" | "mcp" | "recipe" | "schedule";
export const SOURCES: Source[] = ["panel", "mcp", "recipe", "schedule"];

/** One run of the daemon's list_runs answer. */
export type DaemonRun = {
  run_id: string;
  status: TableStatus;
  source?: Exclude<Source, "panel">;
  row_count: number;
  started_at: string;
  finished_at?: string;
  mode: string;
  url?: string;
  url_count?: number;
  recipe_id?: string;
  recipe_name?: string;
};
export type DaemonRuns = { runs: DaemonRun[]; total?: number };

/** A row of the masa's run list, from either store. */
export type RunItem = { key: string; source: Source; route: Route; name: string; status: TableStatus; rows: number; started: number; ms?: number; recipeId?: string };

const MODE_TOOL = { list: "list", details: "pages", contacts: "contacts", text: "text", images: "images", shopify: "shopify", maps: "maps" } as const;
/** A daemon mode by its tool name in the UI language; modes without a panel tool (api, crawl) as they are. */
export const modeName = (mode: string): string => (Object.hasOwn(MODE_TOOL, mode) ? t(`tool.${MODE_TOOL[mode as keyof typeof MODE_TOOL]}`) : mode);

function host(url?: string): string {
  try {
    return url ? new URL(url).host : "";
  } catch {
    return url ?? "";
  }
}

export const fromPanel = (m: TableMeta & { id: number }): RunItem => ({
  key: `p${m.id}`,
  source: "panel",
  route: { page: "run", source: "panel", id: m.id },
  name: m.name,
  status: m.status,
  rows: m.rowCount,
  started: m.createdAt,
  ms: m.status === "running" ? undefined : m.ms,
});

/** A daemon run: named after its recipe, else "<tool> · <host>" (+N for more URLs). A daemon older than the masa sends no source. */
export function fromDaemon(r: DaemonRun): RunItem {
  const started = Date.parse(r.started_at);
  const more = (r.url_count ?? 0) > 1 ? ` +${(r.url_count ?? 0) - 1}` : "";
  return {
    key: `d${r.run_id}`,
    source: r.source ?? (r.recipe_id ? "recipe" : "mcp"),
    route: { page: "run", source: "daemon", id: r.run_id },
    name: r.recipe_name ?? [modeName(r.mode), host(r.url) + more].filter(Boolean).join(" · "),
    status: r.status,
    rows: r.row_count,
    started,
    ms: r.finished_at ? Date.parse(r.finished_at) - started : undefined,
    recipeId: r.recipe_id,
  };
}

/** Both stores' runs in one list, newest first. */
export const mergeRuns = (...lists: RunItem[][]): RunItem[] => lists.flat().sort((a, b) => b.started - a.started);

export type RunFilter = { source: Source | "all"; status: TableStatus | "all"; q?: string };
export const filterRuns = (runs: RunItem[], f: RunFilter): RunItem[] => {
  const q = f.q?.trim().toLocaleLowerCase();
  return runs.filter((r) => (f.source === "all" || r.source === f.source) && (f.status === "all" || r.status === f.status) && (!q || r.name.toLocaleLowerCase().includes(q)));
};

/** "+3 yeni · −1 kalkan · 4 değişti": the non-zero parts of a diff_runs answer's counts; "Değişiklik yok" when all are zero. */
export function diffSummary(c: { added: number; removed: number; changed: number }): string {
  const parts = [c.added && t("diff.added", { count: c.added }), c.removed && t("diff.removed", { count: c.removed }), c.changed && t("diff.changed", { count: c.changed })].filter(Boolean);
  return parts.length ? parts.join(" · ") : t("diff.none");
}
```

- [ ] **Step 4: Run the tests again**

```bash
safe npx vitest run extension/test/runs.test.ts
```

Expected: PASS (every test in these files).

- [ ] **Step 5: All gates**

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

Expected: `Tests  463 passed (463)`, typecheck and build clean.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat(ext): masa run list model — panel and daemon runs, source, merge, filters, diff summary text" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: The data grid in `ui/grid/` on the kit, with the export menu

**Files:**
- Modify: `extension/src/core/export.ts`
- Create: `extension/src/ui/grid/DataGrid.tsx`
- Create: `extension/src/ui/grid/ExportMenu.tsx`
- Modify: `extension/src/ui/i18n/en.ts`
- Modify: `extension/src/ui/i18n/tr.ts`
- Modify: `extension/src/ui/icons.tsx`
- Create: `extension/static/masa.css`
- Modify: `extension/test/export.test.ts`
- Create: `extension/test/grid.test.tsx`
- Modify: `shared/src/export.ts`

Today's `table/TableView.tsx` grid becomes `grid/DataGrid.tsx`: the same sort (numeric-aware), search, column drag, rename (now inline instead of `prompt()`), column delete, cell edit, row reorder and row delete with undo — restyled on the tokens, translated, with keyboard paths (Enter edits a cell, ↑/↓ on a row handle moves the row, Alt+←/→ on a column header moves the column) and table roles. It no longer loads or saves anything: the owner passes `columns`/`rows` and an optional `edit` (`save`, `reorder`); without `edit` it is read-only. `actions(shown)` renders the export menu with the rows as shown. `ExportMenu` (a native `<details>`: Enter/Space opens, Esc and an outside click close) exports CSV, Excel, JSON, JSONL (new `toJSONL` in `@hasat/shared`) or copies TSV. `TableView` stays until Task 8 replaces the table page.

**jsdom note:** the virtualizer reads the scroller's `clientHeight`, which jsdom reports as 0; the grid tests mock `Element.prototype.clientHeight/clientWidth`.

- [ ] **Step 1: Write the failing tests**

- [ ] Edit `extension/test/export.test.ts`:

Replace:

```ts
import { describe, expect, it } from "vitest";
import { toCSV, toJSON, toTSV } from "../src/core/export";

describe("export", () => {
  it("writes RFC 4180 CSV with BOM and a formula-injection guard", () => {
```

with:

```ts
import { describe, expect, it } from "vitest";
import { toCSV, toJSON, toJSONL, toTSV } from "../src/core/export";

describe("export", () => {
  it("writes RFC 4180 CSV with BOM and a formula-injection guard", () => {
```

Replace:

```ts
  it("writes JSON in column order and fills missing cells", () => {
    expect(JSON.parse(toJSON(["b", "a"], [{ a: "1" }]))).toEqual([{ b: "", a: "1" }]);
  });
});
```

with:

```ts
  it("writes JSON in column order and fills missing cells", () => {
    expect(JSON.parse(toJSON(["b", "a"], [{ a: "1" }]))).toEqual([{ b: "", a: "1" }]);
  });

  it("writes JSONL: one object per line, in column order", () => {
    expect(toJSONL(["b", "a"], [{ a: "1" }, { a: "2", b: "x\ny" }])).toBe('{"b":"","a":"1"}\n{"b":"x\\ny","a":"2"}\n');
  });
});
```


- [ ] Create `extension/test/grid.test.tsx`:

```tsx
import { act } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Row } from "@hasat/shared";
import { DataGrid, type GridEdit } from "../src/ui/grid/DataGrid";
import { setLang } from "../src/ui/i18n";
import { byText, click, key, render } from "./render";

// jsdom lays nothing out: give the grid's scroller a height so the virtualizer renders rows
beforeAll(() => {
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1000);
});
beforeEach(() => setLang("tr"));
afterEach(() => void (document.body.innerHTML = ""));

const rows: Row[] = [
  { name: "b", price: "10" },
  { name: "a", price: "9" },
  { name: "c", price: "100" },
];
const cells = (el: HTMLElement, col = 1) => [...el.querySelectorAll(".tr:not(.th)")].map((r) => r.querySelectorAll(".td")[col]?.textContent);
const type = (input: Element | null, v: string) =>
  act(() => {
    const i = input as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(i, v);
    i.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("data grid", () => {
  it("read only: rows, numeric sort both ways, search with a count; no edit controls", () => {
    const { el } = render(<DataGrid columns={["name", "price"]} rows={rows} />);
    expect(cells(el)).toEqual(["b", "a", "c"]);
    const price = byText(el, ".gh-sort", "price")!;
    click(price);
    expect(cells(el, 2)).toEqual(["9", "10", "100"]);
    expect(price.closest("[role=columnheader]")?.getAttribute("aria-sort")).toBe("ascending");
    click(price);
    expect(cells(el, 2)).toEqual(["100", "10", "9"]);
    type(el.querySelector("input[type=search]"), "a");
    expect(cells(el)).toEqual(["a"]);
    expect(el.querySelector(".grid-toolbar [role=status]")?.textContent).toBe("1 / 3 satır");
    expect(el.querySelector(".handle, [aria-label^='name sütununu sil']")).toBeNull();
  });

  it("editable: cell edit, row delete with undo, rename, row move by keyboard, column move by Alt+→", () => {
    const save = vi.fn<GridEdit["save"]>();
    const reorder = vi.fn<GridEdit["reorder"]>();
    const { el, rerender } = render(<DataGrid columns={["name", "price"]} rows={rows} edit={{ save, reorder }} />);

    act(() => void el.querySelectorAll(".tr:not(.th)")[0].querySelectorAll(".td")[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    const input = el.querySelector(".td.editing input")!;
    type(input, "bb");
    key(input, "Enter");
    expect(save).toHaveBeenLastCalledWith(["name", "price"], [{ name: "bb", price: "10" }, rows[1], rows[2]]);

    click(el.querySelector('[aria-label="2. satırı sil"]'));
    expect(save).toHaveBeenLastCalledWith(["name", "price"], [rows[0], rows[2]]);
    rerender(<DataGrid columns={["name", "price"]} rows={[rows[0], rows[2]]} edit={{ save, reorder }} />);
    click(byText(el, "button", "Geri al"));
    expect(save).toHaveBeenLastCalledWith(["name", "price"], rows);

    rerender(<DataGrid columns={["name", "price"]} rows={rows} edit={{ save, reorder }} />);
    key(el.querySelector('[aria-label^="1. satırı taşı"]'), "ArrowDown");
    expect(save).toHaveBeenLastCalledWith(["name", "price"], [rows[1], rows[0], rows[2]]);

    click(el.querySelector('[aria-label="name adını değiştir"]'));
    const r = el.querySelector(".gh input")!;
    type(r, "title");
    key(r, "Enter");
    expect(save).toHaveBeenLastCalledWith(["title", "price"], [{ title: "b", price: "10" }, { title: "a", price: "9" }, { title: "c", price: "100" }]);

    act(() => void byText(el, ".gh-sort", "name")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true })));
    expect(reorder).toHaveBeenCalledWith(["price", "name"]);
  });

  it("while sorted or searched rows cannot be moved (the shown order is not the stored one)", () => {
    const { el } = render(<DataGrid columns={["name"]} rows={rows} edit={{ save: vi.fn(), reorder: vi.fn() }} />);
    expect(el.querySelectorAll(".handle")).toHaveLength(3);
    click(byText(el, ".gh-sort", "name"));
    expect(el.querySelectorAll(".handle")).toHaveLength(0);
    expect(el.textContent).toContain("Satır taşımak için sıralamayı ve aramayı temizleyin.");
  });
});
```

- [ ] **Step 2: Run them and watch them fail**

```bash
safe npx vitest run extension/test/grid.test.tsx extension/test/export.test.ts
```

Expected: FAIL — `Failed to resolve import "../src/ui/grid/DataGrid"` and `toJSONL is not a function`.

- [ ] **Step 3: Implement**

- [ ] Edit `extension/src/core/export.ts`:

Replace:

```ts
export { toCSV, toJSON, toTSV } from "@hasat/shared";
```

with:

```ts
export { toCSV, toJSON, toJSONL, toTSV } from "@hasat/shared";
```


- [ ] Create `extension/src/ui/grid/DataGrid.tsx`:

```tsx
import { useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { Row } from "@hasat/shared";
import { insertAt, moveItem } from "../../core/arrange";
import { InlineEdit } from "../edit";
import { t } from "../i18n";
import { Icon } from "../icons";
import { IMG } from "../shared";

// ponytail: "1.299,00"-style EU numbers sort as text-ish; add locale parsing if users ask
const toNumber = (s: string) => (/^\D{0,3}-?[\d.,]+\D{0,4}$/.test(s.trim()) ? parseFloat(s.replace(/[^\d.-]/g, "")) : NaN);
export function compare(a: string, b: string): number {
  const x = toNumber(a);
  const y = toNumber(b);
  return !isNaN(x) && !isNaN(y) ? x - y : a.localeCompare(b);
}

/** How the grid's owner stores an edit (a panel run: IndexedDB). Without it the grid is read-only. */
export type GridEdit = {
  /** all rows and columns after a cell edit, rename, column or row delete, row move or undo */
  save(columns: string[], rows: Row[]): void;
  /** a pure column reorder (rows are keyed by name, so they need no rewrite) */
  reorder(columns: string[]): void;
};

type CellProps = { v: string; editing: boolean; onEdit?: () => void; onSave: (v: string) => void; onCancel: () => void };
function Cell({ v, editing, onEdit, onSave, onCancel }: CellProps) {
  if (editing)
    return (
      <div className="td editing" role="cell">
        <InlineEdit value={v} onSave={onSave} onCancel={onCancel} />
      </div>
    );
  // a double-click on a link cell would otherwise also open it twice; the first click still does (ponytail: add an explicit edit button if that annoys)
  const link = (e: MouseEvent) => e.detail > 1 && e.preventDefault();
  const props = {
    className: "td",
    role: "cell",
    title: v,
    onDoubleClick: onEdit,
    ...(onEdit ? { tabIndex: 0, onKeyDown: (e: KeyboardEvent) => e.key === "Enter" && e.target === e.currentTarget && onEdit() } : {}),
  };
  if (IMG.test(v))
    return (
      <div {...props}>
        <img src={v} alt="" loading="lazy" />
        <a href={v} target="_blank" rel="noreferrer" onClick={link}>
          {v}
        </a>
      </div>
    );
  if (/^https?:\/\//.test(v))
    return (
      <div {...props}>
        <a href={v} target="_blank" rel="noreferrer" onClick={link}>
          {v}
        </a>
      </div>
    );
  return <div {...props}>{v}</div>;
}

type Undo = { row: Row; index: number };

/**
 * The masa's data grid (once the table page): sort (click a column), search, and with `edit` column drag / Alt+←/→, rename,
 * delete, cell edit (double-click or Enter), row reorder (drag the handle or ↑/↓ on it) and row delete with undo.
 * `actions` gets the rows as shown (searched and sorted), for export.
 */
export function DataGrid({ columns, rows, edit, readOnlyNote, actions }: { columns: string[]; rows: Row[]; edit?: GridEdit; readOnlyNote?: string; actions?: (shown: Row[]) => ReactNode }) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ col: string; dir: 1 | -1 } | null>(null);
  const [editing, setEditing] = useState<{ row: Row; col: string } | null>(null); // the row object itself, so it survives sort/search
  const [renaming, setRenaming] = useState<string | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null); // last deleted row only
  const [dragCol, setDragCol] = useState<string | null>(null);
  const [overCol, setOverCol] = useState<string | null>(null);
  const [dragRow, setDragRow] = useState<number | null>(null);
  const [overRow, setOverRow] = useState<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  const shown = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const r = ql ? rows.filter((x) => columns.some((c) => (x[c] ?? "").toLowerCase().includes(ql))) : rows;
    return sort ? [...r].sort((a, b) => sort.dir * compare(a[sort.col] ?? "", b[sort.col] ?? "")) : r;
  }, [rows, columns, q, sort]);
  const v = useVirtualizer({ count: shown.length, getScrollElement: () => scroller.current, estimateSize: () => 34, overscan: 20 });
  const grid = { gridTemplateColumns: `${edit ? 104 : 64}px repeat(${columns.length}, 220px)` };

  function save(cols: string[], data: Row[], deleted: Undo | null = null) {
    setEditing(null);
    setUndo(deleted);
    edit?.save(cols, data);
  }
  const filtered = q.trim() !== "" || sort !== null;
  const canReorder = !!edit && !filtered; // only then shown[i] === rows[i]
  function commitCell(row: Row, col: string, val: string) {
    setEditing(null);
    if (val !== (row[col] ?? "")) save(columns, rows.map((r) => (r === row ? { ...r, [col]: val } : r)));
  }
  function removeRow(row: Row) {
    const index = rows.indexOf(row);
    if (index >= 0) save(columns, rows.filter((r) => r !== row), { row, index });
  }
  function rename(c: string, raw: string) {
    setRenaming(null);
    const n = raw.trim();
    if (!n || n === c || columns.includes(n)) return;
    save(columns.map((x) => (x === c ? n : x)), rows.map((r) => Object.fromEntries(columns.map((k) => [k === c ? n : k, r[k] ?? ""]))));
  }
  function remove(c: string) {
    if (!confirm(t("grid.confirmDeleteCol", { name: c }))) return;
    const cols = columns.filter((x) => x !== c);
    save(cols, rows.map((r) => Object.fromEntries(cols.map((k) => [k, r[k] ?? ""]))));
  }
  const moveCol = (c: string, to: number) => edit?.reorder(moveItem(columns, columns.indexOf(c), to));
  const sortBy = (c: string) => setSort((s) => (s?.col === c ? { col: c, dir: s.dir === 1 ? -1 : 1 } : { col: c, dir: 1 }));

  return (
    <div className="grid-wrap">
      <div className="grid-toolbar">
        <label className="grid-search">
          <Icon name="search" />
          <input className="input" type="search" placeholder={t("grid.search")} aria-label={t("grid.search")} value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <span className="muted" role="status">
          {filtered && shown.length !== rows.length ? t("grid.countOf", { shown: shown.length, count: rows.length }) : t("home.rows", { count: rows.length })}
        </span>
        {readOnlyNote && <span className="muted">{readOnlyNote}</span>}
        {edit && filtered && <span className="muted">{t("grid.clearToReorder")}</span>}
        {undo && (
          <span className="muted">
            {t("grid.rowDeleted")}{" "}
            <button type="button" className="btn btn-ghost" onClick={() => save(columns, insertAt(rows, undo.index, undo.row))}>
              <Icon name="undo" /> {t("grid.undo")}
            </button>
          </span>
        )}
        <span className="grow" />
        {actions?.(shown)}
      </div>
      <div className="tbl" ref={scroller} role="table" aria-rowcount={shown.length + 1} aria-colcount={columns.length + 1} tabIndex={-1}>
        <div className="tr th" role="row" style={grid}>
          <div className="td" role="columnheader">
            #
          </div>
          {columns.map((c, ci) => (
            <div
              className={`td gh${overCol === c && dragCol !== null && dragCol !== c ? ` drop-${columns.indexOf(dragCol) < ci ? "after" : "before"}` : ""}`}
              key={c}
              role="columnheader"
              aria-sort={sort?.col === c ? (sort.dir === 1 ? "ascending" : "descending") : undefined}
              draggable={!!edit && renaming === null}
              onDragStart={(e) => {
                setDragCol(c);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", c);
              }}
              onDragOver={dragCol === null ? undefined : (e) => (e.preventDefault(), setOverCol(c))}
              onDrop={(e) => {
                e.preventDefault();
                if (dragCol !== null && dragCol !== c) moveCol(dragCol, ci);
                setDragCol(null);
                setOverCol(null);
              }}
              onDragEnd={() => (setDragCol(null), setOverCol(null))}
            >
              {renaming === c ? (
                <InlineEdit value={c} onSave={(n) => rename(c, n)} onCancel={() => setRenaming(null)} />
              ) : (
                <>
                  <button
                    type="button"
                    className="gh-sort mono"
                    title={edit ? t("grid.colHintEdit") : t("grid.colHint")}
                    onClick={() => sortBy(c)}
                    onDoubleClick={edit ? () => setRenaming(c) : undefined}
                    onKeyDown={(e) => {
                      if (!edit || !e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
                      e.preventDefault();
                      moveCol(c, e.key === "ArrowLeft" ? ci - 1 : ci + 1);
                    }}
                  >
                    <span className="ellipsis">{c}</span>
                    {sort?.col === c && <Icon name={sort.dir === 1 ? "up" : "down"} size={14} />}
                  </button>
                  {edit && (
                    <>
                      <button type="button" className="chip-btn" aria-label={t("chips.rename", { name: c })} title={t("chips.rename", { name: c })} onClick={() => setRenaming(c)}>
                        <Icon name="edit" size={14} />
                      </button>
                      <button type="button" className="chip-btn" aria-label={t("grid.deleteCol", { name: c })} title={t("grid.deleteCol", { name: c })} onClick={() => remove(c)}>
                        <Icon name="close" size={14} />
                      </button>
                    </>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
        <div style={{ height: v.getTotalSize(), position: "relative" }}>
          {v.getVirtualItems().map((vi) => {
            const i = vi.index;
            const r = shown[i];
            const side = canReorder && dragRow !== null && overRow === i && dragRow !== i ? ` drop-${dragRow < i ? "after" : "before"}` : "";
            return (
              <div
                key={vi.key}
                className={`tr${side}`}
                role="row"
                aria-rowindex={i + 2}
                style={{ ...grid, position: "absolute", top: 0, left: 0, height: vi.size, transform: `translateY(${vi.start}px)` }}
                onDragOver={canReorder && dragRow !== null ? (e) => (e.preventDefault(), setOverRow(i)) : undefined}
                onDrop={(e) => {
                  e.preventDefault();
                  if (canReorder && dragRow !== null && dragRow !== i) save(columns, moveItem(rows, dragRow, i));
                  setDragRow(null);
                  setOverRow(null);
                }}
              >
                <div className="td rowctl" role="cell">
                  {canReorder && (
                    <button
                      type="button"
                      className="chip-btn handle"
                      draggable
                      aria-label={t("preview.moveRow", { n: i + 1 })}
                      title={t("preview.moveRow", { n: i + 1 })}
                      onDragStart={(e) => {
                        setDragRow(i);
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", String(i));
                        const tr = e.currentTarget.closest(".tr");
                        if (tr) e.dataTransfer.setDragImage(tr, 0, 0);
                      }}
                      onDragEnd={() => (setDragRow(null), setOverRow(null))}
                      onKeyDown={(e) => {
                        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                        e.preventDefault();
                        save(columns, moveItem(rows, i, e.key === "ArrowUp" ? i - 1 : i + 1));
                      }}
                    >
                      <Icon name="grip" size={14} />
                    </button>
                  )}
                  <span className="muted">{i + 1}</span>
                  {edit && (
                    <button type="button" className="chip-btn" aria-label={t("preview.deleteRow", { n: i + 1 })} title={t("preview.deleteRow", { n: i + 1 })} onClick={() => removeRow(r)}>
                      <Icon name="trash" size={14} />
                    </button>
                  )}
                </div>
                {columns.map((c) => (
                  <Cell
                    key={c}
                    v={r[c] ?? ""}
                    editing={editing?.row === r && editing.col === c}
                    onEdit={edit ? () => setEditing({ row: r, col: c }) : undefined}
                    onSave={(val) => commitCell(r, c, val)}
                    onCancel={() => setEditing(null)}
                  />
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
```

- [ ] Create `extension/src/ui/grid/ExportMenu.tsx`:

```tsx
import { useEffect, useRef, useState } from "react";
import * as XLSX from "xlsx";
import type { Row } from "@hasat/shared";
import { toCSV, toJSON, toJSONL, toTSV } from "../../core/export";
import { t } from "../i18n";
import { Icon } from "../icons";
import { errMsg } from "../shared";

function download(name: string, data: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** "Dışa aktar ▾": the rows as shown in CSV, Excel, JSON, JSONL or to the clipboard (TSV, pastes into a spreadsheet). A native <details>, so it opens with Enter/Space. */
export function ExportMenu({ name, columns, rows }: { name: string; columns: string[]; rows: Row[] }) {
  const menu = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => menu.current && !menu.current.contains(e.target as Node) && (menu.current.open = false);
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  const base = name.replace(/[^\w.-]+/g, "_").slice(0, 60) || "data";
  const formats: [string, () => unknown][] = [
    ["CSV", () => download(`${base}.csv`, toCSV(columns, rows), "text/csv;charset=utf-8")],
    [
      "Excel",
      () => {
        const ws = XLSX.utils.json_to_sheet(rows.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? ""]))), { header: columns });
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "data");
        XLSX.writeFile(wb, `${base}.xlsx`);
      },
    ],
    ["JSON", () => download(`${base}.json`, toJSON(columns, rows), "application/json")],
    ["JSONL", () => download(`${base}.jsonl`, toJSONL(columns, rows), "application/x-ndjson")],
    [
      t("export.copy"),
      async () => {
        await navigator.clipboard.writeText(toTSV(columns, rows));
        setNote(t("export.copied", { count: rows.length }));
      },
    ],
  ];
  async function run(f: () => unknown) {
    if (menu.current) menu.current.open = false;
    setNote("");
    try {
      await f();
    } catch (e) {
      setNote(errMsg(e));
    }
  }
  return (
    <span className="row">
      {note && (
        <span className="muted" role="status">
          {note}
        </span>
      )}
      <details
        className="menu"
        ref={menu}
        onToggle={(e) => setOpen(e.currentTarget.open)}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || !e.currentTarget.open) return;
          e.currentTarget.open = false;
          e.currentTarget.querySelector("summary")?.focus();
        }}
      >
        <summary className="btn btn-secondary">
          <Icon name="download" /> {t("export.title")} <Icon name="chevron" size={14} />
        </summary>
        <div className="menu-list">
          {formats.map(([label, f]) => (
            <button key={label} type="button" className="menu-item" onClick={() => void run(f)}>
              {label}
            </button>
          ))}
        </div>
      </details>
    </span>
  );
}
```

- [ ] Edit `extension/src/ui/i18n/en.ts`:

Replace:

```ts
  "diff.removed": "−{count} removed",
  "diff.changed": "{count} changed",
  "diff.none": "No changes",
} as const;

export type Key = keyof typeof en;
```

with:

```ts
  "diff.removed": "−{count} removed",
  "diff.changed": "{count} changed",
  "diff.none": "No changes",

  "grid.search": "Search rows",
  "grid.countOf": "{shown} / {count} {count, row|rows}",
  "grid.clearToReorder": "Clear the sort and search to move rows.",
  "grid.rowDeleted": "Row deleted ·",
  "grid.undo": "Undo",
  "grid.colHint": "Click to sort",
  "grid.colHintEdit": "Click to sort · double-click to rename · drag or Alt+←/→ to move",
  "grid.deleteCol": "Delete column {name}",
  "grid.confirmDeleteCol": "Delete column “{name}”?",
  "grid.whileRunning": "Editing is available once the run finishes.",
  "grid.readOnlyDaemon": "Read only — this run is kept by the daemon.",
  "export.title": "Export",
  "export.copy": "Copy to clipboard",
  "export.copied": "Copied {count} {count, row|rows}",
} as const;

export type Key = keyof typeof en;
```


- [ ] Edit `extension/src/ui/i18n/tr.ts`:

Replace:

```ts
  "diff.removed": "−{count} kalkan",
  "diff.changed": "{count} değişti",
  "diff.none": "Değişiklik yok",
};
```

with:

```ts
  "diff.removed": "−{count} kalkan",
  "diff.changed": "{count} değişti",
  "diff.none": "Değişiklik yok",

  "grid.search": "Satırlarda ara",
  "grid.countOf": "{shown} / {count} satır",
  "grid.clearToReorder": "Satır taşımak için sıralamayı ve aramayı temizleyin.",
  "grid.rowDeleted": "Satır silindi ·",
  "grid.undo": "Geri al",
  "grid.colHint": "Sıralamak için tıklayın",
  "grid.colHintEdit": "Sıralamak için tıklayın · yeniden adlandırmak için çift tıklayın · taşımak için sürükleyin ya da Alt+←/→",
  "grid.deleteCol": "{name} sütununu sil",
  "grid.confirmDeleteCol": "“{name}” sütunu silinsin mi?",
  "grid.whileRunning": "Düzenleme, çalıştırma bitince açılır.",
  "grid.readOnlyDaemon": "Salt okunur — bu çalıştırma daemon'da tutuluyor.",
  "export.title": "Dışa aktar",
  "export.copy": "Panoya kopyala",
  "export.copied": "{count} satır kopyalandı",
};
```


- [ ] Edit `extension/src/ui/icons.tsx`:

Replace:

```tsx
  info: "M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0M12 9h.01M11 12h1v4h1",
  spinner: "M12 3a9 9 0 1 0 9 9",
  undo: "M9 14l-4 -4l4 -4M5 10h11a4 4 0 1 1 0 8h-1",
} as const;

export type IconName = keyof typeof PATHS;
```

with:

```tsx
  info: "M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0M12 9h.01M11 12h1v4h1",
  spinner: "M12 3a9 9 0 1 0 9 9",
  undo: "M9 14l-4 -4l4 -4M5 10h11a4 4 0 1 1 0 8h-1",
  runs: "M3 5a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-14M3 10h18M10 3v18",
  search: "M3 10a7 7 0 1 0 14 0a7 7 0 1 0 -14 0M21 21l-6 -6",
  copy: "M7 9.667a2.667 2.667 0 0 1 2.667 -2.667h8.666a2.667 2.667 0 0 1 2.667 2.667v8.666a2.667 2.667 0 0 1 -2.667 2.667h-8.666a2.667 2.667 0 0 1 -2.667 -2.667l0 -8.666M4.012 16.737a2.005 2.005 0 0 1 -1.012 -1.737v-10c0 -1.1 .9 -2 2 -2h10c.75 0 1.158 .385 1.5 1",
  chevron: "M6 9l6 6l6 -6",
  up: "M12 5l0 14M16 9l-4 -4M8 9l4 -4",
  down: "M12 5l0 14M16 15l-4 4M8 15l4 4",
} as const;

export type IconName = keyof typeof PATHS;
```


- [ ] Create `extension/static/masa.css`:

```css
/* the Hasat masası (extension/src/ui/masa, ui/grid); tokens and kit in theme.css. Useful from 960px wide. */
.page{display:flex;flex-direction:column;gap:14px;min-width:0}
.back-link{align-self:flex-start;margin-left:-6px}
.page-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}
.page-title{display:flex;flex-direction:column;gap:6px;min-width:0}
.page-title h1{font-size:24px;overflow-wrap:anywhere}
.page-head .card{width:min(420px,100%)}
.run-meta{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.grow{flex:1}

/* data grid (ui/grid) */
.grid-wrap{display:flex;flex-direction:column;gap:8px;min-width:0}
.grid-toolbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.grid-search{position:relative;display:flex;align-items:center;width:260px;max-width:100%}
.grid-search .icon{position:absolute;left:9px;color:var(--text-2);pointer-events:none}
.grid-search .input{padding-left:32px}
.tbl{max-height:calc(100vh - 250px);overflow:auto;border:1px solid var(--border);border-radius:12px;background:var(--card)}
.tr{display:grid;width:max-content;min-width:100%;border-bottom:1px solid var(--border)}
.tr:not(.th):hover{background:color-mix(in srgb,var(--surface) 55%,transparent)}
.th{position:sticky;top:0;z-index:1;background:var(--surface)}
.td{min-width:0;height:34px;padding:0 8px;line-height:33px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;border-right:1px solid var(--border)}
.td:focus-visible{outline-offset:-2px}
.td img{height:22px;vertical-align:middle;margin-right:6px;border-radius:4px}
.td.editing{padding:2px}
.td.editing input,.gh input{width:100%;height:100%;min-height:26px;padding:0 6px;border:1px solid var(--accent);border-radius:4px;background:var(--card);color:var(--text)}
.gh,.rowctl{display:flex;align-items:center;gap:2px}
.gh{padding:0 2px 0 4px;font-weight:500}
.gh[draggable="true"]{cursor:grab}
.gh-sort{flex:1;display:flex;align-items:center;gap:4px;min-width:0;height:28px;padding:0 4px;border:0;border-radius:6px;background:none;color:var(--text);font-weight:500;text-align:left;cursor:pointer}
.gh-sort:hover{background:var(--card)}
.rowctl{padding:0 2px;color:var(--text-2)}
.rowctl>span{min-width:2.4em;text-align:right;font-variant-numeric:tabular-nums}
.tr.drop-before{box-shadow:inset 0 3px 0 var(--accent)}.tr.drop-after{box-shadow:inset 0 -3px 0 var(--accent)}

/* "Dışa aktar ▾" (a <details> menu) */
.menu{position:relative}
.menu>summary{list-style:none}
.menu>summary::-webkit-details-marker{display:none}
.menu-list{position:absolute;right:0;top:calc(100% + 4px);z-index:5;display:flex;flex-direction:column;min-width:190px;padding:4px;background:var(--card);border:1px solid var(--border-strong);border-radius:10px;box-shadow:0 8px 24px rgb(0 0 0 / .14)}
.menu-item{min-height:32px;padding:4px 10px;border:0;border-radius:6px;background:none;color:var(--text);text-align:left;cursor:pointer}
.menu-item:hover,.menu-item:focus-visible{background:var(--surface)}
```

- [ ] Edit `shared/src/export.ts`:

Replace:

```ts
export function toJSON(columns: string[], rows: Row[]): string {
  return JSON.stringify(rows.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? ""]))), null, 2);
}
```

with:

```ts
export function toJSON(columns: string[], rows: Row[]): string {
  return JSON.stringify(rows.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? ""]))), null, 2);
}

/** One JSON object per line, in column order. */
export const toJSONL = (columns: string[], rows: Row[]): string => rows.map((r) => JSON.stringify(Object.fromEntries(columns.map((c) => [c, r[c] ?? ""]))) + "\n").join("");
```


- [ ] **Step 4: Run the tests again**

```bash
safe npx vitest run extension/test/grid.test.tsx extension/test/export.test.ts
```

Expected: PASS (every test in these files).

- [ ] **Step 5: All gates**

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

Expected: `Tests  467 passed (467)`, typecheck and build clean.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat(ext): the data grid moves to ui/grid on the kit — restyled, translated, keyboard moves; export menu with JSONL" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Run view (panel and daemon runs); "Tarif yap" from a kept recipe draft

**Files:**
- Modify: `extension/src/db.ts`
- Modify: `extension/src/ui/daemon.ts`
- Modify: `extension/src/ui/i18n/en.ts`
- Modify: `extension/src/ui/i18n/tr.ts`
- Create: `extension/src/ui/masa/RunView.tsx`
- Modify: `extension/src/ui/sidepanel/DaemonView.tsx`
- Modify: `extension/src/ui/sidepanel/Header.tsx`
- Modify: `extension/src/ui/sidepanel/RunStep.tsx`
- Modify: `extension/src/ui/sidepanel/SaveRecipe.tsx`
- Delete: `extension/src/ui/table/TableView.tsx`
- Modify: `extension/src/ui/table/main.tsx`
- Modify: `extension/static/style.css`
- Modify: `extension/static/table.html`
- Modify: `extension/test/runstep.test.tsx`
- Create: `extension/test/runview.test.tsx`

`masa/RunView.tsx`: title, status and source chips, rows, start and duration, then the grid. A **panel run** (IndexedDB) is editable once finished (writes queued one at a time, state first, a failed write re-reads), refreshes every 2 s while running (with Durdur), and has Sil (two clicks, like recipes) and "Tarif yap". A **daemon run** is read-only: `get_run` pages of 500 until `next_offset` is null (the first load fills in as pages arrive), refreshed every 3 s while running, with "Tarife git" for a recipe run; without a connected daemon it shows the daemon-needed state pointing at Bağlantılar.

"Tarif yap" needs what the run was made of, which only the panel tool knows: `RunStep` now keeps the tool's recipe draft on the finished run (`TableMeta.recipe`, the `RecipeDraft` type moves to `db.ts`); the masa offers "Tarif yap" (the panel's `SaveRecipe`) for runs that have one. `useBridgeStatus` moves from the panel header to `ui/daemon.ts` and answers `null` until the worker first replies (no "daemon needed" flash). Until the masa page exists (Task 11), `table.html?id=N` shows this run view.

- [ ] **Step 1: Write the failing tests**

- [ ] Edit `extension/test/runstep.test.tsx`:

Replace:

```tsx
import "fake-indexeddb/auto";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addRows, createTable, getRows, replaceRows } from "../src/db";
import type { JobResult } from "../src/jobs";
import { setLang } from "../src/ui/i18n";
import { RunStep } from "../src/ui/sidepanel/RunStep";
```

with:

```tsx
import "fake-indexeddb/auto";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_OPTIONS } from "@hasat/shared";
import { addRows, createTable, getRows, getTable, replaceRows } from "../src/db";
import type { JobResult } from "../src/jobs";
import { setLang } from "../src/ui/i18n";
import { RunStep } from "../src/ui/sidepanel/RunStep";
```

Replace:

```tsx
    expect(document.activeElement?.tagName).toBe("H3");
    expect(document.activeElement?.textContent).toBe("Durduruldu");
  });
});
```

with:

```tsx
    expect(document.activeElement?.tagName).toBe("H3");
    expect(document.activeElement?.textContent).toBe("Durduruldu");
  });
  it("keeps the tool's recipe draft on the finished run, for the masa's Tarif yap", async () => {
    const id = await createTable({ name: "t", url: "u", kind: "list", createdAt: 1, columns: ["a"], rowCount: 0, status: "completed" });
    const draft = { mode: "text" as const, start: { urls: ["https://shop.test/a"] }, options: DEFAULT_OPTIONS };
    render(<RunStep run={{ running: false, result: result(id) }} recipe={{ draft: () => draft, columns: ["a"], defaultName: "Metin" }} onStop={() => {}} onAgain={() => {}} onHome={() => {}} />);
    for (let i = 0; i < 50 && !(await getTable(id))?.recipe; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
    expect((await getTable(id))?.recipe).toEqual(draft);
  });
});
```


- [ ] Create `extension/test/runview.test.tsx`:

```tsx
import "fake-indexeddb/auto";
import { act } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS } from "@hasat/shared";
import { addRows, createTable, getRows, getTable } from "../src/db";
import { setLang } from "../src/ui/i18n";
import { RunView } from "../src/ui/masa/RunView";
import { byText, click, key, render } from "./render";

let bridge = "connected";
const fetchMock = vi.fn();
vi.stubGlobal("chrome", {
  runtime: { sendMessage: async () => ({ status: bridge }) },
  storage: { local: { get: async () => ({ daemonToken: "ab".repeat(32) }) } },
});
vi.stubGlobal("fetch", fetchMock);
beforeAll(() => {
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600); // the grid's virtualizer needs a height
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1000);
});
beforeEach(() => {
  setLang("tr");
  bridge = "connected";
  fetchMock.mockReset();
});
afterEach(() => void (document.body.innerHTML = ""));

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await act(() => new Promise((r) => setTimeout(r, 5)));
  expect(ok()).toBe(true);
};
const body = (r: unknown) => new Response(JSON.stringify(r));
const UUID = "0b6f1c2e-8d4a-4c3b-9e1f-2a3b4c5d6e7f";

describe("run view — panel run", () => {
  it("title, status, source and rows; a cell edit is saved to IndexedDB; Sil asks twice, then goes back to the list", async () => {
    const id = await createTable({ name: "Dizüstüler", url: "https://shop.test/", kind: "list", createdAt: Date.now(), columns: ["name"], rowCount: 2, status: "completed", ms: 4000 });
    await addRows(id, 0, [{ name: "a" }, { name: "b" }]);
    const { el } = render(<RunView route={{ page: "run", source: "panel", id }} />);
    await until(() => el.querySelectorAll(".tr:not(.th)").length === 2);
    expect(el.querySelector("h1")?.textContent).toBe("Dizüstüler");
    expect([...el.querySelectorAll(".run-meta .tag")].map((c) => c.textContent)).toEqual(["Tamamlandı", "Panel"]);
    expect(el.querySelector(".run-meta")?.textContent).toContain("2 satır");
    expect(byText(el, "button", "Tarif yap")).toBeUndefined(); // no recipe draft kept on this run

    act(() => void el.querySelectorAll(".tr:not(.th) .td")[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    const input = el.querySelector(".td.editing input") as HTMLInputElement;
    input.value = "A";
    key(input, "Enter");
    await act(() => new Promise((r) => setTimeout(r, 30))); // the write is queued
    expect(await getRows(id)).toEqual([{ name: "A" }, { name: "b" }]);

    click(byText(el, "button", "Sil"));
    click(byText(el, "button", "Gerçekten sil"));
    await until(() => location.hash === "#/runs");
    expect(await getTable(id)).toBeUndefined();
  });

  it("a running run is read only and says why; a run with a kept recipe draft offers Tarif yap", async () => {
    const running = await createTable({ name: "r", url: "u", kind: "list", createdAt: 1, columns: ["a"], rowCount: 0, status: "running" });
    const v = render(<RunView route={{ page: "run", source: "panel", id: running }} />);
    await until(() => v.el.textContent?.includes("Düzenleme, çalıştırma bitince açılır.") ?? false);
    expect(byText(v.el, "button", "Durdur")).toBeDefined();
    expect(byText(v.el, "button", "Sil")).toBeUndefined();
    v.unmount();

    const id = await createTable({ name: "t", url: "u", kind: "list", createdAt: 1, columns: ["a"], rowCount: 0, status: "completed", recipe: { mode: "list", start: { urls: ["https://shop.test/"] }, options: DEFAULT_OPTIONS } });
    const { el } = render(<RunView route={{ page: "run", source: "panel", id }} />);
    await until(() => !!byText(el, "button", "Tarif yap"));
  });
});

describe("run view — daemon run", () => {
  it("read only, every page of rows via get_run, named after its recipe, with the way to it", async () => {
    const summary = { run_id: UUID, status: "completed", source: "schedule", row_count: 3, started_at: new Date().toISOString(), mode: "list", recipe_id: "rcp_1", recipe_name: "Kahve" };
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      const a = JSON.parse(String(init.body));
      return body(a.offset === 0 ? { ...summary, rows: [{ n: "1" }, { n: "2" }], next_offset: 2 } : { ...summary, rows: [{ n: "3" }], next_offset: null });
    });
    const { el } = render(<RunView route={{ page: "run", source: "daemon", id: UUID }} />);
    await until(() => el.querySelectorAll(".tr:not(.th)").length === 3);
    expect(fetchMock.mock.calls.map(([u, i]) => [String(u).replace(/^.*\/api\//, ""), JSON.parse(String((i as RequestInit).body)).offset])).toEqual([
      ["get_run", 0],
      ["get_run", 2],
    ]);
    expect(el.querySelector("h1")?.textContent).toBe("Kahve");
    expect([...el.querySelectorAll(".run-meta .tag")].map((c) => c.textContent)).toEqual(["Tamamlandı", "Zamanlama"]);
    expect(el.textContent).toContain("Salt okunur — bu çalıştırma daemon'da tutuluyor.");
    expect(el.querySelector(".handle, .td[tabindex]")).toBeNull();
    expect(byText(el, "a", "Tarife git")?.getAttribute("href")).toBe("#/recipes/rcp_1");
  });

  it("without a connected daemon: the daemon-needed state pointing at Bağlantılar", async () => {
    bridge = "unpaired";
    const { el } = render(<RunView route={{ page: "run", source: "daemon", id: UUID }} />);
    await until(() => el.textContent?.includes("Bunun için daemon gerekli") ?? false);
    expect(el.querySelector('a[href="#/connections"]')).not.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run them and watch them fail**

```bash
safe npx vitest run extension/test/runview.test.tsx extension/test/runstep.test.tsx
```

Expected: FAIL — `Failed to resolve import "../src/ui/masa/RunView"`; the RunStep draft test reads `recipe: undefined`.

- [ ] **Step 3: Implement**

- [ ] Edit `extension/src/db.ts`:

Replace:

```ts
import type { Row } from "@hasat/shared";

export type TableStatus = "running" | "completed" | "partial" | "failed" | "cancelled";
export type TableMeta = {
  id?: number;
  name: string;
```

with:

```ts
import type { Recipe, Row } from "@hasat/shared";

export type TableStatus = "running" | "completed" | "partial" | "failed" | "cancelled";
/** What a panel tool contributes to a recipe; name, key, schedule and id are filled in when it is saved. */
export type RecipeDraft = Omit<Recipe, "kind" | "schemaVersion" | "id" | "name" | "key" | "schedule">;
export type TableMeta = {
  id?: number;
  name: string;
```

Replace:

```ts
  rowCount: number;
  status: TableStatus;
  ms?: number;
};
type StoreName = "tables" | "rows";
```

with:

```ts
  rowCount: number;
  status: TableStatus;
  ms?: number;
  /** what the run was made of, written by the panel when it ends: the masa's "Tarif yap" saves it as a recipe */
  recipe?: RecipeDraft;
};
type StoreName = "tables" | "rows";
```


- [ ] Edit `extension/src/ui/daemon.ts`:

Replace:

```ts
import { DEFAULT_PORT, type Recipe } from "@hasat/shared";
import { t } from "./i18n";

/** True once the bridge has verified the daemon (mutual HMAC): only then does the panel send it the token over HTTP. */
export const daemonConnected = (): Promise<boolean> =>
  chrome.runtime.sendMessage({ type: "bridgeStatus" }).then(
```

with:

```ts
import { useEffect, useState } from "react";
import { DEFAULT_PORT, type Recipe } from "@hasat/shared";
import type { BridgeStatus } from "../sw/bridge";
import { t } from "./i18n";

/** The service worker's daemon bridge status, polled (it changes without an event a page could listen to); null until the first answer. */
export function useBridgeStatus(everyMs = 2000): BridgeStatus | null {
  const [status, setStatus] = useState<BridgeStatus | null>(null);
  useEffect(() => {
    const tick = () =>
      chrome.runtime
        .sendMessage({ type: "bridgeStatus" })
        .then((r: { status?: BridgeStatus } | undefined) => setStatus(r?.status ?? "unpaired"))
        .catch(() => setStatus("unpaired"));
    void tick();
    const i = setInterval(tick, everyMs);
    return () => clearInterval(i);
  }, [everyMs]);
  return status;
}

/** True once the bridge has verified the daemon (mutual HMAC): only then does the panel send it the token over HTTP. */
export const daemonConnected = (): Promise<boolean> =>
  chrome.runtime.sendMessage({ type: "bridgeStatus" }).then(
```


- [ ] Edit `extension/src/ui/i18n/en.ts`:

Replace:

```ts
  "diff.changed": "{count} changed",
  "diff.none": "No changes",

  "grid.search": "Search rows",
  "grid.countOf": "{shown} / {count} {count, row|rows}",
  "grid.clearToReorder": "Clear the sort and search to move rows.",
```

with:

```ts
  "diff.changed": "{count} changed",
  "diff.none": "No changes",

  "nav.runs": "Runs",
  "nav.recipes": "Recipes",
  "nav.connections": "Connections",
  "nav.settings": "Settings",
  "masa.needDaemon": "This needs the daemon — pair it in Connections.",
  "run.allRuns": "All runs",
  "run.missing": "This run was not found — it may have been deleted.",
  "run.loadingRows": "Loading rows… {count} / {total}",
  "run.toRecipe": "Open the recipe",
  "grid.search": "Search rows",
  "grid.countOf": "{shown} / {count} {count, row|rows}",
  "grid.clearToReorder": "Clear the sort and search to move rows.",
```


- [ ] Edit `extension/src/ui/i18n/tr.ts`:

Replace:

```ts
  "diff.changed": "{count} değişti",
  "diff.none": "Değişiklik yok",

  "grid.search": "Satırlarda ara",
  "grid.countOf": "{shown} / {count} satır",
  "grid.clearToReorder": "Satır taşımak için sıralamayı ve aramayı temizleyin.",
```

with:

```ts
  "diff.changed": "{count} değişti",
  "diff.none": "Değişiklik yok",

  "nav.runs": "Çalıştırmalar",
  "nav.recipes": "Tarifler",
  "nav.connections": "Bağlantılar",
  "nav.settings": "Ayarlar",
  "masa.needDaemon": "Bunun için daemon gerekli — Bağlantılar'dan eşleştirin.",
  "run.allRuns": "Tüm çalıştırmalar",
  "run.missing": "Bu çalıştırma bulunamadı — silinmiş olabilir.",
  "run.loadingRows": "Satırlar yükleniyor… {count} / {total}",
  "run.toRecipe": "Tarife git",
  "grid.search": "Satırlarda ara",
  "grid.countOf": "{shown} / {count} satır",
  "grid.clearToReorder": "Satır taşımak için sıralamayı ve aramayı temizleyin.",
```


- [ ] Create `extension/src/ui/masa/RunView.tsx`:

```tsx
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { Row } from "@hasat/shared";
import { deleteTable, getRows, getTable, replaceRows, updateTable, type TableMeta } from "../../db";
import { daemonCall, useBridgeStatus } from "../daemon";
import { DataGrid, type GridEdit } from "../grid/DataGrid";
import { ExportMenu } from "../grid/ExportMenu";
import { dateTime, duration, t } from "../i18n";
import { Icon } from "../icons";
import { Button, Chip, EmptyState } from "../kit";
import { errMsg } from "../shared";
import { STATUS_TONE } from "../sidepanel/RunStep";
import { SaveRecipe } from "../sidepanel/SaveRecipe";
import { routeHash, type Route } from "./route";
import { fromDaemon, fromPanel, type DaemonRun, type RunItem } from "./runs";

type RunRoute = Extract<Route, { page: "run" }>;
/** get_run's answer: the run summary, a page of rows and where the next page starts. */
export type DaemonRunPage = DaemonRun & { rows: Row[]; next_offset: number | null; error?: string; sink_errors?: string[] };

const colsOf = (rows: Row[]) => [...new Set(rows.flatMap((r) => Object.keys(r)))];
const Back = () => (
  <a className="btn btn-ghost back-link" href={routeHash({ page: "runs" })}>
    <Icon name="back" /> {t("run.allRuns")}
  </a>
);

/** The "daemon needed" state, with the way to Bağlantılar. */
export const NeedDaemon = ({ text = t("masa.needDaemon") }: { text?: string }) => (
  <EmptyState
    icon="plug"
    text={text}
    action={
      <a className="btn btn-secondary" href={routeHash({ page: "connections" })}>
        <Icon name="plug" /> {t("nav.connections")}
      </a>
    }
  />
);

function RunHead({ run, children }: { run: RunItem; children?: ReactNode }) {
  return (
    <header className="page-head">
      <div className="page-title">
        <h1>{run.name}</h1>
        <p className="run-meta">
          <Chip tone={STATUS_TONE[run.status]}>{t(`status.${run.status}`)}</Chip>
          <Chip>{t(`source.${run.source}`)}</Chip>
          <span>{t("home.rows", { count: run.rows })}</span>
          <span className="muted">{dateTime(run.started)}</span>
          {run.ms !== undefined && <span className="muted">{duration(run.ms / 1000)}</span>}
        </p>
      </div>
      {children && <div className="actions">{children}</div>}
    </header>
  );
}

/** A panel run (IndexedDB): editable once it has finished, like the old table page; refreshed every 2 s while it runs. */
function PanelRun({ id }: { id: number }) {
  const [meta, setMeta] = useState<TableMeta | null | undefined>(); // undefined = loading, null = not found
  const [rows, setRows] = useState<Row[]>([]);
  const [note, setNote] = useState("");
  const [armed, setArmed] = useState(false); // delete needs a second click
  const queue = useRef(Promise.resolve()); // one write at a time, in order
  const load = useCallback(async () => {
    try {
      const m = await getTable(id);
      setMeta(m ?? null);
      if (m) setRows(await getRows(id));
    } catch (e) {
      setNote(errMsg(e));
      setMeta(null);
    }
  }, [id]);
  useEffect(() => void load(), [load]);
  const running = meta?.status === "running";
  useEffect(() => {
    if (!running) return;
    const i = setInterval(() => void load(), 2000);
    return () => clearInterval(i);
  }, [running, load]);

  if (meta === undefined) return <p className="muted">{t("common.loading")}</p>;
  if (meta === null)
    return (
      <div className="page">
        <Back />
        <EmptyState icon="warn" tone="danger" text={note || t("run.missing")} />
      </div>
    );
  const columns = meta.columns.length ? meta.columns : colsOf(rows);
  /** The state changes first (a follow-up edit sees the new rows), then IndexedDB; a failed write says so and re-reads it. */
  const write = (f: () => Promise<void>) =>
    void (queue.current = queue.current.then(async () => {
      setNote("");
      try {
        await f();
      } catch (e) {
        setNote(t("run.notSaved", { error: errMsg(e) }));
        await load();
      }
    }));
  const edit: GridEdit | undefined = running
    ? undefined // the job's final write would overwrite any edit
    : {
        save(cols, data) {
          setMeta({ ...meta, columns: cols, rowCount: data.length });
          setRows(data);
          write(async () => {
            await replaceRows(id, data);
            await updateTable(id, { columns: cols, rowCount: data.length });
          });
        },
        reorder(cols) {
          setMeta({ ...meta, columns: cols });
          write(() => updateTable(id, { columns: cols }));
        },
      };
  async function remove() {
    try {
      await deleteTable(id);
      location.hash = routeHash({ page: "runs" });
    } catch (e) {
      setNote(errMsg(e));
    }
  }
  return (
    <div className="page">
      <Back />
      <RunHead run={fromPanel({ ...meta, id })}>
        {running && (
          <Button variant="danger" icon="stop" onClick={() => void chrome.runtime.sendMessage({ type: "cancelJob", tableId: id }).catch(() => {}).then(load)}>
            {t("run.stop")}
          </Button>
        )}
        {!running && meta.recipe && <SaveRecipe draft={() => meta.recipe ?? null} columns={columns} defaultName={meta.name} />}
        {!running && (
          <Button variant={armed ? "danger" : "ghost"} icon="trash" onClick={() => (armed ? void remove() : setArmed(true))}>
            {armed ? t("recipes.confirmDelete") : t("common.delete")}
          </Button>
        )}
      </RunHead>
      {note && (
        <p className="error" role="alert">
          {note}
        </p>
      )}
      <DataGrid columns={columns} rows={rows} edit={edit} readOnlyNote={running ? t("grid.whileRunning") : undefined} actions={(shown) => <ExportMenu name={meta.name} columns={columns} rows={shown} />} />
    </div>
  );
}

/** A daemon run: read only, its rows fetched page by page with get_run; refreshed every 3 s while it runs. */
function DaemonRunView({ id }: { id: string }) {
  const status = useBridgeStatus();
  const connected = status === "connected";
  const [info, setInfo] = useState<DaemonRunPage | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!connected) return;
    let alive = true;
    void (async () => {
      setLoading(true);
      try {
        const all: Row[] = [];
        for (let offset: number | null = 0; offset !== null; ) {
          const page: DaemonRunPage = await daemonCall<DaemonRunPage>("get_run", { run_id: id, offset, limit: 500 });
          if (!alive) return;
          if (offset === 0) setInfo(page);
          all.push(...page.rows);
          if (tick === 0) setRows([...all]); // the first load fills in as pages arrive; a refresh swaps at the end
          offset = page.next_offset;
        }
        setRows(all);
      } catch (e) {
        if (alive) setErr(errMsg(e));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [id, connected, tick]);
  const running = info?.status === "running";
  useEffect(() => {
    if (!running || loading) return;
    const i = setTimeout(() => setTick((n) => n + 1), 3000);
    return () => clearTimeout(i);
  }, [running, loading]);

  if (status === null) return <p className="muted">{t("common.loading")}</p>;
  if (!connected)
    return (
      <div className="page">
        <Back />
        <NeedDaemon />
      </div>
    );
  if (!info)
    return (
      <div className="page">
        <Back />
        {err ? <EmptyState icon="warn" tone="danger" text={err} /> : <p className="muted">{t("common.loading")}</p>}
      </div>
    );
  const columns = colsOf(rows);
  const name = fromDaemon(info).name;
  return (
    <div className="page">
      <Back />
      <RunHead run={fromDaemon(info)}>
        {info.recipe_id && (
          <a className="btn btn-secondary" href={routeHash({ page: "recipe", id: info.recipe_id })}>
            <Icon name="recipe" /> {t("run.toRecipe")}
          </a>
        )}
      </RunHead>
      {info.error && <p className="error">{info.error}</p>}
      {info.sink_errors?.length ? <p className="error">{t("recipes.sinkErrors", { errors: info.sink_errors.join("; ") })}</p> : null}
      {err && (
        <p className="error" role="alert">
          {err}
        </p>
      )}
      <DataGrid
        columns={columns}
        rows={rows}
        readOnlyNote={loading && tick === 0 ? t("run.loadingRows", { count: rows.length, total: info.row_count }) : t("grid.readOnlyDaemon")}
        actions={(shown) => <ExportMenu name={name} columns={columns} rows={shown} />}
      />
    </div>
  );
}

/** The run view: a panel run or a daemon run, by route. */
export function RunView({ route }: { route: RunRoute }) {
  return route.source === "panel" ? <PanelRun key={route.id} id={route.id} /> : <DaemonRunView key={route.id} id={route.id} />;
}
```

- [ ] Edit `extension/src/ui/sidepanel/DaemonView.tsx`:

Replace:

```tsx
import { useEffect, useState } from "react";
import { t } from "../i18n";
import { Button, Card, Field, StatusDot } from "../kit";
import { useBridgeStatus } from "./Header";

const TONE = { connected: "ok", connecting: "warn", unpaired: "neutral", unauthorized: "danger" } as const;

/** Bağlantılar: the daemon status, automatic pairing (native messaging) and the manual token as fallback. */
export function DaemonView() {
  const status = useBridgeStatus(1500);
  const [token, setToken] = useState("");
  const [port, setPort] = useState("");
  const [err, setErr] = useState("");
```

with:

```tsx
import { useEffect, useState } from "react";
import { useBridgeStatus } from "../daemon";
import { t } from "../i18n";
import { Button, Card, Field, StatusDot } from "../kit";

const TONE = { connected: "ok", connecting: "warn", unpaired: "neutral", unauthorized: "danger" } as const;

/** Bağlantılar: the daemon status, automatic pairing (native messaging) and the manual token as fallback. */
export function DaemonView() {
  const status = useBridgeStatus(1500) ?? "unpaired";
  const [token, setToken] = useState("");
  const [port, setPort] = useState("");
  const [err, setErr] = useState("");
```


- [ ] Edit `extension/src/ui/sidepanel/Header.tsx`:

Replace:

```tsx
import { useEffect, useState } from "react";
import type { BridgeStatus } from "../../sw/bridge";
import { t } from "../i18n";
import { Button, Logo, type Tone } from "../kit";
import { openMasa } from "../shared";

const TONE: Record<BridgeStatus, Tone> = { connected: "ok", connecting: "warn", unpaired: "neutral", unauthorized: "danger" };

/** The service worker's daemon bridge status, polled (it changes without an event the panel could listen to). */
export function useBridgeStatus(everyMs = 2000): BridgeStatus {
  const [status, setStatus] = useState<BridgeStatus>("unpaired");
  useEffect(() => {
    const tick = () =>
      chrome.runtime
        .sendMessage({ type: "bridgeStatus" })
        .then((r: { status?: BridgeStatus } | undefined) => setStatus(r?.status ?? "unpaired"))
        .catch(() => {});
    void tick();
    const i = setInterval(tick, everyMs);
    return () => clearInterval(i);
  }, [everyMs]);
  return status;
}

/** Monogram + wordmark, the daemon dot (opens Bağlantılar), "Masa", and — until milestone C moves them to the masa — "Diğer" (recipes, connection, settings). */
export function Header({ locked, onConnections, onMore }: { locked: boolean; onConnections: () => void; onMore: () => void }) {
  const status = useBridgeStatus();
  const label = t(`daemon.${status}` as const);
  return (
    <header className="ph">
```

with:

```tsx
import type { BridgeStatus } from "../../sw/bridge";
import { useBridgeStatus } from "../daemon";
import { t } from "../i18n";
import { Button, Logo, type Tone } from "../kit";
import { openMasa } from "../shared";

const TONE: Record<BridgeStatus, Tone> = { connected: "ok", connecting: "warn", unpaired: "neutral", unauthorized: "danger" };

/** Monogram + wordmark, the daemon dot (opens Bağlantılar), "Masa", and — until milestone C moves them to the masa — "Diğer" (recipes, connection, settings). */
export function Header({ locked, onConnections, onMore }: { locked: boolean; onConnections: () => void; onMore: () => void }) {
  const status = useBridgeStatus() ?? "unpaired";
  const label = t(`daemon.${status}` as const);
  return (
    <header className="ph">
```


- [ ] Edit `extension/src/ui/sidepanel/RunStep.tsx`:

Replace:

```tsx

/** Step 3 of every tool: live progress and Stop, then the outcome, the first rows and the actions. */
export function RunStep({ run, onStop, recipe, onAgain, onHome }: { run: RunState | null; onStop: () => void; recipe?: RecipeOffer; onAgain: () => void; onHome: () => void }) {
  if (!run) return null;
  if (run.running) return <Live p={run.progress} t0={run.t0} onStop={onStop} />;
  const r = run.result;
```

with:

```tsx

/** Step 3 of every tool: live progress and Stop, then the outcome, the first rows and the actions. */
export function RunStep({ run, onStop, recipe, onAgain, onHome }: { run: RunState | null; onStop: () => void; recipe?: RecipeOffer; onAgain: () => void; onHome: () => void }) {
  // the masa's "Tarif yap" needs what the run was made of, and only the tool knows it: kept on the run once it ends
  const ended = run && !run.running && run.result.tableId > 0 ? run.result.tableId : 0;
  useEffect(() => {
    const draft = ended ? recipe?.draft() : null;
    if (draft) void updateTable(ended, { recipe: draft }).catch(() => {});
  }, [ended]); // once per run, with the settings it ran with
  if (!run) return null;
  if (run.running) return <Live p={run.progress} t0={run.t0} onStop={onStop} />;
  const r = run.result;
```


- [ ] Edit `extension/src/ui/sidepanel/SaveRecipe.tsx`:

Replace:

```tsx
import { useState } from "react";
import type { Recipe } from "@hasat/shared";
import { daemonCall, daemonConnected, downloadRecipe } from "../daemon";
import { t } from "../i18n";
import { Button, Card, Field, Select } from "../kit";
import { errMsg } from "../shared";

/** What a tool contributes to a recipe; name, key, schedule and id are filled in here. */
export type RecipeDraft = Omit<Recipe, "kind" | "schemaVersion" | "id" | "name" | "key" | "schedule">;

/** "Tarif yap": saves to the daemon when connected (name, optional cron schedule, key column), otherwise downloads a .recipe.json file. */
export function SaveRecipe({ draft, columns, defaultName }: { draft: () => RecipeDraft | null; columns: string[]; defaultName: string }) {
```

with:

```tsx
import { useState } from "react";
import type { Recipe } from "@hasat/shared";
import type { RecipeDraft } from "../../db";
import { daemonCall, daemonConnected, downloadRecipe } from "../daemon";
import { t } from "../i18n";
import { Button, Card, Field, Select } from "../kit";
import { errMsg } from "../shared";

export type { RecipeDraft };

/** "Tarif yap": saves to the daemon when connected (name, optional cron schedule, key column), otherwise downloads a .recipe.json file. */
export function SaveRecipe({ draft, columns, defaultName }: { draft: () => RecipeDraft | null; columns: string[]; defaultName: string }) {
```


- [ ] Delete `extension/src/ui/table/TableView.tsx`: `git rm extension/src/ui/table/TableView.tsx`

- [ ] Edit `extension/src/ui/table/main.tsx`:

Replace:

```tsx
import { createRoot } from "react-dom/client";
import { initTheme } from "../theme";
import { TableList } from "./TableList";
import { TableView } from "./TableView";

void initTheme();
const id = Number(new URLSearchParams(location.search).get("id"));
createRoot(document.getElementById("root")!).render(id ? <TableView id={id} /> : <TableList />);
```

with:

```tsx
import { createRoot } from "react-dom/client";
import { initLang } from "../i18n";
import { RunView } from "../masa/RunView";
import { initTheme } from "../theme";
import { TableList } from "./TableList";

await Promise.all([initLang(), initTheme()]).catch(() => {}); // a storage error must not leave the page blank
const id = Number(new URLSearchParams(location.search).get("id"));
createRoot(document.getElementById("root")!).render(
  id ? (
    <div className="app">
      <RunView route={{ page: "run", source: "panel", id }} />
    </div>
  ) : (
    <TableList />
  ),
);
```


- [ ] Edit `extension/static/style.css`:

Replace:

```css
.thumbs{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}.thumbs img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:8px}
.sample{overflow:auto;font-size:12px}.sample table{border-collapse:collapse}
.sample td,.sample th{border:1px solid var(--line);padding:3px 6px;white-space:nowrap;max-width:160px;overflow:hidden;text-overflow:ellipsis}
.toolbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.toolbar input{max-width:280px}
.tbl{height:calc(100vh - 90px);overflow:auto;border:1px solid var(--line);border-radius:10px}
.tr{display:grid;width:max-content;min-width:100%;border-bottom:1px solid var(--line)}
.th{position:sticky;top:0;background:var(--panel);z-index:1;font-weight:600}
.td{min-width:0;padding:6px 8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-right:1px solid var(--line);height:34px}
.td img{height:22px;vertical-align:middle;margin-right:6px;border-radius:4px}
.chip{display:inline-flex;align-items:center;gap:4px}.chip[draggable=true]{cursor:grab}
.chip input{width:9em;padding:0 5px;font-size:12px;border-radius:6px}
.chip-btn{background:none;border:0;padding:0 2px;border-radius:4px;color:var(--muted);font-size:12px;line-height:1}.chip-btn:hover{color:var(--accent)}
.drop-before{box-shadow:inset 3px 0 0 var(--accent)}.drop-after{box-shadow:inset -3px 0 0 var(--accent)}
.tr.drop-before{box-shadow:inset 0 3px 0 var(--accent)}.tr.drop-after{box-shadow:inset 0 -3px 0 var(--accent)}
.td.editing{padding:2px}.td.editing input{height:100%;padding:0 6px;border-radius:4px}
.rowctl{display:flex;align-items:center;gap:4px}.handle{cursor:grab;user-select:none;letter-spacing:-2px}
```

with:

```css
.thumbs{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}.thumbs img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:8px}
.sample{overflow:auto;font-size:12px}.sample table{border-collapse:collapse}
.sample td,.sample th{border:1px solid var(--line);padding:3px 6px;white-space:nowrap;max-width:160px;overflow:hidden;text-overflow:ellipsis}
```


- [ ] Edit `extension/static/table.html`:

Replace:

```html
<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hasat · Data</title><link rel="stylesheet" href="theme.css"><link rel="stylesheet" href="style.css"></head>
<body><div id="root"></div><script type="module" src="table.js"></script></body></html>
```

with:

```html
<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hasat · Data</title><link rel="stylesheet" href="theme.css"><link rel="stylesheet" href="style.css"><link rel="stylesheet" href="masa.css"></head>
<body><div id="root"></div><script type="module" src="table.js"></script></body></html>
```


- [ ] **Step 4: Run the tests again**

```bash
safe npx vitest run extension/test/runview.test.tsx extension/test/runstep.test.tsx
```

Expected: PASS (every test in these files).

- [ ] **Step 5: All gates**

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

Expected: `Tests  472 passed (472)`, typecheck and build clean.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat(ext): masa run view — panel runs editable, daemon runs read only via get_run pages; Tarif yap from the kept recipe draft" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: Diff summary under a recipe run

**Files:**
- Modify: `extension/src/ui/i18n/en.ts`
- Modify: `extension/src/ui/i18n/tr.ts`
- Create: `extension/src/ui/masa/DiffSummary.tsx`
- Modify: `extension/src/ui/masa/RunView.tsx`
- Modify: `extension/src/ui/masa/runs.ts`
- Modify: `extension/static/masa.css`
- Create: `extension/test/diffsummary.test.tsx`
- Modify: `extension/test/runs.test.ts`
- Modify: `extension/test/runview.test.tsx`

Under a completed daemon run that belongs to a recipe: `list_runs {recipe_id, limit: 200}` finds the recipe's previous completed run (`previousCompleted`), `diff_runs {run_a, run_b, limit: 50}` compares them, and a `<details>` card shows "Önceki çalıştırmaya göre: +3 yeni · −1 kalkan · 4 değişti", opening into the added, removed and changed lists. A recipe without a key column has no diff (`diff_runs` refuses; nothing is shown). The recipe page (Task 12) reuses `diffWithPrevious`.

- [ ] **Step 1: Write the failing tests**

- [ ] Create `extension/test/diffsummary.test.tsx`:

```tsx
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLang } from "../src/ui/i18n";
import { DiffSummary } from "../src/ui/masa/DiffSummary";
import { render } from "./render";

const fetchMock = vi.fn();
vi.stubGlobal("chrome", { runtime: { sendMessage: async () => ({ status: "connected" }) }, storage: { local: { get: async () => ({ daemonToken: "ab".repeat(32) }) } } });
vi.stubGlobal("fetch", fetchMock);
beforeEach(() => {
  setLang("tr");
  fetchMock.mockReset();
});
afterEach(() => void (document.body.innerHTML = ""));
const settle = () => act(() => new Promise((r) => setTimeout(r, 20)));
const calls = () => fetchMock.mock.calls.map(([u, i]) => [String(u).replace(/^.*\/api\//, ""), JSON.parse(String((i as RequestInit).body))]);
const run = (run_id: string, status: string) => ({ run_id, status, row_count: 1, started_at: "", mode: "list", recipe_id: "rcp_1" });

describe("diff summary", () => {
  it("compares with the recipe's previous completed run and opens into the lists", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      new Response(
        JSON.stringify(
          url.endsWith("/list_runs")
            ? { total: 3, runs: [run("b", "completed"), run("x", "failed"), run("a", "completed")] }
            : { key: "title", counts: { added: 3, removed: 1, changed: 4 }, added: [{ title: "Yeni kahve" }], removed: [{ title: "Eski" }], changed: [{ key: "Latte", changes: { price: { from: "10", to: "12" } } }], truncated: true },
        ),
      ),
    );
    const { el } = render(<DiffSummary run={run("b", "completed")} />);
    await settle();
    expect(calls()).toEqual([
      ["list_runs", { recipe_id: "rcp_1", limit: 200 }],
      ["diff_runs", { run_a: "a", run_b: "b", limit: 50 }],
    ]);
    expect(el.querySelector("summary")?.textContent).toBe("Önceki çalıştırmaya göre: +3 yeni · −1 kalkan · 4 değişti");
    expect([...el.querySelectorAll("h3")].map((h) => h.textContent)).toEqual(["Yeni (3)", "Kalkan (1)", "Değişen (4)"]);
    expect(el.textContent).toContain("price 10 → 12");
    expect(el.textContent).toContain("Listeler ilk 50 kaydı gösteriyor.");
  });

  it("nothing for a run that is not a completed recipe run, or has no earlier completed run, or no key column", async () => {
    expect(render(<DiffSummary run={{ ...run("b", "completed"), recipe_id: undefined }} />).el.innerHTML).toBe("");
    render(<DiffSummary run={run("b", "running")} />);
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith("/list_runs") ? new Response(JSON.stringify({ runs: [run("b", "completed"), run("a", "completed")] })) : new Response(JSON.stringify({ error: "no key column: pass key" }), { status: 400 }),
    );
    const { el } = render(<DiffSummary run={run("b", "completed")} />);
    await settle();
    expect(el.innerHTML).toBe("");
  });
});
```

- [ ] Edit `extension/test/runs.test.ts`:

Replace:

```ts
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TableMeta } from "../src/db";
import { setLang } from "../src/ui/i18n";
import { diffSummary, filterRuns, fromDaemon, fromPanel, mergeRuns, type DaemonRun } from "../src/ui/masa/runs";

beforeEach(() => setLang("tr"));
afterEach(() => setLang("en"));
```

with:

```ts
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TableMeta } from "../src/db";
import { setLang } from "../src/ui/i18n";
import { diffSummary, filterRuns, fromDaemon, fromPanel, mergeRuns, previousCompleted, type DaemonRun } from "../src/ui/masa/runs";

beforeEach(() => setLang("tr"));
afterEach(() => setLang("en"));
```

Replace:

```ts
    expect(filterRuns(all, { source: "all", status: "failed" }).map((r) => r.key)).toEqual(["p2"]);
    expect(filterRuns(all, { source: "all", status: "all", q: " kah" }).map((r) => r.key)).toEqual(["db"]);
  });
  it("diff summary: the non-zero parts, or no changes", () => {
    expect(diffSummary({ added: 3, removed: 1, changed: 4 })).toBe("+3 yeni · −1 kalkan · 4 değişti");
    expect(diffSummary({ added: 0, removed: 2, changed: 0 })).toBe("−2 kalkan");
```

with:

```ts
    expect(filterRuns(all, { source: "all", status: "failed" }).map((r) => r.key)).toEqual(["p2"]);
    expect(filterRuns(all, { source: "all", status: "all", q: " kah" }).map((r) => r.key)).toEqual(["db"]);
  });
  it("a diff compares with the recipe's previous completed run", () => {
    const r = (run_id: string, status: DaemonRun["status"]) => ({ run_id, status, row_count: 0, started_at: "", mode: "list" });
    const runs = [r("new", "completed"), r("this", "completed"), r("failed", "failed"), r("older", "completed"), r("oldest", "completed")];
    expect(previousCompleted(runs, "this")?.run_id).toBe("older");
    expect(previousCompleted(runs, "oldest")).toBeUndefined();
    expect(previousCompleted(runs, "missing")).toBeUndefined();
  });
  it("diff summary: the non-zero parts, or no changes", () => {
    expect(diffSummary({ added: 3, removed: 1, changed: 4 })).toBe("+3 yeni · −1 kalkan · 4 değişti");
    expect(diffSummary({ added: 0, removed: 2, changed: 0 })).toBe("−2 kalkan");
```


- [ ] Edit `extension/test/runview.test.tsx`:

Replace:

```tsx
describe("run view — daemon run", () => {
  it("read only, every page of rows via get_run, named after its recipe, with the way to it", async () => {
    const summary = { run_id: UUID, status: "completed", source: "schedule", row_count: 3, started_at: new Date().toISOString(), mode: "list", recipe_id: "rcp_1", recipe_name: "Kahve" };
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      const a = JSON.parse(String(init.body));
      return body(a.offset === 0 ? { ...summary, rows: [{ n: "1" }, { n: "2" }], next_offset: 2 } : { ...summary, rows: [{ n: "3" }], next_offset: null });
    });
    const { el } = render(<RunView route={{ page: "run", source: "daemon", id: UUID }} />);
    await until(() => el.querySelectorAll(".tr:not(.th)").length === 3);
    expect(fetchMock.mock.calls.map(([u, i]) => [String(u).replace(/^.*\/api\//, ""), JSON.parse(String((i as RequestInit).body)).offset])).toEqual([
      ["get_run", 0],
      ["get_run", 2],
    ]);
```

with:

```tsx
describe("run view — daemon run", () => {
  it("read only, every page of rows via get_run, named after its recipe, with the way to it", async () => {
    const summary = { run_id: UUID, status: "completed", source: "schedule", row_count: 3, started_at: new Date().toISOString(), mode: "list", recipe_id: "rcp_1", recipe_name: "Kahve" };
    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.endsWith("/list_runs")) return body({ runs: [summary] }); // the diff summary's lookup: no earlier run
      const a = JSON.parse(String(init.body));
      return body(a.offset === 0 ? { ...summary, rows: [{ n: "1" }, { n: "2" }], next_offset: 2 } : { ...summary, rows: [{ n: "3" }], next_offset: null });
    });
    const { el } = render(<RunView route={{ page: "run", source: "daemon", id: UUID }} />);
    await until(() => el.querySelectorAll(".tr:not(.th)").length === 3);
    expect(fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/get_run")).map(([u, i]) => [String(u).replace(/^.*\/api\//, ""), JSON.parse(String((i as RequestInit).body)).offset])).toEqual([
      ["get_run", 0],
      ["get_run", 2],
    ]);
```


- [ ] **Step 2: Run them and watch them fail**

```bash
safe npx vitest run extension/test/diffsummary.test.tsx extension/test/runs.test.ts extension/test/runview.test.tsx
```

Expected: FAIL — `Failed to resolve import "../src/ui/masa/DiffSummary"` and `previousCompleted is not a function`.

- [ ] **Step 3: Implement**

- [ ] Edit `extension/src/ui/i18n/en.ts`:

Replace:

```ts
  "export.title": "Export",
  "export.copy": "Copy to clipboard",
  "export.copied": "Copied {count} {count, row|rows}",
} as const;

export type Key = keyof typeof en;
```

with:

```ts
  "export.title": "Export",
  "export.copy": "Copy to clipboard",
  "export.copied": "Copied {count} {count, row|rows}",

  "diff.title": "Since the previous run:",
  "diff.addedList": "New ({count})",
  "diff.removedList": "Removed ({count})",
  "diff.changedList": "Changed ({count})",
  "diff.truncated": "The lists show the first {limit}.",
} as const;

export type Key = keyof typeof en;
```


- [ ] Edit `extension/src/ui/i18n/tr.ts`:

Replace:

```ts
  "export.title": "Dışa aktar",
  "export.copy": "Panoya kopyala",
  "export.copied": "{count} satır kopyalandı",
};
```

with:

```ts
  "export.title": "Dışa aktar",
  "export.copy": "Panoya kopyala",
  "export.copied": "{count} satır kopyalandı",

  "diff.title": "Önceki çalıştırmaya göre:",
  "diff.addedList": "Yeni ({count})",
  "diff.removedList": "Kalkan ({count})",
  "diff.changedList": "Değişen ({count})",
  "diff.truncated": "Listeler ilk {limit} kaydı gösteriyor.",
};
```


- [ ] Create `extension/src/ui/masa/DiffSummary.tsx`:

```tsx
import { useEffect, useState, type ReactNode } from "react";
import type { Row } from "@hasat/shared";
import { daemonCall } from "../daemon";
import { t } from "../i18n";
import { diffSummary, previousCompleted, type DaemonRuns } from "./runs";

/** diff_runs' answer. */
export type Diff = {
  key: string;
  counts: { added: number; removed: number; changed: number };
  added: Row[];
  removed: Row[];
  changed: { key: string; changes: Record<string, { from: string; to: string }> }[];
  truncated?: true;
};
const LIMIT = 50;

/** diff_runs between a completed recipe run and the recipe's completed run before it; null when there is none (or no key column). */
export async function diffWithPrevious(run: { run_id: string; recipe_id?: string; status: string }, limit = LIMIT): Promise<Diff | null> {
  if (!run.recipe_id || run.status !== "completed") return null;
  const { runs } = await daemonCall<DaemonRuns>("list_runs", { recipe_id: run.recipe_id, limit: 200 });
  const prev = previousCompleted(runs, run.run_id);
  // a recipe without a key column has no diff: diff_runs says so, and that is not an error worth showing
  return prev ? daemonCall<Diff>("diff_runs", { run_a: prev.run_id, run_b: run.run_id, limit }).catch(() => null) : null;
}

/** Under a recipe run's grid: "+3 yeni · −1 kalkan · 4 değişti" since the previous completed run, opening into the lists. */
export function DiffSummary({ run }: { run: { run_id: string; recipe_id?: string; status: string } }) {
  const [diff, setDiff] = useState<Diff | null>(null);
  useEffect(() => {
    let alive = true;
    diffWithPrevious(run).then((d) => alive && setDiff(d), () => {});
    return () => {
      alive = false;
    };
  }, [run.run_id, run.status]); // the run object is a new one on every refresh
  if (!diff) return null;
  const label = (r: Row) => r[diff.key] || Object.values(r).find(Boolean) || "—";
  const lists: [string, ReactNode[]][] = [
    [t("diff.addedList", { count: diff.counts.added }), diff.added.map(label)],
    [t("diff.removedList", { count: diff.counts.removed }), diff.removed.map(label)],
    [
      t("diff.changedList", { count: diff.counts.changed }),
      diff.changed.map((c) => (
        <>
          <span className="ellipsis">{c.key}</span>
          {Object.entries(c.changes).map(([col, ch]) => (
            <span key={col} className="diff-change">
              <span className="mono">{col}</span> {ch.from || "—"} → {ch.to || "—"}
            </span>
          ))}
        </>
      )),
    ],
  ];
  return (
    <details className="card diff">
      <summary>
        <strong>{t("diff.title")}</strong> <span>{diffSummary(diff.counts)}</span>
      </summary>
      {lists.map(
        ([title, items]) =>
          items.length > 0 && (
            <section key={title}>
              <h3>{title}</h3>
              <ul className="diff-list">
                {items.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            </section>
          ),
      )}
      {diff.truncated && <p className="muted">{t("diff.truncated", { limit: LIMIT })}</p>}
    </details>
  );
}
```

- [ ] Edit `extension/src/ui/masa/RunView.tsx`:

Replace:

```tsx
import { errMsg } from "../shared";
import { STATUS_TONE } from "../sidepanel/RunStep";
import { SaveRecipe } from "../sidepanel/SaveRecipe";
import { routeHash, type Route } from "./route";
import { fromDaemon, fromPanel, type DaemonRun, type RunItem } from "./runs";
```

with:

```tsx
import { errMsg } from "../shared";
import { STATUS_TONE } from "../sidepanel/RunStep";
import { SaveRecipe } from "../sidepanel/SaveRecipe";
import { DiffSummary } from "./DiffSummary";
import { routeHash, type Route } from "./route";
import { fromDaemon, fromPanel, type DaemonRun, type RunItem } from "./runs";
```

Replace:

```tsx
        readOnlyNote={loading && tick === 0 ? t("run.loadingRows", { count: rows.length, total: info.row_count }) : t("grid.readOnlyDaemon")}
        actions={(shown) => <ExportMenu name={name} columns={columns} rows={shown} />}
      />
    </div>
  );
}
```

with:

```tsx
        readOnlyNote={loading && tick === 0 ? t("run.loadingRows", { count: rows.length, total: info.row_count }) : t("grid.readOnlyDaemon")}
        actions={(shown) => <ExportMenu name={name} columns={columns} rows={shown} />}
      />
      <DiffSummary run={info} />
    </div>
  );
}
```


- [ ] Edit `extension/src/ui/masa/runs.ts`:

Replace:

```ts
  const parts = [c.added && t("diff.added", { count: c.added }), c.removed && t("diff.removed", { count: c.removed }), c.changed && t("diff.changed", { count: c.changed })].filter(Boolean);
  return parts.length ? parts.join(" · ") : t("diff.none");
}
```

with:

```ts
  const parts = [c.added && t("diff.added", { count: c.added }), c.removed && t("diff.removed", { count: c.removed }), c.changed && t("diff.changed", { count: c.changed })].filter(Boolean);
  return parts.length ? parts.join(" · ") : t("diff.none");
}

/** The recipe's completed run before this one, in list_runs' answer for the recipe (newest first): what a diff compares against. */
export function previousCompleted(runs: DaemonRun[], runId: string): DaemonRun | undefined {
  const i = runs.findIndex((r) => r.run_id === runId);
  return i < 0 ? undefined : runs.slice(i + 1).find((r) => r.status === "completed");
}
```


- [ ] Edit `extension/static/masa.css`:

Replace:

```css
.menu-list{position:absolute;right:0;top:calc(100% + 4px);z-index:5;display:flex;flex-direction:column;min-width:190px;padding:4px;background:var(--card);border:1px solid var(--border-strong);border-radius:10px;box-shadow:0 8px 24px rgb(0 0 0 / .14)}
.menu-item{min-height:32px;padding:4px 10px;border:0;border-radius:6px;background:none;color:var(--text);text-align:left;cursor:pointer}
.menu-item:hover,.menu-item:focus-visible{background:var(--surface)}
```

with:

```css
.menu-list{position:absolute;right:0;top:calc(100% + 4px);z-index:5;display:flex;flex-direction:column;min-width:190px;padding:4px;background:var(--card);border:1px solid var(--border-strong);border-radius:10px;box-shadow:0 8px 24px rgb(0 0 0 / .14)}
.menu-item{min-height:32px;padding:4px 10px;border:0;border-radius:6px;background:none;color:var(--text);text-align:left;cursor:pointer}
.menu-item:hover,.menu-item:focus-visible{background:var(--surface)}

/* diff summary under a recipe run */
.diff>summary{display:flex;align-items:center;gap:8px;min-height:28px;cursor:pointer}
.diff[open]>summary{margin-bottom:4px}
.diff section{display:flex;flex-direction:column;gap:4px}
.diff-list{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:2px;max-height:220px;overflow:auto}
.diff-list li{min-width:0}
.diff-change{margin-left:10px;color:var(--text-2)}
```


- [ ] **Step 4: Run the tests again**

```bash
safe npx vitest run extension/test/diffsummary.test.tsx extension/test/runs.test.ts extension/test/runview.test.tsx
```

Expected: PASS (every test in these files).

- [ ] **Step 5: All gates**

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

Expected: `Tests  475 passed (475)`, typecheck and build clean.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat(ext): diff summary under a recipe run" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 10: Çalıştırmalar: one list of panel and daemon runs

**Files:**
- Modify: `extension/src/ui/i18n/en.ts`
- Modify: `extension/src/ui/i18n/tr.ts`
- Create: `extension/src/ui/masa/RunList.tsx`
- Modify: `extension/static/masa.css`
- Create: `extension/test/runslist.test.tsx`

`masa/RunList.tsx`: panel runs and daemon runs (50 per page, "Daha fazla yükle (N kaldı)" from `total`) newest first in a table — name (a link to the run), source chip, status chip, rows, started, duration — with source and status filters. It refreshes every 2 s while a run is running (panel runs, and the first page of daemon runs). Without a daemon it lists panel runs and says where to pair. ponytail: older panel runs interleave with the loaded daemon pages only; loading more daemon runs fills in the rest.

- [ ] **Step 1: Write the failing tests**

- [ ] Create `extension/test/runslist.test.tsx`:

```tsx
import "fake-indexeddb/auto";
import { act } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTable } from "../src/db";
import { setLang } from "../src/ui/i18n";
import { RunList } from "../src/ui/masa/RunList";
import { byText, click, render } from "./render";

let bridge = "connected";
const fetchMock = vi.fn();
vi.stubGlobal("chrome", { runtime: { sendMessage: async () => ({ status: bridge }) }, storage: { local: { get: async () => ({ daemonToken: "ab".repeat(32) }) } } });
vi.stubGlobal("fetch", fetchMock);
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));
const names = (el: HTMLElement) => [...el.querySelectorAll("tbody .list-name")].map((td) => td.textContent);
const choose = (sel: Element, v: string) =>
  act(() => {
    (sel as HTMLSelectElement).value = v;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  });
const daemonRun = (run_id: string, started: number, source: string) => ({ run_id, status: "completed", source, row_count: 2, started_at: new Date(started).toISOString(), mode: "list", url: `https://${run_id}.test/` });

beforeAll(async () => {
  await createTable({ name: "Panel eski", url: "u", kind: "list", createdAt: 1_000, columns: [], rowCount: 4, status: "completed", ms: 3000 });
  await createTable({ name: "Panel yeni", url: "u", kind: "list", createdAt: 5_000, columns: [], rowCount: 1, status: "failed", ms: 500 });
});
beforeEach(() => {
  setLang("tr");
  bridge = "connected";
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (_u: string, init: RequestInit) => {
    const { offset } = JSON.parse(String(init.body));
    const runs = offset === 0 ? [daemonRun("mcp", 6_000, "mcp"), daemonRun("tarif", 3_000, "recipe")] : [daemonRun("eski", 500, "schedule")];
    return new Response(JSON.stringify({ total: 3, runs }));
  });
});
afterEach(() => void (document.body.innerHTML = ""));

describe("Çalıştırmalar", () => {
  it("panel and daemon runs in one list, newest first, with source, status, rows and duration; pages with Daha fazla", async () => {
    const { el } = render(<RunList />);
    await settle();
    expect(names(el)).toEqual(["Liste · mcp.test", "Panel yeni", "Liste · tarif.test", "Panel eski"]);
    const first = el.querySelector("tbody tr")!;
    expect([...first.querySelectorAll(".tag")].map((c) => c.textContent)).toEqual(["MCP", "Tamamlandı"]);
    expect(el.querySelectorAll("tbody tr")[1].textContent).toContain("Başarısız");
    expect(el.querySelectorAll("tbody tr")[3].querySelector("a")?.getAttribute("href")).toMatch(/^#\/runs\/panel\/\d+$/);
    expect(el.querySelectorAll("tbody tr")[0].querySelector("a")?.getAttribute("href")).toBe("#/runs/daemon/mcp");

    click(byText(el, "button", "Daha fazla yükle (1 kaldı)"));
    await settle();
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)![1].body))).toEqual({ offset: 2, limit: 50 });
    expect(names(el).at(-1)).toBe("Liste · eski.test");
    expect(byText(el, "button", "Daha fazla yükle (0 kaldı)")).toBeUndefined();
  });

  it("filters by source and by status", async () => {
    const { el } = render(<RunList />);
    await settle();
    const [source, status] = el.querySelectorAll("select");
    choose(source, "panel");
    expect(names(el)).toEqual(["Panel yeni", "Panel eski"]);
    choose(status, "failed");
    expect(names(el)).toEqual(["Panel yeni"]);
    choose(source, "mcp");
    expect(el.textContent).toContain("Bu filtrelere uyan çalıştırma yok.");
  });

  it("without the daemon: panel runs only, and where to pair it", async () => {
    bridge = "unpaired";
    const { el } = render(<RunList />);
    await settle();
    expect(names(el)).toEqual(["Panel yeni", "Panel eski"]);
    expect(el.textContent).toContain("daemon eşleştirilince burada görünür");
    expect(el.querySelector('a[href="#/connections"]')).not.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run them and watch them fail**

```bash
safe npx vitest run extension/test/runslist.test.tsx
```

Expected: FAIL — `Failed to resolve import "../src/ui/masa/RunList"`.

- [ ] **Step 3: Implement**

- [ ] Edit `extension/src/ui/i18n/en.ts`:

Replace:

```ts
  "diff.removedList": "Removed ({count})",
  "diff.changedList": "Changed ({count})",
  "diff.truncated": "The lists show the first {limit}.",
} as const;

export type Key = keyof typeof en;
```

with:

```ts
  "diff.removedList": "Removed ({count})",
  "diff.changedList": "Changed ({count})",
  "diff.truncated": "The lists show the first {limit}.",

  "runs.colName": "Name",
  "runs.colSource": "Source",
  "runs.colStatus": "Status",
  "runs.colRows": "Rows",
  "runs.colStarted": "Started",
  "runs.colDuration": "Duration",
  "runs.allSources": "All sources",
  "runs.allStatuses": "All statuses",
  "runs.more": "Load more ({count} left)",
  "runs.noDaemon": "Daemon runs (MCP, recipes, schedules) show here once the daemon is paired:",
  "runs.empty": "No runs yet — start one from the side panel.",
  "runs.noMatch": "No runs match these filters.",
} as const;

export type Key = keyof typeof en;
```


- [ ] Edit `extension/src/ui/i18n/tr.ts`:

Replace:

```ts
  "diff.removedList": "Kalkan ({count})",
  "diff.changedList": "Değişen ({count})",
  "diff.truncated": "Listeler ilk {limit} kaydı gösteriyor.",
};
```

with:

```ts
  "diff.removedList": "Kalkan ({count})",
  "diff.changedList": "Değişen ({count})",
  "diff.truncated": "Listeler ilk {limit} kaydı gösteriyor.",

  "runs.colName": "Ad",
  "runs.colSource": "Kaynak",
  "runs.colStatus": "Durum",
  "runs.colRows": "Satır",
  "runs.colStarted": "Başladı",
  "runs.colDuration": "Süre",
  "runs.allSources": "Tüm kaynaklar",
  "runs.allStatuses": "Tüm durumlar",
  "runs.more": "Daha fazla yükle ({count} kaldı)",
  "runs.noDaemon": "Daemon çalıştırmaları (MCP, tarifler, zamanlamalar) daemon eşleştirilince burada görünür:",
  "runs.empty": "Henüz çalıştırma yok — yan panelden bir tane başlatın.",
  "runs.noMatch": "Bu filtrelere uyan çalıştırma yok.",
};
```


- [ ] Create `extension/src/ui/masa/RunList.tsx`:

```tsx
import { useCallback, useEffect, useState } from "react";
import { listTables, type TableStatus } from "../../db";
import { daemonCall, useBridgeStatus } from "../daemon";
import { dateTime, duration, num, t } from "../i18n";
import { Button, Chip, EmptyState, Select } from "../kit";
import { errMsg } from "../shared";
import { STATUS_TONE } from "../sidepanel/RunStep";
import { routeHash } from "./route";
import { filterRuns, fromDaemon, fromPanel, mergeRuns, SOURCES, type DaemonRuns, type RunFilter, type RunItem } from "./runs";

export const PAGE = 50;
const STATUSES: TableStatus[] = ["running", "completed", "partial", "failed", "cancelled"];

/**
 * Çalıştırmalar: this browser's panel runs (IndexedDB) and, when the daemon is connected, its runs a page at a time,
 * newest first, filterable by source and status. Refreshed every 2 s while something runs.
 */
export function RunList() {
  const bridge = useBridgeStatus();
  const connected = bridge === "connected";
  const [panel, setPanel] = useState<RunItem[] | null>(null);
  const [daemon, setDaemon] = useState<RunItem[]>([]);
  const [total, setTotal] = useState(0);
  const [filter, setFilter] = useState<RunFilter>({ source: "all", status: "all" });
  const [err, setErr] = useState("");

  const loadPanel = useCallback(() => listTables().then((ts) => setPanel(ts.map((m) => fromPanel({ ...m, id: m.id! }))), (e: unknown) => setErr(errMsg(e))), []);
  /** A page of daemon runs from offset; offset 0 replaces the first page and keeps what was loaded beyond it. */
  const loadDaemon = useCallback(async (offset: number) => {
    try {
      const r = await daemonCall<DaemonRuns>("list_runs", { offset, limit: PAGE });
      const page = r.runs.map(fromDaemon);
      setTotal(r.total ?? offset + page.length);
      setDaemon((d) => (offset === 0 ? [...page, ...d.slice(PAGE)] : [...d.slice(0, offset), ...page]));
    } catch (e) {
      setErr(errMsg(e));
    }
  }, []);
  useEffect(() => void loadPanel(), [loadPanel]);
  useEffect(() => {
    if (connected) void loadDaemon(0);
    else setDaemon([]);
  }, [connected, loadDaemon]);

  const all = mergeRuns(panel ?? [], daemon);
  const panelRunning = panel?.some((r) => r.status === "running");
  const daemonRunning = daemon.slice(0, PAGE).some((r) => r.status === "running");
  useEffect(() => {
    if (!panelRunning && !daemonRunning) return;
    const i = setInterval(() => {
      if (panelRunning) void loadPanel();
      if (daemonRunning && connected) void loadDaemon(0);
    }, 2000);
    return () => clearInterval(i);
  }, [panelRunning, daemonRunning, connected, loadPanel, loadDaemon]);

  const shown = filterRuns(all, filter);
  return (
    <div className="page">
      <header className="page-head">
        <h1>{t("nav.runs")}</h1>
        <div className="actions">
          <Select<RunFilter["source"]>
            label={t("runs.colSource")}
            value={filter.source}
            options={[{ value: "all", label: t("runs.allSources") }, ...SOURCES.map((s) => ({ value: s, label: t(`source.${s}`) }))]}
            onChange={(source) => setFilter({ ...filter, source })}
          />
          <Select<RunFilter["status"]>
            label={t("runs.colStatus")}
            value={filter.status}
            options={[{ value: "all", label: t("runs.allStatuses") }, ...STATUSES.map((s) => ({ value: s, label: t(`status.${s}`) }))]}
            onChange={(status) => setFilter({ ...filter, status })}
          />
        </div>
      </header>
      {err && (
        <p className="error" role="alert">
          {err}
        </p>
      )}
      {bridge !== null && !connected && (
        <p className="muted">
          {t("runs.noDaemon")} <a href={routeHash({ page: "connections" })}>{t("nav.connections")}</a>
        </p>
      )}
      {panel === null ? (
        <p className="muted">{t("common.loading")}</p>
      ) : all.length === 0 ? (
        <EmptyState icon="runs" text={t("runs.empty")} />
      ) : shown.length === 0 ? (
        <EmptyState icon="search" text={t("runs.noMatch")} />
      ) : (
        <div className="list-scroll">
          <table className="list">
            <thead>
              <tr>
                <th scope="col">{t("runs.colName")}</th>
                <th scope="col">{t("runs.colSource")}</th>
                <th scope="col">{t("runs.colStatus")}</th>
                <th scope="col" className="num">
                  {t("runs.colRows")}
                </th>
                <th scope="col">{t("runs.colStarted")}</th>
                <th scope="col" className="num">
                  {t("runs.colDuration")}
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.key} onClick={(e) => (e.target as Element).closest("a") || (location.hash = routeHash(r.route))}>
                  <td className="list-name">
                    <a href={routeHash(r.route)}>{r.name}</a>
                  </td>
                  <td>
                    <Chip>{t(`source.${r.source}`)}</Chip>
                  </td>
                  <td>
                    <Chip tone={STATUS_TONE[r.status]}>{t(`status.${r.status}`)}</Chip>
                  </td>
                  <td className="num">{num(r.rows)}</td>
                  <td className="muted">{dateTime(r.started)}</td>
                  <td className="num muted">{r.ms === undefined ? "—" : duration(r.ms / 1000)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {connected && daemon.length < total && (
        <Button onClick={() => void loadDaemon(daemon.length)}>{t("runs.more", { count: total - daemon.length })}</Button>
      )}
    </div>
  );
}
```

- [ ] Edit `extension/static/masa.css`:

Replace:

```css
.diff-list{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:2px;max-height:220px;overflow:auto}
.diff-list li{min-width:0}
.diff-change{margin-left:10px;color:var(--text-2)}
```

with:

```css
.diff-list{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:2px;max-height:220px;overflow:auto}
.diff-list li{min-width:0}
.diff-change{margin-left:10px;color:var(--text-2)}

/* lists (Çalıştırmalar, Tarifler, a recipe's runs) */
.list-scroll{overflow-x:auto;border:1px solid var(--border);border-radius:12px;background:var(--card)}
.list{width:100%;border-collapse:collapse}
.list th{position:sticky;top:0;background:var(--surface);text-align:left;font-weight:500;color:var(--text-2);font-size:12px;padding:8px 12px;white-space:nowrap}
.list td{padding:8px 12px;border-top:1px solid var(--border);vertical-align:middle}
.list tbody tr{cursor:pointer}
.list tbody tr:hover{background:color-mix(in srgb,var(--surface) 55%,transparent)}
.list .num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.list-name{max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.list-name a{color:var(--text);font-weight:500;text-decoration:none}
.list-name a:hover{color:var(--accent);text-decoration:underline}
.page-head .actions .input{width:auto}
```


- [ ] **Step 4: Run the tests again**

```bash
safe npx vitest run extension/test/runslist.test.tsx
```

Expected: PASS (every test in these files).

- [ ] **Step 5: All gates**

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

Expected: `Tests  478 passed (478)`, typecheck and build clean.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat(ext): Çalıştırmalar — panel and daemon runs in one list with filters and paging" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 11: The masa shell: `masa.html`, header search, left nav, routing; `table.html` redirects; `openMasa` opens masa routes

**Files:**
- Modify: `extension/build.mjs`
- Modify: `extension/src/ui/i18n/en.ts`
- Modify: `extension/src/ui/i18n/tr.ts`
- Create: `extension/src/ui/masa/App.tsx`
- Create: `extension/src/ui/masa/main.tsx`
- Create: `extension/src/ui/masa/table.ts`
- Modify: `extension/src/ui/shared.ts`
- Modify: `extension/src/ui/sidepanel/Home.tsx`
- Modify: `extension/src/ui/sidepanel/RunStep.tsx`
- Delete: `extension/src/ui/table/TableList.tsx`
- Delete: `extension/src/ui/table/main.tsx`
- Modify: `extension/static/masa.css`
- Create: `extension/static/masa.html`
- Modify: `extension/static/table.html`
- Modify: `extension/test/masa.test.ts`
- Create: `extension/test/masaapp.test.tsx`

`masa.html` + `masa/main.tsx` + `masa/App.tsx`: header (monogram, "hasat masası" in Fraunces, the search, the daemon dot linking to Bağlantılar), the left nav (Çalıştırmalar, Tarifler, Bağlantılar, Ayarlar; `aria-current`, icons only below 1100 px, the whole app at least 960 px wide), and the page of the hash (focus moves to `<main>` on a route change). The search reads panel runs, daemon runs (200) and recipes when it gets focus and shows up to six of each as links. `table.html` becomes a redirect (`masa/table.ts`, the `table` build entry) and `ui/table/` is gone. `openMasa(route?)` opens or focuses `masa.html` (with a route it navigates the open tab); the panel's "Masada aç", recent runs and "Tümü" use it. Recipes, connections and settings still render the panel's views here until Tasks 12–13 move them.

- [ ] **Step 1: Write the failing tests**

- [ ] Edit `extension/test/masa.test.ts`:

Replace:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openMasa } from "../src/ui/shared";

const base = "chrome-extension://x/table.html";
const update = vi.fn(async () => ({}));
const create = vi.fn(async () => ({}));
let contexts: { documentUrl: string; tabId: number; windowId: number }[] = [];
```

with:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openMasa } from "../src/ui/shared";

const base = "chrome-extension://x/masa.html";
const update = vi.fn(async () => ({}));
const create = vi.fn(async () => ({}));
let contexts: { documentUrl: string; tabId: number; windowId: number }[] = [];
```

Replace:

```ts
  beforeEach(() => {
    update.mockClear();
    create.mockClear();
    contexts = [{ documentUrl: `${base}?id=3`, tabId: 9, windowId: 1 }];
  });
  it("without an id only focuses an open masa tab (it keeps the run it shows)", async () => {
    await openMasa();
    expect(update).toHaveBeenCalledWith(9, { active: true });
  });
  it("with an id shows that run", async () => {
    await openMasa(5);
    expect(update).toHaveBeenCalledWith(9, { active: true, url: `${base}?id=5` });
    contexts = [];
    await openMasa(5);
    expect(create).toHaveBeenCalledWith({ url: `${base}?id=5` });
  });
  it("never rejects (callers fire and forget)", async () => {
    update.mockRejectedValueOnce(new Error("No tab with id: 9"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(openMasa(5)).resolves.toBeUndefined();
    expect(err).toHaveBeenCalled();
  });
});
```

with:

```ts
  beforeEach(() => {
    update.mockClear();
    create.mockClear();
    contexts = [{ documentUrl: `${base}#/runs/panel/3`, tabId: 9, windowId: 1 }];
  });
  it("without a route only focuses an open masa tab (it keeps the page it shows)", async () => {
    await openMasa();
    expect(update).toHaveBeenCalledWith(9, { active: true });
  });
  it("with a route shows that page, in the open tab or a new one", async () => {
    await openMasa({ page: "run", source: "panel", id: 5 });
    expect(update).toHaveBeenCalledWith(9, { active: true, url: `${base}#/runs/panel/5` });
    await openMasa({ page: "run", source: "panel", id: 3 });
    expect(update).toHaveBeenLastCalledWith(9, { active: true }); // already there
    contexts = [];
    await openMasa({ page: "connections" });
    expect(create).toHaveBeenCalledWith({ url: `${base}#/connections` });
  });
  it("never rejects (callers fire and forget)", async () => {
    update.mockRejectedValueOnce(new Error("No tab with id: 9"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(openMasa({ page: "runs" })).resolves.toBeUndefined();
    expect(err).toHaveBeenCalled();
  });
});
```


- [ ] Create `extension/test/masaapp.test.tsx`:

```tsx
import "fake-indexeddb/auto";
import { act } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTable } from "../src/db";
import { setLang } from "../src/ui/i18n";
import { App } from "../src/ui/masa/App";
import { render } from "./render";

vi.stubGlobal("chrome", {
  runtime: { sendMessage: async () => ({ status: "unpaired" }) },
  storage: { local: { get: async () => ({}), set: async () => {} } },
});
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));
const go = (hash: string) =>
  act(() => {
    location.hash = hash;
    dispatchEvent(new HashChangeEvent("hashchange"));
  });
const type = (input: Element | null, v: string) =>
  act(() => {
    const i = input as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(i, v);
    i.dispatchEvent(new Event("input", { bubbles: true }));
  });

beforeAll(() => createTable({ name: "Kahve fiyatları", url: "u", kind: "list", createdAt: 1, columns: [], rowCount: 3, status: "completed" }));
beforeEach(() => setLang("tr"));
afterEach(() => void (document.body.innerHTML = ""));

describe("masa shell", () => {
  it("header, the four nav sections, and the page of the hash; the current section is marked", async () => {
    await go("#/runs");
    const { el } = render(<App />);
    await settle();
    expect(el.querySelector(".wordmark")?.textContent).toBe("hasat masası");
    const nav = [...el.querySelectorAll(".mnav a")];
    expect(nav.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Çalıştırmalar", "#/runs"],
      ["Tarifler", "#/recipes"],
      ["Bağlantılar", "#/connections"],
      ["Ayarlar", "#/settings"],
    ]);
    expect(el.querySelector('.mnav [aria-current="page"]')?.textContent).toBe("Çalıştırmalar");
    expect(el.querySelector("main h1")?.textContent).toBe("Çalıştırmalar");

    await go("#/settings");
    await settle();
    expect(el.querySelector('.mnav [aria-current="page"]')?.textContent).toBe("Ayarlar");
    expect(document.activeElement).toBe(el.querySelector("main"));
    await go("#/runs/panel/999");
    await settle();
    expect(el.querySelector('.mnav [aria-current="page"]')?.textContent).toBe("Çalıştırmalar");
    expect(el.textContent).toContain("Bu çalıştırma bulunamadı");
  });

  it("the header search finds runs by name and links to them", async () => {
    const { el } = render(<App />);
    const input = el.querySelector(".msearch input")!;
    act(() => void (input as HTMLInputElement).focus());
    type(input, "kahve");
    await settle();
    const hit = el.querySelector(".msearch-results a");
    expect(hit?.textContent).toContain("Kahve fiyatları");
    expect(hit?.getAttribute("href")).toMatch(/^#\/runs\/panel\/\d+$/);
    type(input, "zzz");
    expect(el.querySelector(".msearch-results")?.textContent).toBe("Bir şey bulunamadı.");
  });
});
```

- [ ] **Step 2: Run them and watch them fail**

```bash
safe npx vitest run extension/test/masaapp.test.tsx extension/test/masa.test.ts
```

Expected: FAIL — `Failed to resolve import "../src/ui/masa/App"`; `openMasa` still opens `table.html?id=5`.

- [ ] **Step 3: Implement**

- [ ] Edit `extension/build.mjs`:

Replace:

```js
  define: { "process.env.NODE_ENV": watch ? '"development"' : '"production"' },
};
const builds = [
  { ...common, format: "esm", entryPoints: { sw: "src/sw/index.ts", sidepanel: "src/ui/sidepanel/main.tsx", table: "src/ui/table/main.tsx", pair: "src/ui/pair.ts", confirm: "src/ui/confirm.ts" } },
  // executeScript({files}) needs a classic script
  { ...common, format: "iife", entryPoints: { content: "src/content/index.ts", nethook: "src/content/nethook.ts", netrelay: "src/content/netrelay.ts" } },
];
```

with:

```js
  define: { "process.env.NODE_ENV": watch ? '"development"' : '"production"' },
};
const builds = [
  { ...common, format: "esm", entryPoints: { sw: "src/sw/index.ts", sidepanel: "src/ui/sidepanel/main.tsx", masa: "src/ui/masa/main.tsx", table: "src/ui/masa/table.ts", pair: "src/ui/pair.ts", confirm: "src/ui/confirm.ts" } },
  // executeScript({files}) needs a classic script
  { ...common, format: "iife", entryPoints: { content: "src/content/index.ts", nethook: "src/content/nethook.ts", netrelay: "src/content/netrelay.ts" } },
];
```


- [ ] Edit `extension/src/ui/i18n/en.ts`:

Replace:

```ts
  "runs.noDaemon": "Daemon runs (MCP, recipes, schedules) show here once the daemon is paired:",
  "runs.empty": "No runs yet — start one from the side panel.",
  "runs.noMatch": "No runs match these filters.",
} as const;

export type Key = keyof typeof en;
```

with:

```ts
  "runs.noDaemon": "Daemon runs (MCP, recipes, schedules) show here once the daemon is paired:",
  "runs.empty": "No runs yet — start one from the side panel.",
  "runs.noMatch": "No runs match these filters.",

  "masa.nav": "Masa sections",
  "masa.search": "Search runs and recipes",
  "masa.searchResults": "Search results",
  "masa.noResults": "Nothing found.",
} as const;

export type Key = keyof typeof en;
```


- [ ] Edit `extension/src/ui/i18n/tr.ts`:

Replace:

```ts
  "runs.noDaemon": "Daemon çalıştırmaları (MCP, tarifler, zamanlamalar) daemon eşleştirilince burada görünür:",
  "runs.empty": "Henüz çalıştırma yok — yan panelden bir tane başlatın.",
  "runs.noMatch": "Bu filtrelere uyan çalıştırma yok.",
};
```

with:

```ts
  "runs.noDaemon": "Daemon çalıştırmaları (MCP, tarifler, zamanlamalar) daemon eşleştirilince burada görünür:",
  "runs.empty": "Henüz çalıştırma yok — yan panelden bir tane başlatın.",
  "runs.noMatch": "Bu filtrelere uyan çalıştırma yok.",

  "masa.nav": "Masa bölümleri",
  "masa.search": "Çalıştırma ve tariflerde ara",
  "masa.searchResults": "Arama sonuçları",
  "masa.noResults": "Bir şey bulunamadı.",
};
```


- [ ] Create `extension/src/ui/masa/App.tsx`:

```tsx
import { useEffect, useRef, useState } from "react";
import { listTables } from "../../db";
import { daemonCall, daemonConnected, useBridgeStatus } from "../daemon";
import { t } from "../i18n";
import { Icon, type IconName } from "../icons";
import { Chip, Logo, StatusDot, type Tone } from "../kit";
import { DaemonView } from "../sidepanel/DaemonView";
import { RecipesView } from "../sidepanel/RecipesView";
import { SettingsView } from "../sidepanel/SettingsView";
import { parseRoute, routeHash, sectionOf, type Route, type Section } from "./route";
import { RunList } from "./RunList";
import { filterRuns, fromDaemon, fromPanel, mergeRuns, type DaemonRuns, type RunItem } from "./runs";
import { RunView } from "./RunView";

const NAV: { section: Section; icon: IconName }[] = [
  { section: "runs", icon: "runs" },
  { section: "recipes", icon: "recipe" },
  { section: "connections", icon: "plug" },
  { section: "settings", icon: "settings" },
];
const DOT: Record<string, Tone> = { connected: "ok", connecting: "warn", unpaired: "neutral", unauthorized: "danger" };

/** The route of the page's hash, following hash changes (links, back/forward). */
export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(location.hash));
  useEffect(() => {
    const on = () => setRoute(parseRoute(location.hash));
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return route;
}

type Found = { runs: RunItem[]; recipes: { id: string; name: string }[] };

/** The header search: runs (both stores) and recipes by name; the results are links. Data is read when the field gets focus. */
function Search() {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Found | null>(null);
  async function load() {
    const panel = (await listTables().catch(() => [])).map((m) => fromPanel({ ...m, id: m.id! }));
    const live = await daemonConnected();
    const [daemon, recipes] = live
      ? await Promise.all([
          daemonCall<DaemonRuns>("list_runs", { limit: 200 }).then((r) => r.runs.map(fromDaemon), () => []),
          daemonCall<{ recipes: Found["recipes"] }>("list_recipes").then((r) => r.recipes, () => []),
        ])
      : [[], []];
    setData({ runs: mergeRuns(panel, daemon), recipes });
  }
  const ql = q.trim().toLocaleLowerCase();
  const runs = ql && data ? filterRuns(data.runs, { source: "all", status: "all", q }).slice(0, 6) : [];
  const recipes = ql && data ? data.recipes.filter((r) => r.name.toLocaleLowerCase().includes(ql)).slice(0, 6) : [];
  const close = () => (setQ(""), setOpen(false));
  return (
    <div
      className="msearch"
      onKeyDown={(e) => e.key === "Escape" && close()}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOpen(false)}
    >
      <Icon name="search" />
      <input
        className="input"
        type="search"
        placeholder={t("masa.search")}
        aria-label={t("masa.search")}
        aria-expanded={open && !!ql}
        aria-controls="msearch-results"
        value={q}
        onFocus={() => (setOpen(true), void load())}
        onChange={(e) => (setQ(e.target.value), setOpen(true))}
      />
      {open && ql && (
        <div id="msearch-results" className="msearch-results" role="region" aria-label={t("masa.searchResults")}>
          {!data ? (
            <p className="muted">{t("common.loading")}</p>
          ) : runs.length + recipes.length === 0 ? (
            <p className="muted">{t("masa.noResults")}</p>
          ) : (
            <>
              {runs.length > 0 && (
                <section>
                  <h3>{t("nav.runs")}</h3>
                  <ul>
                    {runs.map((r) => (
                      <li key={r.key}>
                        <a href={routeHash(r.route)} onClick={close}>
                          <span className="ellipsis">{r.name}</span>
                          <Chip>{t(`source.${r.source}`)}</Chip>
                        </a>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {recipes.length > 0 && (
                <section>
                  <h3>{t("nav.recipes")}</h3>
                  <ul>
                    {recipes.map((r) => (
                      <li key={r.id}>
                        <a href={routeHash({ page: "recipe", id: r.id })} onClick={close}>
                          <span className="ellipsis">{r.name}</span>
                        </a>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Page({ route }: { route: Route }) {
  if (route.page === "run") return <RunView route={route} />;
  if (route.page === "recipes" || route.page === "recipe") return <RecipesView onConnections={() => (location.hash = routeHash({ page: "connections" }))} />;
  if (route.page === "connections") return <DaemonView />;
  if (route.page === "settings") return <SettingsView />;
  return <RunList />;
}

/** Hasat masası: header (monogram, name, daemon dot, search), the left nav and the page of the hash route. */
export function App() {
  const route = useRoute();
  const section = sectionOf(route);
  const bridge = useBridgeStatus() ?? "unpaired";
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);
  const at = routeHash(route);
  useEffect(() => {
    if (first.current) first.current = false;
    else main.current?.focus(); // a new page: screen readers and keyboard start at its top
  }, [at]);
  return (
    <div className="masa">
      <header className="mh">
        <a className="brand" href={routeHash({ page: "runs" })}>
          <Logo size={28} />
          <span className="wordmark">
            hasat <span className="wordmark-2">masası</span>
          </span>
        </a>
        <Search />
        <a className="mh-daemon" href={routeHash({ page: "connections" })} title={t(`daemon.${bridge}`)}>
          <StatusDot tone={DOT[bridge]} label={t(`daemon.${bridge}`)} />
          <span>daemon</span>
        </a>
      </header>
      <nav className="mnav" aria-label={t("masa.nav")}>
        {NAV.map((n) => (
          <a key={n.section} href={routeHash({ page: n.section })} aria-current={section === n.section ? "page" : undefined} title={t(`nav.${n.section}`)}>
            <Icon name={n.icon} />
            <span>{t(`nav.${n.section}`)}</span>
          </a>
        ))}
      </nav>
      <main className="mmain" ref={main} tabIndex={-1}>
        <Page route={route} />
      </main>
    </div>
  );
}
```

- [ ] Create `extension/src/ui/masa/main.tsx`:

```tsx
import { createRoot } from "react-dom/client";
import { initLang } from "../i18n";
import { initTheme } from "../theme";
import { App } from "./App";

// language and theme first, so the first render is already in the right ones
await Promise.all([initLang(), initTheme()]).catch(() => {}); // a storage error must not leave the masa blank
createRoot(document.getElementById("root")!).render(<App />);
```

- [ ] Create `extension/src/ui/masa/table.ts`:

```ts
import { fromTablePage } from "./route";

// The old data page: table.html?id=N (bookmarks, an open tab after an update) now lives in the masa.
location.replace(fromTablePage(location.search));
```

- [ ] Edit `extension/src/ui/shared.ts`:

Replace:

```ts
import type { Job, JobProgress, JobResult } from "../jobs";
import type { ContentMsg, PickCancelled, Picked, PickKind } from "../messages";
import { t } from "./i18n";

export const IMG = /^https?:\/\/\S+\.(?:png|jpe?g|webp|gif|avif|svg)(?:[?#]\S*)?$/i;
export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
```

with:

```ts
import type { Job, JobProgress, JobResult } from "../jobs";
import type { ContentMsg, PickCancelled, Picked, PickKind } from "../messages";
import { t } from "./i18n";
import { routeHash, type Route } from "./masa/route";

export const IMG = /^https?:\/\/\S+\.(?:png|jpe?g|webp|gif|avif|svg)(?:[?#]\S*)?$/i;
export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
```

Replace:

```ts
}

/**
 * Opens the masa, or focuses its tab when one is open; id = show that run (without one, the open tab keeps what it shows).
 * Until the masa exists (milestone C) this is the data page, table.html. getContexts finds our own tabs without the "tabs"
 * permission. Never rejects: every caller fires and forgets, so a failure is logged here.
 */
export async function openMasa(id?: number): Promise<void> {
  try {
    const base = chrome.runtime.getURL("table.html");
    const url = id ? `${base}?id=${id}` : base;
    const open = (await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.TAB] })).find((c) => c.documentUrl?.startsWith(base) && c.tabId >= 0);
    if (!open) return void (await chrome.tabs.create({ url }));
    await chrome.tabs.update(open.tabId, { active: true, ...(id && open.documentUrl !== url ? { url } : {}) });
    await chrome.windows.update(open.windowId, { focused: true });
  } catch (e) {
    console.error("Hasat: could not open the masa", e);
```

with:

```ts
}

/**
 * Opens the masa, or focuses its tab when one is open; with a route it shows that page (without one, the open tab keeps
 * what it shows). getContexts finds our own tabs without the "tabs" permission. Never rejects: every caller fires and
 * forgets, so a failure is logged here.
 */
export async function openMasa(route?: Route): Promise<void> {
  try {
    const base = chrome.runtime.getURL("masa.html");
    const url = route ? base + routeHash(route) : base;
    const open = (await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.TAB] })).find((c) => c.documentUrl?.startsWith(base) && c.tabId >= 0);
    if (!open) return void (await chrome.tabs.create({ url }));
    await chrome.tabs.update(open.tabId, { active: true, ...(route && open.documentUrl !== url ? { url } : {}) });
    await chrome.windows.update(open.windowId, { focused: true });
  } catch (e) {
    console.error("Hasat: could not open the masa", e);
```


- [ ] Edit `extension/src/ui/sidepanel/Home.tsx`:

Replace:

```tsx
    <Card
      title={t("home.recent")}
      actions={
        <Button variant="ghost" onClick={() => void openMasa()}>
          {t("home.allRuns")}
        </Button>
      }
```

with:

```tsx
    <Card
      title={t("home.recent")}
      actions={
        <Button variant="ghost" onClick={() => void openMasa({ page: "runs" })}>
          {t("home.allRuns")}
        </Button>
      }
```

Replace:

```tsx
        <ul className="runs">
          {runs.map((r) => (
            <li key={r.id}>
              <button type="button" className="run-row" onClick={() => void openMasa(r.id)}>
                <StatusDot tone={STATUS_TONE[r.status]} label={t(`status.${r.status}` as const)} />
                <span className="run-name">{r.name}</span>
                <span className="muted">{t("home.rows", { count: r.rowCount })}</span>
```

with:

```tsx
        <ul className="runs">
          {runs.map((r) => (
            <li key={r.id}>
              <button type="button" className="run-row" onClick={() => void openMasa({ page: "run", source: "panel", id: r.id! })}>
                <StatusDot tone={STATUS_TONE[r.status]} label={t(`status.${r.status}` as const)} />
                <span className="run-name">{r.name}</span>
                <span className="muted">{t("home.rows", { count: r.rowCount })}</span>
```


- [ ] Edit `extension/src/ui/sidepanel/RunStep.tsx`:

Replace:

```tsx
        {r.error && <p className="error">{r.error}</p>}
        <div className="actions">
          {r.tableId > 0 && (
            <Button variant="primary" icon="masa" onClick={() => void openMasa(r.tableId)}>
              {t("run.openInMasa")}
            </Button>
          )}
```

with:

```tsx
        {r.error && <p className="error">{r.error}</p>}
        <div className="actions">
          {r.tableId > 0 && (
            <Button variant="primary" icon="masa" onClick={() => void openMasa({ page: "run", source: "panel", id: r.tableId })}>
              {t("run.openInMasa")}
            </Button>
          )}
```


- [ ] Delete `extension/src/ui/table/TableList.tsx`: `git rm extension/src/ui/table/TableList.tsx`

- [ ] Delete `extension/src/ui/table/main.tsx`: `git rm extension/src/ui/table/main.tsx`

- [ ] Edit `extension/static/masa.css`:

Replace:

```css
.list-name a{color:var(--text);font-weight:500;text-decoration:none}
.list-name a:hover{color:var(--accent);text-decoration:underline}
.page-head .actions .input{width:auto}
```

with:

```css
.list-name a{color:var(--text);font-weight:500;text-decoration:none}
.list-name a:hover{color:var(--accent);text-decoration:underline}
.page-head .actions .input{width:auto}

/* the shell: header, left nav (icons only below 1100px), content; useful from 960px */
.masa{display:grid;grid-template-columns:216px minmax(0,1fr);grid-template-rows:auto 1fr;min-height:100vh;min-width:960px}
.mh{grid-column:1/-1;position:sticky;top:0;z-index:4;display:flex;align-items:center;gap:20px;padding:10px 20px;background:var(--bg);border-bottom:1px solid var(--border)}
.brand{display:flex;align-items:center;gap:10px;color:var(--text);text-decoration:none;flex:none}
.wordmark{font-family:var(--serif);font-size:22px;font-weight:500;letter-spacing:.01em;line-height:1}
.wordmark-2{color:var(--text-2)}
.mh-daemon{display:flex;align-items:center;gap:6px;min-height:32px;padding:0 8px;border-radius:8px;color:var(--text-2);text-decoration:none}
.mh-daemon:hover{background:var(--surface);color:var(--text)}
.msearch{position:relative;display:flex;align-items:center;margin-left:auto;width:min(380px,40vw)}
.msearch>.icon{position:absolute;left:9px;color:var(--text-2);pointer-events:none}
.msearch>.input{padding-left:32px}
.msearch-results{position:absolute;top:calc(100% + 4px);left:0;right:0;z-index:5;display:flex;flex-direction:column;gap:8px;padding:8px;background:var(--card);border:1px solid var(--border-strong);border-radius:10px;box-shadow:0 8px 24px rgb(0 0 0 / .14)}
.msearch-results h3{font-family:var(--sans);font-size:12px;font-weight:500;color:var(--text-2);padding:0 6px}
.msearch-results ul{list-style:none;margin:2px 0 0;padding:0}
.msearch-results a{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:32px;padding:4px 6px;border-radius:6px;color:var(--text);text-decoration:none}
.msearch-results a:hover,.msearch-results a:focus-visible{background:var(--surface)}
.mnav{display:flex;flex-direction:column;gap:2px;padding:14px 10px;border-right:1px solid var(--border)}
.mnav a{display:flex;align-items:center;gap:10px;min-height:38px;padding:6px 12px;border-radius:8px;color:var(--text);text-decoration:none;font-weight:500}
.mnav a .icon{color:var(--text-2)}
.mnav a:hover{background:var(--surface)}
.mnav a[aria-current="page"]{background:var(--surface);box-shadow:inset 3px 0 0 var(--accent)}
.mnav a[aria-current="page"] .icon{color:var(--accent)}
.mmain{min-width:0;padding:20px 28px 40px;outline:none}
.mmain>.card,.mmain>.empty{max-width:760px}
.page-head h1{font-size:24px}
@media (max-width:1100px){
  .masa{grid-template-columns:64px minmax(0,1fr)}
  .mnav{padding:14px 8px}
  .mnav a{justify-content:center;padding:6px}
  .mnav a span{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
}
```


- [ ] Create `extension/static/masa.html`:

```html
<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hasat masası</title><link rel="icon" href="icons/icon-32.png"><link rel="stylesheet" href="theme.css"><link rel="stylesheet" href="masa.css"></head>
<body><div id="root"></div><script type="module" src="masa.js"></script></body></html>
```

- [ ] Edit `extension/static/table.html`:

Replace:

```html
<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hasat · Data</title><link rel="stylesheet" href="theme.css"><link rel="stylesheet" href="style.css"><link rel="stylesheet" href="masa.css"></head>
<body><div id="root"></div><script type="module" src="table.js"></script></body></html>
```

with:

```html
<!doctype html>
<html><head><meta charset="utf-8"><title>Hasat masası</title></head>
<body><script type="module" src="table.js"></script></body></html>
```


- [ ] **Step 4: Run the tests again**

```bash
safe npx vitest run extension/test/masaapp.test.tsx extension/test/masa.test.ts
```

Expected: PASS (every test in these files).

- [ ] **Step 5: All gates**

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

Expected: `Tests  480 passed (480)`, typecheck and build clean.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat(ext): Hasat masası shell — header search, left nav, hash routing; table.html redirects; openMasa opens masa routes" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 12: Tarifler: list and recipe page

**Files:**
- Modify: `extension/src/ui/i18n/en.ts`
- Modify: `extension/src/ui/i18n/tr.ts`
- Modify: `extension/src/ui/masa/App.tsx`
- Create: `extension/src/ui/masa/RecipePage.tsx`
- Create: `extension/src/ui/masa/Recipes.tsx`
- Modify: `extension/src/ui/sidepanel/App.tsx`
- Delete: `extension/src/ui/sidepanel/RecipesView.tsx`
- Modify: `extension/static/masa.css`
- Create: `extension/test/recipes.test.tsx`
- Modify: `extension/test/settings.test.tsx`

`masa/Recipes.tsx` (the panel's `RecipesView`, moved and rewritten): name, mode, schedule in words ("her gün 08:00", raw cron when it has no words, "(kapalı)" when off), next run, last run, sinks; Import. `masa/RecipePage.tsx`: settings summary, Zamanlama (toggle, cron field with its reading as you type, Kaydet, the next three runs from `get_recipe`), Şimdi çalıştır (in this Chrome, waits up to 60 s, as before), Sil (two clicks), and its last 20 runs with their diff against the previous completed run (recipes with a key column). Both show the daemon-needed state without a daemon. The panel's Diğer view loses its Tarifler tab.

- [ ] **Step 1: Write the failing tests**

- [ ] Create `extension/test/recipes.test.tsx`:

```tsx
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS } from "@hasat/shared";
import { setLang } from "../src/ui/i18n";
import { RecipePage } from "../src/ui/masa/RecipePage";
import { Recipes } from "../src/ui/masa/Recipes";
import { byText, click, render } from "./render";

let bridge = "connected";
const fetchMock = vi.fn();
vi.stubGlobal("chrome", { runtime: { sendMessage: async () => ({ status: bridge }) }, storage: { local: { get: async () => ({ daemonToken: "ab".repeat(32) }) } } });
vi.stubGlobal("fetch", fetchMock);
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));
const calls = (tool: string) => fetchMock.mock.calls.filter(([u]) => String(u).endsWith(`/${tool}`)).map(([, i]) => JSON.parse(String((i as RequestInit).body)));
const type = (input: Element | null, v: string) =>
  act(() => {
    const i = input as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(i, v);
    i.dispatchEvent(new Event("input", { bubbles: true }));
  });
/** A fake daemon: tool name → answer. */
const daemon = (answers: Record<string, unknown>) =>
  fetchMock.mockImplementation(async (url: string) => {
    const tool = String(url).replace(/^.*\/api\//, "");
    return new Response(JSON.stringify(answers[tool] ?? {}));
  });

beforeEach(() => {
  setLang("tr");
  bridge = "connected";
  fetchMock.mockReset();
});
afterEach(() => void (document.body.innerHTML = ""));

const recipe = { kind: "hasat/recipe", schemaVersion: 1, id: "rcp_1", name: "Kahve", mode: "list", start: { urls: ["https://shop.test/kahve"] }, options: DEFAULT_OPTIONS, key: "title", sinks: ["hook", { type: "csv" }], schedule: { cron: "0 8 * * *", enabled: true } };
const run = (run_id: string, status: string, started: string) => ({ run_id, status, source: "schedule", row_count: 3, started_at: started, finished_at: started, mode: "list", recipe_id: "rcp_1", recipe_name: "Kahve" });

describe("Tarifler", () => {
  it("lists recipes with mode, schedule in words, next run, last run and sinks; each opens its page", async () => {
    daemon({
      list_recipes: {
        recipes: [
          { id: "rcp_1", name: "Kahve", mode: "list", schedule: { cron: "0 8 * * *", enabled: true }, next_run: "2026-10-21T05:00:00.000Z", sinks: ["hook", { type: "csv" }], last_run: { run_id: "r", status: "partial", row_count: 3, started_at: "" } },
          { id: "rcp_2", name: "Çay", mode: "details", schedule: { cron: "*/2 * * * * *", enabled: false } },
        ],
      },
    });
    const { el } = render(<Recipes />);
    await settle();
    const [kahve, cay] = [...el.querySelectorAll("tbody tr")].map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent));
    expect(kahve[0]).toBe("Kahve");
    expect(kahve.slice(1, 3)).toEqual(["Liste", "her gün 08:00"]);
    expect(kahve[3]).not.toBe("—");
    expect(kahve[4]).toBe("Kısmen tamamlandı3 satır");
    expect(kahve[5]).toBe("hook, csv");
    expect(cay.slice(1, 5)).toEqual(["Sayfalar", "*/2 * * * * * (kapalı)", "—", "—"]);
    expect(el.querySelector("tbody a")?.getAttribute("href")).toBe("#/recipes/rcp_1");
    expect(byText(el, "button", "İçe aktar")).toBeDefined();
  });

  it("without the daemon: the daemon-needed state", async () => {
    bridge = "unpaired";
    const { el } = render(<Recipes />);
    await settle();
    expect(el.textContent).toContain("Tarifler için daemon gerekli");
    expect(el.querySelector('a[href="#/connections"]')).not.toBeNull();
  });
});

describe("a recipe page", () => {
  it("settings, the schedule in words with the next three runs, its runs with their diffs, Run now", async () => {
    const next = ["2026-10-21T05:00:00.000Z", "2026-10-22T05:00:00.000Z", "2026-10-23T05:00:00.000Z"];
    daemon({
      get_recipe: { recipe, next_runs: next },
      list_runs: { total: 2, runs: [run("b", "completed", "2026-10-20T05:00:00.000Z"), run("a", "completed", "2026-10-19T05:00:00.000Z")] },
      diff_runs: { key: "title", counts: { added: 2, removed: 0, changed: 1 }, added: [], removed: [], changed: [] },
      run_recipe: { status: "completed", row_count: 4 },
    });
    const { el } = render(<RecipePage id="rcp_1" />);
    await settle();
    expect(el.querySelector("h1")?.textContent).toBe("Kahve");
    expect(el.querySelector(".facts")?.textContent).toContain("https://shop.test/kahve");
    expect(el.querySelector(".facts")?.textContent).toContain("hook, csv");
    expect(el.querySelector('[role="switch"]')).toHaveProperty("checked", true);
    expect(el.querySelector(".field-hint")?.textContent).toBe("her gün 08:00");
    expect(el.querySelectorAll(".next-runs li")).toHaveLength(3);
    expect(calls("diff_runs")).toEqual([{ run_a: "a", run_b: "b", limit: 1 }]);
    expect(el.querySelectorAll("tbody tr")[0].textContent).toContain("+2 yeni · 1 değişti");
    expect(el.querySelector("tbody a")?.getAttribute("href")).toBe("#/runs/daemon/b");

    type(el.querySelector(".field input"), "30 9 * * 1-5");
    expect(el.querySelector(".field-hint")?.textContent).toBe("hafta içi her gün 09:30");
    click(byText(el, "button", "Kaydet"));
    await settle();
    expect(calls("save_recipe").at(-1)).toMatchObject({ id: "rcp_1", schedule: { cron: "30 9 * * 1-5", enabled: true } });

    click(byText(el, "button", "Şimdi çalıştır"));
    await settle();
    expect(calls("run_recipe").at(-1)).toEqual({ id: "rcp_1", browser: "chrome", wait_seconds: 60 });
    expect(el.textContent).toContain("Kahve: Tamamlandı, 4 satır");
  });

  it("turning the schedule off saves it disabled; Sil asks twice", async () => {
    daemon({ get_recipe: { recipe, next_runs: [] }, list_runs: { runs: [] } });
    const { el } = render(<RecipePage id="rcp_1" />);
    await settle();
    act(() => void (el.querySelector('[role="switch"]') as HTMLInputElement).click());
    await settle();
    expect(calls("save_recipe").at(-1)).toMatchObject({ schedule: { cron: "0 8 * * *", enabled: false } });
    click(byText(el, "button", "Sil"));
    expect(calls("delete_recipe")).toEqual([]);
    click(byText(el, "button", "Gerçekten sil"));
    await settle();
    expect(calls("delete_recipe")).toEqual([{ id: "rcp_1" }]);
    expect(location.hash).toBe("#/recipes");
  });
});
```

- [ ] Edit `extension/test/settings.test.tsx`:

Replace:

```tsx
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BLOCKER_CATEGORIES } from "@hasat/shared";
import { setLang } from "../src/ui/i18n";
import { RecipesView } from "../src/ui/sidepanel/RecipesView";
import { SettingsView } from "../src/ui/sidepanel/SettingsView";
import { byText, click, render } from "./render";
```

with:

```tsx
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BLOCKER_CATEGORIES } from "@hasat/shared";
import { setLang } from "../src/ui/i18n";
import { SettingsView } from "../src/ui/sidepanel/SettingsView";
import { byText, click, render } from "./render";
```

Replace:

```tsx
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ lang: "en", unblocker: expect.objectContaining({ [BLOCKER_CATEGORIES[0]]: "error" }) }));
  });
});

describe("recipes", () => {
  it("shows the last run's status in the UI language", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ recipes: [{ id: "r1", name: "Kahve", mode: "list", url: "https://a.test", last_run: { status: "partial", row_count: 3 } }] })));
    const { el } = render(<RecipesView />);
    await flush();
    expect(el.textContent).toContain("Son çalıştırma: Kısmen tamamlandı, 3 satır");
    expect(byText(el, "button", "İçe aktar")?.tagName).toBe("BUTTON");
  });
});
```

with:

```tsx
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ lang: "en", unblocker: expect.objectContaining({ [BLOCKER_CATEGORIES[0]]: "error" }) }));
  });
});
```


- [ ] **Step 2: Run them and watch them fail**

```bash
safe npx vitest run extension/test/recipes.test.tsx
```

Expected: FAIL — `Failed to resolve import "../src/ui/masa/RecipePage"`.

- [ ] **Step 3: Implement**

- [ ] Edit `extension/src/ui/i18n/en.ts`:

Replace:

```ts
  "recipes.import": "Import",
  "recipes.empty": "No recipes yet — use “Make a recipe” after a run.",
  "recipes.urlsAtRun": "addresses given at run time",
  "recipes.lastRun": "Last run: {status}, {count} {count, row|rows}",
  "recipes.schedule": "Schedule",
  "recipes.runNow": "Run now",
  "recipes.running": "Running…",
```

with:

```ts
  "recipes.import": "Import",
  "recipes.empty": "No recipes yet — use “Make a recipe” after a run.",
  "recipes.urlsAtRun": "addresses given at run time",
  "recipes.schedule": "Schedule",
  "recipes.runNow": "Run now",
  "recipes.running": "Running…",
```

Replace:

```ts
  "masa.search": "Search runs and recipes",
  "masa.searchResults": "Search results",
  "masa.noResults": "Nothing found.",
} as const;

export type Key = keyof typeof en;
```

with:

```ts
  "masa.search": "Search runs and recipes",
  "masa.searchResults": "Search results",
  "masa.noResults": "Nothing found.",

  "recipes.scheduleOff": "{schedule} (off)",
  "recipes.colMode": "Mode",
  "recipes.colNext": "Next run",
  "recipes.colLast": "Last run",
  "recipes.colSinks": "Sinks",
  "recipes.colDiff": "Changes",
  "recipes.scheduled": "Scheduled",
  "recipes.settings": "Settings",
  "recipes.address": "Address",
  "recipes.key": "Key column",
  "recipes.browser": "Browser",
  "recipes.browserSession": "your Chrome (needs your login)",
  "recipes.scheduleOn": "Run on the schedule",
  "recipes.cron": "Cron",
  "recipes.cronRaw": "A pattern Hasat can't put into words — it runs as written.",
  "recipes.nextRuns": "Next runs",
  "recipes.history": "Runs",
  "recipes.noRuns": "No runs yet.",
} as const;

export type Key = keyof typeof en;
```


- [ ] Edit `extension/src/ui/i18n/tr.ts`:

Replace:

```ts
  "recipes.import": "İçe aktar",
  "recipes.empty": "Henüz tarif yok — bir çalıştırmadan sonra “Tarif yap”ı kullanın.",
  "recipes.urlsAtRun": "adresler çalıştırma sırasında verilir",
  "recipes.lastRun": "Son çalıştırma: {status}, {count} satır",
  "recipes.schedule": "Zamanlama",
  "recipes.runNow": "Şimdi çalıştır",
  "recipes.running": "Çalışıyor…",
```

with:

```ts
  "recipes.import": "İçe aktar",
  "recipes.empty": "Henüz tarif yok — bir çalıştırmadan sonra “Tarif yap”ı kullanın.",
  "recipes.urlsAtRun": "adresler çalıştırma sırasında verilir",
  "recipes.schedule": "Zamanlama",
  "recipes.runNow": "Şimdi çalıştır",
  "recipes.running": "Çalışıyor…",
```

Replace:

```ts
  "masa.search": "Çalıştırma ve tariflerde ara",
  "masa.searchResults": "Arama sonuçları",
  "masa.noResults": "Bir şey bulunamadı.",
};
```

with:

```ts
  "masa.search": "Çalıştırma ve tariflerde ara",
  "masa.searchResults": "Arama sonuçları",
  "masa.noResults": "Bir şey bulunamadı.",

  "recipes.scheduleOff": "{schedule} (kapalı)",
  "recipes.colMode": "Tür",
  "recipes.colNext": "Sonraki",
  "recipes.colLast": "Son çalıştırma",
  "recipes.colSinks": "Hedefler",
  "recipes.colDiff": "Değişiklik",
  "recipes.scheduled": "Zamanlandı",
  "recipes.settings": "Ayarlar",
  "recipes.address": "Adres",
  "recipes.key": "Anahtar sütun",
  "recipes.browser": "Tarayıcı",
  "recipes.browserSession": "Chrome'unuz (oturum gerekli)",
  "recipes.scheduleOn": "Zamanlamaya göre çalıştır",
  "recipes.cron": "Cron",
  "recipes.cronRaw": "Sözle anlatamadığım bir desen — yazıldığı gibi çalışır.",
  "recipes.nextRuns": "Sonraki çalıştırmalar",
  "recipes.history": "Çalıştırmalar",
  "recipes.noRuns": "Henüz çalıştırma yok.",
};
```


- [ ] Edit `extension/src/ui/masa/App.tsx`:

Replace:

```tsx
import { Icon, type IconName } from "../icons";
import { Chip, Logo, StatusDot, type Tone } from "../kit";
import { DaemonView } from "../sidepanel/DaemonView";
import { RecipesView } from "../sidepanel/RecipesView";
import { SettingsView } from "../sidepanel/SettingsView";
import { parseRoute, routeHash, sectionOf, type Route, type Section } from "./route";
import { RunList } from "./RunList";
import { filterRuns, fromDaemon, fromPanel, mergeRuns, type DaemonRuns, type RunItem } from "./runs";
```

with:

```tsx
import { Icon, type IconName } from "../icons";
import { Chip, Logo, StatusDot, type Tone } from "../kit";
import { DaemonView } from "../sidepanel/DaemonView";
import { SettingsView } from "../sidepanel/SettingsView";
import { RecipePage } from "./RecipePage";
import { Recipes } from "./Recipes";
import { parseRoute, routeHash, sectionOf, type Route, type Section } from "./route";
import { RunList } from "./RunList";
import { filterRuns, fromDaemon, fromPanel, mergeRuns, type DaemonRuns, type RunItem } from "./runs";
```

Replace:

```tsx

function Page({ route }: { route: Route }) {
  if (route.page === "run") return <RunView route={route} />;
  if (route.page === "recipes" || route.page === "recipe") return <RecipesView onConnections={() => (location.hash = routeHash({ page: "connections" }))} />;
  if (route.page === "connections") return <DaemonView />;
  if (route.page === "settings") return <SettingsView />;
  return <RunList />;
```

with:

```tsx

function Page({ route }: { route: Route }) {
  if (route.page === "run") return <RunView route={route} />;
  if (route.page === "recipes") return <Recipes />;
  if (route.page === "recipe") return <RecipePage key={route.id} id={route.id} />;
  if (route.page === "connections") return <DaemonView />;
  if (route.page === "settings") return <SettingsView />;
  return <RunList />;
```


- [ ] Create `extension/src/ui/masa/RecipePage.tsx`:

```tsx
import { useCallback, useEffect, useState } from "react";
import type { Recipe } from "@hasat/shared";
import { daemonCall, useBridgeStatus } from "../daemon";
import { dateTime, duration, num, t } from "../i18n";
import { Icon } from "../icons";
import { Button, Card, Chip, EmptyState, Field, Toggle } from "../kit";
import { errMsg } from "../shared";
import { STATUS_TONE } from "../sidepanel/RunStep";
import { cronWords } from "./cron";
import { diffWithPrevious } from "./DiffSummary";
import { sinkNames } from "./Recipes";
import { routeHash } from "./route";
import { diffSummary, fromDaemon, modeName, type DaemonRun, type DaemonRuns } from "./runs";
import { NeedDaemon } from "./RunView";

const HISTORY = 20;

/** "+3 yeni · −1 kalkan" for each completed run against the one before it (recipes with a key column only). */
function useDiffs(runs: DaemonRun[], key?: string): Record<string, string> {
  const [diffs, setDiffs] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!key) return;
    let alive = true;
    for (const r of runs)
      void diffWithPrevious(r, 1).then((d) => alive && d && setDiffs((x) => ({ ...x, [r.run_id]: diffSummary(d.counts) })), () => {});
    return () => {
      alive = false;
    };
  }, [runs, key]);
  return diffs;
}

/** A recipe: its settings, the schedule (toggle, cron and its reading, next three runs), Run now, its runs with diffs, Delete. */
export function RecipePage({ id }: { id: string }) {
  const bridge = useBridgeStatus();
  const connected = bridge === "connected";
  const [recipe, setRecipe] = useState<Recipe | null>(null);
  const [next, setNext] = useState<string[]>([]);
  const [runs, setRuns] = useState<DaemonRun[]>([]);
  const [cron, setCron] = useState("");
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const diffs = useDiffs(runs, recipe?.key);

  const load = useCallback(async () => {
    try {
      const [r, h] = await Promise.all([
        daemonCall<{ recipe: Recipe; next_runs?: string[] }>("get_recipe", { id }),
        daemonCall<DaemonRuns>("list_runs", { recipe_id: id, limit: HISTORY }),
      ]);
      setRecipe(r.recipe);
      setNext(r.next_runs ?? []);
      setCron(r.recipe.schedule?.cron ?? "");
      setRuns(h.runs);
    } catch (e) {
      setErr(errMsg(e));
    }
  }, [id]);
  useEffect(() => void (connected && load()), [connected, load]);

  async function act(f: () => Promise<string | void>) {
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      const m = await f();
      if (m) setMsg(m);
      await load();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }
  const saveSchedule = (enabled: boolean) =>
    act(async () => {
      const c = cron.trim();
      await daemonCall("save_recipe", { ...recipe, schedule: c ? { cron: c, enabled } : undefined }); // undefined: no schedule (dropped by JSON)
      return t("settings.saved");
    });
  const runNow = () =>
    act(async () => {
      const v = await daemonCall<{ status: DaemonRun["status"]; row_count: number; error?: string; sink_errors?: string[] }>("run_recipe", { id, browser: "chrome", wait_seconds: 60 });
      const sinks = v.sink_errors?.length ? ` · ${t("recipes.sinkErrors", { errors: v.sink_errors.join("; ") })}` : "";
      return `${t("recipes.ran", { name: recipe!.name, status: t(`status.${v.status}`), count: v.row_count })}${v.error ? ` (${v.error})` : ""}${sinks}`;
    });
  async function remove() {
    try {
      await daemonCall("delete_recipe", { id });
      location.hash = routeHash({ page: "recipes" });
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  const back = (
    <a className="btn btn-ghost back-link" href={routeHash({ page: "recipes" })}>
      <Icon name="back" /> {t("nav.recipes")}
    </a>
  );
  if (bridge === null) return <p className="muted">{t("common.loading")}</p>;
  if (!connected)
    return (
      <div className="page">
        {back}
        <NeedDaemon text={t("recipes.needDaemon")} />
      </div>
    );
  if (!recipe)
    return (
      <div className="page">
        {back}
        {err ? <EmptyState icon="warn" tone="danger" text={err} /> : <p className="muted">{t("common.loading")}</p>}
      </div>
    );
  const words = cron.trim() ? cronWords(cron) : null;
  const urls = recipe.start.urls ?? [];
  return (
    <div className="page">
      {back}
      <header className="page-head">
        <div className="page-title">
          <h1>{recipe.name}</h1>
          <p className="run-meta">
            <Chip>{modeName(recipe.mode)}</Chip>
            {recipe.schedule?.enabled && <Chip tone="accent">{t("recipes.scheduled")}</Chip>}
          </p>
        </div>
        <div className="actions">
          <Button variant="primary" icon="refresh" disabled={busy || !urls.length} onClick={() => void runNow()}>
            {busy ? t("recipes.running") : t("recipes.runNow")}
          </Button>
          <Button variant={armed ? "danger" : "ghost"} icon="trash" disabled={busy} onClick={() => (armed ? void remove() : setArmed(true))}>
            {armed ? t("recipes.confirmDelete") : t("common.delete")}
          </Button>
        </div>
      </header>
      {msg && (
        <p className="muted" role="status">
          {msg}
        </p>
      )}
      {err && (
        <p className="error" role="alert">
          {err}
        </p>
      )}
      <div className="recipe-cards">
        <Card title={t("recipes.settings")}>
          <dl className="facts">
            <dt>{t("recipes.colMode")}</dt>
            <dd>{modeName(recipe.mode)}</dd>
            <dt>{t("recipes.address")}</dt>
            <dd className="mono ellipsis">{urls[0] ? `${urls[0]}${urls.length > 1 ? ` +${urls.length - 1}` : ""}` : t("recipes.urlsAtRun")}</dd>
            <dt>{t("recipes.key")}</dt>
            <dd className="mono">{recipe.key ?? "—"}</dd>
            <dt>{t("recipes.browser")}</dt>
            <dd>{recipe.requiresSession ? t("recipes.browserSession") : (recipe.browser ?? "auto")}</dd>
            <dt>{t("recipes.colSinks")}</dt>
            <dd className="mono">{sinkNames(recipe.sinks)}</dd>
          </dl>
        </Card>
        <Card title={t("recipes.schedule")}>
          <Toggle label={t("recipes.scheduleOn")} checked={!!recipe.schedule?.enabled} disabled={busy || !cron.trim()} onChange={(on) => void saveSchedule(on)} />
          <Field label={t("recipes.cron")} hint={cron.trim() ? (words ?? t("recipes.cronRaw")) : t("recipe.scheduleHint")}>
            <input className="input mono" placeholder="0 8 * * *" value={cron} onChange={(e) => setCron(e.target.value)} />
          </Field>
          <div className="actions">
            <Button disabled={busy || cron.trim() === (recipe.schedule?.cron ?? "")} onClick={() => void saveSchedule(recipe.schedule?.enabled ?? true)}>
              {t("common.save")}
            </Button>
          </div>
          {next.length > 0 && (
            <div>
              <p className="field-label">{t("recipes.nextRuns")}</p>
              <ul className="next-runs">
                {next.map((n) => (
                  <li key={n}>{dateTime(Date.parse(n))}</li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      </div>
      <section className="page">
        <h2>{t("recipes.history")}</h2>
        {runs.length === 0 ? (
          <p className="muted">{t("recipes.noRuns")}</p>
        ) : (
          <div className="list-scroll">
            <table className="list">
              <thead>
                <tr>
                  <th scope="col">{t("runs.colStarted")}</th>
                  <th scope="col">{t("runs.colSource")}</th>
                  <th scope="col">{t("runs.colStatus")}</th>
                  <th scope="col" className="num">
                    {t("runs.colRows")}
                  </th>
                  <th scope="col" className="num">
                    {t("runs.colDuration")}
                  </th>
                  <th scope="col">{t("recipes.colDiff")}</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => {
                  const item = fromDaemon(r);
                  return (
                    <tr key={r.run_id} onClick={(e) => (e.target as Element).closest("a") || (location.hash = routeHash(item.route))}>
                      <td className="list-name">
                        <a href={routeHash(item.route)}>{dateTime(item.started)}</a>
                      </td>
                      <td>
                        <Chip>{t(`source.${item.source}`)}</Chip>
                      </td>
                      <td>
                        <Chip tone={STATUS_TONE[item.status]}>{t(`status.${item.status}`)}</Chip>
                      </td>
                      <td className="num">{num(item.rows)}</td>
                      <td className="num muted">{item.ms === undefined ? "—" : duration(item.ms / 1000)}</td>
                      <td className="muted">{diffs[r.run_id] ?? ""}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
```

- [ ] Create `extension/src/ui/masa/Recipes.tsx`:

```tsx
import { useCallback, useEffect, useState } from "react";
import type { Recipe, SinkRef } from "@hasat/shared";
import type { TableStatus } from "../../db";
import { daemonCall, useBridgeStatus } from "../daemon";
import { dateTime, t } from "../i18n";
import { Chip, EmptyState, FileButton } from "../kit";
import { errMsg } from "../shared";
import { STATUS_TONE } from "../sidepanel/RunStep";
import { cronWords } from "./cron";
import { routeHash } from "./route";
import { modeName } from "./runs";
import { NeedDaemon } from "./RunView";

/** list_recipes' answer for one recipe. */
export type RecipeSummary = {
  id: string;
  name: string;
  mode: string;
  url?: string;
  url_count?: number;
  key?: string;
  schedule?: Recipe["schedule"];
  next_run?: string;
  sinks?: SinkRef[];
  last_run?: { run_id: string; status: TableStatus; row_count: number; started_at: string };
};

/** A schedule in words ("her gün 08:00"), the raw cron when it has none, "off" for a disabled one; "—" without a schedule. */
export function scheduleText(s: Recipe["schedule"]): string {
  if (!s) return "—";
  const words = cronWords(s.cron) ?? s.cron;
  return s.enabled ? words : t("recipes.scheduleOff", { schedule: words });
}
/** Sink names; an inline file sink by its type. */
export const sinkNames = (sinks?: SinkRef[]): string => (sinks?.length ? sinks.map((s) => (typeof s === "string" ? s : s.type)).join(", ") : "—");

/** Tarifler: the daemon's recipes with schedule in words, next run, last run and sinks; Import. */
export function Recipes() {
  const bridge = useBridgeStatus();
  const connected = bridge === "connected";
  const [recipes, setRecipes] = useState<RecipeSummary[] | null>(null);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const load = useCallback(
    () =>
      daemonCall<{ recipes: RecipeSummary[] }>("list_recipes").then(
        (r) => setRecipes(r.recipes),
        (e: unknown) => setErr(errMsg(e)),
      ),
    [],
  );
  useEffect(() => void (connected && load()), [connected, load]);

  async function importFile(f: File) {
    setErr("");
    setMsg("");
    try {
      const { recipe, warnings } = await daemonCall<{ recipe: Recipe; warnings: string[] }>("import_recipe", { json: await f.text() });
      setMsg(`${t("recipes.imported", { name: recipe.name })}${warnings.length ? ` — ${warnings.join("; ")}` : ""}`);
      await load();
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  if (bridge === null) return <p className="muted">{t("common.loading")}</p>;
  return (
    <div className="page">
      <header className="page-head">
        <h1>{t("nav.recipes")}</h1>
        {connected && (
          <div className="actions">
            <FileButton accept=".json" onFile={(f) => void importFile(f)}>
              {t("recipes.import")}
            </FileButton>
          </div>
        )}
      </header>
      {msg && (
        <p className="muted" role="status">
          {msg}
        </p>
      )}
      {err && (
        <p className="error" role="alert">
          {err}
        </p>
      )}
      {!connected ? (
        <NeedDaemon text={t("recipes.needDaemon")} />
      ) : recipes === null ? (
        <p className="muted">{t("common.loading")}</p>
      ) : recipes.length === 0 ? (
        <EmptyState icon="recipe" text={t("recipes.empty")} />
      ) : (
        <div className="list-scroll">
          <table className="list">
            <thead>
              <tr>
                <th scope="col">{t("runs.colName")}</th>
                <th scope="col">{t("recipes.colMode")}</th>
                <th scope="col">{t("recipes.schedule")}</th>
                <th scope="col">{t("recipes.colNext")}</th>
                <th scope="col">{t("recipes.colLast")}</th>
                <th scope="col">{t("recipes.colSinks")}</th>
              </tr>
            </thead>
            <tbody>
              {recipes.map((r) => (
                <tr key={r.id} onClick={(e) => (e.target as Element).closest("a") || (location.hash = routeHash({ page: "recipe", id: r.id }))}>
                  <td className="list-name">
                    <a href={routeHash({ page: "recipe", id: r.id })}>{r.name}</a>
                  </td>
                  <td>{modeName(r.mode)}</td>
                  <td>{scheduleText(r.schedule)}</td>
                  <td className="muted">{r.next_run ? dateTime(Date.parse(r.next_run)) : "—"}</td>
                  <td>
                    {r.last_run ? (
                      <span className="row">
                        <Chip tone={STATUS_TONE[r.last_run.status]}>{t(`status.${r.last_run.status}`)}</Chip>
                        <span className="muted">{t("home.rows", { count: r.last_run.row_count })}</span>
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="mono">{sinkNames(r.sinks)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
```

- [ ] Edit `extension/src/ui/sidepanel/App.tsx`:

Replace:

```tsx
import { ListTool } from "./ListTool";
import { ContactsTool, ImagesTool, MapsTool, ShopifyTool, TextTool } from "./ModeTools";
import { PageTool } from "./PageTool";
import { RecipesView } from "./RecipesView";
import type { RunState, ToolProps } from "./RunStep";
import { SettingsView } from "./SettingsView";

type More = "recipes" | "connections" | "settings";
type View = { home: true } | { tool: ToolId } | { more: More };

const TOOL_VIEWS: Record<ToolId, (p: ToolProps) => JSX.Element> = { list: ListTool, pages: PageTool, contacts: ContactsTool, text: TextTool, images: ImagesTool, shopify: ShopifyTool, maps: MapsTool };
```

with:

```tsx
import { ListTool } from "./ListTool";
import { ContactsTool, ImagesTool, MapsTool, ShopifyTool, TextTool } from "./ModeTools";
import { PageTool } from "./PageTool";
import type { RunState, ToolProps } from "./RunStep";
import { SettingsView } from "./SettingsView";

type More = "connections" | "settings";
type View = { home: true } | { tool: ToolId } | { more: More };

const TOOL_VIEWS: Record<ToolId, (p: ToolProps) => JSX.Element> = { list: ListTool, pages: PageTool, contacts: ContactsTool, text: TextTool, images: ImagesTool, shopify: ShopifyTool, maps: MapsTool };
```

Replace:

```tsx
        label={t("header.more")}
        value={tab}
        tabs={[
          { value: "recipes", label: t("more.recipes") },
          { value: "connections", label: t("more.connections") },
          { value: "settings", label: t("more.settings") },
        ]}
        onChange={setTab}
      />
      <div role="tabpanel">
        {tab === "recipes" && <RecipesView onConnections={() => setTab("connections")} />}
        {tab === "connections" && <DaemonView />}
        {tab === "settings" && <SettingsView />}
      </div>
```

with:

```tsx
        label={t("header.more")}
        value={tab}
        tabs={[
          { value: "connections", label: t("more.connections") },
          { value: "settings", label: t("more.settings") },
        ]}
        onChange={setTab}
      />
      <div role="tabpanel">
        {tab === "connections" && <DaemonView />}
        {tab === "settings" && <SettingsView />}
      </div>
```

Replace:

```tsx
  const Tool = "tool" in view ? TOOL_VIEWS[view.tool] : null;
  return (
    <div className="panel">
      <Header locked={running} onConnections={() => go({ more: "connections" })} onMore={() => go({ more: "recipes" })} />
      <main className="panel-body">
        {"home" in view && <Home onOpen={(tool) => go({ tool })} />}
        {Tool && <Tool run={run} onRun={onRun} onStop={() => cancel.current()} onHome={home} />}
```

with:

```tsx
  const Tool = "tool" in view ? TOOL_VIEWS[view.tool] : null;
  return (
    <div className="panel">
      <Header locked={running} onConnections={() => go({ more: "connections" })} onMore={() => go({ more: "connections" })} />
      <main className="panel-body">
        {"home" in view && <Home onOpen={(tool) => go({ tool })} />}
        {Tool && <Tool run={run} onRun={onRun} onStop={() => cancel.current()} onHome={home} />}
```


- [ ] Delete `extension/src/ui/sidepanel/RecipesView.tsx`: `git rm extension/src/ui/sidepanel/RecipesView.tsx`

- [ ] Edit `extension/static/masa.css`:

Replace:

```css
  .mnav a{justify-content:center;padding:6px}
  .mnav a span{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
}
```

with:

```css
  .mnav a{justify-content:center;padding:6px}
  .mnav a span{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
}

/* a recipe */
.recipe-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:14px;align-items:start}
.facts{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:6px 16px;margin:0}
.facts dt{color:var(--text-2)}
.facts dd{margin:0;min-width:0}
.next-runs{margin:4px 0 0;padding-left:18px;font-variant-numeric:tabular-nums}
.page>section.page h2,.page>h2{font-size:17px}
```


- [ ] **Step 4: Run the tests again**

```bash
safe npx vitest run extension/test/recipes.test.tsx
```

Expected: PASS (every test in these files).

- [ ] **Step 5: All gates**

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

Expected: `Tests  483 passed (483)`, typecheck and build clean.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat(ext): Tarifler in the masa — schedules in words, recipe page with schedule, next runs, history and diffs" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 13: Bağlantılar and Ayarlar in the masa; the panel loses Diğer

**Files:**
- Modify: `extension/src/ui/i18n/en.ts`
- Modify: `extension/src/ui/i18n/tr.ts`
- Modify: `extension/src/ui/masa/App.tsx`
- Create: `extension/src/ui/masa/Connections.tsx`
- Move + modify: `extension/src/ui/sidepanel/SettingsView.tsx → extension/src/ui/masa/Settings.tsx`
- Modify: `extension/src/ui/sidepanel/App.tsx`
- Delete: `extension/src/ui/sidepanel/DaemonView.tsx`
- Modify: `extension/src/ui/sidepanel/Header.tsx`
- Modify: `extension/static/masa.css`
- Modify: `extension/static/sidepanel.css`
- Modify: `extension/test/masaapp.test.tsx`
- Create: `extension/test/masasettings.test.tsx`
- Delete: `extension/test/settings.test.tsx`

`masa/Connections.tsx` (the panel's `DaemonView`, moved): daemon status and `127.0.0.1:<port>`, Otomatik eşleştir (works from the tab since Task 3), Eşleştirmeyi kaldır, the manual token; the sinks by name and type and the headless proxy as Ayarlı / Ayarlı değil (`daemon_info`). `masa/Settings.tsx` (the panel's `SettingsView`, moved) keeps language, theme, blockers and the solver with their rules and adds Hakkında (version, MIT licence, the Fraunces OFL and Tabler licence files that ship in the extension). The panel's "Diğer" button and view go away; its daemon dot opens the masa's Bağlantılar.

- [ ] **Step 1: Write the failing tests**

- [ ] Edit `extension/test/masaapp.test.tsx`:

Replace:

```tsx
import { render } from "./render";

vi.stubGlobal("chrome", {
  runtime: { sendMessage: async () => ({ status: "unpaired" }) },
  storage: { local: { get: async () => ({}), set: async () => {} } },
});
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));
```

with:

```tsx
import { render } from "./render";

vi.stubGlobal("chrome", {
  runtime: { sendMessage: async () => ({ status: "unpaired" }), getManifest: () => ({ version: "1.0.0" }) },
  storage: { local: { get: async () => ({}), set: async () => {} } },
});
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));
```


- [ ] Create `extension/test/masasettings.test.tsx`:

```tsx
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BLOCKER_CATEGORIES } from "@hasat/shared";
import { setLang } from "../src/ui/i18n";
import { Connections } from "../src/ui/masa/Connections";
import { Settings } from "../src/ui/masa/Settings";
import { byText, click, render } from "./render";

const set = vi.fn(async (_v: object) => {});
const sendMessage = vi.fn(async (m: { type: string }) => (m.type === "pairNative" ? { ok: true } : { status: "connected" }));
const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify({ sinks: [{ name: "hook", type: "webhook" }, { name: "db", type: "postgres" }], proxy: true })));
vi.stubGlobal("chrome", {
  storage: { local: { get: async () => ({ daemonToken: "ab".repeat(32), daemonPort: 7999 }), set, remove: async () => {} } },
  runtime: { sendMessage, getManifest: () => ({ version: "1.0.0" }) },
});
vi.stubGlobal("fetch", fetchMock);
const flush = () => act(() => new Promise((r) => setTimeout(r, 5)));
const choose = (sel: HTMLSelectElement, v: string) =>
  act(() => {
    sel.value = v;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  });

beforeEach(() => {
  setLang("tr");
  set.mockClear();
});
afterEach(() => void (document.body.innerHTML = ""));

describe("settings", () => {
  it("the language is saved with the other settings (switching it reloads the panel, so it must not drop unsaved changes)", async () => {
    const { el } = render(<Settings />);
    await flush();
    const [lang, , firstBlocker] = el.querySelectorAll("select");
    choose(firstBlocker as HTMLSelectElement, "error");
    choose(lang as HTMLSelectElement, "en");
    expect(set).not.toHaveBeenCalled();
    click(byText(el, "button", "Kaydet"));
    await flush();
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ lang: "en", unblocker: expect.objectContaining({ [BLOCKER_CATEGORIES[0]]: "error" }) }));
  });
  it("ends with About: version and licences", async () => {
    const { el } = render(<Settings />);
    await flush();
    const about = [...el.querySelectorAll(".card")].pop()!;
    expect(about.querySelector("h3")?.textContent).toBe("Hakkında");
    expect(about.textContent).toContain("Hasat 1.0.0 · MIT lisansı");
    expect(about.querySelector('a[href="fonts/OFL.txt"]')).not.toBeNull();
  });
});

describe("connections", () => {
  it("daemon status and port, automatic pairing, the sinks by name and type, the proxy as configured or not", async () => {
    const { el } = render(<Connections />);
    await flush();
    await flush();
    expect(el.textContent).toContain("Yerel daemon'a bağlı");
    expect(el.textContent).toContain("127.0.0.1:7999");
    expect([...el.querySelectorAll(".sinks li")].map((li) => li.textContent)).toEqual(["hookwebhook", "dbpostgres"]);
    expect(el.textContent).toContain("Ayarlı");
    expect(String(fetchMock.mock.calls[0][0])).toBe("http://127.0.0.1:7999/api/daemon_info");
    click(byText(el, "button", "Otomatik eşleştir"));
    await flush();
    expect(sendMessage).toHaveBeenCalledWith({ type: "pairNative" });
    expect(el.textContent).toContain("Anahtar ve port yerel yardımcıdan alındı.");
  });
});
```

- [ ] Delete `extension/test/settings.test.tsx`: `git rm extension/test/settings.test.tsx`

- [ ] **Step 2: Run them and watch them fail**

```bash
safe npx vitest run extension/test/masasettings.test.tsx extension/test/masaapp.test.tsx
```

Expected: FAIL — `Failed to resolve import "../src/ui/masa/Connections"`.

- [ ] **Step 3: Implement**

- [ ] Edit `extension/src/ui/i18n/en.ts`:

Replace:

```ts
  "err.noDaemon": "Not connected to the daemon — pair it in Hasat's connection settings.",

  "header.masa": "Masa",
  "header.more": "More",
  "more.recipes": "Recipes",
  "more.connections": "Connection",
  "more.settings": "Settings",

  "daemon.connected": "Connected to the local daemon",
  "daemon.connecting": "Daemon not reachable — retrying",
```

with:

```ts
  "err.noDaemon": "Not connected to the daemon — pair it in Hasat's connection settings.",

  "header.masa": "Masa",

  "daemon.connected": "Connected to the local daemon",
  "daemon.connecting": "Daemon not reachable — retrying",
```

Replace:

```ts
  "recipes.nextRuns": "Next runs",
  "recipes.history": "Runs",
  "recipes.noRuns": "No runs yet.",
} as const;

export type Key = keyof typeof en;
```

with:

```ts
  "recipes.nextRuns": "Next runs",
  "recipes.history": "Runs",
  "recipes.noRuns": "No runs yet.",

  "conn.sinks": "Sinks",
  "conn.sinksHow": "Recipes deliver their rows to these. They are set in the daemon's config.json, which keeps their secrets; this page only shows names and types.",
  "conn.noSinks": "No named sinks yet — add them to",
  "conn.needDaemon": "Shown once the daemon is connected.",
  "conn.proxy": "Headless proxy",
  "conn.proxyOn": "Configured",
  "conn.proxyOff": "Not configured",
  "about.title": "About",
  "about.license": "MIT license",
  "about.what": "Extracts data from web pages in your own browser. No account, no limits, no telemetry.",
  "about.fonts": "Fraunces font",
  "about.icons": "Tabler Icons",
} as const;

export type Key = keyof typeof en;
```


- [ ] Edit `extension/src/ui/i18n/tr.ts`:

Replace:

```ts
  "err.noDaemon": "Daemon'a bağlı değil — Hasat'ın bağlantı ayarlarından eşleştirin.",

  "header.masa": "Masa",
  "header.more": "Diğer",
  "more.recipes": "Tarifler",
  "more.connections": "Bağlantı",
  "more.settings": "Ayarlar",

  "daemon.connected": "Yerel daemon'a bağlı",
  "daemon.connecting": "Daemon'a ulaşılamıyor — yeniden deneniyor",
```

with:

```ts
  "err.noDaemon": "Daemon'a bağlı değil — Hasat'ın bağlantı ayarlarından eşleştirin.",

  "header.masa": "Masa",

  "daemon.connected": "Yerel daemon'a bağlı",
  "daemon.connecting": "Daemon'a ulaşılamıyor — yeniden deneniyor",
```

Replace:

```ts
  "recipes.nextRuns": "Sonraki çalıştırmalar",
  "recipes.history": "Çalıştırmalar",
  "recipes.noRuns": "Henüz çalıştırma yok.",
};
```

with:

```ts
  "recipes.nextRuns": "Sonraki çalıştırmalar",
  "recipes.history": "Çalıştırmalar",
  "recipes.noRuns": "Henüz çalıştırma yok.",

  "conn.sinks": "Hedefler",
  "conn.sinksHow": "Tarifler satırlarını bunlara gönderir. Daemon'un config.json dosyasında tanımlanırlar ve gizli bilgileri orada kalır; bu sayfa yalnızca ad ve türlerini gösterir.",
  "conn.noSinks": "Henüz adlı hedef yok — şuraya ekleyin:",
  "conn.needDaemon": "Daemon bağlanınca görünür.",
  "conn.proxy": "Arka plan tarayıcısı proxy'si",
  "conn.proxyOn": "Ayarlı",
  "conn.proxyOff": "Ayarlı değil",
  "about.title": "Hakkında",
  "about.license": "MIT lisansı",
  "about.what": "Web sayfalarından kendi tarayıcınızda veri çıkarır. Hesap yok, sınır yok, telemetri yok.",
  "about.fonts": "Fraunces yazı tipi",
  "about.icons": "Tabler simgeleri",
};
```


- [ ] Edit `extension/src/ui/masa/App.tsx`:

Replace:

```tsx
import { t } from "../i18n";
import { Icon, type IconName } from "../icons";
import { Chip, Logo, StatusDot, type Tone } from "../kit";
import { DaemonView } from "../sidepanel/DaemonView";
import { SettingsView } from "../sidepanel/SettingsView";
import { RecipePage } from "./RecipePage";
import { Recipes } from "./Recipes";
import { parseRoute, routeHash, sectionOf, type Route, type Section } from "./route";
import { RunList } from "./RunList";
import { filterRuns, fromDaemon, fromPanel, mergeRuns, type DaemonRuns, type RunItem } from "./runs";
import { RunView } from "./RunView";

const NAV: { section: Section; icon: IconName }[] = [
  { section: "runs", icon: "runs" },
```

with:

```tsx
import { t } from "../i18n";
import { Icon, type IconName } from "../icons";
import { Chip, Logo, StatusDot, type Tone } from "../kit";
import { Connections } from "./Connections";
import { RecipePage } from "./RecipePage";
import { Recipes } from "./Recipes";
import { parseRoute, routeHash, sectionOf, type Route, type Section } from "./route";
import { RunList } from "./RunList";
import { filterRuns, fromDaemon, fromPanel, mergeRuns, type DaemonRuns, type RunItem } from "./runs";
import { RunView } from "./RunView";
import { Settings } from "./Settings";

const NAV: { section: Section; icon: IconName }[] = [
  { section: "runs", icon: "runs" },
```

Replace:

```tsx
  if (route.page === "run") return <RunView route={route} />;
  if (route.page === "recipes") return <Recipes />;
  if (route.page === "recipe") return <RecipePage key={route.id} id={route.id} />;
  if (route.page === "connections") return <DaemonView />;
  if (route.page === "settings") return <SettingsView />;
  return <RunList />;
}
```

with:

```tsx
  if (route.page === "run") return <RunView route={route} />;
  if (route.page === "recipes") return <Recipes />;
  if (route.page === "recipe") return <RecipePage key={route.id} id={route.id} />;
  if (route.page === "connections") return <Connections />;
  if (route.page === "settings") return <Settings />;
  return <RunList />;
}
```


- [ ] Create `extension/src/ui/masa/Connections.tsx`:

```tsx
import { useEffect, useState } from "react";
import { DEFAULT_PORT } from "@hasat/shared";
import { daemonCall, useBridgeStatus } from "../daemon";
import { t } from "../i18n";
import { Button, Card, Chip, Field, StatusDot } from "../kit";
import { errMsg } from "../shared";

const TONE = { connected: "ok", connecting: "warn", unpaired: "neutral", unauthorized: "danger" } as const;
/** daemon_info's answer: names and types only — the daemon never sends a sink's URL, secret or key file, nor the proxy. */
type Info = { sinks: { name: string; type: string }[]; proxy: boolean };

/** Bağlantılar: the daemon (status, port, automatic pairing, the manual token as fallback, unpair), its sinks and the headless proxy. */
export function Connections() {
  const status = useBridgeStatus(1500) ?? "unpaired";
  const [token, setToken] = useState("");
  const [port, setPort] = useState("");
  const [info, setInfo] = useState<Info | null>(null);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");

  useEffect(() => {
    void chrome.storage.local.get("daemonPort").then((s) => setPort(s.daemonPort ? String(s.daemonPort) : ""));
  }, [status]);
  useEffect(() => {
    if (status === "connected") daemonCall<Info>("daemon_info").then(setInfo, (e: unknown) => setErr(errMsg(e)));
    else setInfo(null);
  }, [status]);

  async function save() {
    const tk = token.trim();
    if (!/^[a-f0-9]{64}$/.test(tk)) return setErr(t("daemon.badToken"));
    const p = port.trim() ? Number(port) : undefined;
    if (p !== undefined && !(Number.isInteger(p) && p > 0 && p < 65536)) return setErr(t("daemon.badPort"));
    setErr("");
    setToken("");
    await chrome.storage.local.remove(p === undefined ? ["daemonPort", "autoPairOff"] : "autoPairOff");
    await chrome.storage.local.set({ daemonToken: tk, instance: "chrome", ...(p === undefined ? {} : { daemonPort: p }) });
  }

  async function auto() {
    setErr("");
    setNote("");
    await chrome.storage.local.remove("autoPairOff");
    const r: { ok?: boolean } | undefined = await chrome.runtime.sendMessage({ type: "pairNative" }).catch(() => undefined);
    if (r?.ok) setNote(t("daemon.autoOk"));
    else setErr(t("daemon.autoFail"));
  }

  return (
    <div className="page">
      <header className="page-head">
        <h1>{t("nav.connections")}</h1>
      </header>
      <Card title="Daemon">
        <p className="row">
          <StatusDot tone={TONE[status]} label={t(`daemon.${status}`)} />
          <span>{t(`daemon.${status}`)}</span>
          <span className="muted mono">127.0.0.1:{port || DEFAULT_PORT}</span>
        </p>
        <p className="muted">{t("daemon.about")}</p>
        <div className="actions">
          <Button variant="primary" icon="plug" onClick={() => void auto()}>
            {t("daemon.auto")}
          </Button>
          {status !== "unpaired" && (
            <Button variant="ghost" onClick={() => void chrome.storage.local.set({ autoPairOff: true }).then(() => chrome.storage.local.remove(["daemonToken"]))}>
              {t("daemon.unpair")}
            </Button>
          )}
        </div>
        <p className="muted">
          {t("daemon.autoHow")} <code>node daemon/dist/cli.mjs install-native</code>
        </p>
        <details className="manual">
          <summary>{t("daemon.manual")}</summary>
          <p className="muted">
            {t("daemon.manualHow")} <code>node daemon/dist/cli.mjs token</code>
          </p>
          <Field label={t("daemon.token")}>
            <input className="input mono" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
          </Field>
          <Field label={t("daemon.port")}>
            <input className="input" type="number" placeholder={String(DEFAULT_PORT)} value={port} onChange={(e) => setPort(e.target.value)} />
          </Field>
          <Button onClick={() => void save()}>{t("daemon.pair")}</Button>
        </details>
        {err && (
          <p className="error" role="alert">
            {err}
          </p>
        )}
        {note && (
          <p className="muted" role="status">
            {note}
          </p>
        )}
      </Card>
      <Card title={t("conn.sinks")}>
        {!info ? (
          <p className="muted">{t("conn.needDaemon")}</p>
        ) : info.sinks.length === 0 ? (
          <p className="muted">
            {t("conn.noSinks")} <code>~/.hasat/config.json</code>
          </p>
        ) : (
          <ul className="sinks">
            {info.sinks.map((s) => (
              <li key={s.name} className="row">
                <span className="mono">{s.name}</span>
                <Chip>{s.type}</Chip>
              </li>
            ))}
          </ul>
        )}
        <p className="muted">{t("conn.sinksHow")}</p>
      </Card>
      <Card title={t("conn.proxy")}>
        {!info ? (
          <p className="muted">{t("conn.needDaemon")}</p>
        ) : (
          <p className="row">
            <StatusDot tone={info.proxy ? "ok" : "neutral"} label={info.proxy ? t("conn.proxyOn") : t("conn.proxyOff")} />
            <span>{info.proxy ? t("conn.proxyOn") : t("conn.proxyOff")}</span>
          </p>
        )}
      </Card>
    </div>
  );
}
```

- [ ] Move it: `git mv extension/src/ui/sidepanel/SettingsView.tsx extension/src/ui/masa/Settings.tsx`, then edit `extension/src/ui/masa/Settings.tsx`:

Replace:

```tsx
 * so it is saved with everything else rather than on its own), the unblocker policy ("unblocker") and the opt-in captcha
 * solver ("solver", key included).
 */
export function SettingsView() {
  const [lang, setLang] = useState<LangSetting>("auto");
  const [theme, setTheme] = useState<ThemeSetting>("system");
  const [policy, setPolicy] = useState<UnblockerPolicy>(DEFAULT_UNBLOCKER);
```

with:

```tsx
 * so it is saved with everything else rather than on its own), the unblocker policy ("unblocker") and the opt-in captcha
 * solver ("solver", key included).
 */
export function Settings() {
  const [lang, setLang] = useState<LangSetting>("auto");
  const [theme, setTheme] = useState<ThemeSetting>("system");
  const [policy, setPolicy] = useState<UnblockerPolicy>(DEFAULT_UNBLOCKER);
```

Replace:

```tsx
    setMsg(t("settings.saved"));
  }
  return (
    <>
      <Card title={t("settings.look")}>
        <Field label={t("settings.lang")}>
          <Select<LangSetting>
```

with:

```tsx
    setMsg(t("settings.saved"));
  }
  return (
    <div className="page settings">
      <header className="page-head">
        <h1>{t("nav.settings")}</h1>
      </header>
      <Card title={t("settings.look")}>
        <Field label={t("settings.lang")}>
          <Select<LangSetting>
```

Replace:

```tsx
          {msg}
        </p>
      )}
    </>
  );
}
```

with:

```tsx
          {msg}
        </p>
      )}
      <Card title={t("about.title")}>
        <p>
          <strong>Hasat</strong> {chrome.runtime.getManifest().version} · {t("about.license")}
        </p>
        <p className="muted">{t("about.what")}</p>
        <ul className="about-links">
          <li>
            {t("about.fonts")} — <a href="fonts/OFL.txt">SIL Open Font License</a>
          </li>
          <li>
            {t("about.icons")} — <a href="icons/LICENSE-tabler.txt">MIT</a>
          </li>
        </ul>
      </Card>
    </div>
  );
}
```


- [ ] Edit `extension/src/ui/sidepanel/App.tsx`:

Replace:

```tsx
import { useRef, useState } from "react";
import type { Job } from "../../jobs";
import { t } from "../i18n";
import { Button, Tabs } from "../kit";
import { startJob } from "../shared";
import { DaemonView } from "./DaemonView";
import { Header } from "./Header";
import { Home, type ToolId } from "./Home";
import { ListTool } from "./ListTool";
import { ContactsTool, ImagesTool, MapsTool, ShopifyTool, TextTool } from "./ModeTools";
import { PageTool } from "./PageTool";
import type { RunState, ToolProps } from "./RunStep";
import { SettingsView } from "./SettingsView";

type More = "connections" | "settings";
type View = { home: true } | { tool: ToolId } | { more: More };

const TOOL_VIEWS: Record<ToolId, (p: ToolProps) => JSX.Element> = { list: ListTool, pages: PageTool, contacts: ContactsTool, text: TextTool, images: ImagesTool, shopify: ShopifyTool, maps: MapsTool };

/** Recipes, connection and settings stay in the panel until milestone C moves them to the masa. */
function MoreView({ tab, setTab, onHome }: { tab: More; setTab: (m: More) => void; onHome: () => void }) {
  return (
    <div className="more">
      <div className="stepper-head">
        <Button variant="ghost" icon="back" label={t("common.back")} onClick={onHome} />
        <h2>{t("header.more")}</h2>
      </div>
      <Tabs<More>
        label={t("header.more")}
        value={tab}
        tabs={[
          { value: "connections", label: t("more.connections") },
          { value: "settings", label: t("more.settings") },
        ]}
        onChange={setTab}
      />
      <div role="tabpanel">
        {tab === "connections" && <DaemonView />}
        {tab === "settings" && <SettingsView />}
      </div>
    </div>
  );
}

export function App() {
  const [view, setView] = useState<View>({ home: true });
  const [run, setRun] = useState<RunState | null>(null);
```

with:

```tsx
import { useRef, useState } from "react";
import type { Job } from "../../jobs";
import { startJob } from "../shared";
import { Header } from "./Header";
import { Home, type ToolId } from "./Home";
import { ListTool } from "./ListTool";
import { ContactsTool, ImagesTool, MapsTool, ShopifyTool, TextTool } from "./ModeTools";
import { PageTool } from "./PageTool";
import type { RunState, ToolProps } from "./RunStep";

type View = { home: true } | { tool: ToolId };

const TOOL_VIEWS: Record<ToolId, (p: ToolProps) => JSX.Element> = { list: ListTool, pages: PageTool, contacts: ContactsTool, text: TextTool, images: ImagesTool, shopify: ShopifyTool, maps: MapsTool };

export function App() {
  const [view, setView] = useState<View>({ home: true });
  const [run, setRun] = useState<RunState | null>(null);
```

Replace:

```tsx
  const Tool = "tool" in view ? TOOL_VIEWS[view.tool] : null;
  return (
    <div className="panel">
      <Header locked={running} onConnections={() => go({ more: "connections" })} onMore={() => go({ more: "connections" })} />
      <main className="panel-body">
        {"home" in view && <Home onOpen={(tool) => go({ tool })} />}
        {Tool && <Tool run={run} onRun={onRun} onStop={() => cancel.current()} onHome={home} />}
        {"more" in view && <MoreView tab={view.more} setTab={(more) => setView({ more })} onHome={home} />}
      </main>
    </div>
  );
```

with:

```tsx
  const Tool = "tool" in view ? TOOL_VIEWS[view.tool] : null;
  return (
    <div className="panel">
      <Header />
      <main className="panel-body">
        {"home" in view && <Home onOpen={(tool) => go({ tool })} />}
        {Tool && <Tool run={run} onRun={onRun} onStop={() => cancel.current()} onHome={home} />}
      </main>
    </div>
  );
```


- [ ] Delete `extension/src/ui/sidepanel/DaemonView.tsx`: `git rm extension/src/ui/sidepanel/DaemonView.tsx`

- [ ] Edit `extension/src/ui/sidepanel/Header.tsx`:

Replace:

```tsx

const TONE: Record<BridgeStatus, Tone> = { connected: "ok", connecting: "warn", unpaired: "neutral", unauthorized: "danger" };

/** Monogram + wordmark, the daemon dot (opens Bağlantılar), "Masa", and — until milestone C moves them to the masa — "Diğer" (recipes, connection, settings). */
export function Header({ locked, onConnections, onMore }: { locked: boolean; onConnections: () => void; onMore: () => void }) {
  const status = useBridgeStatus() ?? "unpaired";
  const label = t(`daemon.${status}` as const);
  return (
```

with:

```tsx

const TONE: Record<BridgeStatus, Tone> = { connected: "ok", connecting: "warn", unpaired: "neutral", unauthorized: "danger" };

/** Monogram + wordmark, the daemon dot (opens the masa's Bağlantılar) and "Masa". */
export function Header() {
  const status = useBridgeStatus() ?? "unpaired";
  const label = t(`daemon.${status}` as const);
  return (
```

Replace:

```tsx
        <span className="wordmark">hasat</span>
      </div>
      <div className="ph-actions">
        <button type="button" className="btn btn-ghost btn-icon" aria-label={label} title={label} disabled={locked} onClick={onConnections}>
          <span className={`dot tone-${TONE[status]}`} aria-hidden="true" />
        </button>
        <Button icon="masa" onClick={() => void openMasa()}>
          {t("header.masa")}
        </Button>
        <Button variant="ghost" icon="more" label={t("header.more")} disabled={locked} onClick={onMore} />
      </div>
    </header>
  );
```

with:

```tsx
        <span className="wordmark">hasat</span>
      </div>
      <div className="ph-actions">
        <button type="button" className="btn btn-ghost btn-icon" aria-label={label} title={label} onClick={() => void openMasa({ page: "connections" })}>
          <span className={`dot tone-${TONE[status]}`} aria-hidden="true" />
        </button>
        <Button icon="masa" onClick={() => void openMasa()}>
          {t("header.masa")}
        </Button>
      </div>
    </header>
  );
```


- [ ] Edit `extension/static/masa.css`:

Replace:

```css
.facts dd{margin:0;min-width:0}
.next-runs{margin:4px 0 0;padding-left:18px;font-variant-numeric:tabular-nums}
.page>section.page h2,.page>h2{font-size:17px}
```

with:

```css
.facts dd{margin:0;min-width:0}
.next-runs{margin:4px 0 0;padding-left:18px;font-variant-numeric:tabular-nums}
.page>section.page h2,.page>h2{font-size:17px}

/* Bağlantılar, Ayarlar */
.settings>.card,.page>.card{max-width:760px}
.setting-row{display:flex;align-items:center;justify-content:space-between;gap:8px}
.setting-row .input{width:auto;max-width:50%}
.manual summary{cursor:pointer;font-weight:500;min-height:28px;display:flex;align-items:center}
.manual[open]{display:flex;flex-direction:column;gap:8px}
.sinks,.about-links{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
```


- [ ] Edit `extension/static/sidepanel.css`:

Replace:

```css
.choice input{flex:none;width:16px;height:16px;margin:0;accent-color:var(--accent)}
.choice>span{display:flex;flex-direction:column;min-width:0}
.grow{flex:1}
.recipe-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
.recipe{display:flex;flex-direction:column;gap:6px;padding-bottom:10px;border-bottom:1px solid var(--border)}
.recipe:last-child{border-bottom:0;padding-bottom:0}
.recipe-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.setting-row{display:flex;align-items:center;justify-content:space-between;gap:8px}
.setting-row .input{width:auto;max-width:50%}
.manual summary{cursor:pointer;font-weight:500;min-height:28px;display:flex;align-items:center}
.manual[open]{display:flex;flex-direction:column;gap:8px}
.more{display:flex;flex-direction:column;gap:12px}
.more [role="tabpanel"]{display:flex;flex-direction:column;gap:12px}
```

with:

```css
.choice input{flex:none;width:16px;height:16px;margin:0;accent-color:var(--accent)}
.choice>span{display:flex;flex-direction:column;min-width:0}
.grow{flex:1}
```


- [ ] **Step 4: Run the tests again**

```bash
safe npx vitest run extension/test/masasettings.test.tsx extension/test/masaapp.test.tsx
```

Expected: PASS (every test in these files).

- [ ] **Step 5: All gates**

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

Expected: `Tests  485 passed (485)`, typecheck and build clean.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat(ext): Bağlantılar and Ayarlar in the masa (sinks, proxy, About); the panel loses Diğer" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 14: Hints and README point at the masa

**Files:**
- Modify: `README.md`
- Modify: `daemon/src/api.ts`
- Modify: `daemon/src/daemon.ts`
- Modify: `daemon/src/native.ts`
- Modify: `daemon/test/api.test.ts`
- Modify: `skill/SKILL.md`

Daemon error hints, the skill's error table and the README still said "side panel → DAEMON" and "RECIPES".

- [ ] **Step 1: Write the failing tests**

- [ ] Edit `daemon/test/api.test.ts`:

Replace:

```ts
    d.scheduler = { sync: (_id, r) => void synced.push(!!r?.schedule?.enabled) };
    const r = importRecipe(d, { json: { kind: "hasat/recipe", ...listRecipe, schedule: { cron: "* * * * *", enabled: true } } });
    expect(r.recipe.schedule).toEqual({ cron: "* * * * *", enabled: false });
    expect(r.warnings).toEqual(["schedule imported disabled — enable it in RECIPES or with save_recipe"]);
    expect(synced).toEqual([false]);
  });
```

with:

```ts
    d.scheduler = { sync: (_id, r) => void synced.push(!!r?.schedule?.enabled) };
    const r = importRecipe(d, { json: { kind: "hasat/recipe", ...listRecipe, schedule: { cron: "* * * * *", enabled: true } } });
    expect(r.recipe.schedule).toEqual({ cron: "* * * * *", enabled: false });
    expect(r.warnings).toEqual(["schedule imported disabled — enable it in the Hasat masası (Tarifler) or with save_recipe"]);
    expect(synced).toEqual([false]);
  });
```


- [ ] **Step 2: Run them and watch them fail**

```bash
safe npx vitest run daemon/test/api.test.ts
```

Expected: FAIL — the import warning test expects the new text.

- [ ] **Step 3: Implement**

- [ ] Edit `README.md`:

Replace:

````markdown
npm run build
```

Chrome → `chrome://extensions` → Developer mode → **Load unpacked** → `extension/dist`. Click the Hasat icon to open the side panel.

## Use
````

with:

````markdown
npm run build
```

Chrome → `chrome://extensions` → Developer mode → **Load unpacked** → `extension/dist`. Click the Hasat icon to open the side panel; its **Masa** button opens the Hasat masası, a full-page workbench with every run (side panel, MCP, recipes, schedules), the data grid and exports, recipes, connections and settings.

## Use
````

Replace:

```markdown
The MCP server starts the daemon (`127.0.0.1:7878`) when needed.

- **headless:** works out of the box (Chromium with the extension, launched by the daemon).
- **your Chrome** (logged-in sites): run `node daemon/dist/cli.mjs install-native` once (macOS/Linux; it registers a native messaging host for Chrome, Chromium, Brave and Edge), then reload the Hasat extension — it pairs by itself. It pins the node and cli paths and the daemon's home and port, so run it with the same `HASAT_HOME` / `HASAT_PORT` your daemon / MCP config uses, and again after moving the folder or upgrading Node. On Windows or a browser profile in another folder, paste the token from `node daemon/dist/cli.mjs token` in side panel → DAEMON instead. Then `browser: "chrome"` (or `"auto"`, which prefers it). `node daemon/dist/cli.mjs uninstall-native` removes the host.
- `scrape` returns within `wait_seconds` (default 25, max 240) with a `run_id`; longer runs keep going — poll `get_run`, or find the id again with `list_runs`.
- `export_run` writes only to `~/.hasat/exports/`. Its `path` is a file name (for example `laptops.csv`, ending in the format's extension); an existing file is never overwritten.
```

with:

```markdown
The MCP server starts the daemon (`127.0.0.1:7878`) when needed.

- **headless:** works out of the box (Chromium with the extension, launched by the daemon).
- **your Chrome** (logged-in sites): run `node daemon/dist/cli.mjs install-native` once (macOS/Linux; it registers a native messaging host for Chrome, Chromium, Brave and Edge), then reload the Hasat extension — it pairs by itself. It pins the node and cli paths and the daemon's home and port, so run it with the same `HASAT_HOME` / `HASAT_PORT` your daemon / MCP config uses, and again after moving the folder or upgrading Node. On Windows or a browser profile in another folder, paste the token from `node daemon/dist/cli.mjs token` in the Hasat masası → Bağlantılar (Connections) instead. Then `browser: "chrome"` (or `"auto"`, which prefers it). `node daemon/dist/cli.mjs uninstall-native` removes the host.
- `scrape` returns within `wait_seconds` (default 25, max 240) with a `run_id`; longer runs keep going — poll `get_run`, or find the id again with `list_runs`.
- `export_run` writes only to `~/.hasat/exports/`. Its `path` is a file name (for example `laptops.csv`, ending in the format's extension); an existing file is never overwritten.
```

Replace:

````markdown
mkdir -p ~/.claude/skills && rm -rf ~/.claude/skills/hasat && cp -R skill ~/.claude/skills/hasat
```

It ships five example recipes in [`skill/recipes`](skill/recipes) — paginated list, infinite scroll, details chain, Shopify catalogue, contacts crawl. Load one with `import_recipe` (or RECIPES → Import in the side panel); the list ones run as is against the webscraper.io test sites, the others need your URLs.

## Recipes, schedules and sinks

A recipe is a saved extraction that the daemon can run again: now (`run_recipe`, or **Run now** in the side panel's RECIPES tab) or on a cron schedule.
- **From the side panel:** after picking a list or fields, **Save as recipe** stores it in the daemon. Without a daemon it downloads a `.recipe.json` file.
- **From an agent:** `save_recipe` takes the `item` from `detect_lists`.
- **Imports:** recipe files from Ultimate Web Scraper (list extractor, page extractor) import via `import_recipe` or RECIPES → Import.

`diff_runs` compares a recipe's last two completed runs (partial and failed runs are skipped) by its `key` column (added, removed and changed rows), or any two runs given as `run_a` and `run_b`.
````

with:

````markdown
mkdir -p ~/.claude/skills && rm -rf ~/.claude/skills/hasat && cp -R skill ~/.claude/skills/hasat
```

It ships five example recipes in [`skill/recipes`](skill/recipes) — paginated list, infinite scroll, details chain, Shopify catalogue, contacts crawl. Load one with `import_recipe` (or **Import** in the Hasat masası, Tarifler); the list ones run as is against the webscraper.io test sites, the others need your URLs.

## Recipes, schedules and sinks

A recipe is a saved extraction that the daemon can run again: now (`run_recipe`, or **Run now** on its page in the Hasat masası, Tarifler) or on a cron schedule. The masa shows the schedule in words, the next runs, the recipe's runs and what changed between them.
- **From the side panel:** when a run ends, **Make a recipe** stores it in the daemon (the masa offers the same on that run's page). Without a daemon it downloads a `.recipe.json` file.
- **From an agent:** `save_recipe` takes the `item` from `detect_lists`.
- **Imports:** recipe files from Ultimate Web Scraper (list extractor, page extractor) import via `import_recipe` or Tarifler → **Import** in the masa.

`diff_runs` compares a recipe's last two completed runs (partial and failed runs are skipped) by its `key` column (added, removed and changed rows), or any two runs given as `run_a` and `run_b`.
````


- [ ] Edit `daemon/src/api.ts`:

Replace:

```ts
const FIXED_COLUMNS = new Set(["contacts", "images", "text", "shopify", "maps"]);
export const defaultCleaning = (mode: string, given?: Partial<CleanOptions> | false) => given ?? (FIXED_COLUMNS.has(mode) ? false : undefined);
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const NO_SESSION = 'use_session borrows cookies from the user\'s Chrome with Hasat connected (side panel → DAEMON) — none is connected; or run with browser: "chrome"';
const jobUrl = (job: RemoteJob) => ("urls" in job ? job.urls[0] : job.url);
/**
 * use_session for a headless run: the connected Chrome asks the user, then hands over the cookies Chrome would send to url. They go into the
```

with:

```ts
const FIXED_COLUMNS = new Set(["contacts", "images", "text", "shopify", "maps"]);
export const defaultCleaning = (mode: string, given?: Partial<CleanOptions> | false) => given ?? (FIXED_COLUMNS.has(mode) ? false : undefined);
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const NO_SESSION = 'use_session borrows cookies from the user\'s Chrome with Hasat connected (Hasat masası → Bağlantılar) — none is connected; or run with browser: "chrome"';
const jobUrl = (job: RemoteJob) => ("urls" in job ? job.urls[0] : job.url);
/**
 * use_session for a headless run: the connected Chrome asks the user, then hands over the cookies Chrome would send to url. They go into the
```

Replace:

```ts
  const schedule = (input as { schedule?: { enabled?: unknown } }).schedule;
  if (schedule?.enabled) {
    input = { ...(input as object), schedule: { ...schedule, enabled: false } };
    warnings.push("schedule imported disabled — enable it in RECIPES or with save_recipe");
  }
  const saved = saveRecipe(d, input);
  return { recipe: saved.recipe, warnings: [...warnings, ...saved.warnings] };
```

with:

```ts
  const schedule = (input as { schedule?: { enabled?: unknown } }).schedule;
  if (schedule?.enabled) {
    input = { ...(input as object), schedule: { ...schedule, enabled: false } };
    warnings.push("schedule imported disabled — enable it in the Hasat masası (Tarifler) or with save_recipe");
  }
  const saved = saveRecipe(d, input);
  return { recipe: saved.recipe, warnings: [...warnings, ...saved.warnings] };
```


- [ ] Edit `daemon/src/daemon.ts`:

Replace:

```ts
import { openStore } from "./store";

const NO_CHROME =
  'No Chrome with the Hasat extension is connected. Run `node daemon/dist/cli.mjs install-native` once in the Hasat folder and reload the extension (macOS/Linux), or paste the token from `node daemon/dist/cli.mjs token` in Chrome → Hasat side panel → DAEMON; or use browser: "headless".';

export async function startDaemon(base: Config): Promise<{ close(): Promise<void> }> {
  const cfg: Config = { ...base, ...loadFileConfig(base.home) }; // a bad config.json stops the start with a clear error
```

with:

```ts
import { openStore } from "./store";

const NO_CHROME =
  'No Chrome with the Hasat extension is connected. Run `node daemon/dist/cli.mjs install-native` once in the Hasat folder and reload the extension (macOS/Linux), or paste the token from `node daemon/dist/cli.mjs token` in Chrome → Hasat masası → Bağlantılar (Connections); or use browser: "headless".';

export async function startDaemon(base: Config): Promise<{ close(): Promise<void> }> {
  const cfg: Config = { ...base, ...loadFileConfig(base.home) }; // a bad config.json stops the start with a clear error
```


- [ ] Edit `daemon/src/native.ts`:

Replace:

```ts

function browserDirs(o: NativeOpts): string[] {
  // ponytail: Windows registers the manifest under HKCU\Software\Google\Chrome\NativeMessagingHosts (a registry key), not a dir
  if (o.platform === "win32") throw new Error("install-native is not supported on Windows yet — paste the token in the side panel (DAEMON).");
  const b = BROWSERS[o.platform];
  if (!b) throw new Error(`install-native does not support ${o.platform} — paste the token in the side panel (DAEMON).`);
  return b[1].map((d) => join(o.homeDir, ...b[0], d));
}
```

with:

```ts

function browserDirs(o: NativeOpts): string[] {
  // ponytail: Windows registers the manifest under HKCU\Software\Google\Chrome\NativeMessagingHosts (a registry key), not a dir
  if (o.platform === "win32") throw new Error("install-native is not supported on Windows yet — paste the token in the Hasat masası (Bağlantılar).");
  const b = BROWSERS[o.platform];
  if (!b) throw new Error(`install-native does not support ${o.platform} — paste the token in the Hasat masası (Bağlantılar).`);
  return b[1].map((d) => join(o.homeDir, ...b[0], d));
}
```


- [ ] Edit `skill/SKILL.md`:

Replace:

```markdown

| Error contains | Fix |
|---|---|
| `No Chrome with the Hasat extension is connected` | ask the user to run `node daemon/dist/cli.mjs install-native` once in the Hasat folder and reload the extension (macOS/Linux), or to paste the token from `node daemon/dist/cli.mjs token` in side panel → DAEMON; or use `browser: "headless"` |
| `Executable doesn't exist` (Playwright) | ask the user to run `npx playwright install chromium` |
| `extension build not found` | ask the user to run `npm run build` in the Hasat folder |
| `browser connected within` | the headless browser did not pair: retry once; if it repeats, ask the user to run `npm run build` and `node daemon/dist/cli.mjs stop` |
```

with:

```markdown

| Error contains | Fix |
|---|---|
| `No Chrome with the Hasat extension is connected` | ask the user to run `node daemon/dist/cli.mjs install-native` once in the Hasat folder and reload the extension (macOS/Linux), or to paste the token from `node daemon/dist/cli.mjs token` in the Hasat masası → Bağlantılar; or use `browser: "headless"` |
| `Executable doesn't exist` (Playwright) | ask the user to run `npx playwright install chromium` |
| `extension build not found` | ask the user to run `npm run build` in the Hasat folder |
| `browser connected within` | the headless browser did not pair: retry once; if it repeats, ask the user to run `npm run build` and `node daemon/dist/cli.mjs stop` |
```


- [ ] **Step 4: Run the tests again**

```bash
safe npx vitest run daemon/test/api.test.ts
```

Expected: PASS (every test in these files).

- [ ] **Step 5: All gates**

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

Expected: `Tests  485 passed (485)`, typecheck and build clean.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "docs: daemon hints, skill and README point at the Hasat masası" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 15: All gates and the real-Chrome screenshot check

**Files:** none in the repository (helper scripts, a scratch daemon home and screenshots in the scratch dir).

- [ ] **Step 1: All gates, e2e included** (~80 s for e2e; it builds first)

```bash
safe npm test && safe npm run typecheck && safe npm run build && safe npm run test:e2e
```

Expected: unit `Tests  485 passed (485)`, typecheck and build clean (`dist/masa.js`, a ~300-byte `dist/table.js`), e2e `Tests  28 passed (28)` (the MCP e2e calls `list_runs {}` and still gets the newest runs).

- [ ] **Step 2: Helper scripts** next to milestone B's harness in `$SP/tools` (`cdp.mjs`, `ui.mjs`, `pclick.mjs`, `launchB.mjs`, `shotB.mjs`, `watchB.mjs` are reused). `openB.mjs` opened its helper tab at `table.html`, which now redirects; point it at the masa:

```bash
cd $SP/tools && sed -i '' 's|/table.html`|/masa.html`|' openB.mjs
```

Create `$SP/tools/openC.mjs`:

```js
// node openC.mjs <url>  — open a new tab at url (an extension page or a web page)
import { connect, sleep } from "./cdp.mjs";
const c = await connect();
const { targetId } = await c.send("Target.createTarget", { url: process.argv[2] });
await sleep(2500);
console.log("opened", targetId);
c.close();
```

Create `$SP/tools/shotC.mjs`:

```js
// node shotC.mjs <width> <file.png> [hash] — the masa tab at <width>×860 (optionally at a route), screenshot; says whether the page scrolls sideways
import { writeFileSync } from "node:fs";
import { connect, sleep } from "./cdp.mjs";
const [, , width, file, hash] = process.argv;
const c = await connect();
const t = (await c.targets()).find((x) => x.url.includes("/masa.html"));
if (!t) { console.log("no masa tab"); process.exit(1); }
const s = await c.attach(t.targetId);
await c.send("Emulation.setDeviceMetricsOverride", { width: Number(width), height: 860, deviceScaleFactor: 1, mobile: false }, s);
if (hash) await c.evaluate(s, `location.hash = ${JSON.stringify(hash)}`);
await sleep(1800);
const m = await c.evaluate(s, `({scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth})`);
const { data } = await c.send("Page.captureScreenshot", { format: "png" }, s);
writeFileSync(file, Buffer.from(data, "base64"));
console.log("saved", file, m.scrollW > m.clientW ? "HORIZONTAL SCROLL" : "no horizontal scroll");
c.close();
```

Create `$SP/tools/apiC.sh` (`chmod +x`):

```sh
#!/bin/sh
# apiC.sh <tool> '<json>' — call the scratch daemon on :7979
SP=${SP:?set SP to your scratch dir}
curl -s -X POST -H "authorization: Bearer $(cat $SP/hasatC-home/token)" -H "content-type: application/json" -d "$2" http://127.0.0.1:7979/api/$1
```

Create `$SP/tools/shotsC.sh` (`chmod +x`; bash, see the zsh gotcha):

```bash
#!/bin/bash
# shotsC.sh <out-dir> <recipe-id> <daemon-run-id> — every masa page, tr/en × light/dark × 1280/1000 px
cd "$(dirname "$0")"; S=$1; RID=$2; DR=$3; mkdir -p "$S"
for lang in tr en; do for theme in light dark; do
  node ui.mjs masa.html eval "chrome.storage.local.set({lang:'$lang',theme:'$theme'})" >/dev/null; sleep 3
  for w in 1280 1000; do
    for p in "runs=#/runs" "run-panel=#/runs/panel/1" "run-daemon=#/runs/daemon/$DR" "recipes=#/recipes" "recipe=#/recipes/$RID" "connections=#/connections" "settings=#/settings"; do
      n=${p%%=*}; h=${p#*=}; echo "$n-$lang-$theme-$w: $(node shotC.mjs $w "$S/$n-$lang-$theme-$w.png" "$h" | grep -o 'HORIZONTAL SCROLL\|no horizontal scroll')"
    done
  done
done; done
```

- [ ] **Step 3: A scratch daemon with two sinks and a proxy, and an isolated Chrome paired to it**

```bash
export SP; REPO=$PWD; H=$SP/hasatC-home; rm -rf $H $SP/profC; mkdir -p $H $SP/profC $SP/hasatC-final
cat > $H/config.json <<'JSON'
{ "sinks": { "dosyalar": { "type": "csv" }, "kanca": { "type": "webhook", "url": "https://hooks.example.test/x", "secret": "s3cr3t" } }, "headless": { "proxy": { "server": "http://proxy.example.test:8080" } } }
JSON
(HASAT_HOME=$H HASAT_PORT=7979 HASAT_EXTENSION=$REPO/extension/dist safe nohup node daemon/dist/cli.mjs daemon > $SP/daemonC.log 2>&1 &); sleep 3
curl -s http://127.0.0.1:7979/health          # {"ok":true,"name":"hasat"}
(cd $SP/tools && node launchB.mjs $SP/profC $REPO/extension/dist > $SP/launchC.log 2>&1 &); sleep 8; cat $SP/launchC.log
cd $SP/tools && node openC.mjs "chrome-extension://mmighnkhdbjchimcjjmadacfbkdkehlo/masa.html#/connections"
node ui.mjs masa.html eval "chrome.storage.local.set({daemonToken:'$(cat $H/token)',daemonPort:7979}).then(()=>'paired')"; sleep 5
node ui.mjs masa.html eval 'document.querySelector("main").innerText.slice(0,200)'
```

Expected: `LOAD {"id":1,"result":{"id":"mmighnkhdbjchimcjjmadacfbkdkehlo"}}`, `"paired"`, then Bağlantılar says "Yerel daemon'a bağlı" with `127.0.0.1:7979` — the masa tab fetched `daemon_info` from the daemon (no CORS error: extension pages with the host permission are exempt).

- [ ] **Step 4: Runs of every source**

```bash
cd $SP/tools; B=https://webscraper.io/test-sites/e-commerce/static/computers/laptops
./apiC.sh scrape "{\"url\":\"$B?page=3\",\"browser\":\"chrome\",\"wait_seconds\":60}" | head -c 120; echo          # MCP
RID=$(./apiC.sh save_recipe "{\"name\":\"Dizüstüler\",\"mode\":\"list\",\"start\":{\"urls\":[\"$B?page=1\"]},\"key\":\"name_url\",\"sinks\":[\"dosyalar\"],\"schedule\":{\"cron\":\"0 8 * * *\",\"enabled\":true}}" | python3 -c 'import sys,json;print(json.load(sys.stdin)["recipe"]["id"])')
./apiC.sh run_recipe "{\"id\":\"$RID\",\"urls\":[\"$B?page=2\"],\"browser\":\"chrome\",\"wait_seconds\":60}" | head -c 120; echo   # Tarif (other items)
DR=$(./apiC.sh run_recipe "{\"id\":\"$RID\",\"browser\":\"chrome\",\"wait_seconds\":60}" | python3 -c 'import sys,json;print(json.load(sys.stdin)["run_id"])')
./apiC.sh diff_runs "{\"recipe_id\":\"$RID\",\"limit\":1}" | head -c 200; echo                                       # counts: added 6, removed 6
FID=$(./apiC.sh save_recipe "{\"name\":\"Fiyat takibi\",\"mode\":\"list\",\"start\":{\"urls\":[\"$B?page=4\"]},\"schedule\":{\"cron\":\"*/20 * * * * *\",\"enabled\":true}}" | python3 -c 'import sys,json;print(json.load(sys.stdin)["recipe"]["id"])')
sleep 25   # the scheduler fires: Zamanlama runs
./apiC.sh get_recipe "{\"id\":\"$FID\"}" | python3 -c 'import sys,json;r=json.load(sys.stdin)["recipe"];r["schedule"]={"cron":"30 9 * * 1-5","enabled":True};print(json.dumps(r))' > $SP/fid.json
./apiC.sh save_recipe "$(cat $SP/fid.json)" | head -c 60; echo
./apiC.sh list_runs '{"limit":10}' | python3 -c 'import sys,json;d=json.load(sys.stdin);print(d["total"],[r["source"] for r in d["runs"]])'
echo "RID=$RID DR=$DR"
# a panel run: the side panel's list flow (milestone B), then "Masada aç"
node openB.mjs https://webscraper.io/test-sites/e-commerce/allinone/computers/laptops >/dev/null
node ui.mjs sidepanel.html clicksel '.tool-tile' >/dev/null; node pclick.mjs sidepanel.html '.stepper .btn-primary' >/dev/null; sleep 2
node pclick.mjs webscraper.io '.thumbnail .caption, .card-body' 0 >/dev/null; sleep 3
node ui.mjs sidepanel.html eval '[...document.querySelectorAll(".actions .btn-primary")].pop().click()' >/dev/null; sleep 10
node pclick.mjs sidepanel.html 'text=Masada aç' >/dev/null; sleep 3; node ui.mjs masa.html eval 'location.hash'
```

Expected: `list_runs` total ≥ 5 with sources `schedule …, recipe, recipe, mcp`; the masa tab ends on `"#/runs/panel/1"`.

- [ ] **Step 5: Screenshots — every masa page, tr/en × light/dark × 1280/1000 px**

```bash
cd $SP/tools; (node watchB.mjs > $SP/watchC.log 2>&1 &); sleep 2
./shotsC.sh $SP/hasatC-final "$RID" "$DR" | grep -c "no horizontal scroll"; ls $SP/hasatC-final | wc -l
pkill -f watchB.mjs; grep -v '^watching' $SP/watchC.log
```

Expected: `56` twice (every shot says `no horizontal scroll`), and no console errors or exceptions in the watch log (a `WebSocket … ERR_CONNECTION_REFUSED` from the worker appears only if the daemon was restarted meanwhile). Look at them:

- Shell: soil-tile monogram (light) / cream tile (dark), "hasat" in Fraunces with "masası" in `--text-2`, the search field, a green dot + "daemon"; the left nav with labels at 1280 px and icons only at 1000 px, the current section on `--surface` with the accent bar.
- Çalıştırmalar: serif "Çalıştırmalar / Runs", the two filters side by side, the panel run (Panel, 117 satır) and the daemon runs (Zamanlama, Tarif ×2 "Dizüstüler", MCP "Liste · webscraper.io") with green "Tamamlandı" chips, newest first.
- Run view (panel): back link, title, chips, rows/started/duration, "Tarif yap" and "Sil"; the grid with grip/number/trash per row, pencil/× per column, search, "117 satır", "Dışa aktar ▾".
- Run view (daemon): "Dizüstüler", Tarif chip, "Tarife git", "Salt okunur — bu çalıştırma daemon'da tutuluyor.", 6 rows, and under the grid "Önceki çalıştırmaya göre: +6 yeni · −6 kalkan".
- Tarifler: Fiyat takibi "hafta içi her gün 09:30" / "weekdays at 09:30 AM", Dizüstüler "her gün 08:00", next runs, last run chips, sinks `dosyalar`.
- Recipe page: Ayarlar facts, Zamanlama (switch on, cron `0 8 * * *`, "her gün 08:00", the next three runs), Çalıştırmalar with "+6 yeni · −6 kalkan".
- Bağlantılar: connected, `127.0.0.1:7979`, Otomatik eşleştir, Hedefler `dosyalar csv`, `kanca webhook` (no URL, no secret), proxy "Ayarlı".
- Ayarlar: language, theme, blockers, solver, Hakkında.

- [ ] **Step 6: Spot checks**

```bash
cd $SP/tools
node openC.mjs "chrome-extension://mmighnkhdbjchimcjjmadacfbkdkehlo/table.html?id=1" >/dev/null
node -e 'import("./cdp.mjs").then(async({connect})=>{const c=await connect();console.log((await c.targets()).filter(t=>t.url.includes("masa.html")).map(t=>t.url.split("/").slice(-3).join("/")));c.close()})'
node ui.mjs sidepanel.html eval '[...document.querySelectorAll(".ph-actions button")].map(b=>b.getAttribute("aria-label")||b.innerText)'
node shotB.mjs 400 $SP/hasatC-final/panel-home-400.png | tail -1
pkill -f "user-data-dir=$SP/profC"; HASAT_HOME=$H HASAT_PORT=7979 safe node $REPO/daemon/dist/cli.mjs stop
```

Expected: a `…/runs/panel/1` masa tab from the old `table.html?id=1`; the panel header has only the daemon dot and "Masa" (no "Diğer"); the panel at 400 px has no horizontal scroll; "Hasat daemon stopped".

No commit in this task.

---

## After milestone C

- Milestone C ends like A and B: a code review of the branch, a fix round, all gates, the screenshot check again.
- Not done here (ponytail): lists of hours in cron words; a daemon-side search; editing daemon runs; deleting daemon runs.
