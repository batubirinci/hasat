---
name: hasat
description: Extract data from websites with the Hasat MCP tools — lists across pages, detail pages, JSON APIs of SPAs, data embedded in server-rendered pages, JSON, CSV and XML URLs (APIs, files, RSS) fetched one by one or for every row of an earlier run, emails and social links, main text, images, Shopify stores and Google Maps — and save recipes that run on a schedule, diff their runs and deliver rows to files, webhooks or databases. Use when the user wants data scraped, monitored or exported from web pages.
---

# Hasat

Hasat is a local scraper: a Chrome extension does the extraction, a daemon on `127.0.0.1:7878` keeps runs in SQLite, and its MCP tools are how you drive it. Hasat itself sends data only to the sites being scraped, the sinks the user configured, and — if the user turned on the captcha solver — the page's origin + path and the captcha sitekey to their solver provider. Rows you read (`get_run`, `scrape`) go to your model provider like any tool output; for sensitive data, `export_run` to a file instead of reading rows.

If the tools are missing, tell the user to set it up (see the repository README): Node ≥ 22.13, then `npm install && npm run setup` in the Hasat folder (it builds, registers the MCP server for every project, copies this skill, pairs Chrome and installs Chromium), or by hand `npm install && npm run build`, `npx playwright install chromium`, `claude mcp add -s user hasat -- node /absolute/path/to/hasat/daemon/dist/cli.mjs mcp` (`-s user` = every project; the path must be absolute). Either way, restart Claude Code.

## Pick the first tool

| The user wants… | Do this |
|---|---|
| Items of a list page (products, results, rows; an RSS/Atom feed works too) | `detect_lists` → pick a candidate → `scrape` with its `item` and `pagination: {method: "auto"}` (see "List runs" below) → `get_run` → `export_run` |
| Data from a SPA, a server-rendered page (Next.js, Nuxt), or the list DOM is empty / hard to select | `capture_api`, then follow its `verdict` / `suggestion` and run an endpoint's (or `embedded` entry's) `next_call` as given; if it lists `public_api_hints`, read them first (scrape mode text) — a documented endpoint such as `/api/v1/models` may return the whole list in one call |
| A URL that returns JSON, CSV or XML itself (`/api/v1/models`, a `.csv` file, an RSS/Atom feed) | `scrape` `mode: "json"` with `url` and `json: {items_path}` (see "json mode" below) |
| The same API for every item of a list (stats per model, details per id) | first the list (any mode; `api.fields` / `json.fields` can name the column after the query parameter), then `scrape` `mode: "json"` with `json: {url_template: "https://…?permaslug={slug}", items_path}` and `urls_from: {run_id}` — capture_api's `fan_out` gives the template (capture_api's top-level `values_from` names the endpoint whose items hold the values, with `distinct`, `alternatives` and a ready `next_call` for the run of values — if `distinct` is smaller than the `row_count` of the list you fan out over, a fan-out over it drops items: use the `alternatives` entry with the largest `distinct` (or the list the page shows); a `values_note` means a bigger response was skipped and may hold more values (`skipped.next_call` without `max_items`, with `json.fields`); `fan_out_how` says how); a template of your own: try it with `max_urls: 3` first |
| One table from several sources (models + prices + stats per model) | run the sources (fan-outs with `wait_seconds: 0`; a daily-series fan-out carries its own `aggregate: {by: <key col>, last: "x", columns}`), then **one** `scrape {mode: "join", base: {run_id: <models run>}, join: [{run_id, on: {permaslug: "permaslug"}, columns}], wait_seconds: 240}` — it waits for runs still going, opens no page and returns the merged table (still `running` → `get_run {run_id, wait_seconds: 240, limit: 0}`; `cancel_run` ends the wait); `export_run` it. The base list's column is named after the query parameter — use that name in `urls_from`'s template and in `on`. Read `join`: `unmatched` rows have null columns; fewer `matched` than the base's rows means the key columns differ. A benchmark list with several rows per model (Artificial Analysis variants) needs `pick: {max: "intelligence_index"}`; if a source shows `picked: "first"`, rerun only the join call with `pick`, never the fan-outs. Never fetch the base list twice, never merge exports yourself |
| Fields of detail pages | first a list run, then `scrape` with `mode: "details"` and `urls` = the `*_url` column of that run (from `get_run`); default extractor is schema.org/JSON-LD; `actions` replaces that default, so pass `actions: ["json_ld", "page_metadata", "phone"]` to add the others, or CSS `fields` |
| All URLs of a site | `discover_urls` with `source: "sitemap"`; if it finds nothing, `source: "crawl"`. Both are runs (`run_id`, a `url` column): feed them to the next `scrape` with `urls_from: {run_id}` instead of copying URLs |
| Emails and social profiles | `scrape` `mode: "contacts"` with `urls` (sub-pages are followed, `contacts.maxDepth` ≤ 3). `contacts.platforms` (default all): linkedin, twitter (x.com too), facebook, instagram, youtube, tiktok, github, pinterest, bluesky (`bsky.app/profile` links) and mastodon (`/@user` links on known instances such as fosstodon.org or mastodon.social, or links marked `rel="me"` or named Mastodon; a `/@user` link on a site with its own such profiles — Medium, YouTube, TikTok, Threads, Substack, Flipboard, Odysee, Hashnode, Observable, HackMD, Steemit, subdomains included — is not taken for Mastodon, `rel="me"` or not). `social: false` turns the platforms off; `customPatterns: [{name, pattern}]` still run on their own, each column holds the whole matching link as it is (the built-in columns keep only the profile part), and a name must not be `emails`, `pages_scanned` or a platform |
| Article text | `scrape` `mode: "text"` |
| Images of pages | `scrape` `mode: "images"`, then `export_run` with `format: "images_dir"` to download them |
| A Shopify store's catalogue | `scrape` `mode: "shopify"` with the store `url` (rows are Shopify product-import CSV rows) |
| Places from Google Maps | `scrape` `mode: "maps"` with a Google Maps search URL |
| A site that needs the user's login | `browser: "chrome"` (the user's own Chrome with the side panel paired), or `browser: "headless", use_session: true` (`use_session` applies to headless runs only; the call waits up to ~150 s while the user answers the consent prompt in Chrome — tell them to look there) |
| The same scrape again later / every day | `save_recipe` with a `key` column and `schedule: {cron, enabled: true}`, `run_recipe` to try it, then `diff_runs` to see what changed |
| A recipe file (Hasat or Ultimate Web Scraper) | `import_recipe` with the file's text |

Before every run that follows pagination or visits more than a few pages, in this order — even when the site looks small:

1. Hasat follows robots.txt itself: a page it disallows is not opened (row `_status: "robots_disallowed"`, or a single-page job fails naming the rule) and every run says `robots`. Tell the user what it disallowed; pass `respect_robots: false` only when the user explicitly takes responsibility.
2. Run it small: `max_items: 20` (rows, in every mode), `max_urls: 3` for a json fan-out, or `pagination.max_pages: 2`. The `max_urls: 3` trial is for a `url_template` of your own; skip it for a capture_api `fan_out` used as given — failed URLs come back as rows with `_status` and a hint, so a miss costs one rerun.
3. Check the sample rows: a value still ending in `...` or `…` (cut by the site and not kept in a `title` attribute), a column repeating another one in other words (cleaning already drops a number column another column shows as "2 reviews"), or a column empty in most rows → pass CSS `fields` for the columns you want instead.
4. Show the user the columns, then start the full run.

Price columns (values like `$1,299.99` or `1.299,99 TL`) get a `<column>_amount` number column next to them (`1299.99`); `export_run` `xlsx` writes it as number cells, which is what to give a user who wants to sum or sort prices in Excel (a CSV number with a `.` decimal point is text in Turkish or German Excel). `clean: false` (recipe `cleaning: {addAmountColumns: false}`) leaves it out.

List runs: `pagination: {method: "auto"}` follows a `rel=next` link, an aria-label "next", or a control whose text is Next / Next page / Load more / Show more (arrows and punctuation around it are ignored: `Next →`, `« Next page`); with none it scrolls. Pagination never merges items that merely look alike: with navigate and click_button, two rows identical in every cell (the same title and price) are two items, on one page and across pages. A row that carries its own link (a real URL — not `#` or `javascript:`, and not the same link on every row) is the one exception: when it shows up again after an overlapping page it is counted once. The trade-off: rows without such a link that two pages share (a page that overlaps the previous one) are emitted twice, once per page; a scroll or load-more list that re-shows its rows does not repeat them. Count the rows as they come. Pagination stops when a page comes back that was already read (a Next that wraps to page 1, or a last page that links to itself), or after `max_pages`. In api mode, identical records inside one response are separate items; a record repeated by a later response is dropped. On a feed, a prefixed element beside one of the same name (`media:title` next to `title`) is its own column, `media_title`, found by its position in the item, so an item that lacks an earlier element reads shifted. The columns come from the first page's items: a leaf that fewer than 20% of them have is no column and `detect_lists` lists it in the candidate's `fields_rare` (`{name, css, attr?, items}`; the first 10, `fields_rare_more` counts the rest) instead of dropping it silently — pass one in `scrape` `fields: [{name, css}]` to keep it. A repeated element (a quote's fifth tag) is a column when the one before it is.

## Answers, types and shapes

- Get web data only through Hasat: do not fetch a page or an API yourself (curl, fetch, WebFetch) to look at it first or to check Hasat's answer. `capture_api` and `detect_lists` show what a page holds, `get_run` with `max_cell_chars: 0` or `export_run` gives whole values, and a request of your own skips robots.txt and the site's rate limits.

- Answers stay under ~24,000 characters (`detect_lists` too: each candidate's first 30 fields, `fields_more` counts the rest, sample cells cut at 200 characters, candidates past the budget in `candidates_more`): `scrape` shows 10 rows (`preview_rows`), string cells are cut at 200 characters to `…(+N)` (the hint names the `get_run` call with `max_cell_chars: 0` that returns them whole), rows past the budget move to `next_offset`; a run shows up to the first 100 columns (`columns_more` counts the rest; on a small `max_response_chars` fewer, `column_types` then counts types — `column_types_cut`; pick yours with `fields`), and a lone row over the budget has its cells cut shorter (`row_cut`). The run always has everything: `export_run` writes it whole — prefer that over pulling big data into the conversation.
- api and json cells keep their JSON type (`0.74`, `true`); nested objects open into `a.b.c` columns, except maps keyed by ids (`{"<uuid>": 81.5, …}`), which stay one JSON text cell; a missing value is `null`; `column_types` lists the columns that are not text. `fields: [{name, path: "$.a.b"}]` picks typed columns, `filter: "$.model_type == 'llm' && $.price < 1"` keeps items (api and json modes).
- json mode reads JSON, CSV / TSV and XML. `json.items_path` says where the rows are: an array gives its objects, an object is ONE row, so `items_path "$"` makes the whole response object one row and `fields` paths are then relative to it (`items_path "$"` with `fields: [{name: "count", path: "$.metadata.count"}]`; `"$.message"` for a nested object; `"$[1]"` for a `[meta, rows]` body); unset, it takes a feed's items (`$.rss.channel.item`, then `$.feed.entry`, then `$.rdf:RDF.item`), else the largest array of objects, else the response object ("none" is not a path).
  - CSV / TSV: one row per line, keyed by its header; values stay text (a number is `"3.95"`, a missing value is whatever the file writes), so filter with `$.DGS10 != '.'`. The delimiter is the most frequent of `,` `;` tab `|` in the header line outside quotes (a tie goes to the earlier of them, none: comma); `.tsv` and `text/tab-separated-values` are always tab, and a tab-separated file has no quoting. A file that ends inside a quote is read and its first row is `partial` with a warning.
  - XML (RSS, Atom): repeated tags are arrays; attributes are `@name` keys (`$['@href']`); a namespace prefix stays in the key (`$['dc:creator']`); an element with attributes and text has `#text`. Without `items_path`, a feed's items are `$.rss.channel.item`, then `$.feed.entry`, then `$.rdf:RDF.item`, before the largest-array guess; a feed with one item is one row. XML nested deeper than 200 levels is `unsupported_format`.
  - Encoding, size, request: CSV and XML are decoded by the content type's `charset`, else the XML declaration's `encoding`, else UTF-8 (UTF-16 only when the content type names it); JSON is always UTF-8. A CSV or XML response over 25 MB is not read: its row is `unsupported_format` with `response too large (N MB) for json mode — the limit is 25 MB`; JSON responses have no ceiling. The request's Accept header is `application/json` first, then CSV and XML types, with no `*/*`, so a site that negotiates content keeps answering JSON.
  - Anything else (HTML, an image) is `unsupported_format`: not JSON, CSV or XML — use mode text or details. The other way round, text or details mode on a CSV or XML URL (as on a JSON one) says to use scrape mode json.
- A fan-out of a daily series (`{x: day, y: {"<uuid>": value}}`): `aggregate: {by: "permaslug", last: "x", columns: [{name: "tps_median", of: "y", fn: "median"}, {name: "tps_best", of: "y", fn: "max"}]}` gives one row per model of its last day (`min` for the best latency, `count` for providers); without `last` every row counts (one row per provider: `of: "throughput_tps"`). `by` and `last` must name existing columns (else the run ends partial, rows unaggregated). `join`: a repeated key gives its first row (`duplicate_keys` counts the extra rows, `picked: "first"`, and the hint says so) — `pick: {max: "<col>"}` or `{min: "<col>"}` takes the row with the greatest / least number instead (a tie keeps the first, a row without a number never wins), a failed or empty URL's row never matches, and columns this run already has are kept (`skipped_columns`; `prefix` renames).
- `shape_groups` means the rows mix item shapes (by a kind column's value — `model_type=llm`, `=image`…, several LLM shapes being one `llm` group — or, without one, named by the columns only that group has; rare ones count as `other`; a group's columns are those most of its rows fill that not every group has (first 10), some rows of the group may fill more — `export_run` has all): use the filter in the hint, or tell the user the columns differ per group.
- json runs: a URL that answered no items is a row with `_status: "empty"` and a `_warning` (0 items, an empty object at `items_path`, or the filter kept none) — `quality.empty` counts them, so a fan-out says which values had no data.
- `capture_api` hides sign-in, analytics, feature-flag and newsletter calls (`hidden_noise`); `query_params` shows an endpoint's query (credentials as `<masked>`), `page_params` the ones that change with the page. A `response_skipped` verdict means the page's content was in a response over 1 MB: run `skipped.next_call` (20 rows first; drop `max_items` for all). `public_api_hints` lists the page's links to the site's API docs — read them (scrape mode text) before fanning out: a documented endpoint such as `/api/v1/models` may give the whole list in one call.

## Long runs and large results

- `scrape`, `run_recipe` and `discover_urls` (crawl) return a `run_id` after at most `wait_seconds` (default 25, max 240). The run keeps going: `get_run {run_id, wait_seconds: 240, limit: 0}` waits for it to end in one call and answers as soon as it does (still `running` after 240 s: call it again). Several runs at once: wait on each in turn with `get_run` — or, to build one table from them, make one `scrape {mode: "join"}` call, which waits for them itself (≤ 30 min; `cancel_run` ends the wait). No `list_runs` polling, no local `sleep`. `limit: 0` shows no `shape_groups`: read a page with `limit: 10` afterwards.
- A browser takes 3 runs at once. A further run waits in a FIFO queue instead of failing busy: status `running`, progress `queued: N run(s) ahead` (N counts the runs running and queued in front of it), and it starts when one ends; one that waits 10 minutes fails with `queued for 10 minutes — the browser stayed busy`. So do not retry or cancel-and-restart on busy: start all the runs (`wait_seconds: 0` if you do not need a preview) and wait on each with `get_run {run_id, wait_seconds: 240, limit: 0}`. `cancel_run` of a queued run cancels it at once and answers `cancelled`; of a started run it answers `running` until its browser confirms (`get_run` with `wait_seconds` gives the final status).
- Lost the id? `list_runs`. Wrong run? `cancel_run` keeps the rows so far (and ends a join's wait).
- `get_run` pages rows: `limit` ≤ 500, continue with `next_offset` until it is null. Do not pull thousands of rows into the conversation: summarise a page, and give the user a file with `export_run` (`csv`, `json`, `jsonl`, `xlsx`; written to `~/.hasat/exports/`, never overwriting).
- `urls` takes at most 5000 per run (`scrape`, `run_recipe`). To feed a column of an earlier run into the next one, pass `urls_from: {run_id, column}` (or `recipe_id` for a recipe's last completed run) — never copy URLs through the conversation.
- `status` is how the run went; `quality` is what came out of the pages (details, text, contacts). `status: "partial"` means some rows came in before an error; `failed` with rows means every page failed. After every run, read `quality`: anything but `ok` needs a look before you use the rows.
  - `_status: "partial"` / `"empty"`: content came but is suspect — `_warning` says what and what to try (e.g. a 27-word article: `text.removeNavigation: false`, or CSS `fields`). Tell the user instead of presenting it as the page's content.
  - `http_error` (`_error: "HTTP 404"`; in json mode the start of the response body, which often names a missing parameter), `blocked` (`_error: "blocked:<category>"` — a blocker the policy did not clear), `robots_disallowed`, `unsupported_format` (a JSON, CSV or XML URL in text or details mode: use mode json; in json mode an HTML page or an image: use text or details), `error`: the page gave nothing.
  - `_final_url` is where the page ended up after redirects; `_fetched_at` when it was read.

## Recipes, schedules and sinks

- `list_recipes`, `get_recipe`, `save_recipe`, `delete_recipe` (runs are kept). `save_recipe` with an existing `id` replaces the whole recipe: to change one, `get_recipe`, edit the returned `recipe`, and `save_recipe` the whole object with the same `id`. A custom contacts pattern may not be named like a built-in column (a platform, `emails`, `pages_scanned`): `import_recipe` renames it `<name>_custom` with a warning, `save_recipe` and `scrape` refuse it, and a recipe stored with such a name runs with the renamed column (rename it yourself before saving it again).
- A recipe uses its own field names, not `scrape`'s. Keys `save_recipe` does not know are dropped without an error, so `get_recipe` after saving and check them.

  | `scrape` | recipe (`save_recipe`) |
  |---|---|
  | `url`, `urls` | `start.urls` (a list) |
  | `max_items`, `concurrency`, `delay_ms` | `options.maxItems`, `options.concurrency`, `options.delayMs` (defaults: 3 and 1000 ms; json 4 and 250 ms, as in `scrape`) |
  | `pagination.next_css`, `pagination.max_pages` | `pagination.nextCss`, `pagination.maxPages` |
  | `api.url_pattern`, `api.items_path` | `api.urlPattern`, `api.itemsPath` |
  | `json.items_path`, `json.url_template` | `json.itemsPath`, `json.urlTemplate` |
  | `urls_from: {recipe_id, column}` | `urlsFrom: {recipeId, column}` (that recipe's last completed run, at every run) |
  | `join: [{recipe_id, on, columns}]` | `join: [{recipeId, on, columns}]` (those recipes' last completed runs) |
| `scrape {mode: "join", base: {recipe_id}}` | recipe `mode: "join"`, `base: {recipeId}`, `join: [{recipeId, on, columns, pick}]` — no `start.urls`, no `browser`; at every run the last completed runs of those recipes (a running one is waited for ≤ 30 min); schedule it after them |
  | `respect_robots: false` | `respectRobots: false` |
  | `actions: ["json_ld", "phone"]` | `details.steps: [{kind: "action", action: "json_ld"}, {kind: "action", action: "phone"}]` |
  | `use_session: true` | `requiresSession: true` (runs in the user's Chrome; headless runs ask for the session) |
  | `clean: false` / `clean: true` | `cleaning: false` / `cleaning: {}` |

  Same name in both: `aggregate`, `mode`, the `join` items' `on`, `columns`, `prefix` and `pick`, `item`, `candidate`, `fields`, `pagination.method`, `contacts`, `shopify`, `text`, `unblocker`, `browser`, and `fields` / `filter` inside `api` and `json`.
- `key` names the column that identifies an item: the item link column for lists (e.g. `name_url` or `title_url`), `_url` for details/contacts, `Variant SKU` for Shopify. `diff_runs` uses it to report added, removed and changed rows; a key that repeats keeps its last row, and rows with an empty key are only counted (`unkeyed`). Shopify rows are one per variant plus image-only rows with the same `Handle`, so variants without a SKU cannot be matched, and `Handle` as key would only show products added or removed.
- A column only one of the two runs has (a new `price_amount`, a field the site dropped) comes back once in `columns_added` / `columns_removed`, not as a change of every row.
- `diff_runs` with `recipe_id` compares the recipe's last two completed runs (partial and failed runs are skipped); pass `run_a` and `run_b` to compare others.
- Sinks: names from `~/.hasat/config.json` (webhook, postgres, sheets — their secrets live only there) or inline files `{type: "csv"}`. Never put URLs with credentials, tokens or passwords into a recipe; ask the user to add a named sink to `config.json` instead.
- After `sink_errors`, `export_run` with `sink: "<name>"` delivers again.

## Be a good citizen

- Keep the defaults (3 tabs for details, polite delays) unless the user asks otherwise; raise `concurrency` only for the user's own sites.
- Hasat follows robots.txt (and its `Crawl-delay`); respect the site's terms too. Do not scrape behind logins the user does not own, and collect personal data (emails, phones) only for the user's stated, legitimate purpose.
- Prefer a sitemap (`discover_urls`) over crawling; prefer `capture_api` over clicking through a SPA; a json fan-out keeps the default `concurrency` (4) and `delay_ms` (250) unless the site is the user's own.

## Blockers and captchas

Cookie banners are rejected, age gates confirmed and popups closed automatically. A captcha fails the page as `_error: "blocked:<category>"` unless it can be solved: only `recaptcha_v2`, `hcaptcha` and `cloudflare_turnstile`, only in the user's Chrome (`browser: "chrome"`, or `"auto"` while it is connected), and only if the user turned on the solver with their own key in the extension's Settings (⚙), at most 10 solves per run. Headless runs have no solver: their captcha pages stay blocked. A site that answers HTTP 403 to the headless browser (it identifies as Chrome already, robots.txt is obeyed): ask the user to pair their Chrome (`install-native`) and use `browser: "chrome"`. Never ask for a solver key or password in the chat, and never try to get around a block another way; tell the user which pages were blocked. A per-run `unblocker` object (`scrape`, `save_recipe`) can switch a category between `handle`, `warn` and `error`.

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
| 0 rows on a SPA | `capture_api`, then its `next_call` |
| `no rows: no JSON response matched` / `holds no list of objects` | the error names what the page called or the `items_path` to try |
| `robots.txt disallows` / `robots.txt unreachable` | tell the user; `respect_robots: false` only if they take responsibility |
| `returns JSON` | `mode: "json"` with that URL |
| `not JSON, CSV or XML` | the URL is HTML or an image: use `mode: "text"` or `"details"` |
| `response too large` | a CSV or XML over 25 MB is not read in json mode (JSON has no ceiling): use a URL that returns less (a date range, a page or limit parameter) |
| `a reserved column name` | a contacts custom pattern is named like a built-in column: rename it (not `emails`, `pages_scanned` or a platform) |
| `queued for 10 minutes` | the browser stayed busy (3 runs at once): `cancel_run` the runs you no longer need, then start this one again; next time start fewer at once |
| `blocked:` + a captcha category | see "Blockers and captchas" |
| `must be an http(s) URL` | only `http://` and `https://` pages can be scraped |

## Example recipes

Import one with `import_recipe` (pass the file's text as `json`), adjust it (`get_recipe` → edit → `save_recipe` the whole object), run it with `run_recipe`:

- `recipes/paginated-list.recipe.json` — a list across next-page links, `key` + csv sink + a daily schedule (imported disabled).
- `recipes/infinite-scroll.recipe.json` — a list that loads more items while scrolling.
- `recipes/details-chain.recipe.json` — detail pages: `run_recipe` with `urls` from a list run's `name_url` column.
- `recipes/shopify-catalogue.recipe.json` — a Shopify store's products, keyed by `Variant SKU`; replace the store URL first.
- `recipes/contacts-crawl.recipe.json` — emails and social links of sites and their contact/about pages; replace the URLs first.
