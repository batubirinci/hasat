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
