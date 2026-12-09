# Hasat API Capture, Joins, Views & Long Runs Reference

## `capture_api` (SPAs & embedded JSON)

- Records XHR/fetch JSON responses (<=1 MB, <=200) and embedded data (`__NEXT_DATA__`, Next.js RSC, `application/json`, JSON-LD under `embedded:…`).
- **Verdicts**:
  - `api_has_content` / `embedded_has_content`: run the recommended `next_call` as given.
  - `response_skipped`: a >1 MB JSON-like response was skipped; run `skipped.next_call` (20 rows first, drop `max_items` for all).
  - `page_blocked`: HTTP >=400, block title, captcha, or AWS WAF check; check `reason` and `next` (do NOT report as empty).
  - `endpoint_error`: endpoint answered 429/5xx.
  - `content_in_dom`: use `detect_lists` / `scrape` mode `list`/`text`/`details`.
  - `no_content_seen`: check `reason` (`login_required` or `empty`).
- Noise filtering hides sign-in, analytics, feature-flag, newsletter, and CMP/cookie-consent calls (listed in `hidden_noise` / `hidden_noise_patterns`; pass `include_noise: true` to inspect).
- `public_api_hints` lists same-site API docs / `llms.txt` links — read them before building large fan-outs.
- `fan_out` + `values_from`: check `distinct` vs your base list's `row_count`. If `distinct` is smaller, pick an `alternatives` source with higher `distinct`, or check `values_note` (a skipped >1 MB response may hold all values).
- `actions` (`scroll`, `click`, `wait`) run within a 90 s capture window (`window_cut: true` if truncated). Sends MCP progress notifications every 10 s.

## `aggregate` and `join`

- **aggregate**: `{by: "<group_col>", last?: "<num_or_iso_date>", columns: [{name, of, fn: "min"|"max"|"median"|"count"}]}`. Runs after extraction; `of` accepts numeric columns or JSON id-keyed map cells (`{"<id>": 81.5}`).
- **join**: `[{run_id | recipe_id, on: {thisCol: "otherCol"}, columns?, prefix?, pick?: {max: "col"} | {min: "col"}}]`. Left join adding columns without overwriting existing ones (`skipped_columns`; use `prefix` to rename).
- Repeated keys default to first row (`duplicate_keys`, `picked: "first"`). Re-run only the `mode: "join"` call with `pick: {max: "..."}` or `{min: "..."}` — never re-run the fan-outs.
- **mode `"join"`**: takes `base: {run_id | recipe_id}` and `join: [...]` with no URL/browser. Waits up to 30 min for still-running sources (`wait_seconds: 240`; `cancel_run` stops the wait). Start fan-outs with `wait_seconds: 0`, then issue ONE `scrape {mode: "join"}` call.

## Views (`where`, `sort`, `columns`)

- Supported on `get_run`, `scrape` (preview), `run_recipe` (preview), and `export_run` (file exports). Never mutates stored rows.
- Order of evaluation: `where` -> `sort` -> `offset`/`limit` -> `columns`. `row_count` stays the run's total; `matched` counts rows passing `where`.
- `where`: `== != > >= < <=` joined by `&&`; quote column names with spaces as `['a name']`. Unquoted numbers match plain numerals only (compare `<price>_amount` for formatted prices). `== null` and `== ''` match empty cells.
- `sort`: `[{by, desc?}]` — plain numerals numerically, then text case-insensitively in natural order, empty cells last (even with `desc: true`).
- `columns`: keeps only named columns in order (including `_` columns by name).

## Long runs, browser queue & response budgets

- `scrape`, `run_recipe`, and `discover_urls` (crawl) return after `wait_seconds` (default 25, max 240) while continuing in the background.
- Wait for completion with `get_run {run_id, wait_seconds: 240, limit: 0}` (repeat while `status === "running"`, or use `wait_seconds: 60` if your client times out earlier). Never poll `list_runs` or run `sleep`.
- Each browser runs 3 jobs concurrently; extra jobs queue FIFO (`progress: "queued: N run(s) ahead"`, fails after 10 min queued). Do not retry on busy; use `cancel_run` to free slots.
- `shape_groups` indicates mixed item schemas; filter with `where` or `json.filter` / `api.filter`.
- Budgets default to `max_response_chars: 24000` (0 = 1 MB cap, else >=2000) and `max_cell_chars: 200` (0 = whole cells). Large document chunks use `chunkDocument` (`returned_range`, `next_cursor`, `sections[]`). Prefer `export_run` over paging thousands of rows into context.
