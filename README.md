# Hasat

Open-source (MIT), local-first web scraper: a Chrome extension, a local daemon with an MCP server so AI agents can drive it, and an agent skill that tells them how (see [the design spec](docs/superpowers/specs/2026-10-19-scraper61-design.md) and [the Hasat redesign](docs/superpowers/specs/2026-10-19-hasat-redesign-design.md)).

No account, no limits, no telemetry. Runs started in the side panel are stored in your browser's IndexedDB; runs started over MCP or from recipes are stored in `~/.hasat` (SQLite).

## Install

Needs Node ≥ 22.13. The [Claude Code](https://claude.com/claude-code) CLI is optional: without it, setup prints the one command to run yourself.

```bash
npm install && npm run setup
```

`npm run setup` builds Hasat, runs `node daemon/dist/cli.mjs setup` and then downloads Playwright's Chromium (for headless mode, about 150 MB; the registration below does not wait for it). Setup:

- registers the MCP server with `claude mcp add -s user hasat -- …`; `-s user` makes it global (every project), where the default scope would register it for the current project only (a `hasat` you registered that way earlier: `claude mcp remove hasat` in that project);
- copies [`skill/`](skill) to `~/.claude/skills/hasat` (a copy that differs from the new one is first kept in `skill-backup-<time>` in your Hasat home, `~/.hasat`, then replaced; a link to this folder is left as is);
- installs the native messaging host, so Chrome pairs with the daemon by itself (macOS/Linux; elsewhere see "Use from AI agents (MCP)");
- prints the one step nobody can automate.

That step: Chrome → `chrome://extensions` → Developer mode → **Load unpacked** → `extension/dist`. Then restart Claude Code. Each step reports its own failure and the rest still runs; the exit code is 1 when `claude mcp add` or the skill copy failed (no `claude` CLI at all just prints the command). Run `npm run setup` again after a `git pull`, after moving the folder or after upgrading Node (the node path is pinned); it replaces the registration, the skill and the host. A `HASAT_HOME` / `HASAT_PORT` you set (the old `SCRAPER61_` names count too) is registered as an absolute path / port. On Linux, Chromium may need system libraries: `npx playwright install-deps chromium`. It never stops a running daemon: after an upgrade run `node daemon/dist/cli.mjs stop`, the next tool call starts the new one.

## Coming from scraper61

Hasat is the new name of scraper61. Your data moves by itself: the first `node daemon/dist/cli.mjs …` command (the MCP server included) renames `~/.scraper61` to `~/.hasat` and `scraper61.db` to `hasat.db` in it. A home set with `HASAT_HOME` (or the old `SCRAPER61_HOME`) is used as is and never moved — except `SCRAPER61_HOME=~/.scraper61`, the old default, which moves like the default (drop it from your MCP config). If `~/.hasat` already holds data, nothing moves and every command warns until you merge the two by hand. The extension keeps its ID, so the side panel's runs, settings and pairing stay. Once, in this folder:

```bash
node daemon/dist/cli.mjs stop        # with the old build still in place: stop a running scraper61 daemon
git pull && npm install && npm run build
node daemon/dist/cli.mjs stop        # again, with the new build: in case one was still running (same token, so it stops the old daemon too)
claude mcp remove scraper61
claude mcp add -s user hasat -- node /absolute/path/to/hasat/daemon/dist/cli.mjs mcp
rm -rf ~/.claude/skills/scraper61 && mkdir -p ~/.claude/skills && cp -R skill ~/.claude/skills/hasat
node daemon/dist/cli.mjs install-native   # registers io.hasat.daemon and removes our old io.scraper61.daemon (macOS/Linux)
```

Then restart Claude Code (and any other MCP client, so it starts `hasat mcp`) and reload the extension in `chrome://extensions`. An MCP tool call that finds the old daemon still running says so and names the stop command. Also: `SCRAPER61_HOME` / `SCRAPER61_PORT` / `SCRAPER61_EXTENSION` still work but are now `HASAT_HOME` / `HASAT_PORT` / `HASAT_EXTENSION`; webhook receivers get `x-hasat-timestamp` / `x-hasat-signature` instead of the `x-scraper61-*` headers; recipe files with `"kind": "scraper61/recipe"` still import.

To go back to the old build: `node daemon/dist/cli.mjs stop`, check out the scraper61 commit and build it, then move the data back (the db's `-wal` / `-shm` files too, if present):

```bash
mv ~/.hasat ~/.scraper61 && mv ~/.scraper61/hasat.db ~/.scraper61/scraper61.db
for s in -wal -shm; do [ -e ~/.scraper61/hasat.db$s ] && mv ~/.scraper61/hasat.db$s ~/.scraper61/scraper61.db$s; done
```

## Upgrading

Rows of details, text and contacts runs get new `_` columns (`_status`, `_warning`, `_http_status` (a number), `_final_url`, `_fetched_at`); they appear in exports and sinks. The first `diff_runs` after the update lists `_status`, `_http_status` and `_final_url` under added columns. A run whose every page failed now ends `failed`; a recipe run like that delivers nothing to its sinks.

Answers to agents are budgeted: `detect_lists`, `scrape`, `get_run`, `run_recipe`, `capture_api`, `discover_urls` and `diff_runs` stay under ~24,000 characters (~8k tokens) by default. String cells are cut to 200 characters with `…(+N)`, `scrape` shows 10 rows (`preview_rows`), `capture_api` lists a summary per endpoint (`detail: true` or `endpoint` for samples), and long URL lists continue via `get_run` (a sitemap discovery is a run now). A smaller `max_response_chars` (at least 2000) on `scrape`, `get_run` and `run_recipe` holds as well: when the meta and one row would not fit, the meta shrinks first (`shape_groups` to key and count, `column_types` to a count per type, fewer columns), then rows. Pass `max_cell_chars: 0` and `max_response_chars: 0` for whole data, as the Hasat masası does (cells are cut at 200 characters by default, except that a contacts run's `emails`, social and custom-pattern columns stay whole unless you pass `max_cell_chars`; the response budget still applies); exports and sinks are never cut. MCP answers are compact JSON.

A JSON, CSV or XML URL given to text or details mode is now `unsupported_format`, with `_error` pointing at `mode: "json"` (a list run on such a URL fails with the same advice, even though the browser's XML viewer holds lines that look like lists; `detect_lists` answers no candidates and a `hint` for it; an RSS feed that Chrome shows as plain text, like news.ycombinator.com/rss, is told by its text — the note then says `the browser shows it as text/plain`; a type like `application/rss+xml` in the note is the one Chrome reports for the document, sniffed from its content, which can differ from the server's header; and a CSV that Chrome downloads instead of showing is recognised by a header read of its URL — no cookies, a one-byte `Range`, aborted with the run and after 10 s — when its tab is closed (a lane's first URL) or does not navigate (its later URLs): the row is `unsupported_format` too, not `No tab with id` or `navigation did not start`; `images` rows say it as `_error`. A file behind a login keeps the original error (no cookies are sent), and the user's own Chrome still saves the downloaded file to its Downloads folder: the extension cannot cancel it without the optional `downloads` permission, which the headless profile never has). api and json runs no longer drop sparse columns by default: the fields of one item shape among several (a video model's `elo_video`) stay.

Hasat follows robots.txt now (RFC 9309: the group naming Hasat, else `*`; longest match; `Crawl-delay` raises the delay up to 10 s; a robots.txt that does not answer — 5xx, a timeout or a network error on 3 tries, waiting 1 s and 3 s between them — disallows everything for 60 s, then Hasat asks again; the error says what happened, and that the page itself may be fine; the run's `robots` field then says `robots.txt unreachable (a transient outage, the pages may be fine)` instead of `disallowed by robots.txt`, though the rows of both are `_status: robots_disallowed`; a `cancel_run` ends a probe in progress at once). A page it disallows is not opened: its row is `_status: robots_disallowed`, a single-page job fails at once naming the rule, and every run says `robots`. **Scheduled recipes that scrape a disallowed path start failing after the update**: pass `respect_robots: false` (or the recipe field `respectRobots: false`) only when you take responsibility. Google's robots.txt disallows Maps place pages, so mode `maps` needs `respect_robots: false`. The side panel's URL-list tools follow the "Follow robots.txt" setting (Hasat masası → Settings, default on); a run on the tab you are looking at is not checked.

Cells keep their JSON type: api and json runs give numbers, booleans and null as such (`0.74`, not `"0.74"`), nested objects open into `a.b.c` columns four levels deep, and answers carry `column_types` for the columns that are not text. `<price>_amount` columns are numbers. CSV is unchanged; JSON, JSONL, XLSX, SQLite, Postgres and Sheets get the typed values. `diff_runs` reads `"100.00"` from an older run and `100` from a newer one as the same value.

api and json runs changed shape again: an object keyed by ids (`{"<provider uuid>": 81.5, …}`) stays one JSON text cell instead of a column per id, and a value an item lacks is `null`, not `""`. A json URL that answers no items (`{"data": []}`, or a filter that keeps none) is now a row with `_status: empty` and a `_warning`, so a fan-out's row count grows by those URLs. `max_items` in json mode counts rows (a big response is cut), and `max_urls` takes the first N URLs. Answers list at most 100 columns (fewer on a small `max_response_chars`; `columns_more`), and `columns` no longer depends on `preview_rows`. A json recipe saved from now on defaults to `concurrency` 4 and `delayMs` 250 like `scrape`; recipes saved before keep the 3 and 1000 they were saved with.

## Build & load

`npm run setup` (see Install) does all of this and more; by hand:

```bash
npm install
npm run build
```

Chrome → `chrome://extensions` → Developer mode → **Load unpacked** → `extension/dist`. Click the Hasat icon to open the side panel; its **Masa** button opens the Hasat masası, a full-page workbench with every run (side panel, MCP, recipes, schedules), the data grid and exports, recipes, connections and settings.

## Use

- **List extractor:** click one item and Hasat finds the whole list and names its fields (`price`, `title`, `title_url`, `rating`…; where the markup has schema.org `itemprop` attributes the names come from them, e.g. `name`, `name_url` on the webscraper.io test site; the cells of a table row are named by their column's header, `population` rather than `number`: the thead, else up to 3 leading rows of `th` (not most of the table), colspan and rowspan of the header placed as the table does, a two-level header by its lowest row, a unit or year in brackets (`Population (2020)`) and footnote marks dropped, 30 characters at most. A column keeps the type and tag names when the table has no header, has a rowspan in its body, or when fewer than 90% of the sampled rows agree on its header (one list over tables whose columns come in another order). A header-less table of cells that are links or images (an index of links) is also offered as a list of its cells (`td`, within that table); a table of text cells is a list of rows. When the answer is full (5) and none of it is inside a table (any table, a layout table too), the last is the best candidate that is. Sibling rows that make one record (a Hacker News story is three rows: title, points, spacer) can be one candidate headed by the first row, and its columns also read the rows after it. It needs a period of 2 to 6 shared by at least 80% of the heads, the same kind of rows after them, each built unlike the head (compared by the tags and classes of its children; two or more rows that are all one tag and class, a header row and its data rows, are a list of their own, not a record) and a better score than the plain list of the same rows, which otherwise stays; the record's last row is never taken for its head. The css of those columns is written `+N css` (the Nth following sibling of the item, then the css inside it; `+1 :scope` is that row), also in `fields` and `fields_add` of a list run; details mode refuses it. A recipe's automatic list decides again on every run, so it reads the same columns while at least 80% of the heads keep the period; a record that lacks a row reads that column empty. A series (`tag_2`, `tag_3`…) in the rows after the head does not grow on later pages). It can collect more items in three ways: follow next-page links, auto-scroll, or click a "load more" button. Agents pass `pagination: {method: "auto"}`: it follows a `rel=next` link, an `aria-label` "next", or a control whose text is Next, Next page, Load more or Show more (a few translations such as Sonraki or Weiter too); arrows and punctuation around the text are ignored (`Next →`, `« Next page`), and with no such control it scrolls. Pagination never merges items that merely look alike: with navigate and click_button, two rows identical in every cell (two products with the same title and price) are two items, on one page and across pages. A row that carries its own link (a real URL — not `#` or `javascript:`, and not the same link on every row) is the one exception: when it shows up again after an overlapping page it is counted once. The trade-off: rows without such a link that two pages share (a page that overlaps the previous one) are emitted twice, once per page; a scroll or load-more list that re-shows its rows does not repeat them. Pagination stops when a page comes back that was already read (a Next that wraps to page 1, or a last page that links to itself), or after `max_pages`. In api mode, identical records inside one response are separate items; a record repeated by a later response is dropped. On a feed, a prefixed element beside one of the same name (`media:title` next to `title`) is its own column, `media_title`, found by its position in the item, so an item that lacks an earlier element reads shifted. The columns are decided on the first page's items: a leaf that fewer than 20% of them have is no column, but `detect_lists` reports it in the candidate's `fields_rare` (`{name, css, attr?, items}`, `css` relative to the item and `:scope` the item itself; the first 10 whose css is at most 200 characters, `fields_rare_more` counts the others). `scrape` `fields` replaces every auto column, `fields_add` (the same `{name, css, attr?}` shape; a `fields_rare` entry goes in as it is, its `items` count ignored) adds columns to them; a recipe keeps `fields` (or `"auto"`) and `save_recipe` ignores `fields_add`. On the first page an element that has a class and repeats in its parent (a quote's `a.tag`) is a column when the one before it is, also under a wrapper per member (`ul > li > a.tag`), up to 5 members past the last one that has 20% of the items; a run of bare `li`, `td` or `span` is no series. From the second page of a run on, an automatic list (no `fields`, no `fields_add`) grows columns for a series that goes on past its columns (`tag_6`, `tag_url_6`): siblings of one parent whose own element has a class, provided one of the columns reads by position (`tag_2`, `tag_3` …), at most 5 members past the last one the first page's columns read and 10 new fields per run; rows read earlier lack them, a page read again gives the same rows.
- **Page extractor:** give it URLs (paste them, upload a CSV, or use a URL column from a previous run). It can extract:
  - schema.org / JSON-LD / microdata (automatic)
  - page metadata
  - phone numbers
  - fields you click on a sample page

  It runs in parallel background tabs, and a URL that fails becomes a row with `_error` instead of stopping the run. `timeout_seconds` (5–120, default 30) is how long one page may take to load, in `scrape`, `detect_lists`, `capture_api` and `discover_urls` crawl; the waits for the end of a click or scroll list are `timeout_seconds` or 30 s, whichever is shorter (so a long page load never makes them longer). Only the `details`, `text`, `contacts` and `images` lanes try a page that timed out a second time (in a new tab after the delay; a contacts sub-page is skipped instead; a robots.txt refusal and any other error are not retried), and its `_error` then reads `page load timeout after 2 tries of 30 s each`. `list`, `api`, `maps`, `shopify`, `detect_lists`, `capture_api` and `discover_urls` crawl fail at the first timeout. Each row says how its page came out: `_status` (`ok`, `partial`, `empty`, `http_error`, `blocked`, `robots_disallowed`, `unsupported_format`, `error`), `_warning` or `_error`, `_http_status`, `_final_url`, `_fetched_at`; a 404 page is `http_error`, not content.
- **Email & social:** emails (plain, obfuscated like `name [at] site [dot] com`, `mailto:`) and profile links (LinkedIn, X/Twitter, Facebook, Instagram, YouTube, TikTok, GitHub, Pinterest, Bluesky for `bsky.app/profile` links, Mastodon for `/@user` links on known instances such as fosstodon.org or mastodon.social, or links marked `rel="me"` or named Mastodon; a `/@user` link on a site with its own such profiles — Medium, YouTube, TikTok, Threads, Substack, Flipboard, Odysee, Hashnode, Observable, HackMD, Steemit, subdomains included — is not taken for Mastodon, `rel="me"` or not) of pages and their sub-pages, one row per URL. Over MCP, `contacts.platforms` picks some of them (default all), `social: false` turns them off, and `customPatterns: [{name, pattern}]` add columns that still run then: each holds the whole matching link as it is (the built-in columns keep only the profile part), and a name must not be `emails`, `pages_scanned` or a platform. At most 100 pages per start URL. Links that look like log out / sign off, delete, remove, unsubscribe / opt out, deactivate, revoke, disconnect, cancel are never opened.
- **Shopify:** a store's products as a Shopify product-import CSV (one row per variant), fetched from `products.json`; optional detail pass (barcodes, inventory) and in-stock only. `max_items` stops after the whole product that reaches it, so the CSV may run slightly over. HTTP 429 fails the run: raise the delay.
- **Maps:** search Google Maps in a tab, start, and get name, rating, review count, category, address, coordinates, phone, website, hours and images of each place. Only same-origin `/maps/place/` links are opened; it stops at 500 places (`max_items` overrides) or after 200 scrolls.
- **Images:** every image of the page (img, srcset, lazy `data-src`, CSS backgrounds, og:image), grouped by size; download the chosen groups with a file-name template such as `{index}-{alt}`.
- **Text:** the main text of pages (navigation, ads and scripts removed), word count and metadata. A thin main text (under 100 words) is `partial`, no text is `empty`, each with a `_warning` that says what to try.
- **Settings (⚙):** what to do with cookie banners, age gates, popups and captchas, and the optional captcha solver.
- **Data:** sort, search, rename or delete columns. Export to CSV (UTF-8 with BOM and a formula-injection guard), Excel, JSON or the clipboard.

## Use from AI agents (MCP)

```bash
npm run build
npx playwright install chromium        # once, for headless mode
claude mcp add -s user hasat -- node /absolute/path/to/hasat/daemon/dist/cli.mjs mcp
```

Tools:
- **scraping:** `detect_lists`, `scrape` (modes `list`, `details`, `api`, `json`, `contacts`, `text`, `images`, `shopify`, `maps`, `join`), `get_run`, `list_runs`, `cancel_run`, `export_run` (files, or `format: "images_dir"` to download an images run)
- **discovery:** `capture_api`, `discover_urls`
- **recipes:** `save_recipe`, `list_recipes`, `get_recipe`, `run_recipe`, `delete_recipe`, `import_recipe`, `diff_runs`

`-s user` registers it for every project (the default, local scope, only for the current one). The MCP server starts the daemon (`127.0.0.1:7878`) when needed.

- **headless:** works out of the box (Chromium with the extension, launched by the daemon). It identifies as Chrome (no "Headless" in its user agent, which some sites refuse; the user agent is read from a throw-away Chromium within 15 s, and if that fails the browser keeps its own for that start and the daemon logs one line). It asks for en-US, not your OS locale (launch flags `--lang=en-US` and `--accept-lang=en-US,en`: the `Accept-Language` header of every request and `navigator.languages`); `HASAT_HEADLESS_LANG` (a BCP-47 tag such as `de-DE`, which asks for `de-DE,de`) sets another, read once at the daemon's first headless launch, and a value that is not a tag is ignored with one line in the daemon log. That is what the browser asks for, not what a site answers: geo-IP, cookies and a choice saved in the headless profile can still win. Your own Chrome (`browser: "chrome"`) is never touched. Because the user agent is set by a flag, Chromium sends its detailed client hints (architecture, platform version, bitness, full version list) empty. robots.txt is still obeyed. A site that blocks automation anyway (bls.gov, data.sec.gov answered 403) is read with `browser: "chrome"`, your own paired Chrome.
- **your Chrome** (logged-in sites): run `node daemon/dist/cli.mjs install-native` once (macOS/Linux; it registers a native messaging host for Chrome, Chromium, Brave and Edge), then reload the Hasat extension — it pairs by itself. It pins the node and cli paths and the daemon's home and port, so run it with the same `HASAT_HOME` / `HASAT_PORT` your daemon / MCP config uses, and again after moving the folder or upgrading Node. On Windows or a browser profile in another folder, paste the token from `node daemon/dist/cli.mjs token` in the Hasat masası → Bağlantılar (Connections) instead. Then `browser: "chrome"` (or `"auto"`, which prefers it). `node daemon/dist/cli.mjs uninstall-native` removes the host.
- `scrape` returns within `wait_seconds` (default 25, max 240) with a `run_id`; longer runs keep going — `get_run` with `wait_seconds` (max 240) waits for the end in one call, or find the id again with `list_runs`.
- A browser takes 3 runs at once. A further run waits in a FIFO queue instead of failing busy: its status is `running` with the progress `queued: N run(s) ahead` (N counts the runs running and queued in front of it), and it starts when one ends. A run that waits 10 minutes fails with `queued for 10 minutes — the browser stayed busy`. `cancel_run` of a queued run cancels it at once and answers `cancelled`; of a started run it answers `running` until its browser confirms. So start the runs and wait with `get_run` and `wait_seconds` rather than retrying. `GET /health` with the daemon's token lists each connected browser under `instances` as `{id, kind, runs, queued}`.
- `get_run` / `scrape` / `run_recipe` report `quality` (rows per `_status`) for details, text and contacts runs; a run whose every page failed ends `failed`. `diff_runs` ignores `_fetched_at`, `_warning` and `_duplicate_of`.
- `export_run` writes only to `~/.hasat/exports/`. Its `path` is a file name (for example `laptops.csv`, ending in the format's extension); an existing file is never overwritten.

`node daemon/dist/cli.mjs stop` stops the daemon. Data lives in `~/.hasat` (SQLite + exports).

## Agent skill

[`skill/SKILL.md`](skill/SKILL.md) tells an agent which Hasat tool to call first, how to handle long runs and large results, recipes and sinks, blockers, and common errors. `npm run setup` installs it for Claude Code; by hand (run in the Hasat folder; it replaces an older copy):

```bash
mkdir -p ~/.claude/skills && rm -rf ~/.claude/skills/hasat && cp -R skill ~/.claude/skills/hasat
```

It ships five example recipes in [`skill/recipes`](skill/recipes) — paginated list, infinite scroll, details chain, Shopify catalogue, contacts crawl. Load one with `import_recipe` (or **Import** in the Hasat masası, Tarifler); the list ones run as is against the webscraper.io test sites, the others need your URLs.

## Recipes, schedules and sinks

A recipe is a saved extraction that the daemon can run again: now (`run_recipe`, or **Run now** on its page in the Hasat masası, Tarifler) or on a cron schedule. The masa shows the schedule in words, the next runs, the recipe's runs and what changed between them.
- **From the side panel:** when a run ends, **Make a recipe** stores it in the daemon (the masa offers the same on that run's page). Without a daemon it downloads a `.recipe.json` file.
- **From an agent:** `save_recipe` takes the `item` from `detect_lists`. A custom contacts pattern may not be named like a built-in column (a platform, `emails`, `pages_scanned`): `import_recipe` renames it `<name>_custom` with a warning, `save_recipe` and `scrape` refuse it, and a recipe stored with such a name runs with the renamed column.
- **Imports:** recipe files from Ultimate Web Scraper (list extractor, page extractor) import via `import_recipe` or Tarifler → **Import** in the masa.

`diff_runs` compares a recipe's last two completed runs (partial and failed runs are skipped) by its `key` column (added, removed and changed rows), or any two runs given as `run_a` and `run_b`.

Sinks receive a recipe run's rows when the run ends. Secrets never go into recipes. Named sinks live in `~/.hasat/config.json`, which is kept at mode 0600 and read when the daemon starts:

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
- Inline sinks can only be files (`csv`, `json`, `jsonl`, `xlsx`, `sqlite`), written to `~/.hasat/exports/`.
- Webhooks are POSTed in batches of ≤ 500 rows. Each carries `x-hasat-timestamp` (unix seconds); with a secret, `x-hasat-signature: sha256=HMAC-SHA256(secret, "<timestamp>.<body>")` (hex) is added — check it and refuse old timestamps to stop replays.
- Postgres auto-creates the table: `id, run_id, idx, data JSONB, scraped_at`.

A failed delivery shows up as `sink_errors` on the run. `export_run {run_id, sink}` delivers again (sqlite and postgres skip rows they already have; a sheets retry appends them again).

## API capture and URL discovery

- `capture_api {url, actions?}` lists the JSON endpoints a page calls, best first (by how much of the page's text a response holds, then by items). Each shows its query (`query_params`, credentials masked), the params that vary or come from the page URL (`page_params`), a ready `next_call`, and for a query that follows the page — or whose value another endpoint's items hold (`values_from`: the model list's `permaslug`) — a `fan_out` URL template; how to run one (`fan_out_how`) and where the values come from (`values_from`, with `distinct`, `alternatives` and a ready `next_call`, and `values_note` when a bigger response was skipped) are said once at the top. Sign-in, analytics, feature-flag, newsletter and cookie-consent calls are hidden (`include_noise: true` shows them; `hidden_noise` counts them and `hidden_noise_patterns` names the first 5). A named analytics or consent-manager host (OneTrust, Cookiebot, Usercentrics, Didomi, TrustArc, Quantcast, consensu.org, Datadog, Sentry, PostHog…) is hidden unless the captured page is itself on that vendor's domain (by a simple registrable-domain rule: capturing a Datadog dashboard keeps datadoghq.com's endpoints), whatever the page text match. Other consent calls are hidden by a path segment (`/consent`, `/consents`, `/cookie-consent`, `/cookieconsentpub`, `/cookie-banner`, `/cookie-settings`, `/cookie-preferences`, `/gdpr`, `/ccpa`, `/privacy-center`, `/cmp`), a host label (`cmp`, `cmp1`…, `consent`), or items with the IAB TCF keys (`purposes` with `vendors`, two of `purposes` / `legIntPurposes` / `flexiblePurposes` / `specialPurposes` / `specialFeatures`, or `vendorId` with `purposeIds` / `consentPurposes`) — but never when the response holds at least half of the page's own text (`page_text_match` 0.5: a ministry's `/api/consents` list the page shows is content). A response over 1 MB counts as left behind (`skipped`) only when it looks like JSON: its first byte is `{` or `[` (the browser hook reads it), whatever its content type or URL says — a big JSON served as text/html counts, a signed CDN blob does not. When the first byte could not be read, the content type and URL decide: a JSON type counts, a binary download without a media or data extension (S3's octet-stream) counts, and an image, font, video, audio, model, playlist, PDF, archive, document, wasm, page, script, style, protobuf, vector tile or event stream does not, nor does a file ending in `.m4s`, `.m3u8`, `.mpd`, `.ts`, `.glb`, `.pbf`, `.parquet`, `.xlsx` or another media or data extension. Data the page embeds for its scripts (`__NEXT_DATA__`, the app router's RSC data, `application/json` scripts, JSON-LD) is listed under `embedded` with `url_pattern` `embedded:…`, which mode api reads like a response. A `verdict` and `suggestion` come first: the content is in an endpoint, embedded, in a response over 1 MB that was not kept (also when what was kept matches the page's text under 0.3; `skipped.next_call` reads it with mode json, 20 rows first), in the HTML, or not shown at all. Then `scrape {mode: "api", url, api: {url_pattern, items_path}, pagination}` turns those responses into rows. Use this for SPAs. Links on the page to the site's API docs (`docs`, `developers`, `reference`, an `api` page or `api.` subdomain, `llms.txt`; same site, at most 5) come as `public_api_hints` — nothing is fetched; a documented public API (OpenRouter's `/api/v1/models`) is often the shortest way to the whole list. A document that answered HTTP 400 or more, or whose whole title is a known block page (a challenge such as "Just a moment", "Robot Check" or "Attention Required"; or, when the status is an error or unknown, a refusal such as "Access Denied", "403 Forbidden" or "Request Rejected"), with no endpoint carrying content is verdict `page_blocked` (a response over 1 MB that could be JSON still gives `response_skipped` first). `detect_lists` answers a `hint` for a page that answered an error status — also when it found lists, which may be an error page's menu — and for a block page with no list. `detect_lists` can take up to 120 s on a slow site (a robots.txt that does not answer, a slow load; 210 s with `timeout_seconds: 120`) and `capture_api` up to 200 s (330 s), and both send MCP progress notifications every 10 s to a client that asked for them; the MCP server's call to the daemon waits 360 s at most, above every one of those (the daemon's hub stops waiting at 330 s). If the actions did not all run in the capture's 90 s window (robots.txt check and page loads count in it; the page always gets 6.5 s after its last load) the answer says `window_cut: true` with a hint. Both name the status and what it means: a refusal (401 / 403: usually `browser: "chrome"`, the user's own Chrome), a missing page (404 / 410), a rate limit (429), a failing server (5xx) or a bot challenge. Only the status and a known block page's phrase are printed, never the page's own title.
- `scrape {mode: "json", url | urls, json: {items_path}}` GETs JSON, CSV / TSV or XML URLs directly (no page) and reads them as items. `items_path` says where the rows are: an array gives its objects, an object is one row, so `items_path "$"` makes the whole response object one row and `fields` paths are then relative to it (`items_path "$"` with `fields [{name: "count", path: "$.metadata.count"}]`; `"$.message"` for a nested object, `"$[1]"` for a `[meta, rows]` body); unset, it takes a feed's items (below), else the largest array of objects, else the response object. A CSV / TSV gives one row per line keyed by its header, its values stay text (filter `$.DGS10 != '.'` drops a missing value the file writes as a dot). The delimiter is the most frequent of `,` `;` tab `|` in the header line outside quotes (a tie goes to the earlier of them, none: comma); `.tsv` and `text/tab-separated-values` are always tab, and a tab-separated file has no quoting. A CSV that ends inside a quote is read and its first row is `partial` with a warning. XML (RSS, Atom): repeated tags are arrays, attributes are `@name` keys (`$['@href']`), a namespace prefix stays in the key (`$['dc:creator']`), an element with attributes and text has `#text`; Without `items_path`, a feed's items are `$.rss.channel.item`, then `$.feed.entry`, then `$.rdf:RDF.item`, before the largest-array guess; a feed with one item is one row. XML nested deeper than 200 levels is `unsupported_format`. CSV and XML are decoded by the content type's `charset`, else the XML declaration's `encoding`, else UTF-8 (UTF-16 only when the content type names it); JSON is always UTF-8. A CSV or XML response over 25 MB is not read: its row is `unsupported_format` with "response too large (N MB) for json mode — the limit is 25 MB"; JSON responses have no ceiling. The `Accept` header is `application/json` first, then CSV and XML types, with no `*/*`, so content-negotiating sites (GitHub, Discourse) keep answering JSON. Anything else (HTML, an image) is `unsupported_format`: "not JSON, CSV or XML — use mode text or details"; text or details mode on a CSV / XML URL says "use scrape mode json". With `json.url_template` (`https://x.com/stats?permaslug={slug}`) and `urls_from {run_id | recipe_id}`, every row of an earlier run fills the `{column}` slots: one request per row, its values on the rows it returns (a join key), `concurrency` 4 and `delay_ms` 250 by default, 429 / 5xx retried (`json.retries`, honouring `Retry-After`). A URL that fails is a row with `_status` and `_error` (the start of the response body); one that answers no items (or an empty object at `items_path`) is a row with `_status: empty`. The requests go out from the extension like a page's own (your Chrome's cookies, the headless proxy). Recipes chain the same way: `json.urlTemplate` + `urlsFrom: {recipeId}` takes the other recipe's last completed run. `urls_from` also feeds details, text, contacts and images runs (column `url` by default, e.g. a `discover_urls` run).
- When an api or json run mixes item shapes (an API's LLM, image and video models), the answer has `shape_groups` (`{key: "model_type=llm", count, columns}`, grouped by a kind column's value when one tells the shapes apart (several LLM shapes are one `model_type=llm` group), else named by the columns only that group has; rows of rare shapes count as `other`) and a hint with the `filter` that keeps the largest. A run whose columns were picked with `fields` has none. An api run that makes no rows fails saying why: no response matched the pattern (and what the page called), or the list is at another `items_path`.
- api and json modes take `filter` (keep the items that pass: `"$.model_type == 'llm' && $.price.output < 1"`; `== != > >= < <=`, `&&`) and `fields` (columns by JSONPath, typed: `[{name: "intel", path: "$.benchmark_data.evaluations.artificial_analysis_intelligence_index"}]`; `$.a.b`, `$['a b']`, `$.a[0]`). A filtered source run makes a smaller fan-out.
- `discover_urls {url, source: "sitemap" | "crawl", pattern?}` returns a site's URLs:
  - `sitemap` reads robots.txt and the sitemaps of the start URL's site. Sitemaps on other sites, private addresses (unless the start URL is one) and redirects to other sites are skipped. The daemon fetches these directly, not through `headless.proxy`, so they come from your IP.
  - `crawl` follows same-origin links in the browser (the origin the start page redirects to), up to 2 hops and 500 matching URLs. Logout-, delete- and unsubscribe-like links are listed but never opened.
- `aggregate {by, last?, columns}` turns a fan-out into one row per `by` value: min, max, median and count over a number column or the values of an id-keyed map, at the greatest `last` only if given (the last day's median and best throughput per model). `join [{run_id | recipe_id, on: {this_col: other_col}, columns?, prefix?, pick?}]` adds columns of other runs by key (a left join: a repeated key gives its first row, or with `pick: {max | min: column}` the row with the greatest / least number; `null` when none matches; the answer counts `matched`, `unmatched`, `duplicate_keys` and `picked`), so the last fan-out returns the whole table for `export_run` — or `mode: "join"` with `base {run_id | recipe_id}` builds it from runs alone (no page; a source still running is waited for, up to 30 minutes). A recipe takes the same fields, with `recipeId` (the other recipes' last completed runs). A join recipe (`mode: "join"`, `base: {recipeId}`) builds the table on a schedule; a source recipe still running at that time is waited for, not replaced by its previous run.

## Images folder (`images_dir`)

`export_run {format: "images_dir"}`, a config sink or a recipe's `{type: "images_dir"}` sink downloads an `images` run into a new folder under `~/.hasat/exports/` (file names from `template`, default `{index}-{name}`). Images runs only. The daemon fetches directly, not through `headless.proxy`. Private addresses are allowed only when the run's start URL(s) are private (local development); DNS is checked at connect time, so a host cannot change its address between check and download. 4 downloads at a time, 240 s and 2 GB in all (what does not fit is skipped and the skipped count is reported); a response that is not an image is not saved.

## Blockers and captchas

Before extracting, every page goes through the unblocker. Each category is set to `handle`, `warn` or `error` in ⚙ Settings, and per run with `scrape {unblocker: {...}}` or a recipe's `unblocker`. (`capture_api` is not a scrape and does not run it.)

| Category | Default | What happens |
|---|---|---|
| consent_banner | handle | its reject / necessary-only button, else the banner is hidden. Never accepted; the × is not clicked |
| age_verification | handle | its confirm button, else close / remove |
| newsletter_popup, other_popup, country_chooser | warn | closed if it has a close button |
| cloudflare_turnstile | handle | up to 15 s to pass by itself, then the solver (if on) |
| recaptcha_v2, hcaptcha | error | the solver (if on) |
| datadome, custom_captcha | error | none |

Controls whose text looks like buy / pay / order / subscribe / delete are never clicked. Invisible reCAPTCHA (the v3 badge, invisible v2) is not a blocker, so `recaptcha_v3` is never reported. At most 2 blockers are handled per page (`maxBlockersToProcess`), 2 s apart (`minDelayBetweenAttempts`). A page that stays blocked becomes a row with `_error: "blocked:<category>"`. A captcha widget inside a form of a normal page (a contact form) is not a blocker.

The **captcha solver** is off by default. Turn it on in ⚙ Settings with your own 2Captcha or CapSolver key; every solved captcha is billed by the provider, at most 10 per run. The key stays in the browser (`chrome.storage.local`, trusted extension contexts only) and goes only to the provider: never to the daemon, recipes or logs. A custom API URL must be https (http only to localhost). The provider gets the page's origin and path, not its query. Stop ends a solve, and the token is dropped if the tab navigated away during it. A headless run has no key, so captcha pages there stay blocked; use `browser: "chrome"`.

## Logged-in sites and proxies

- `browser: "chrome"` runs in your own Chrome, with its sessions.
- For a headless run on a logged-in site, pass `use_session: true`, or save the recipe with `requiresSession`. Your Chrome then asks: "Allow the headless scraper to use your www.example.com session?" With **Allow once**, exactly the cookies your Chrome would send to the target URL (`chrome.cookies.getAll({url})`) go to the daemon. They are kept in memory for that run only and never written to disk.
- A proxy applies to headless runs only (`headless.proxy` in `config.json`), not to the daemon's own sitemap fetches. After changing it, run `node daemon/dist/cli.mjs stop`; the next MCP call starts the daemon again.

## Parity with Ultimate Web Scraper (webscraper.io test sites)

`npm run test:parity` (needs the network) runs these over MCP in headless mode and prints the timings; the original's numbers are from the reverse-engineering runs.

| Scenario | Original | Hasat (headless) |
|---|---|---|
| List, next page (static, 20 pages) | 117 items / 85 s | 117 items / 53 s |
| List, auto-scroll (scroll) | — | 117 items / 23 s |
| List, load more (more) | — | 117 items / 21 s |
| Page extractor, 117 product URLs, automatic | 117/117 / ~200 s (1 tab) | 117/117 / 87 s (3 tabs) |
| Example recipes paginated-list, infinite-scroll | — | 117 items each (49 s, 23 s) |

## Known limitations

- The picker works in the top frame only, not inside iframes. On web components it selects the outermost host element.
- List detection is a heuristic. Hover to see what will be picked; if it's wrong, re-select and click a different part of an item.
- A list's columns come from the first page's items (up to 50). Later pages only add the members of a series that goes on past them (siblings of one parent whose own element has a class; a wrapped `ul > li > a.tag` series, `<li class="tag"><a>` and a list none of whose columns reads by position, one tag per item on the first page, do not grow, and lists with `fields` or `fields_add` never do); any other leaf that first appears on a later page is not a column, and one that fewer than 20% of the first page's items have is left out too (named in `fields_rare`, to add with `fields_add`).
- A pagination button whose label changes on every page (for example "Load more (24)") ends pagination early.
- Phone detection is regex-based.
- Cleaning removes empty rows, empty columns and duplicate columns. It keeps constant and sparse columns and never merges rows: two items with the same title and price stay two rows (pagination counts a row once only when it has its own link and an identical row came before; rows without a link that two overlapping pages share are emitted twice).
- `capture_api` hooks every tab of the captured site for the few seconds the capture runs (only the capture tab's responses are kept).
- `use_session` borrows the cookies for one URL (in details mode, the first one). Cookies scoped to another path or subdomain of the site are not included.
- The sitemap same-site check uses a registrable-domain heuristic (no Public Suffix List): on shared hosts such as `*.github.io`, sibling sites count as the same site.
- A recipe saved with automatic columns finds them again on every run, so its column names can change when Hasat's naming improves (a table's header names instead of `number`, `td`; the columns of a row group): rows then carry the new names. The Sheets sink adds columns the sheet's header lacks to its right and writes every row by the merged header (the log and the delivery answer name them; a renamed column is a new one, the old column and its cells stay, nothing is renamed or deleted); SQLite, Postgres and webhook deliveries hold whole rows (new names are new keys), and csv, json, jsonl and xlsx deliveries are a new file per run with that run's columns.
- Google Maps selectors follow its 2025 DOM and break when Google changes it (they live in `extension/src/core/maps.ts`). CI tests a static look-alike, not live Maps.
- Shopify stores that block `products.json` are not supported (no sitemap fallback): the run fails with `is not a Shopify store as far as Hasat can tell`, naming what `/meta.json` and `/products.json` answered (HTTP 403 and the like), and for a 401 / 403 the way around — `detect_lists` and `scrape` mode `list` on a collection page, or `capture_api`.
- The text extractor is a readability-style heuristic, not Mozilla Readability.
- The modes with fixed columns (contacts, text, images, shopify, maps) are not cleaned unless `clean: true`.

## Develop

```bash
npm test                                # unit tests (Vitest + jsdom)
npm run test:e2e                        # headless end-to-end over MCP (offline fixture site)
npm run test:parity                     # webscraper.io parity (network)
npm run typecheck
npm run dev -w @hasat/extension     # rebuild on change
```

The agent eval (`daemon/eval/`) measures how an agent uses Hasat: 19 offline tasks on the e2e fixture site (6 live ones reported only), each run by a subagent of a Claude Code session that calls an isolated Hasat (its own `HASAT_HOME` and port) through `call.ts`. `serve.ts <dir>` starts the fixture site and that Hasat, `subagents.ts prompts <dir>` writes one prompt per task (the subagent is named `eval-<task id>` and Reads its prompt file), and `subagents.ts report <dir> <label>` measures their transcripts: Hasat calls, calls that fetched the web around Hasat, local parsing, answers over the 24k budget (from `call.ts`'s log of real sizes), tokens, and the answer. Results go to `daemon/eval/results/`.

Reverse-engineering notes on the original extension are in [docs/research](docs/research/2026-10-19-ultimate-web-scraper-re.md). The implementation plan is in [docs/superpowers/plans](docs/superpowers/plans/2026-10-19-scraper61-phase1.md).
