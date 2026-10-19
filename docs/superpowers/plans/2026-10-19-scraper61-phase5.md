# scraper61 Phase 5 Implementation Plan — Skill, parity tests, docs

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the agent skill (`skill/SKILL.md` + 5 example recipes), a repeatable network parity suite against the webscraper.io test sites, and the 1.0.0 docs (README, LICENSE, spec status).

**Architecture:** The skill is plain Markdown with YAML frontmatter plus `*.recipe.json` files in the `scraper61/recipe` format that `import_recipe` accepts. A unit test keeps the skill honest: every recipe parses with the daemon's `recipeSchema`, and `SKILL.md` names every MCP tool in `TOOLS`. The parity suite is a separate Vitest config (`npm run test:parity`, never part of `npm test`/`test:e2e`) that drives the built daemon over MCP in headless mode, exactly like the e2e suite, but against the live test sites; it also imports and runs the example recipes, and prints a timing table that goes into the README.

**Tech Stack:** Markdown, JSON, Vitest 2, `@modelcontextprotocol/sdk` client, the built `daemon/dist/cli.mjs`, Playwright Chromium (headless instance).

**Spec:** `docs/superpowers/specs/2026-10-19-scraper61-design.md` §9 (Skill), §10 (Testing → Parity), §11 phase 5.

---

## File structure

| File | Responsibility |
|---|---|
| `skill/recipes/paginated-list.recipe.json` | List + next-page pagination (webscraper.io static laptops), key, csv sink, disabled daily schedule |
| `skill/recipes/infinite-scroll.recipe.json` | List + scroll pagination (webscraper.io scroll laptops) |
| `skill/recipes/details-chain.recipe.json` | Details recipe without start urls: run with `urls` from a list run |
| `skill/recipes/shopify-catalogue.recipe.json` | Shopify store catalogue (placeholder store URL) |
| `skill/recipes/contacts-crawl.recipe.json` | Contacts crawl (placeholder site URL) |
| `skill/SKILL.md` | Which tool to call first, long runs, politeness, blockers, errors, recipes |
| `daemon/test/skill.test.ts` | Recipes validate; SKILL.md frontmatter; SKILL.md names every tool and recipe |
| `vitest.parity.config.ts` | Parity-only Vitest config (network) |
| `daemon/parity/webscraper.parity.test.ts` | Parity over MCP: pagination, scroll, load more, details 117/117, example recipes |
| `package.json` | `test:parity` script, `license` |
| `LICENSE` | MIT |
| `README.md` | Skill section, parity section with measured numbers, develop commands |
| `docs/superpowers/specs/2026-10-19-scraper61-design.md` | Status, §10 drift (jsdom), parity command, phases done |
| `extension/static/manifest.json`, `daemon/package.json`, `daemon/src/mcp.ts` | Version 1.0.0 |

Notes the implementer needs:
- Vitest's root is the repo root (`npm test` runs there), so tests locate repo files with `join(process.cwd(), …)`. Do **not** use `new URL("dir/", import.meta.url)` for directories: Vite rewrites `new URL(…, import.meta.url)` expressions.
- Rows of details and contacts runs carry the visited page in `_url`; list rows on the webscraper.io laptops pages have the auto-named columns `name`, `name_url`, `price`, `description`, `rating`… (the title link has `itemprop="name"`, and itemprop names a field before its class).
- `import_recipe` takes `{ json: "<file text>" }`, saves the recipe (a new id) and imports any schedule disabled.

---

### Task 1: Example recipes

**Files:**
- Create: `skill/recipes/paginated-list.recipe.json`, `skill/recipes/infinite-scroll.recipe.json`, `skill/recipes/details-chain.recipe.json`, `skill/recipes/shopify-catalogue.recipe.json`, `skill/recipes/contacts-crawl.recipe.json`
- Test: `daemon/test/skill.test.ts`

- [ ] **Step 1: Write the failing test**

`daemon/test/skill.test.ts`:
```ts
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { recipeSchema } from "../src/recipe";

const SKILL = join(process.cwd(), "skill");
const files = readdirSync(join(SKILL, "recipes"))
  .filter((f) => f.endsWith(".recipe.json"))
  .sort();

describe("skill example recipes", () => {
  it("ships the five recipes of the spec", () => {
    expect(files).toEqual([
      "contacts-crawl.recipe.json",
      "details-chain.recipe.json",
      "infinite-scroll.recipe.json",
      "paginated-list.recipe.json",
      "shopify-catalogue.recipe.json",
    ]);
  });

  it.each(files)("%s is a valid scraper61 recipe with no id and no enabled schedule", (f) => {
    const raw = JSON.parse(readFileSync(join(SKILL, "recipes", f), "utf8"));
    expect(raw.kind).toBe("scraper61/recipe");
    expect(raw.id).toBeUndefined();
    expect(raw.schedule?.enabled ?? false).toBe(false);
    const r = recipeSchema.safeParse(raw);
    expect(r.success ? "" : r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")).toBe("");
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run daemon/test/skill.test.ts`
Expected: FAIL — `ENOENT: no such file or directory, scandir '…/skill/recipes'`.

- [ ] **Step 3: Write the recipes**

`skill/recipes/paginated-list.recipe.json`:
```json
{
  "kind": "scraper61/recipe",
  "schemaVersion": 1,
  "name": "Laptops — paginated list",
  "mode": "list",
  "start": { "urls": ["https://webscraper.io/test-sites/e-commerce/static/computers/laptops"] },
  "pagination": { "method": "auto" },
  "key": "name_url",
  "sinks": [{ "type": "csv" }],
  "schedule": { "cron": "0 8 * * *", "enabled": false }
}
```

`skill/recipes/infinite-scroll.recipe.json`:
```json
{
  "kind": "scraper61/recipe",
  "schemaVersion": 1,
  "name": "Laptops — infinite scroll",
  "mode": "list",
  "start": { "urls": ["https://webscraper.io/test-sites/e-commerce/scroll/computers/laptops"] },
  "pagination": { "method": "scroll" },
  "key": "name_url"
}
```

`skill/recipes/details-chain.recipe.json`:
```json
{
  "kind": "scraper61/recipe",
  "schemaVersion": 1,
  "name": "Product pages — details chain (run with urls from a list run)",
  "mode": "details",
  "details": { "steps": [{ "kind": "action", "action": "json_ld" }, { "kind": "action", "action": "page_metadata" }] },
  "options": { "concurrency": 3 },
  "key": "_url"
}
```

`skill/recipes/shopify-catalogue.recipe.json`:
```json
{
  "kind": "scraper61/recipe",
  "schemaVersion": 1,
  "name": "Shopify catalogue (replace the store URL)",
  "mode": "shopify",
  "start": { "urls": ["https://shop.example.com/"] },
  "shopify": { "detailPass": false, "inStockOnly": false },
  "key": "Handle",
  "sinks": [{ "type": "csv" }]
}
```

`skill/recipes/contacts-crawl.recipe.json`:
```json
{
  "kind": "scraper61/recipe",
  "schemaVersion": 1,
  "name": "Contacts crawl (replace the site URLs)",
  "mode": "contacts",
  "start": { "urls": ["https://example.com/"] },
  "contacts": { "maxDepth": 1, "maxLinksPerPage": 10, "stayOnDomain": true },
  "key": "_url",
  "sinks": [{ "type": "csv" }]
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run daemon/test/skill.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add skill/recipes daemon/test/skill.test.ts
git commit -m "feat(skill): five example recipes (paginated list, infinite scroll, details chain, Shopify catalogue, contacts crawl), validated by recipeSchema"
```

---

### Task 2: `skill/SKILL.md`

**Files:**
- Create: `skill/SKILL.md`
- Modify: `daemon/test/skill.test.ts`

- [ ] **Step 1: Add the failing tests**

In `daemon/test/skill.test.ts`, replace the import line
```ts
import { recipeSchema } from "../src/recipe";
```
with
```ts
import { TOOLS } from "../src/api";
import { recipeSchema } from "../src/recipe";
```
and append at the end of the file:
```ts
describe("SKILL.md", () => {
  const md = () => readFileSync(join(SKILL, "SKILL.md"), "utf8");

  it("starts with the frontmatter agents load it by", () => {
    expect(md()).toMatch(/^---\nname: scraper61\ndescription: [^\n]{40,1024}\n---\n/);
  });

  it("names every MCP tool and every example recipe", () => {
    const text = md();
    for (const tool of Object.keys(TOOLS)) expect(text, tool).toContain(`\`${tool}\``);
    for (const f of files) expect(text, f).toContain(`recipes/${f}`);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run daemon/test/skill.test.ts`
Expected: FAIL — `ENOENT … skill/SKILL.md` in the two new tests; the recipe tests still pass.

- [ ] **Step 3: Write `skill/SKILL.md`**

`skill/SKILL.md`:
````markdown
---
name: scraper61
description: Extract data from websites with the scraper61 MCP tools — lists across pages, detail pages, JSON APIs of SPAs, emails and social links, main text, images, Shopify stores and Google Maps — and save recipes that run on a schedule, diff their runs and deliver rows to files, webhooks or databases. Use when the user wants data scraped, monitored or exported from web pages.
---

# scraper61

scraper61 is a local scraper: a Chrome extension does the extraction, a daemon on `127.0.0.1:7878` keeps runs in SQLite, and its MCP tools are how you drive it. Nothing leaves the user's machine except requests to the sites being scraped and the sinks the user configured.

If the tools are missing, tell the user to set it up (see the repository README): `npm install && npm run build`, `npx playwright install chromium`, then `claude mcp add scraper61 -- node <repo>/daemon/dist/cli.mjs mcp`.

## Pick the first tool

| The user wants… | Do this |
|---|---|
| Items of a list page (products, results, rows) | `detect_lists` → pick a candidate → `scrape` with its `item` and `pagination: {method: "auto"}` → `get_run` → `export_run` |
| Data from a SPA, or the list DOM is empty / hard to select | `capture_api` → `scrape` with `mode: "api"` and `api: {url_pattern, items_path}` from the endpoint it found |
| Fields of detail pages | first a list run, then `scrape` with `mode: "details"` and `urls` = the `*_url` column of that run (from `get_run`); default extractor is schema.org/JSON-LD, add `actions: ["page_metadata", "phone"]` or CSS `fields` |
| All URLs of a site | `discover_urls` with `source: "sitemap"`; if it finds nothing, `source: "crawl"` |
| Emails and social profiles | `scrape` `mode: "contacts"` with `urls` (sub-pages are followed, `contacts.maxDepth` ≤ 3) |
| Article text | `scrape` `mode: "text"` |
| Images of pages | `scrape` `mode: "images"`, then `export_run` with `format: "images_dir"` to download them |
| A Shopify store's catalogue | `scrape` `mode: "shopify"` with the store `url` (rows are Shopify product-import CSV rows) |
| Places from Google Maps | `scrape` `mode: "maps"` with a Google Maps search URL |
| A site that needs the user's login | `browser: "chrome"` (the user's own Chrome with the side panel paired), or headless with `use_session: true` (the user is asked to allow it) |
| The same scrape again later / every day | `save_recipe` with a `key` column and `schedule: {cron, enabled: true}`, `run_recipe` to try it, then `diff_runs` to see what changed |
| A recipe file (scraper61 or Ultimate Web Scraper) | `import_recipe` with the file's text |

Before a big run, try it small: `max_items: 20`, or `pagination.max_pages: 2`, and show the user the columns.

## Long runs and large results

- `scrape`, `run_recipe` and `discover_urls` (crawl) return a `run_id` after at most `wait_seconds` (default 25, max 240). The run keeps going: poll `get_run` every few seconds until `status` is not `running`.
- Lost the id? `list_runs`. Wrong run? `cancel_run` keeps the rows so far.
- `get_run` pages rows: `limit` ≤ 500, continue with `next_offset` until it is null. Do not pull thousands of rows into the conversation: summarise a page, and give the user a file with `export_run` (`csv`, `json`, `jsonl`, `xlsx`; written to `~/.scraper61/exports/`, never overwriting).
- `status: "partial"` means some rows came in before an error; rows with `_error` are pages that failed (`blocked:<category>` = a blocker the policy did not clear).

## Recipes, schedules and sinks

- A recipe is what `scrape` takes, saved: `list_recipes`, `get_recipe`, `save_recipe` (same `id` replaces), `delete_recipe` (runs are kept).
- `key` names the column that identifies an item (the item link column for lists, e.g. `name_url` or `title_url`; `_url` for details/contacts, `Handle` for Shopify); `diff_runs` uses it to report added, removed and changed rows.
- Sinks: names from `~/.scraper61/config.json` (webhook, postgres, sheets — their secrets live only there) or inline files `{type: "csv"}`. Never put URLs with credentials, tokens or passwords into a recipe; ask the user to add a named sink to `config.json` instead.
- After `sink_errors`, `export_run` with `sink: "<name>"` delivers again.

## Be a good citizen

- Keep the defaults (3 tabs for details, polite delays) unless the user asks otherwise; raise `concurrency` only for the user's own sites.
- Respect robots.txt and the site's terms; do not scrape behind logins the user does not own, and collect personal data (emails, phones) only for the user's stated, legitimate purpose.
- Prefer a sitemap (`discover_urls`) over crawling; prefer `capture_api` over clicking through a SPA.

## Blockers and captchas

Cookie banners are rejected, age gates confirmed and popups closed automatically. Captchas fail the page as `_error: "blocked:<category>"` unless the user enabled the captcha solver with their own key in the extension's Settings (⚙). Never ask for a solver key or password in the chat, and never try to get around a block another way; tell the user which pages were blocked. A per-run `unblocker` object (`scrape`, `save_recipe`) can switch a category between `handle`, `warn` and `error`.

## When something fails

| Error | Fix |
|---|---|
| no extension instance / headless failed to start | ask the user to run `npx playwright install chromium`; for `browser: "chrome"`, to pair the side panel (DAEMON → token from `node daemon/dist/cli.mjs token`) |
| `pagination.next_css is required` | use `pagination: {method: "auto"}` or pass `next_css` |
| the wrong list was scraped | call `detect_lists` and pass the right candidate's `item` |
| 0 rows on a SPA | `capture_api`, then `mode: "api"` |
| `blocked:recaptcha_v2` (or another captcha) | see "Blockers and captchas" |
| `must be an http(s) URL` | only `http://` and `https://` pages can be scraped |

## Example recipes

Import one with `import_recipe` (pass the file's text as `json`), adjust it with `save_recipe`, run it with `run_recipe`:

- `recipes/paginated-list.recipe.json` — a list across next-page links, `key` + csv sink + a daily schedule (imported disabled).
- `recipes/infinite-scroll.recipe.json` — a list that loads more items while scrolling.
- `recipes/details-chain.recipe.json` — detail pages: `run_recipe` with `urls` from a list run's `name_url` column.
- `recipes/shopify-catalogue.recipe.json` — a Shopify store's products; replace the store URL first.
- `recipes/contacts-crawl.recipe.json` — emails and social links of sites and their contact/about pages; replace the URLs first.
````

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run daemon/test/skill.test.ts`
Expected: PASS (8 tests).

- [ ] **Step 5: Commit**

```bash
git add skill/SKILL.md daemon/test/skill.test.ts
git commit -m "feat(skill): SKILL.md — which tool first, long runs, recipes and sinks, politeness, blockers, errors; tested to name every MCP tool"
```

---

### Task 3: Network parity suite

**Files:**
- Create: `vitest.parity.config.ts`, `daemon/parity/webscraper.parity.test.ts`
- Modify: `package.json` (scripts)

This suite needs the network and Playwright Chromium (`npx playwright install chromium`). It is never part of `npm test` or `npm run test:e2e`.

- [ ] **Step 1: Add the config and the script**

`vitest.parity.config.ts`:
```ts
import { defineConfig } from "vitest/config";

// Manual, needs the network (the webscraper.io test sites): not part of npm test or test:e2e.
export default defineConfig({
  test: { environment: "node", include: ["daemon/parity/**/*.parity.test.ts"], testTimeout: 600_000, hookTimeout: 120_000, fileParallelism: false },
});
```

In `package.json`, replace
```json
    "test:e2e": "npm run build && vitest run -c vitest.e2e.config.ts",
```
with
```json
    "test:e2e": "npm run build && vitest run -c vitest.e2e.config.ts",
    "test:parity": "npm run build && vitest run -c vitest.parity.config.ts",
```

- [ ] **Step 2: Write the parity tests**

`daemon/parity/webscraper.parity.test.ts`:
```ts
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Parity with Ultimate Web Scraper on the webscraper.io test sites (spec §10): every laptops list has 117 items.
const CLI = join(process.cwd(), "daemon/dist/cli.mjs");
const RECIPES = join(process.cwd(), "skill/recipes");
const SITE = "https://webscraper.io/test-sites/e-commerce";
const LAPTOPS = 117;
const home = mkdtempSync(join(tmpdir(), "s61-parity-"));
const port = 19000 + Math.floor(Math.random() * 1000);
const client = new Client({ name: "parity", version: "0" });
const timings: [scenario: string, rows: number, seconds: number][] = [];
type Row = Record<string, unknown>;

async function call(name: string, args: Record<string, unknown>) {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { text: string }[])[0].text;
  if (r.isError) throw new Error(text);
  return JSON.parse(text);
}

/** Polls get_run until the run has ended, then reads every row page by page. */
async function finish(runId: string) {
  let run = await call("get_run", { run_id: runId, limit: 1 });
  while (run.status === "running") {
    await new Promise((r) => setTimeout(r, 2000));
    run = await call("get_run", { run_id: runId, limit: 1 });
  }
  const rows: Row[] = [];
  for (let offset: number | null = 0; offset !== null; ) {
    const page = await call("get_run", { run_id: runId, offset, limit: 500 });
    rows.push(...page.rows);
    offset = page.next_offset;
  }
  return { run, rows };
}

async function timed(scenario: string, start: () => Promise<{ run_id: string }>) {
  const t = Date.now();
  const result = await finish((await start()).run_id);
  timings.push([scenario, result.rows.length, Math.round((Date.now() - t) / 1000)]);
  return result;
}

const importRecipe = async (file: string) => (await call("import_recipe", { json: readFileSync(join(RECIPES, file), "utf8") })).recipe;

beforeAll(async () => {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [CLI, "mcp"],
      env: { ...process.env, SCRAPER61_HOME: home, SCRAPER61_PORT: String(port) } as Record<string, string>,
    }),
  );
});

afterAll(async () => {
  console.log(`\n| Scenario | Rows | Seconds |\n|---|---|---|\n${timings.map(([s, n, t]) => `| ${s} | ${n} | ${t} |`).join("\n")}\n`);
  const token = readFileSync(join(home, "token"), "utf8").trim();
  await fetch(`http://127.0.0.1:${port}/api/shutdown`, { method: "POST", headers: { authorization: `Bearer ${token}` } }).catch(() => {});
  await client.close();
  for (let i = 0; i < 50 && (await fetch(`http://127.0.0.1:${port}/health`).then(() => true, () => false)); i++) await new Promise((r) => setTimeout(r, 100));
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

describe("parity on webscraper.io (headless, network)", () => {
  let productUrls: string[] = [];

  it("list, next-page links (static, 20 pages): 117 items", async () => {
    const { run, rows } = await timed("List, next page (static, 20 pages)", () =>
      call("scrape", { url: `${SITE}/static/computers/laptops`, pagination: { method: "auto" }, browser: "headless", wait_seconds: 5 }),
    );
    expect(run.status).toBe("completed");
    expect(rows).toHaveLength(LAPTOPS);
    productUrls = [...new Set(rows.map((r) => String(r.name_url)))];
    expect(productUrls).toHaveLength(LAPTOPS);
  });

  it("list, infinite scroll: 117 items", async () => {
    const { run, rows } = await timed("List, auto-scroll (scroll)", () =>
      call("scrape", { url: `${SITE}/scroll/computers/laptops`, pagination: { method: "scroll" }, browser: "headless", wait_seconds: 5 }),
    );
    expect(run.status).toBe("completed");
    expect(rows).toHaveLength(LAPTOPS);
  });

  it("list, load more: 117 items", async () => {
    const { run, rows } = await timed("List, load more (more)", () =>
      call("scrape", { url: `${SITE}/more/computers/laptops`, pagination: { method: "auto" }, browser: "headless", wait_seconds: 5 }),
    );
    expect(run.status).toBe("completed");
    expect(rows).toHaveLength(LAPTOPS);
  });

  it("details over the 117 product URLs: 117/117 with name and price", async () => {
    expect(productUrls).toHaveLength(LAPTOPS);
    const { run, rows } = await timed("Details, 117 product URLs (json_ld, 3 tabs)", () =>
      call("scrape", { mode: "details", urls: productUrls, browser: "headless", wait_seconds: 5 }),
    );
    expect(run.status).toBe("completed");
    expect(rows).toHaveLength(LAPTOPS);
    expect(rows.filter((r) => r._error)).toEqual([]);
    expect(rows.filter((r) => !r.name || !r.price)).toEqual([]);
  });

  it("example recipes: paginated list and infinite scroll give 117 items with their key column", async () => {
    for (const [file, scenario] of [
      ["paginated-list.recipe.json", "Recipe: paginated-list"],
      ["infinite-scroll.recipe.json", "Recipe: infinite-scroll"],
    ]) {
      const recipe = await importRecipe(file);
      const { run, rows } = await timed(scenario, () => call("run_recipe", { id: recipe.id, browser: "headless", wait_seconds: 5 }));
      expect(run.status, file).toBe("completed");
      expect(run.sink_errors, file).toBeUndefined();
      expect(rows, file).toHaveLength(LAPTOPS);
      expect(rows[0], file).toHaveProperty(recipe.key);
    }
  });

  it("example recipe: details chain over 5 product URLs", async () => {
    const recipe = await importRecipe("details-chain.recipe.json");
    const { run, rows } = await timed("Recipe: details-chain (5 URLs)", () =>
      call("run_recipe", { id: recipe.id, urls: productUrls.slice(0, 5), browser: "headless", wait_seconds: 5 }),
    );
    expect(run.status).toBe("completed");
    expect(rows).toHaveLength(5);
    expect(rows.filter((r) => r._error)).toEqual([]);
    expect(rows.map((r) => String(r._url)).sort()).toEqual(productUrls.slice(0, 5).sort());
  });
});
```

- [ ] **Step 3: Run the suite**

Run: `npm run test:parity 2>&1 | tail -40`
Expected: 6 passed, followed by the printed table, e.g.
```
| Scenario | Rows | Seconds |
|---|---|---|
| List, next page (static, 20 pages) | 117 | … |
| List, auto-scroll (scroll) | 117 | … |
| List, load more (more) | 117 | … |
| Details, 117 product URLs (json_ld, 3 tabs) | 117 | … |
| Recipe: paginated-list | 117 | … |
| Recipe: infinite-scroll | 117 | … |
| Recipe: details-chain (5 URLs) | 5 | … |
```
Keep this table: Task 4 puts it into the README. If a count differs, that is a real parity failure — stop and report it with the run's `error` and a sample of its rows; do not loosen an assertion. If `rows[0]` lacks the recipe's key column, report the actual column names (the recipe's `key` is wrong).

Also confirm `npm test` still does not pick the suite up: `npm test 2>&1 | grep -c parity` → `0`.

- [ ] **Step 4: Commit**

```bash
git add vitest.parity.config.ts daemon/parity/webscraper.parity.test.ts package.json
git commit -m "test(parity): webscraper.io parity over MCP (pagination, scroll, load more, details 117/117, example recipes) — npm run test:parity"
```

---

### Task 4: Docs, license, version 1.0.0

**Files:**
- Create: `LICENSE`
- Modify: `README.md`, `docs/superpowers/specs/2026-10-19-scraper61-design.md`, `package.json`, `extension/static/manifest.json`, `daemon/package.json`, `daemon/src/mcp.ts`

- [ ] **Step 1: LICENSE**

`LICENSE`:
```
MIT License

Copyright (c) 2026 scraper61 contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

In root `package.json`, replace
```json
  "private": true,
```
with
```json
  "private": true,
  "license": "MIT",
```

- [ ] **Step 2: Versions 1.0.0**

- `extension/static/manifest.json`: `"version": "0.4.0"` → `"version": "1.0.0"`
- `daemon/package.json`: `"version": "0.4.0"` → `"version": "1.0.0"`
- `daemon/src/mcp.ts`: `new McpServer({ name: "scraper61", version: "0.4.0" })` → `new McpServer({ name: "scraper61", version: "1.0.0" })`

- [ ] **Step 3: README**

Replace
```markdown
Open-source, local-first web scraper: a Chrome extension, plus a local daemon with an MCP server so AI agents can drive it. An agent skill comes in a later phase (see [the design spec](docs/superpowers/specs/2026-10-19-scraper61-design.md)).
```
with
```markdown
Open-source (MIT), local-first web scraper: a Chrome extension, a local daemon with an MCP server so AI agents can drive it, and an agent skill that tells them how (see [the design spec](docs/superpowers/specs/2026-10-19-scraper61-design.md)).
```

Insert this section directly before `## Recipes, schedules and sinks`:
```markdown
## Agent skill

[`skill/SKILL.md`](skill/SKILL.md) tells an agent which scraper61 tool to call first, how to handle long runs and large results, recipes and sinks, blockers, and common errors. Install it for Claude Code:

    cp -R skill ~/.claude/skills/scraper61

It ships five example recipes in [`skill/recipes`](skill/recipes) — paginated list, infinite scroll, details chain, Shopify catalogue, contacts crawl. Load one with `import_recipe` (or RECIPES → Import in the side panel); the list ones run as is against the webscraper.io test sites, the others need your URLs.
```

Replace the whole `## Parity with Ultimate Web Scraper (webscraper.io test sites)` section (its heading, table and the blank line after it, up to `## Known limitations`) with the section below, filling the scraper61 column from the table Task 3 printed (rows / seconds of the latest `npm run test:parity`; keep the measured values, rounded to whole seconds):
```markdown
## Parity with Ultimate Web Scraper (webscraper.io test sites)

`npm run test:parity` (needs the network) runs these over MCP in headless mode and prints the timings; the original's numbers are from the reverse-engineering runs.

| Scenario | Original | scraper61 (headless) |
|---|---|---|
| List, next page (static, 20 pages) | 117 items / 85 s | 117 items / <seconds> s |
| List, auto-scroll (scroll) | — | 117 items / <seconds> s |
| List, load more (more) | — | 117 items / <seconds> s |
| Page extractor, 117 product URLs, automatic | 117/117 / ~200 s (1 tab) | 117/117 / <seconds> s (3 tabs) |
| Example recipes paginated-list, infinite-scroll | — | 117 items each |
```
(`<seconds>` are the measured numbers from Task 3's table — write the numbers, not the placeholder.)

In `## Develop`, replace
```
npm test                                # unit tests (Vitest + jsdom)
npm run typecheck
```
with
```
npm test                                # unit tests (Vitest + jsdom)
npm run test:e2e                        # headless end-to-end over MCP (offline fixture site)
npm run test:parity                     # webscraper.io parity (network)
npm run typecheck
```

- [ ] **Step 4: Spec**

In `docs/superpowers/specs/2026-10-19-scraper61-design.md`:
- Replace `Status: approved in brainstorming; pending written-spec review` with `Status: implemented (phases 1–5, v1.0.0)`.
- Replace `- **Unit (Vitest + happy-dom, fixture HTML):**` with `- **Unit (Vitest + jsdom, fixture HTML):**`.
- Replace `- **Parity (manual, network):** on webscraper.io test sites, scroll list = 117 items, 20-page pagination = 117 items, details over 117 URLs = 117/117.` with `- **Parity (manual, network, \`npm run test:parity\`):** on webscraper.io test sites, scroll list = 117 items, 20-page pagination = 117 items, load more = 117 items, details over 117 URLs = 117/117; the skill's list and details example recipes run there too.`
- Replace `5. **Skill + parity tests + docs.**` with `5. **Skill + parity tests + docs:** \`skill/SKILL.md\` + 5 example recipes (validated by \`daemon/test/skill.test.ts\`), \`npm run test:parity\`, README, LICENSE (MIT), v1.0.0.`

- [ ] **Step 5: Verify**

Run: `npm test && npm run typecheck && npm run build && npm run test:e2e`
Expected: all pass (e2e: 25 passed). `grep -n "0.4.0" extension/static/manifest.json daemon/package.json daemon/src/mcp.ts` → no matches. `grep -n "<seconds>" README.md` → no matches.

- [ ] **Step 6: Commit**

```bash
git add LICENSE README.md docs/superpowers/specs/2026-10-19-scraper61-design.md package.json extension/static/manifest.json daemon/package.json daemon/src/mcp.ts
git commit -m "docs: agent skill, parity suite and measured numbers, MIT license, spec status; v1.0.0"
```

---

## Coverage (spec → task)

| Spec | Task |
|---|---|
| §9 skill: which tool first (lists, SPA, details, logged-in, recurring) | 2 |
| §9 rate limits, robots/ToS, paging large results with get_run | 2 |
| §9 five example recipes | 1 (validated), 3 (list/details ones run live) |
| §10 parity: scroll 117, 20-page pagination 117, details 117/117 | 3 |
| §11 phase 5 docs | 4 |
| §1 MIT | 4 |
