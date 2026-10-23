# Hasat — trust layer

Date: 2026-10-21
Status: approved in brainstorming; pending written-spec review
Builds on: [scraper61 design spec](2026-10-19-scraper61-design.md), [Hasat redesign](2026-10-19-hasat-redesign-design.md)

## 1. Goal

Make Hasat say honestly what it got from each page: whether the page was reached, allowed, parsed, and how much usable content came out. Today a run is `completed` even when every page returned 0 words, a 404 page is extracted as content, PDFs time out or come back empty, `robots.txt` is left to the agent, and `capture_api` lists endpoints without saying whether any of them carries the page's content.

Trigger: product feedback from a first real research session (Codex driving Hasat over MCP). Its P0 — "completed" must be separate from "content extracted" — is this spec's first milestone.

### Positioning

Hasat stays an extraction engine for agents and people. Open-web search, source-family dedup, claim/evidence linking and research synthesis are a research product's job (the agent's own WebSearch + the model), not Hasat's. A thin research skill on top of Hasat may follow as a separate topic.

### Non-goals

- A `search_web` tool or SERP scraping.
- Source-family dedup ("the same company's blog, model card and docs"), claim/evidence extraction, contradiction reports.
- OCR (Hasat says a PDF needs OCR; it does not run it).
- Near-duplicate detection (simhash).
- ~~Truncating long cells in inline previews~~ — reversed on 2026-10-23 by the [agent-feedback roadmap](../plans/2026-10-23-agent-feedback-roadmap.md) (Faz 1): answers to agents are budgeted, cells cut to `…(+N)`.

## 2. Architecture

Every check lives in the extension, rules in `shared/` as pure functions; the daemon only aggregates at run level. One code path serves the side panel and MCP / recipe runs alike, consistent with "extraction happens in the browser".

| Unit | Where | Does |
|---|---|---|
| `assessRow(row, ctx)` | `shared/` | `_status` / `_error` / `_warning` of a page row |
| `robots` | `extension/src/sw/robots.ts` | fetch, cache, decide per URL (uses `robots-parser`) |
| `pdf` | offscreen document `extension/src/offscreen/pdf.ts` | fetch + `pdfjs-dist` text extraction |
| `captureVerdict(...)` | `shared/` | `capture_api` verdict + suggestion |
| `dedupeUrls(urls)` | `shared/` | input URL normalisation and dedup |
| `markDuplicates(rows)` | `shared/` | `_duplicate_of` after a run |
| `quality(runId)` | daemon store | `_status` counts, read-time SQL |

## 3. Row status model (M1)

Applies to page-visiting modes: `details`, `text`, and `contacts` start pages. `list`, `api`, `shopify`, `maps` and `images` rows are unchanged (robots still applies to them, §4).

New `_`-prefixed columns (never removed by cleaning, `shared/src/clean.ts:35`):

| Column | Value |
|---|---|
| `_status` | `ok` · `partial` · `empty` · `http_error` · `blocked` · `robots_disallowed` · `unsupported_format` · `error` |
| `_error` | unchanged meaning: the page failed, no content. Set for `http_error`, `blocked`, `robots_disallowed`, `unsupported_format`, `error` |
| `_warning` | content came but is suspect (`partial`, `empty`): what and what to try |
| `_http_status` | `performance.getEntriesByType("navigation")[0].responseStatus` from the content script (Chrome ≥ 109; manifest minimum is 120; no new permission). Absent when unknown |
| `_final_url` | the content script's `location.href` after redirects |
| `_fetched_at` | ISO timestamp, set by the service worker when the row is made |

`_error` and `_warning` are mutually exclusive. Consumers that drop `_error` rows keep working and keep `partial` content.

Rules (`assessRow`):

- **HTTP ≥ 400:** the page is not extracted; `_status: http_error`, `_error: "HTTP 404"`.
- **text mode:** `mainText()` also counts the visible words of the whole page (after noise removal).
  - 0 main-text words → `empty`, `_warning: "no main text"`.
  - main text < `THIN_WORDS` (100) and the page shows much more (page words ≥ 3 × main + 200) → `partial`, `_warning: "main text is 27 words but the page shows 1850 — the main block may be the wrong one: use mode details with CSS fields for the text you want"`.
  - main text < `THIN_WORDS` and the page itself shows little → `partial`, `_warning: "the page shows little text (paywall, consent wall or content loaded later?)"`.
- **details mode:** no non-`_` field filled → `empty`, `_warning: "nothing found on the page — try actions json_ld, page_metadata, phone, or CSS fields"`.
- **contacts:** no emails / profiles is a valid result: `ok`. Only failures are marked.
- Existing failures keep their `_error` text; `blocked:<category>` → `_status: blocked`; anything else → `error`.

Thresholds are named constants in `shared/` with a `ponytail:` comment: a heuristic, tune on real pages.

## 4. robots.txt (M2)

**Scope:** every page Hasat opens itself — `details` / `text` / `contacts` URLs and contact sub-pages, a list run's start and next pages, `images` pages, Shopify's `products.json` fetches, Maps place pages, `discover_urls` crawl, `detect_lists`, `capture_api`. **Exempt:** the side-panel run on the tab the user is looking at. In-page XHR/fetch is not covered (as in the standard).

**Behaviour** (RFC 9309), in the service worker:

- Fetch `<origin>/robots.txt`, following ≤ 5 redirects, ≤ 500 KiB. Cache per origin for 24 h (memory + `chrome.storage.session`); concurrent lookups of one origin share one fetch.
- Parse with `robots-parser`; group `User-agent: Hasat`, else `*`; longest match, `*` and `$` wildcards.
- Outcomes:
  - 2xx with robots text → rules apply.
  - 2xx but HTML (content-type `text/html` or body starting with `<!doctype` / `<html`) → warning "robots.txt invalid (HTML)", treated as no rules: allowed.
  - 4xx → "no robots.txt": allowed.
  - 5xx or network error → one retry, then **all disallowed** (RFC 9309 §2.3.1.4): "robots.txt unreachable (HTTP 503)".
- Disallowed → the page is not opened: `_status: robots_disallowed`, `_error: "robots.txt disallows /maps/place/x (Disallow: /maps/)"`. A single-URL job (list start, `capture_api`, `detect_lists`, Maps search) whose URL is disallowed fails at once with that error.
- Redirect to another origin: after load, the final origin's rules are checked too; if disallowed the content is dropped and the row is `robots_disallowed` (the page was fetched once; unavoidable).
- `Crawl-delay` → delay between requests = `max(delayMs, crawl-delay)`, within the existing 10 s cap.
- Opt-out: `respect_robots: false` on `scrape`, `run_recipe`, `detect_lists`, `capture_api`, `discover_urls`; recipe field `respectRobots: false` (added to the recipe schema — `save_recipe` drops unknown keys); a side-panel ⚙ switch "Follow robots.txt" (default on). The run's spec records it.
- Run view: `robots: {origins, disallowed, warnings: ["x.com: robots.txt invalid (HTML)"]}`.

**Maps:** Google's robots.txt allows `/maps/search/` but disallows `/maps/` (so `/maps/place/`). With the default on, a Maps run fails at once: "Google's robots.txt disallows Maps place pages; run with respect_robots: false to take responsibility". No exemption.

**Compatibility:** scheduled recipes that scrape a disallowed path start failing after the update. Intended; the error names the opt-out and the README "Upgrading" note says so. `discover_urls source: "sitemap"` keeps reading robots.txt for `Sitemap:` lines only.

## 5. PDF (M3)

**Detection** (no extra request for normal pages):

- URL path ending in `.pdf` → PDF path directly.
- Otherwise the tab opens as today. If the content script reports a non-HTML `document.contentType`, or load / inject / extract fails, the service worker makes one `fetch` and checks `content-type` and the first bytes (`%PDF-`):
  - PDF → PDF path.
  - neither HTML nor PDF → `_status: unsupported_format`, `_error: "unsupported format: application/zip"`.
  - HTML → the original error stands.

**Extraction:** `pdfjs-dist` in an MV3 offscreen document (the service worker has no DOM or Worker). The `offscreen` permission shows no install warning, so the update does not ask the user again. The offscreen document fetches the PDF itself (no large message payloads; the browser's network stack, so the headless proxy applies). robots is checked before the fetch. Limits: 50 MB, 500 pages.

**text mode output:** `title` (PDF metadata title, else the file name), `author`, `published_date` (CreationDate), `page_count`, `word_count`, `format: "pdf"`, and `text` with a `[page N]` line before each page.

| Case | `_status` | message |
|---|---|---|
| text found | `ok` | |
| some pages without a text layer | `partial` | `_warning: "5 of 40 pages have no text layer (scanned) — OCR needed"` |
| no text at all | `empty` | `_warning: "no text layer — scanned PDF, needs OCR (Hasat does not OCR)"` |
| more than 500 pages | `partial` | `_warning: "first 500 of 1,200 pages"` |
| password protected | `error` | `_error: "pdf: password protected"` |
| corrupt | `error` | `_error: "pdf: could not parse (corrupt)"` |
| over 50 MB | `error` | `_error: "pdf: 120 MB, over the 50 MB limit"` |

**Other modes:** `details`, `contacts`, `images` given a PDF → `unsupported_format`, `_error: "PDF — use mode text"`.

**M0 spikes** (they may change detection details, not the design):

1. Can a content script be injected into Chrome's PDF viewer, and what does `document.contentType` return there?
2. What does opening a PDF do in headless Chromium (download, `page load timeout`, `navigation did not start`)?
3. Does a `fetch` from the offscreen document send the site's cookies in the user's Chrome?

## 6. capture_api diagnostics (M4)

Today only JSON bodies ≤ 1 MB are recorded (`extension/src/core/netapi.ts:67`); the rest vanish, and nothing says whether an endpoint carries the page's content.

**Per endpoint** (`Endpoint` in `shared/src/protocol.ts`), new fields:

- `content_type`, `bytes`
- `page_text_match` (0–1): the share of the page main text's distinctive words (> 4 letters) that occur in the endpoint's JSON string values. Sorting uses it next to `item_count`.

**Per response**, new fields:

- `page_words` (from `mainText()`), `http_status`
- `skipped: {not_json, too_large}` — the hook now posts a stub (url, content type, size; no body) for responses it does not keep
- `actions_run`
- `verdict` and `suggestion` (`captureVerdict` in `shared/`):

| `verdict` | when | `suggestion` |
|---|---|---|
| `api_has_content` | an endpoint has ≥ 3 items or `page_text_match` ≥ 0.5 | "scrape mode api with url_pattern …, items_path …" |
| `content_in_dom` | page ≥ 150 words, no endpoint matches its text | "the content is in the HTML: use mode text, list or details instead of api" |
| `no_content_seen` | page shows little, no endpoint | "the page showed little: try actions scroll / click / wait, or browser chrome if it needs a login" |
| `response_skipped` | no match, but a JSON response over 1 MB was skipped | "a response over 1 MB (…/feed) was skipped; the content may be there" |

Checked in order `api_has_content`, `response_skipped`, `content_in_dom`, `no_content_seen`. Thresholds (3, 0.5, 150) are `shared/` constants with a `ponytail:` comment.

## 7. Dedup (M5)

**Before visiting — `dedupeUrls(urls)`**, called by the daemon (`scrape`, `run_recipe`) and the side panel before the job is built:

- normalise: lower-case scheme and host, drop the default port and `#fragment`, remove `utm_*`, `gclid`, `fbclid`, `msclkid`, `mc_cid`, `mc_eid`, sort the remaining query parameters. Path case and trailing `/` are left alone.
- each normalised URL is visited once (the normalised form is what is opened).
- run view: `urls: {given: 120, unique: 112}`.

**After the run — `markDuplicates(rows)`**, called by the daemon's `finish()` and the side panel's `job.ts`. Rows are walked in index order (deterministic regardless of concurrency); a row is a duplicate of the first earlier row with:

- the same normalised `_final_url`, or
- the same `canonical_url` (when metadata is extracted), or
- in text mode, the same text (FNV-1a hash), only for texts of ≥ 50 words.

A duplicate keeps its data and `_status` and gets a sparse `_duplicate_of: <first row's _url>`. Nothing is deleted. Benchmark versions (different URL, different text) are never duplicates.

Existing dedup (list rows, Shopify products, Maps places, images, crawl) stays as is.

## 8. Run level, diff, UI, skill

**Run view:** `get_run`, `scrape` and `run_recipe` return `quality: {ok, partial, empty, http_error, blocked, robots_disallowed, unsupported_format, error, duplicates}`, computed at read time (`GROUP BY json_extract(data, '$._status')`; no schema change; works while running). Runs from before the update have no `quality`.

**Run status** is the process outcome; `quality` is the content outcome.

- Page modes: every row failed (`error`, `http_error`, `blocked`, `robots_disallowed`, `unsupported_format`) → the daemon run ends `failed` (the side panel's rule in `extension/src/sw/job.ts:37` moves to the daemon too).
- Some rows not `ok` → `completed` with a `hint`: "2 of 11 pages did not come out fully (partial, empty or failed) — see quality and the _warning / _error columns".

**diff_runs** skips `_fetched_at`, `_warning` and `_duplicate_of`; `_status` is compared (`ok → empty` is a real change). Re-fetching unchanged text therefore shows no change.

**UI** (side panel and masa): a one-line summary in the run view ("11 pages: 9 ok, 1 partial, 1 empty"), the ⚙ robots switch, TR + EN strings. The grid already shows `_status`; no badges.

**Skill and docs:** `skill/SKILL.md` drops "read robots.txt yourself" and says: check `quality` after every run; what `partial` / `empty` mean and to follow `_warning`; follow `capture_api`'s `verdict` / `suggestion`; PDFs go through mode text; `respect_robots: false` only when the user explicitly asks. MCP tool descriptions (`daemon/src/mcp.ts`, `daemon/src/schemas.ts`) and the README (features, known limitations, Upgrading note) are updated. Each milestone updates its own part.

**Version:** extension 1.0.0 → 1.1.0.

## 9. Testing

- **Unit (Vitest + jsdom):** `assessRow` thresholds and messages; `dedupeUrls`; `markDuplicates` (final URL, canonical, text hash, < 50-word texts never matched); robots decisions (2xx rules, HTML body, 4xx, 5xx after retry, `User-agent: Hasat` group, wildcards, Crawl-delay); `captureVerdict`; diff ignoring the volatile columns; daemon `failed` when every row failed.
- **e2e (offline fixture site, over MCP, headless):** new fixture pages — a 404, a navigation-heavy page (`partial`), a thin page, a text PDF, a scanned (image-only) PDF, an encrypted PDF, a `robots.txt` disallowing one path, a `robots.txt` served as HTML, two URLs redirecting to one page, a zip file. Each asserts its `_status` (and `_duplicate_of`, `quality`).
- **Parity:** `npm run test:parity` stays green; check during planning that webscraper.io's robots.txt allows the test-site paths.

## 10. Milestones

Each ships on its own:

- **M0** PDF spikes (§5).
- **M1** row status, `_http_status`, `_final_url`, `_fetched_at`, `quality`, daemon `failed`, diff ignores.
- **M2** robots. Done 2026-10-23 as Faz 7 of the [agent-feedback roadmap](../plans/2026-10-23-agent-feedback-roadmap.md): own RFC 9309 matcher instead of `robots-parser`, the run's `robots` field is a string, warnings for a robots.txt served as HTML are not reported (it counts as no rules).
- **M3** PDF.
- **M4** `capture_api` diagnostics. Done 2026-10-23 as Faz 5–6 of the agent-feedback roadmap, with an `embedded_has_content` verdict for data embedded in the page.
- **M5** dedup.
- **M6** remaining skill / README / UI strings.
