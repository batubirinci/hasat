# Hasat Recipes, Schedules, Diffs & Sinks Reference

## Recipe lifecycle (`save_recipe`, `list_recipes`, `get_recipe`, `delete_recipe`, `import_recipe`, `run_recipe`)

- Creating a recipe: omit `id` (or pass a new id) with `name` and `mode`.
- Patching an existing recipe: pass its `id` and only changed fields. Omitted fields stay; `null` removes a field. Unknown keys are ignored — verify with `get_recipe` after saving.
- `import_recipe` accepts Hasat (`kind: "hasat/recipe"` or legacy `"scraper61/recipe"`) or Ultimate Web Scraper v1 exports. Enabled schedules are turned off on import.
- `delete_recipe` removes the recipe and its schedule while keeping past runs.
- Automatic list recipes (no `fields`) run on their own start URL compare initial columns against their previous completed run and report `columns_changed: {added, removed}` (`list_runs` marks `columns_changed: true`). Pin `fields` to freeze columns.

## `scrape` to `save_recipe` field mapping (camelCase)

| `scrape` (snake_case) | `save_recipe` (camelCase) |
|---|---|
| `url`, `urls` | `start: {urls: [...]}` |
| `max_items`, `concurrency`, `delay_ms`, `timeout_seconds` | `options: {maxItems, concurrency, delayMs, timeoutMs}` (`timeoutMs` in ms: 1000–120000) |
| `pagination.next_css`, `pagination.max_pages` | `pagination: {method, nextCss, maxPages}` |
| `api.url_pattern`, `api.items_path` | `api: {urlPattern, itemsPath, fields?, filter?}` |
| `json.items_path`, `json.url_template` | `json: {itemsPath, urlTemplate, fields?, filter?, retries?}` |
| `images: {min_width, largest_only, exclude}` | `images: {minWidth, largestOnly, exclude}` |
| `urls_from: {recipe_id, column}` | `urlsFrom: {recipeId, column}` (reads that recipe's last completed run) |
| `join: [{recipe_id, on, columns}]` | `join: [{recipeId, on, columns, prefix?, pick?}]` (only a mode join recipe waits for one still running; other recipes take the last completed run even while a newer one runs) |
| `mode: "join", base: {recipe_id}` | `mode: "join", base: {recipeId}, join: [...]` (no `start.urls` or `browser`; waits <= 30 min for running sources) |
| `respect_robots: false, robots_reason` | `respectRobots: false, robotsReason` |
| `actions: ["json_ld", "phone"]` | `details: {steps: [{kind: "action", action: "json_ld"}, ...]}` |
| `use_session: true` | `requiresSession: true` |
| `clean: false` / `clean: true` | `cleaning: false` / `cleaning: {...}` (an object cleans as `clean: true` with its overrides) |

Shared names in both: `mode`, `item`, `candidate`, `use`, `fields`, `aggregate`, `contacts`, `shopify`, `text`, `unblocker`, `browser`, `key`, `schedule: {cron, enabled}`.

## Keys & `diff_runs`

- Set `key` on a recipe to the unique item column (`title_url`/`name_url` for lists, `_url` for details/contacts, `Variant SKU` for Shopify).
- `diff_runs` with `recipe_id` compares its last two completed runs (skipping partial/failed), or pass `run_a` (older) and `run_b`.
- Schema differences appear once in `columns_added` / `columns_removed`, not per row. `_fetched_at`, `_warning`, `_duplicate_of` are ignored.
- **Shopify caveat**: `Body (HTML)`, `Published`, `Gift Card`, `Status` appear only on a product's first variant row. Export Shopify runs without `where`/`sort` so product rows stay intact. Key by `Variant SKU`.

## Exports & Sinks (`export_run`, `save_recipe.sinks`)

- File formats: `csv` (UTF-8 BOM, formula-safe), `json`, `jsonl`, `xlsx`, `images_dir`.
- Destination: `~/.hasat/exports/` by default, or `dir` inside `export_dirs` of `~/.hasat/config.json` or a root declared by the MCP client (never `/`, home dir, or inside `HASAT_HOME`). `path` is a filename only ending with `.<format>`, never overwriting existing files.
- `where`, `sort`, `columns` filter file exports (sinks refuse them because sinks receive full runs, except `images_dir` which accepts `where` and `sort`).
- Named sinks (`webhook`, `postgres`, `sheets`) and their credentials live ONLY in `~/.hasat/config.json` — never put tokens/URLs with secrets in recipes.
- Inline secret-free file sinks: `{type: "csv"|"json"|"jsonl"|"xlsx"|"sqlite"}` or `{type: "images_dir", template?}`.
- Retrying after `sink_errors`: call `export_run` with `sink: "<name>"`. Exception: if a Google Sheets error says the rows are already in the sheet (row 1 changed/empty/read-back failed), do NOT re-deliver — ask the user to inspect the sheet header.
