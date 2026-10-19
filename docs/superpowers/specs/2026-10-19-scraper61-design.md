# scraper61 — Design Spec

> **Historical.** scraper61 is now **Hasat**. The renamed identifiers (CLI, data directory, environment variables, MCP server, recipe kind, webhook headers, native host, packages) are in [the Hasat redesign spec, §3](2026-10-19-hasat-redesign-design.md#3-rename). This document is kept as written for v1.0.0.

Date: 2026-10-19
Status: implemented (phases 1–5, v1.0.0)
Research basis: [docs/research/2026-10-19-ultimate-web-scraper-re.md](../../research/2026-10-19-ultimate-web-scraper-re.md)

## 1. Goal

An open-source (MIT), local-first replacement for the Ultimate Web Scraper Chrome extension that:

- reproduces every free and PRO feature that runs on the client, without limits,
- replaces its cloud features (tasks, schedules, tables, integrations, MCP) with a local daemon,
- adds recipe scheduling with run diffs, network/API capture, webhook/DB sinks and an opt-in captcha solver,
- exposes everything to agents through an MCP server and a skill.

This is a clean-room reimplementation. Behaviour, formats and parameters come from the research document. No code from the original is copied. The project is not affiliated with the original and uses its own name and branding.

### Non-goals

- Hosted cloud, accounts, billing, licensing, telemetry.
- A built-in proxy pool. Users bring their own proxy.
- LLM-based schema generation (explicitly not chosen).
- Firefox/Safari. The target is Chromium (Chrome, Edge, Brave).

## 2. Architecture

```
scraper61/                     npm workspaces monorepo, TypeScript, Node ≥ 22
├─ shared/     Recipe schema (zod), WS protocol types, recipe importer for the original format
├─ extension/  MV3: side panel (React, bundled with esbuild), picker, extractors, net-hook, unblocker, bridge client
├─ daemon/     `scraper61 daemon` (persistent) + `scraper61 mcp` (stdio shim)
│              SQLite (node:sqlite), scheduler (croner), sinks, Playwright launcher
└─ skill/      SKILL.md + example recipes
```

**Single execution path.** All extraction logic lives in the extension. The daemon never touches the DOM; it only sends recipes to an extension instance and receives rows. There are two kinds of instance:

1. **chrome:** the extension in the user's own browser, with real sessions.
2. **headless:** Playwright's bundled Chromium launched by the daemon with the same extension loaded (`launchPersistentContext` + `--load-extension`). Branded Chrome ≥ 137 ignores `--load-extension`, which is why we use Playwright's Chromium.

`browser: "auto"` uses chrome when an instance is connected and headless otherwise.

**Two daemon processes, one state.** MCP stdio servers live only as long as the agent client, but schedules need a persistent process. So:

- `scraper61 daemon` is long-lived. It owns SQLite, the scheduler, the WebSocket server for extensions and a local HTTP API on `127.0.0.1:7878`.
- `scraper61 mcp` is a thin stdio MCP server that forwards each tool call to the daemon's HTTP API. If the daemon is not running, it spawns it detached and waits for `/health`.

## 3. Components

### 3.1 shared

- `Recipe` zod schema (§4).
- `ws.ts`: message union (§5).
- `importLegacyRecipe(json)` converts `ultimate-web-scraper/recipe` v1 files into `Recipe` (mapping in §4.2). Unknown actions produce a validation error that lists them.

### 3.2 extension

| Module | Responsibility |
|---|---|
| `bridge.ts` (SW) | WS client to `ws://127.0.0.1:7878/ext`. Auth with the pairing token, ping every 20s (this keeps the MV3 worker alive), reconnect with backoff. |
| `runner.ts` (SW) | Executes a recipe: opens/uses tabs and a concurrency pool, injects extractors, applies pagination, streams `rows` batches of ≤ 50, sends `progress`, honours `cancel`. The same runner serves side-panel runs (rows go to IndexedDB) and daemon runs (rows go over WS). |
| `picker/` (content) | Hover highlight and click selection. Produces a `SelectorSet` (§4.1) for list containers, fields and next/load-more buttons. |
| `extract/list.ts` | Detects the repeating container from one clicked item (siblings with matching structure) and extracts fields automatically: text/link/image/price/number/date/email/phone, with semantic column naming (§3.2.1). |
| `extract/page.ts` | Detail pages: `elements` steps plus actions `json_ld` (schema.org/JSON-LD automatic), `page_metadata` (same field set as the original), `phone`. |
| `extract/contacts.ts` | Emails using the 5 regexes including obfuscations, plus `mailto:`. Social links for 8 platforms plus custom patterns. Sub-page crawl with `maxDepth`, `maxLinksPerPage`, `stayOnDomain`. |
| `extract/shopify.ts` | Detection plus `/meta.json` → `/products.json?limit=250&page=N` / `/collections/{h}/products.json` → optional `/products/{h}.js` detail pass → `/sitemap.xml` fallback. Output is Shopify-import CSV columns, one row per variant. Options: `detailPass`, `inStockOnly`, `collections[]`. |
| `extract/maps.ts` | Google Maps results feed: scrolls the results panel and opens each place. Extracts name, rating, review count, category, address, coordinates, phone, website, hours and image URLs. Selectors live in one isolated file because Maps DOM changes often. |
| `extract/images.ts` | Collects `img`, `srcset`, CSS backgrounds and `og:image`; groups by dimensions (±15%) and size category; downloads through `chrome.downloads` with multi-column filename templates. |
| `extract/text.ts` | Readability-style main-content text plus metadata and word count. Options: `cleanText`, `removeAds`, `removeNavigation`. |
| `nethook/` (MAIN world) | Wraps `fetch` and XHR and records JSON responses: url, method, status, body. Limits: ≤ 1 MB per body, ≤ 200 responses per page. Hands records to the isolated content script via `postMessage`. |
| `unblocker/` | Detects and handles blockers per category before and during extraction (§3.2.2). |
| `solver/` | Opt-in captcha solving through a provider HTTP API (2Captcha or CapSolver) with the user's key. Supports reCAPTCHA v2, hCaptcha and Turnstile: reads the sitekey, submits it, polls, injects the token. Off by default; the key is stored only in `chrome.storage.local`. |
| `clean.ts` | Data cleaning. Default: remove empty rows/columns and duplicate columns; sort columns by density. Opt-in (the original's defaults): sparse columns (≥ 70% empty) and repeating columns (≥ 0.999 identical). These are off by default because the parity run showed them dropping real data (currency="USD", type="Product"). |
| UI: side panel | Tabs `MENU · DATA · RECIPES · DAEMON · ⚙` (settings). Tool screens, the progress screen (live %, elapsed, rate, mode) and the "Extraction complete" result card (count, time, thumbnails, view/export, save as recipe). |
| UI: table page | Virtualised table (`@tanstack/react-virtual`): search, sort, rename/merge/delete columns, image gallery, re-run cleaning. Export to CSV, XLSX (SheetJS), JSON and clipboard with no limits. |
| UI: settings | Daemon pairing token, concurrency (default 3, max 10), delay and jitter, unblocker policy, solver provider and key, export defaults. |

#### 3.2.1 Semantic column naming

The original names columns after HTML tags (`SPAN`). We name each column using these signals in order:

1. `itemprop`, `aria-label`, `data-*` attribute names
2. class tokens (`price`, `title`, `rating`, `review`…)
3. value-type detection (price, rating, date, URL, image, email, phone, integer)
4. the tag name, as a fallback

Duplicate names get `_2`, `_3` suffixes.

#### 3.2.2 Unblocker policy

The categories and defaults mirror the original. Each category is set to one of `handle | warn | error`:

| Category | Default | Handling |
|---|---|---|
| consent_banner | handle | click a reject/necessary-only control; otherwise hide the banner (never accept; × is not clicked) |
| age_verification | handle | confirm |
| newsletter_popup, other_popup | warn | close if a close control exists |
| country_chooser | warn | pick the configured country if set |
| cloudflare_turnstile | handle | wait for auto-pass (≤ 15s); with the solver enabled, solve |
| recaptcha_v2, hcaptcha | error | with the solver enabled, solve |
| recaptcha_v3, datadome, custom_captcha | error | report; not solvable |

`maxBlockersToProcess: 2`, `minDelayBetweenAttempts: 2000`. Detection uses text plus known selectors and iframe sources.

### 3.3 daemon

| Module | Responsibility |
|---|---|
| `http.ts` | Local API on `127.0.0.1:7878`. It mirrors the MCP tools 1:1 plus `/health`. |
| `ws.ts` | Extension connections. Rejects connections without the token or with an Origin other than `chrome-extension://<SCRAPER61_ID>`. |
| `sessions.ts` | Chooses an instance (chrome or headless). Launches and stops headless Chromium; an idle headless instance closes after 5 min. Pairs the headless profile by opening `chrome-extension://<id>/pair.html#token=…`. |
| `db.ts` | `node:sqlite` at `~/.scraper61/scraper61.db`. Tables: `recipes`, `runs(id, recipe_id, status, browser, started_at, finished_at, row_count, error)`, `rows(run_id, idx, key, data JSON)`. |
| `scheduler.ts` | `croner` jobs from `recipes.schedule`. Recipes with `requiresSession` are skipped and logged when no chrome instance is connected. |
| `diff.ts` | Compares two runs of one recipe by `recipe.key`: added, removed, changed (field-level). |
| `sinks/` | `csv`, `xlsx`, `jsonl` (into `~/.scraper61/exports/`), `sqlite` (path), `postgres` (`pg`, auto-creates the table with a JSONB column), `webhook` (POST JSON batches; optional secret header), `sheets` (Google service-account JSON; JWT signed with `node:crypto`, then the Sheets REST API), `images_dir` (downloads the image-URL column of an `images` run into a folder, named with the filename template). In daemon runs `mode:images` only returns rows (url, width, height, alt, page); downloading is always done by this sink. |
| `cookies.ts` | For headless runs that need a session: asks the chrome instance for the cookies it would send to the target URL (`chrome.cookies.getAll({url})`). The extension shows a confirmation prompt before sending them. The cookies are then injected into the headless context. |
| `proxy` | Headless only: `headless.proxy {server, username?, password?}` in `~/.scraper61/config.json`, applied when Chromium launches (restart the daemon to change it). No per-recipe or per-run proxy. |

## 4. Recipe (shared contract)

```ts
type SelectorSet = { candidates: { type: "css" | "xpath"; value: string }[]; byteSize?: number; text?: string };
// ordered fallbacks; byteSize = outerHTML length used to verify the match; text = normalised button text (buttons only)

type Field = { name: string; selector: SelectorSet | null; attr?: "text" | "href" | "src" | string;
               type: "text" | "number" | "price" | "link" | "image" | "date" | "email" | "phone" };

type Recipe = {
  kind: "scraper61/recipe"; schemaVersion: 1; id: string; name: string;
  mode: "list" | "details" | "maps" | "shopify" | "contacts" | "images" | "text" | "api";
  start: { urls?: string[]; urlsFrom?: { runId: string; column: string }; sitemap?: { url: string; filter?: string } };
  list?: { container: SelectorSet; item: string; fields: Field[] | "auto" };   // item = signature "tag.class1.class2" of the repeating children
  pagination?: { method: "none" | "scroll" | "navigate" | "click_button";
                 next?: SelectorSet; maxPages?: number;           // default unlimited for navigate, 3 attempts for scroll
                 delays?: { navigationMs: 1000; pageLoadMs: 1500; contentLoadMs: 1000 } };
  details?: { steps: ({ kind: "elements"; fields: Field[] } | { kind: "action"; action: "json_ld" | "page_metadata" | "phone" })[] };
  contacts?: { emails: boolean; social: boolean; maxDepth: number; maxLinksPerPage: number; stayOnDomain: boolean; domainFilters?: string[] };
  shopify?: { detailPass: boolean; inStockOnly: boolean; collections?: string[] };
  api?: { urlPattern: string; itemsPath: string };                // JSONPath to the array of items
  options: { concurrency: number; delayMs: number; jitterPct: number; timeoutMs: number; maxItems?: number };
  unblocker?: Partial<UnblockerPolicy>; cleaning?: Partial<CleaningOptions> | false;
  key?: string;                                                   // column used by diff_runs
  requiresSession?: boolean; browser?: "auto" | "chrome" | "headless"; proxy?: ProxyConfig;
  sinks?: Sink[]; schedule?: { cron: string; enabled: boolean };
};
```

### 4.1 Selector generation

The picker emits candidates in this order:

1. buttons only: a text XPath (`//a[normalize-space(string())="›"]`), `aria-label`, `rel=next`
2. semantic CSS (ids or stable classes, minus hashed classes), included only when its first match is the element
3. positional XPath
4. `nth-of-type` CSS (`:scope >`-anchored when relative to a list item)

At run time, the first candidate whose `byteSize` (±25%) and, for buttons, `text` agree with the recorded values wins. Lenient mode (list containers, fields) falls back to the first candidate that matches anything. Strict mode (pagination buttons) does not fall back, so a missing "next" ends pagination instead of clicking the wrong link.

### 4.2 Legacy import mapping

| Original | scraper61 |
|---|---|
| `EXTRACT_LIST` (`allSelectors`, `selector`) | `mode:list`, `list.container`, `fields:"auto"` |
| `LOAD_MORE` method `scroll` / `navigate` / `click_button` | `pagination.method` same; `buttonSelectors` → `next` |
| `EXTRACT_PAGES` + `steps` | `mode:details` (+ `json_ld` / `page_metadata` / `phone` actions) |
| `EXTRACT_PAGES_EMAIL` | `mode:contacts` (patterns are built in; `maxDepth`, `maxLinksPerPage`, `stayOnDomain`, `domainFilters`) |
| `EXTRACT_PAGES_TEXT` | `mode:text` |
| `EXTRACT_PAGES_GOOGLE_MAPS` | `mode:details` with the `google_maps` action (URLs at run time) |
| `config.maxConcurrentTabs`, delays, randomisation | `options` |

`LOAD_MORE` methods `event` and `bulk_extraction` produce an import error. They are not supported in v1.

### 4.3 Phase 3 implementation notes

- Implemented modes: `list`, `details`, `api` (Phase 4 adds the rest, §4.4). `start` has `urls` only. `urlsFrom`, `start.sitemap` and per-recipe `proxy` are not implemented (the recipe's `unblocker` is); use `discover_urls` plus `run_recipe {urls}` instead.
- A list recipe is either picked (`list` with full SelectorSets plus `pagination.next`) or agent-style (`item`/`candidate` re-detect the list, optional CSS `fields`, `pagination.method: "auto"`). `list.item` may be omitted (legacy imports): the container's most common child signature is then used.
- `sinks` are names of sinks in `~/.scraper61/config.json` (0600) or inline secret-free file sinks. A recipe never holds a secret.
- Recipes are validated by zod in the daemon (`shared` holds the TS types). The legacy importer lives in the daemon. Legacy `EXTRACT_PAGES` element steps are import errors (their format is undocumented).
- Every recipe run, scheduled or `run_recipe`, delivers to the recipe's sinks. A scheduled run that cannot start (it needs a session and no Chrome is connected) is recorded as `failed` with `skipped: …`.
- `discover_urls source:"crawl"` is a run (job mode `crawl`). `source:"sitemap"` is fetched by the daemon directly, not through the headless proxy (≤ 50 files, 10 MB and 10 s each; only the start URL's site, no private addresses unless the start is one, redirects ≤ 3 and same-site only).
- `use_session` cookies are added to the headless context as session cookies (no expiry), so Chromium never writes them to the profile, and are cleared when the run ends.

### 4.4 Phase 4 implementation notes

- Modes `contacts`, `images`, `shopify` and `maps` are `RemoteJob`s of their own. `text` is a `details` job with a `{kind: "text", options}` step. A Maps place page is the details action `google_maps`; mode `maps` collects the place URLs from the results feed, then runs `details` over them.
- The side panel runs these modes through the same job shape as the daemon (`ModeJob`). Its Maps tool uses the user's own tab for the feed, because Maps only loads more results in a rendered tab.
- Option objects (`contacts`, `shopify`, `text`, `unblocker`) use the recipe's camelCase names in `scrape` too, so they copy into `save_recipe` as is. Their defaults are in `shared/src/modes.ts`.
- `contacts` gives one row per start URL: `_url`, `emails`, one column per platform (and per custom pattern), `pages_scanned`. Sub-pages are same-site by default and contact-like first; at most 100 pages per start URL. Assets and the crawl's destructive links (`DESTRUCTIVE`: log out, sign off, delete, remove, unsubscribe, opt out, deactivate, revoke, disconnect, cancel, destroy) are never opened. `domainFilters` keeps only emails at those domains.
- `shopify` has no `/sitemap.xml` fallback. Its rows follow Shopify's own export: product fields on the first variant row, then image-only rows for the extra images. `maxItems` stops at a whole-product boundary and may be slightly exceeded. HTTP 429 fails the run ("raise delayMs").
- `maps` opens only same-origin `/maps/place/` links of the search page. It stops at 500 places unless `maxItems` says otherwise, and after 200 scrolls.
- The fixed-column modes (`contacts`, `text`, `images`, `shopify`, `maps`) are not cleaned unless `clean: true` / recipe `cleaning`.
- `images` rows: url, width, height, alt, page, group (±15%), size (icon/small/medium/large), source. The `images_dir` sink (config, inline recipe sink or `export_run format:"images_dir"`) serves images runs only and fetches through the sitemap guard: http(s), redirects re-checked, no private address unless the run's start URL(s) are private, the address checked at connect time (no DNS rebinding window). ≤ 2000 images, 20 MB and 30 s each, 4 at a time, 240 s and 2 GB in all (the rest is skipped and counted); a non-image response is not saved; files are created with "wx" in a new folder.
- The unblocker runs before every extraction in the extension (`clearBlockers` after `inject`, and before every page of a list or api run); `capture_api` is not a scrape and does not run it. Overlays are handled in the content script; captchas are decided in the service worker. The policy is the defaults ← Settings ← the job's (or recipe's) `unblocker`. A captcha guards the page only on a short page (< 1500 chars of text) or inside an overlay; invisible reCAPTCHA (v3 badge, invisible v2) never blocks, so `recaptcha_v3` is never reported. Consent banners are rejected, never accepted; without a reject control the banner is hidden. Controls with buy / pay / order / subscribe / delete-like text are never clicked. Country choosers are closed, not answered.
- The solver settings (`chrome.storage.local` "solver": provider, key, optional API URL) are readable by trusted extension contexts only and never leave the extension except to the provider. A custom API URL must be https (http only to localhost). The token is injected in the page's MAIN world (`g-recaptcha-response` / `h-captcha-response` / `cf-turnstile-response`, then `data-callback` or the `___grecaptcha_cfg` callback). One solve per page, at most 10 per run; polls every 5 s, ≤ 120 s. The provider receives the page's origin and path only. Stop cancels the solve, and the token is not injected if the tab navigated during it.

## 5. WS protocol (daemon ⇄ extension)

```
d→ext  challenge { nonce }                        (upgrade refused unless Origin = chrome-extension://<SCRAPER61_ID>)
ext→d  hello { mac = HMAC(token, "ext|"+nonce), instance: "chrome"|"headless", version }
d→ext  welcome { instanceId, mac = HMAC(token, "daemon|"+nonce) }
                                    | close 4401 on a wrong/malformed mac, 4408 when no hello arrives within 5 s
d→ext  run { runId, job }           ext→d  progress { runId, done, total?, message }
                                    ext→d  rows { runId, startIdx, rows[] }       (≤50 per batch)
                                    ext→d  done { runId, status: "completed"|"failed"|"cancelled", error? }
d→ext  cancel { runId }
d→ext  detect { reqId, url }        ext→d  reply { reqId, ok, result?, error? }   (detect_lists; generic request/response)
d→ext  capture { reqId, url, actions }   ext→d reply { … endpoints[] }           (capture_api)
d→ext  cookies { reqId, url }       ext→d  reply { … granted, cookies? }          (use_session; the user confirms in an extension window)
ext→d  ping / d→ext pong every 20s
```

The token never crosses the wire: both sides prove it with an HMAC over the daemon's nonce, and the extension acts on nothing until the welcome mac checks out. A close with 4401 makes the extension stop retrying until a new token is saved; any other close (4408 included) is retried with backoff. Only the connection that owns a run may report on it. There are no row acks: the daemon commits each `rows` batch to SQLite synchronously when it arrives, so everything received before a disconnect is kept. A malformed frame is logged and dropped, never fatal.

## 6. MCP tools

| Tool | Input (main) | Output |
|---|---|---|
| `detect_lists` | `url`, `browser?` | candidates: container `SelectorSet`, item count, suggested fields, 3 sample rows |
| `scrape` | `url \| urls \| recipe`, `mode`, `fields?`, `pagination?`, `max_items?`, `browser?`, `concurrency?`, `proxy?`, `unblocker?`, `cleaning?` | `run_id`, `status`, `row_count`, first 20 rows |
| `capture_api` | `url`, `actions?` (scroll, click selector, wait) | endpoints: url pattern, method, count, sample item shape, suggested `itemsPath` |
| `discover_urls` | `url`, `source: sitemap\|crawl`, `depth?`, `pattern?` | URL tree / list |
| `get_run` | `run_id`, `offset`, `limit` (≤ 500) | rows page + status; a page stops at ~1 MB (`truncated: true`, `next_offset` continues) |
| `list_runs` | — | latest 20 runs: `run_id`, status, row_count, started_at, mode, url — recovers a lost run_id |
| `cancel_run` | `run_id` | run view; the browser stops the run, which ends `cancelled` with its rows kept |
| `diff_runs` | `run_a`, `run_b` (or `recipe_id` = last two completed runs), `key?`, `limit?` | counts + added / removed / changed (field-level from → to) |
| `export_run` | `run_id`, `sink` | file path or sink result. File sinks write only into `~/.scraper61/exports/`: `path` is a plain file name ending in the format's extension (no folders, no `..`), never overwrites (`O_EXCL`, so symlinks are refused too) |
| `save_recipe` / `list_recipes` / `run_recipe` / `delete_recipe` | recipe / id | recipe / run summary |
| `import_recipe` | `json` (scraper61 or legacy) | normalised recipe + warnings |

Errors are returned as MCP tool errors with an actionable hint, for example: no chrome instance and `requiresSession` → "open Chrome with scraper61". A list run that finishes with 0 rows carries `hint: "No rows — call detect_lists to see the lists on this page and pass item"` in its run view.

`scrape` returns the `run_id` quickly: it waits up to `wait_seconds` (default 25, max 240 — under Node fetch's 300 s header timeout), then the run continues and the agent polls `get_run`.

## 7. Error handling

- Run states: `running → completed | partial | failed | cancelled`. A disconnect, timeout or crash mid-run gives `partial`, and the committed rows are kept.
- A daemon that restarts marks runs left `running` as `partial`/`failed` — only after it has bound its port, so a second daemon that fails to start never touches the live one's runs.
- There is no daemon-side run timeout yet: a run ends when the extension reports `done`, disconnects, or `cancel_run` is called.
- Per-URL failures (details/contacts/text) are recorded in `rows` with an `_error` field. They do not fail the run unless every URL fails.
- A selector fallback chain that is exhausted on a page is logged once per page. Pagination then stops with reason `next_not_found`.
- A sink failure leaves the run status unchanged, adds `sink_errors[]`, and can be retried with `export_run`.
- An unblocker `error` category stops that page with `_error: "blocked:<category>"`.

## 8. Security & privacy

- The daemon binds to 127.0.0.1 only. WS requires the extension Origin and the mutual HMAC challenge handshake (§5). HTTP requires the same token as a bearer token (constant-time compare); `scraper61 mcp` reads it from `~/.scraper61/token`, which has mode 0600 (created with `O_EXCL`, re-chmodded on every start). Requests whose `Host` is not `127.0.0.1:<port>`/`localhost:<port>` get 403 (DNS rebinding); unauthenticated `/health` returns only `{ ok: true }`.
- Automatic pairing (`scraper61 install-native`, macOS/Linux) registers a Chrome native messaging host whose manifest allows only our extension ID (`allowed_origins`), and the host checks the caller origin Chrome passes it; it answers `{type:"pair"}` with the token and port and nothing else. The ID comes from the public manifest `key`, so an unpacked extension the user loads with the same key could ask too — the same trust as running local code; any same-user process can read `~/.scraper61/token` anyway. The `nativeMessaging` permission makes a store build show the install warning "Communicate with cooperating native applications" — the price of pairing without copy-paste (an `optional_permissions` entry requested by the button would avoid it).
- Headless Chromium runs with its sandbox on. Job URLs must be http(s).
- There is no telemetry and no remote config. The extension's only network calls are target pages, the user-configured solver provider, and user-configured sinks (via the daemon).
- Cookies leave the browser only after a per-domain confirmation in the extension.
- Solver keys, proxy credentials and DB URLs stay local: in `chrome.storage.local`, or for the daemon in `~/.scraper61/config.json` (0600).

## 9. Skill (`skill/SKILL.md`)

The skill tells the agent which tool to call first:

- List pages: `detect_lists` → `scrape` → `get_run` → `export_run`.
- SPA or empty DOM: `capture_api` first, then `scrape mode:"api"`.
- Detail pages: `scrape mode:"details"` with `urls` from a previous run's `*_url` column.
- Logged-in sites: `browser:"chrome"`.
- Recurring work: `save_recipe` with `schedule` and `key`; follow up with `diff_runs`.
- Rate-limit defaults, respecting robots/ToS, and paging large results with `get_run`.

It ships with 5 example recipes: paginated list, infinite scroll, details chain, Shopify catalogue, contacts crawl.

## 10. Testing

- **Unit (Vitest + jsdom, fixture HTML):** list detection, selector generation/fallback/`byteSize`, next-button candidates, semantic column naming, email regexes (incl. obfuscations), Shopify JSON → CSV, cleaning rules, recipe zod validation, legacy import (fixture built from the documented format), diff.
- **Integration (CI, offline):** a local fixture server with paginated, infinite-scroll, load-more, detail-page, Shopify-JSON and blocker-overlay pages. The daemon runs in headless mode, and an MCP client calls `scrape` → `get_run` / `diff_runs` / `export_run` (csv, jsonl, sqlite, webhook to a local receiver).
- **Parity (manual, network, `npm run test:parity`):** on webscraper.io test sites, scroll list = 117 items, 20-page pagination = 117 items, load more = 117 items, details over 117 URLs = 117/117; the skill's list and details example recipes run there too.

## 11. Phases (one implementation plan per phase)

1. **Core engine + extension:** picker, List (auto + fields), pagination (scroll/navigate/click_button), Page details (+ json_ld/metadata/phone), IndexedDB, table page, CSV/XLSX/JSON/clipboard, semantic naming, cleaning, concurrency pool.
2. **Daemon + MCP + bridge + headless:** WS/HTTP, SQLite, `scraper61 mcp` shim, Playwright launcher and pairing, `detect_lists`/`scrape`/`get_run`/`export_run` (file sinks).
3. **Recipes & automation:** recipe CRUD (panel + MCP), legacy import, scheduler, `diff_runs`, sinks sqlite/postgres/webhook/sheets, `capture_api` + `mode:api`, `discover_urls`, cookie transfer, proxy.
4. **Specialised tools:** contacts (email/social), Shopify, Maps, Images, Text, unblocker, solver.
5. **Skill + parity tests + docs:** `skill/SKILL.md` + 5 example recipes (validated by `daemon/test/skill.test.ts`), `npm run test:parity`, README, LICENSE (MIT), v1.0.0.

Each phase ends usable on its own and passes its unit and integration tests.
