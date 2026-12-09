# Hasat Modes & Extraction Reference

Detailed operational rules for `read`, `detect_lists`, `scrape`, and CLI extraction modes.

## Single-intent `read` (ephemeral fast-path)

- Use `read` (MCP) or `hasat read <url>` (CLI) for single-page docs, articles, PDFs, Markdown/llms.txt, JSON/CSV/XML, or quick bounded list previews.
- Ephemeral by default (`persist: false`): skips SQLite persistence unless `persist: true` is passed to obtain a `run_id` for `export_run`, `join`, or `diff_runs`.
- Large documents (`>20,000` chars) use lossless section-indexed chunking: `status: "partial"`, `truncated: true`, `returned_range: [start, end]`, `total_chars`, `next_cursor`, and `sections[]` outline. Pass `section: "<heading>"` or `cursor: <next_cursor>` to read specific sections or continue without losing bytes or splitting fenced code blocks.
- Auto list previews enforce safe bounds (`max_items: 20` default, `max_pages: 2` default) and return `other_candidates[]` so you can override with `use: {item, candidate}` before committing to a full `scrape`.

## List runs (`detect_lists` & `scrape mode: "list"`)

- `detect_lists` returns up to 5 ranked candidates, each with `use: {item, candidate}`, `container` (location only — never pass as `item`), `count`, auto fields, 3 sample rows, and `fields_rare` (leaves present in <20% of first-page items, `{name, css, attr?, items}`, `:scope` = item itself).
- Ranking favors main content regions (>=40% page text) and data tables (`th`/`thead`), and ranks down navboxes, sidebars, breadcrumbs, citations, and prose words.
- Pass `use: {item, candidate}` unchanged to `scrape` or `save_recipe`. `fields` REPLACES every auto column; `fields_add` ADDS columns (accepts `fields_rare` / `fields_rare_later` entries unchanged; recipes ignore `fields_add` and keep `fields` or `"auto"`).
- `pagination: {method: "auto"}` follows `rel=next`, `aria-label="next"`, or Next / Next page / Load more / Show more controls, else scrolls. Stops at `max_pages` or when a page repeats.
- Periodic sibling records (e.g., Hacker News `tr.athing` + score row + spacer, or arXiv `dt` + `dd`) can be detected as one candidate whose fields use `+N(sig) css` (Nth following sibling of the item, e.g. `+1(tr) .score`). Valid in `list` mode only; `details` refuses it.
- Automatic lists (no `fields`/`fields_add`) grow columns on later pages for continuing class series (`tag_6`...) and leaves present in >=3 and >=20% of the last 50 items (caps: 10 series + 10 leaves/read, 20 each/run). Remaining late leaves appear in `fields_rare_later`.
- **Multi-page list runs (`urls` or `urls_from`, never beside `url`)**: reads the same list across pages of one template in ONE run using the first productive page's columns. Pass `item` (or `use`), because `candidate` alone is per-page. Rows carry `_source_url`; pages with another layout emit a `partial` row; failed/empty pages emit `{_source_url, _status, _error}`. `max_items` caps total rows across all pages; `max_urls` caps URLs read.

## `json` mode (JSON, CSV/TSV, XML/RSS/Atom)

- Direct HTTP fetch with `Accept` preferring JSON, then CSV and XML (never `*/*`).
- `json.items_path`: array -> its objects; object -> ONE row (`"$"` = whole response, `"$.message"`, `"$[1]"`). Unset: feed items (`$.rss.channel.item`, `$.feed.entry`, `$.rdf:RDF.item`), else largest array of objects, else whole object. Scalar arrays become `{value}` rows.
- JSONPath supports `$.a.b`, `$['a b']`, `$.a[0]`, and equality predicates `$.a[?(@.k=='v')]` (also inside `filter`).
- **CSV/TSV**: auto-detects `,`, `;`, tab, `|` from header outside quotes (`.tsv` / `text/tab-separated-values` always tab, unquoted). Values stay text; filter missing markers explicitly (e.g. `$.DGS10 != '.'`).
- **XML/RSS/Atom**: repeated tags become arrays, attributes `@name`, namespaces kept (`$['dc:creator']`), mixed text `#text`. Nesting >200 levels or CSV/XML >25 MB -> `unsupported_format`.
- **Retries**: `json.retries` (default 2) retries 429/5xx/network errors, honoring `Retry-After` up to 60 s (longer fails that host immediately), pausing concurrent host requests on 429/503, and stopping host after 3 consecutive rate-limited URLs.
- **Fan-out**: `urls_from: {run_id | recipe_id, column?}` + `json: {url_template: "https://...?id={col}"}` (`{col}` URL-encoded, `{+col}` raw). Try custom templates with `max_urls: 3` first (skip for `capture_api` `fan_out` used as given).

## `details`, `text`, `contacts`, `images`, `shopify`, `maps`

- **details**: `urls` or `urls_from`. Default extractor is JSON-LD (`actions: ["json_ld"]`); pass `actions: ["json_ld", "page_metadata", "phone"]` or CSS `fields`. `max_items` visits the first N URLs.
- **text**: `urls`; `text: {cleanText, removeAds, removeNavigation, includeMetadata}`.
- **contacts**: `urls`; follows sub-pages (`maxDepth` <= 3, `maxLinksPerPage` <= 50, `stayOnDomain`). Built-in `platforms`: `linkedin`, `twitter` (incl. `x.com`), `facebook`, `instagram`, `youtube`, `tiktok`, `github`, `pinterest`, `bluesky`, `mastodon` (known instances or `rel="me"`/Mastodon label; excludes Medium/YouTube/TikTok/Threads/Substack/etc. `/@` profiles). `social: false` disables built-in platforms while keeping `customPatterns: [{name, pattern}]` (captures whole matching links; names colliding with built-in columns are renamed `<name>_custom` with a warning).
- **images**: `urls`; optional `images: {min_width, largest_only, exclude: ["avatar", "icon"]}` (all off by default). Download with `export_run` `format: "images_dir"`.
- **shopify**: store `url`; outputs Shopify import CSV rows (one per variant + image-only rows). `shopify: {detailPass, inStockOnly, collections}`. `max_items` counts products.
- **maps**: `url` MUST be `https://www.google.com/maps/search/<category>/@lat,lng,zoomz` (one category per run; runs sequentially; `maps_id` deduplicates across searches; `images` hidden in preview, included in `export_run`).

## Derived columns: prices & tracking destinations

- Price columns (`$1,299.99`, `1.299,99 TL`) get `<column>_amount` numeric columns (best exported via `xlsx` for locale-safe Excel math). Disable via `clean: false` / `cleaning: {addAmountColumns: false}`.
- Tracking/redirect link columns (JustWatch, Google `/url?q=`, Facebook `l.php?u=`, YouTube `/redirect`, Reddit, Outlook safelinks, Awin, site `/out?url=`) get `<column>_destination` and `<column>_destination_host` decoded offline (no extra HTTP requests), plus JustWatch `_provider`, `_monetization`, `_presentation`, `_price`, `_currency`, `_country`. Disable via `destinations: false` or `clean: false`.
