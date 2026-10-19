# scraper61

Open-source, local-first web scraper: a Chrome extension, plus a local daemon with an MCP server so AI agents can drive it. An agent skill comes in a later phase (see [the design spec](docs/superpowers/specs/2026-10-19-scraper61-design.md)).

No account, no limits, no telemetry. Every run is stored in your browser's IndexedDB.

## Build & load

```bash
npm install
npm run build
```

Chrome → `chrome://extensions` → Developer mode → **Load unpacked** → `extension/dist`. Click the scraper61 icon to open the side panel.

## Use

- **List extractor:** click one item and scraper61 finds the whole list and names its fields (`price`, `title`, `title_url`, `rating`…). It can collect more items in three ways: follow next-page links, auto-scroll, or click a "load more" button. Each item is extracted once, even if it shows up again.
- **Page extractor:** give it URLs (paste them, upload a CSV, or use a URL column from a previous run). It can extract:
  - schema.org / JSON-LD / microdata (automatic)
  - page metadata
  - phone numbers
  - fields you click on a sample page

  It runs in parallel background tabs, and a URL that fails becomes a row with `_error` instead of stopping the run.
- **Data:** sort, search, rename or delete columns. Export to CSV (UTF-8 with BOM and a formula-injection guard), Excel, JSON or the clipboard.

## Use from AI agents (MCP)

```bash
npm run build
npx playwright install chromium        # once, for headless mode
claude mcp add scraper61 -- node /absolute/path/to/scraper61/daemon/dist/cli.mjs mcp
```

Tools: `detect_lists`, `scrape` (list + pagination or detail pages), `get_run`, `list_runs`, `cancel_run`, `export_run`. The MCP server starts the daemon (`127.0.0.1:7878`) when needed.

- **headless:** works out of the box (Chromium with the extension, launched by the daemon).
- **your Chrome** (logged-in sites): side panel → DAEMON → paste the token from `node daemon/dist/cli.mjs token`. Then `browser: "chrome"` (or `"auto"`, which prefers it).
- `scrape` returns within `wait_seconds` (default 25, max 240) with a `run_id`; longer runs keep going — poll `get_run`, or find the id again with `list_runs`.
- `export_run` writes only to `~/.scraper61/exports/`. Its `path` is a file name (for example `laptops.csv`, ending in the format's extension); an existing file is never overwritten.

`node daemon/dist/cli.mjs stop` stops the daemon. Data lives in `~/.scraper61` (SQLite + exports).

## Parity with Ultimate Web Scraper (webscraper.io test sites)

| Scenario | Original | scraper61 |
|---|---|---|
| List, single page (allinone laptops) | 117 items | 117 items, < 1 s |
| List, next page (static, 20 pages) | 117 items / 85 s | 117 items / 48 s |
| List, auto-scroll (scroll) | — | 117 items / 21 s |
| List, load more (more) | — | 117 items / 20 s |
| Page extractor, 117 product URLs, automatic | 117/117 / ~200 s (1 tab) | 117/117 / 104 s (3 tabs), columns: type, name, description, price, currency, review_count, image |

## Known limitations

- The picker works in the top frame only, not inside iframes. On web components it selects the outermost host element.
- List detection is a heuristic. Hover to see what will be picked; if it's wrong, re-select and click a different part of an item.
- A pagination button whose label changes on every page (for example "Load more (24)") ends pagination early.
- Phone detection is regex-based.
- Cleaning removes empty rows, empty columns and duplicate columns. It keeps constant and sparse columns.

## Develop

```bash
npm test                                # unit tests (Vitest + jsdom)
npm run typecheck
npm run dev -w @scraper61/extension     # rebuild on change
```

Reverse-engineering notes on the original extension are in [docs/research](docs/research/2026-10-19-ultimate-web-scraper-re.md). The implementation plan is in [docs/superpowers/plans](docs/superpowers/plans/2026-10-19-scraper61-phase1.md).
