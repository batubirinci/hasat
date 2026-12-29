---
name: hasat
description: Extract data from websites with Hasat (MCP tools or direct CLI) — single-intent docs/PDF/Markdown/API reads, lists, detail pages, SPA JSON APIs, JSON/CSV/XML/RSS, contacts, images, Shopify, Google Maps, recipes, diffs and sinks.
---

# Hasat

Local web reader and scraper (HTTP/PDF/Markdown engine + lazy headless Chromium + optional Chrome extension; SQLite on `127.0.0.1:7878`). Never fetch target pages outside Hasat (`curl`/`WebFetch`). Export large or sensitive runs with `export_run`. Setup: `npm install && npm run setup` (`--target claude|codex|agy|all`) and `hasat doctor`.

## Pick a tool or CLI command

- **Single doc / PDF / JSON / batch or query-focused read / quick list preview**: `read` (ephemeral by default; `query` for focused sections, `urls` for 1–15 URL batch read, `section`/`cursor` chunking, automatic JSON-LD `structured` summary; `persist: true` for `run_id`) or `hasat read <url>` / `hasat fetch <url>`.
- **Lists**: `detect_lists` -> `scrape` (`mode: "list"`, pass `use: {item, candidate}`, never `container`; `pagination: {method: "auto"}`) -> `get_run` -> `export_run`, or `hasat list <url>`.
- **SPA / embedded JSON**: `capture_api` (or `hasat api <url>`) -> run its `next_call`.
- **Direct JSON / CSV / XML / RSS**: `scrape` `mode: "json"` (`json: {items_path?, url_template?}`, `urls_from`).
- **Merged multi-source table**: run sources (`wait_seconds: 0`, optional `aggregate`), then ONE `scrape` (`mode: "join"`, `base`, `join`, `wait_seconds: 240`).
- **Other modes**: `scrape` with `details`, `text`, `contacts`, `images`, `shopify`, `maps`.
- **Site URLs**: `discover_urls` (`sitemap` incl. `.xml.gz`, or `crawl`; CLI `hasat sitemap <url>`) -> feed via `urls_from`.
- **Recipes & runs**: `save_recipe`, `list_recipes`, `get_recipe`, `delete_recipe`, `import_recipe`, `run_recipe`, `diff_runs`, `list_runs`, `cancel_run`, `hasat_help`.

## Core rules

1. **Trial small**: before multi-page scrapes, run `max_items: 20`, `max_urls: 3` (json/multi-URL list only), or `pagination.max_pages: 2` and show columns first.
2. **Honest status & consent**: inspect `quality`, `warnings`, `_reason`, `_next`. Never report `waf_challenge`, `captcha`, or `login_required` as empty. Ask user before `browser: "chrome"`, `use_session: true`, or `respect_robots: false` (with `robots_reason`).
3. **Long runs**: wait with `get_run {run_id, wait_seconds: 240, limit: 0}` (no `list_runs` polling, no `sleep`). 3 concurrent browser runs; extras queue FIFO.
4. **Budgets & whole cells** (`max_response_chars` default 24,000; `max_cell_chars` default 200, 0 = whole):
   - Answers: a contacts run's `emails` and social columns, and a text run's `text`, stay whole unless `max_cell_chars` is given.
   - `scrape`: a contacts run keeps its emails and social columns, and a text run its text, whole unless `max_cell_chars` is given.
   - `get_run`: `where`/`sort`/`columns` views; a contacts run keeps its emails and social columns, and a text run its text, whole unless `max_cell_chars` is given.
   - `max_cell_chars`: default 200; a contacts run keeps its emails and social columns, and a text run its text, whole unless given (`export_run` writes whole).
5. **Recipe joins**:
   - `save_recipe` (camelCase): only a mode join recipe waits for one still running; other recipes take the last completed run even while a newer one runs.
   - `save_recipe.join`: only a mode join recipe waits for one still running; other recipes take the last completed run even while a newer one runs.

## When something fails

| Error contains | Fix |
|---|---|
| `No Chrome with the Hasat extension is connected` | Run `install-native` + reload extension, paste `token`, or use `browser: "headless"` |
| `Executable doesn't exist` | Run `npx playwright install chromium` |
| `extension build not found` | Run `npm run build` |
| `is in use — is another Hasat daemon running?` | Run `hasat stop` or `node daemon/dist/cli.mjs stop` |
| `pagination.next_css is required` | Use `pagination: {method: "auto"}` or pass `next_css` |
| `robots.txt disallows` | Tell user; `respect_robots: false` + `robots_reason` only with permission |
| `this URL returns` | Use `scrape` `mode: "json"` or `hasat fetch` |
| `not JSON, CSV or XML` | Use `read`, `mode: "text"`, or `mode: "details"` |
| `blocked:waf_challenge` | Ask user about `browser: "chrome"` |
| `a column name may not start with _` | Drop leading `_` |

## Example recipes

Import via `import_recipe`, patch via `save_recipe`, run via `run_recipe`:
- `recipes/paginated-list.recipe.json`
- `recipes/infinite-scroll.recipe.json`
- `recipes/details-chain.recipe.json`
- `recipes/shopify-catalogue.recipe.json`
- `recipes/contacts-crawl.recipe.json`

## On-demand references

- `references/modes.md` — `read`, `list` (multi-page, `fields_rare`, `+N(sig)`), `json`/CSV/XML, `details`, `contacts`, `images`, `shopify`, `maps`
- `references/recipes-and-sinks.md` — `scrape` -> `save_recipe` mapping, patching, `diff_runs`, Shopify quirks, sinks & `export_run`
- `references/api-and-joins.md` — `capture_api` verdicts/fan-out, `aggregate`/`join`/`pick`, `where`/`sort`/`columns`, FIFO queue
- `references/troubleshooting.md` — full error table, `_reason`/`_next`, `unblocker`, setup & `hasat doctor`
