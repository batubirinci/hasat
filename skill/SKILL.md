---
name: hasat
description: Extract data from websites with the Hasat MCP tools — lists across pages, detail pages, JSON APIs of SPAs, emails and social links, main text, images, Shopify stores and Google Maps — and save recipes that run on a schedule, diff their runs and deliver rows to files, webhooks or databases. Use when the user wants data scraped, monitored or exported from web pages.
---

# Hasat

Hasat is a local scraper: a Chrome extension does the extraction, a daemon on `127.0.0.1:7878` keeps runs in SQLite, and its MCP tools are how you drive it. Hasat itself sends data only to the sites being scraped, the sinks the user configured, and — if the user turned on the captcha solver — the page's origin + path and the captcha sitekey to their solver provider. Rows you read (`get_run`, `scrape`) go to your model provider like any tool output; for sensitive data, `export_run` to a file instead of reading rows.

If the tools are missing, tell the user to set it up (see the repository README): Node ≥ 22.13, `npm install && npm run build`, `npx playwright install chromium`, then `claude mcp add hasat -- node /absolute/path/to/hasat/daemon/dist/cli.mjs mcp` (the path must be absolute).

## Pick the first tool

| The user wants… | Do this |
|---|---|
| Items of a list page (products, results, rows) | `detect_lists` → pick a candidate → `scrape` with its `item` and `pagination: {method: "auto"}` → `get_run` → `export_run` |
| Data from a SPA, or the list DOM is empty / hard to select | `capture_api` → `scrape` with `mode: "api"` and `api: {url_pattern, items_path}` from the endpoint it found |
| Fields of detail pages | first a list run, then `scrape` with `mode: "details"` and `urls` = the `*_url` column of that run (from `get_run`); default extractor is schema.org/JSON-LD; `actions` replaces that default, so pass `actions: ["json_ld", "page_metadata", "phone"]` to add the others, or CSS `fields` |
| All URLs of a site | `discover_urls` with `source: "sitemap"`; if it finds nothing, `source: "crawl"` (a run: while it runs, poll `get_run` with its `run_id`; each row's `url` column is a found URL) |
| Emails and social profiles | `scrape` `mode: "contacts"` with `urls` (sub-pages are followed, `contacts.maxDepth` ≤ 3) |
| Article text | `scrape` `mode: "text"` |
| Images of pages | `scrape` `mode: "images"`, then `export_run` with `format: "images_dir"` to download them |
| A Shopify store's catalogue | `scrape` `mode: "shopify"` with the store `url` (rows are Shopify product-import CSV rows) |
| Places from Google Maps | `scrape` `mode: "maps"` with a Google Maps search URL |
| A site that needs the user's login | `browser: "chrome"` (the user's own Chrome with the side panel paired), or `browser: "headless", use_session: true` (`use_session` applies to headless runs only; the call waits up to ~150 s while the user answers the consent prompt in Chrome — tell them to look there) |
| The same scrape again later / every day | `save_recipe` with a `key` column and `schedule: {cron, enabled: true}`, `run_recipe` to try it, then `diff_runs` to see what changed |
| A recipe file (Hasat or Ultimate Web Scraper) | `import_recipe` with the file's text |

Before every run that follows pagination or visits more than a few pages, in this order — even when the site looks small:

1. Read the site's `/robots.txt` (the tools do not); stop and tell the user if it disallows the path.
2. Run it small: `max_items: 20`, or `pagination.max_pages: 2`.
3. Check the sample rows: a value still ending in `...` or `…` (cut by the site and not kept in a `title` attribute), a column repeating another one in other words (cleaning already drops a number column another column shows as "2 reviews"), or a column empty in most rows → pass CSS `fields` for the columns you want instead.
4. Show the user the columns, then start the full run.

Price columns (values like `$1,299.99` or `1.299,99 TL`) get a `<column>_amount` column next to them with the number (`1299.99`); `export_run` `xlsx` writes it as number cells, which is what to give a user who wants to sum or sort prices in Excel (a CSV number with a `.` decimal point is text in Turkish or German Excel). `clean: false` (recipe `cleaning: {addAmountColumns: false}`) leaves it out.

## Long runs and large results

- `scrape`, `run_recipe` and `discover_urls` (crawl) return a `run_id` after at most `wait_seconds` (default 25, max 240). The run keeps going: poll `get_run` every few seconds until `status` is not `running`.
- Lost the id? `list_runs`. Wrong run? `cancel_run` keeps the rows so far.
- `get_run` pages rows: `limit` ≤ 500, continue with `next_offset` until it is null. Do not pull thousands of rows into the conversation: summarise a page, and give the user a file with `export_run` (`csv`, `json`, `jsonl`, `xlsx`; written to `~/.hasat/exports/`, never overwriting).
- `urls` takes at most 5000 per run (`scrape`, `run_recipe`). To feed a column of a big run into the next one, page through `get_run` (≤ 500 rows per call) collecting that column, then start runs in batches of ≤ 5000 URLs.
- `status` is how the run went; `quality` is what came out of the pages (details, text, contacts). `status: "partial"` means some rows came in before an error; `failed` with rows means every page failed. After every run, read `quality`: anything but `ok` needs a look before you use the rows.
  - `_status: "partial"` / `"empty"`: content came but is suspect — `_warning` says what and what to try (e.g. a 27-word article: `text.removeNavigation: false`, or CSS `fields`). Tell the user instead of presenting it as the page's content.
  - `http_error` (`_error: "HTTP 404"`), `blocked` (`_error: "blocked:<category>"` — a blocker the policy did not clear), `error`: the page gave nothing.
  - `_final_url` is where the page ended up after redirects; `_fetched_at` when it was read.

## Recipes, schedules and sinks

- `list_recipes`, `get_recipe`, `save_recipe`, `delete_recipe` (runs are kept). `save_recipe` with an existing `id` replaces the whole recipe: to change one, `get_recipe`, edit the returned `recipe`, and `save_recipe` the whole object with the same `id`.
- A recipe uses its own field names, not `scrape`'s. Keys `save_recipe` does not know are dropped without an error, so `get_recipe` after saving and check them.

  | `scrape` | recipe (`save_recipe`) |
  |---|---|
  | `url`, `urls` | `start.urls` (a list) |
  | `max_items`, `concurrency` | `options.maxItems`, `options.concurrency` |
  | `pagination.next_css`, `pagination.max_pages` | `pagination.nextCss`, `pagination.maxPages` |
  | `api.url_pattern`, `api.items_path` | `api.urlPattern`, `api.itemsPath` |
  | `actions: ["json_ld", "phone"]` | `details.steps: [{kind: "action", action: "json_ld"}, {kind: "action", action: "phone"}]` |
  | `use_session: true` | `requiresSession: true` (runs in the user's Chrome; headless runs ask for the session) |
  | `clean: false` / `clean: true` | `cleaning: false` / `cleaning: {}` |

  Same name in both: `mode`, `item`, `candidate`, `fields`, `pagination.method`, `contacts`, `shopify`, `text`, `unblocker`, `browser`.
- `key` names the column that identifies an item: the item link column for lists (e.g. `name_url` or `title_url`), `_url` for details/contacts, `Variant SKU` for Shopify. `diff_runs` uses it to report added, removed and changed rows; a key that repeats keeps its last row, and rows with an empty key are only counted (`unkeyed`). Shopify rows are one per variant plus image-only rows with the same `Handle`, so variants without a SKU cannot be matched, and `Handle` as key would only show products added or removed.
- A column only one of the two runs has (a new `price_amount`, a field the site dropped) comes back once in `columns_added` / `columns_removed`, not as a change of every row.
- `diff_runs` with `recipe_id` compares the recipe's last two completed runs (partial and failed runs are skipped); pass `run_a` and `run_b` to compare others.
- Sinks: names from `~/.hasat/config.json` (webhook, postgres, sheets — their secrets live only there) or inline files `{type: "csv"}`. Never put URLs with credentials, tokens or passwords into a recipe; ask the user to add a named sink to `config.json` instead.
- After `sink_errors`, `export_run` with `sink: "<name>"` delivers again.

## Be a good citizen

- Keep the defaults (3 tabs for details, polite delays) unless the user asks otherwise; raise `concurrency` only for the user's own sites.
- The tools do not check robots.txt (`discover_urls` reads only its `Sitemap:` lines): read the site's robots.txt yourself before crawling or scraping many pages, and respect it and the site's terms. Do not scrape behind logins the user does not own, and collect personal data (emails, phones) only for the user's stated, legitimate purpose.
- Prefer a sitemap (`discover_urls`) over crawling; prefer `capture_api` over clicking through a SPA.

## Blockers and captchas

Cookie banners are rejected, age gates confirmed and popups closed automatically. A captcha fails the page as `_error: "blocked:<category>"` unless it can be solved: only `recaptcha_v2`, `hcaptcha` and `cloudflare_turnstile`, only in the user's Chrome (`browser: "chrome"`, or `"auto"` while it is connected), and only if the user turned on the solver with their own key in the extension's Settings (⚙), at most 10 solves per run. Headless runs have no solver: their captcha pages stay blocked. Never ask for a solver key or password in the chat, and never try to get around a block another way; tell the user which pages were blocked. A per-run `unblocker` object (`scrape`, `save_recipe`) can switch a category between `handle`, `warn` and `error`.

## When something fails

| Error contains | Fix |
|---|---|
| `No Chrome with the Hasat extension is connected` | ask the user to run `node daemon/dist/cli.mjs install-native` once in the Hasat folder and reload the extension (macOS/Linux), or to paste the token from `node daemon/dist/cli.mjs token` in the Hasat masası → Bağlantılar; or use `browser: "headless"` |
| `Executable doesn't exist` (Playwright) | ask the user to run `npx playwright install chromium` |
| `extension build not found` | ask the user to run `npm run build` in the Hasat folder |
| `browser connected within` | the headless browser did not pair: retry once; if it repeats, ask the user to run `npm run build` and `node daemon/dist/cli.mjs stop` |
| `Hasat daemon did not start on port` | the port is taken or the daemon fails at start: ask the user to run `node daemon/dist/cli.mjs daemon` in a terminal and show you its error |
| `pagination.next_css is required` | use `pagination: {method: "auto"}` or pass `next_css` |
| the wrong list was scraped | call `detect_lists` and pass the right candidate's `item` |
| 0 rows on a SPA | `capture_api`, then `mode: "api"` |
| `blocked:` + a captcha category | see "Blockers and captchas" |
| `must be an http(s) URL` | only `http://` and `https://` pages can be scraped |

## Example recipes

Import one with `import_recipe` (pass the file's text as `json`), adjust it (`get_recipe` → edit → `save_recipe` the whole object), run it with `run_recipe`:

- `recipes/paginated-list.recipe.json` — a list across next-page links, `key` + csv sink + a daily schedule (imported disabled).
- `recipes/infinite-scroll.recipe.json` — a list that loads more items while scrolling.
- `recipes/details-chain.recipe.json` — detail pages: `run_recipe` with `urls` from a list run's `name_url` column.
- `recipes/shopify-catalogue.recipe.json` — a Shopify store's products, keyed by `Variant SKU`; replace the store URL first.
- `recipes/contacts-crawl.recipe.json` — emails and social links of sites and their contact/about pages; replace the URLs first.
