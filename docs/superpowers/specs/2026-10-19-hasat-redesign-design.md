# Hasat — rename and UI/UX redesign

Date: 2026-10-19
Status: approved in brainstorming; pending written-spec review
Builds on: [scraper61 design spec](2026-10-19-scraper61-design.md) (v1.0.0, phases 1–5 and native-messaging pairing)

## 1. Goal

Rename the product from **scraper61** to **Hasat** (Turkish for "harvest") and redesign the whole user interface:

- a new visual identity ("Tarla": cream, wheat and soil tones, serif wordmark, the "h" monogram),
- a two-surface layout: the **side panel** for work on the current page, and the **Hasat masası** (the workbench), a full-page app for runs, data, recipes, connections and settings,
- Turkish and English UI, chosen automatically and switchable,
- light and dark themes.

Scraping behaviour, the daemon, the MCP tool set and the recipe format stay the same, apart from the renamed identifiers in §3 and one daemon addition (§6.4).

### Non-goals

- New scraping features.
- A UI component library or CSS framework (React + plain CSS stays).
- Renaming invisible storage identifiers (IndexedDB database name, `chrome.storage` keys): it would need data migration and helps nobody.
- Windows support for native messaging (unchanged from v1.0.0).

## 2. Visual system

### 2.1 Themes

Two themes, defined as CSS custom properties in one `extension/static/theme.css`. The theme follows `prefers-color-scheme`; Settings can pin it (`theme: "system" | "light" | "dark"` in `chrome.storage.local`, applied as `data-theme` on `<html>`).

| Token | Tarla (light) | Gece tarlası (dark) | Use |
|---|---|---|---|
| `--bg` | `#FBF7EF` | `#17150F` | page |
| `--surface` | `#F3EBDB` | `#221F17` | tool tiles, selected nav |
| `--card` | `#FFFDF8` | `#1F1D17` | cards, table |
| `--border` | `#E6D9BD` | `#2E2B23` | hairlines |
| `--border-strong` | `#D9C49A` | `#3A362C` | secondary buttons |
| `--text` | `#2A2418` | `#ECE5D3` | body |
| `--text-2` | `#75664A` | `#8F8876` | secondary text |
| `--accent` | `#9A6414` | `#E2B05A` | primary buttons, active states, icons |
| `--on-accent` | `#FFF8EA` | `#1A1405` | text on accent |
| `--ok` | `#4F7A3A` | `#86B06B` | completed, connected |
| `--warn` | `#C99A2E` | `#E9C46A` | running, warnings |
| `--danger` | `#A8432A` | `#E07A5F` | failed, errors |

Text on a tinted chip uses the dark end of the same hue (light theme) or the light end (dark theme). Contrast of `--text`/`--text-2`/`--on-accent` against their backgrounds must meet WCAG AA (4.5:1 for body text); `--text-2` is used only for secondary text ≥ 12px. Dark `--text-2` (#8F8876): 5.17:1 on `--bg`, 4.77:1 on `--card`, 4.66:1 on `--surface`.

### 2.2 Type

- Wordmark and headings: **Fraunces** (SIL OFL), bundled as one woff2 subset (Latin + Turkish characters) in the extension; fallback `Georgia, serif`.
- UI: the system sans stack (`system-ui, -apple-system, "Segoe UI", sans-serif`), 13px base, two weights (400, 500).
- Column names, URLs, selectors: the system monospace stack.

### 2.3 Logo and icons

- The **"h" monogram**: a serif lowercase "h" with a wheat-gold leaf on its ascender, on a rounded soil-dark tile (light theme). It is inverted (cream tile, soil "h") in dark contexts. Delivered as SVG plus PNG toolbar icons at 16, 32, 48 and 128 px.
- Wordmark: lowercase "hasat" in Fraunces.
- Icons: Tabler outline icons (MIT), the ~30 needed copied as inline SVG components into `extension/src/ui/icons.tsx` — no icon dependency. Emoji and letter icons are removed.

## 3. Rename

### 3.1 Visible identifiers

| Where | Before | After |
|---|---|---|
| Extension name, UI, docs | scraper61 | Hasat |
| CLI binary | `scraper61` | `hasat` |
| Data directory | `~/.scraper61` | `~/.hasat` |
| Environment variables | `SCRAPER61_HOME`, `SCRAPER61_PORT`, `SCRAPER61_EXTENSION` | `HASAT_HOME`, `HASAT_PORT`, `HASAT_EXTENSION`; the old names are still read when the new one is unset (removal in a later release) |
| MCP server name | `scraper61` | `hasat` (tool names unchanged) |
| Recipe kind | `scraper61/recipe` | `hasat/recipe`; `import_recipe` and stored recipes accept both |
| Webhook headers | `x-scraper61-timestamp`, `x-scraper61-signature` | `x-hasat-timestamp`, `x-hasat-signature` |
| Native messaging host | `io.scraper61.daemon` | `io.hasat.daemon` |
| npm workspaces | `@scraper61/shared`, `@scraper61/extension`, `@scraper61/daemon` | `@hasat/shared`, `@hasat/extension`, `@hasat/daemon` |
| Skill | `skill/` named `scraper61` | named `hasat` |
| Headless profile, exports, token, SQLite file | under `~/.scraper61` | under `~/.hasat` (same relative names; the SQLite file becomes `hasat.db`) |

Unchanged: the extension ID (fixed by the manifest `key`), so `chrome.storage` (token, settings, solver key) and IndexedDB (panel runs) survive; the default port 7878; every MCP tool name and parameter; the historical plan documents under `docs/superpowers/plans/`.

### 3.2 Migration

- On start, the daemon (and every CLI command, through `loadConfig`) migrates once: if `~/.hasat` does not exist and `~/.scraper61` does, it renames the directory (same filesystem, atomic), then renames `scraper61.db` to `hasat.db` inside it. When `HASAT_HOME` (or the legacy `SCRAPER61_HOME`) is set, no migration happens: an explicit home is used as is.
- Stored recipes with `kind: "scraper61/recipe"` are rewritten to `hasat/recipe` when the store opens.
- `hasat install-native` removes manifests named `io.scraper61.daemon.json` whose `path` points at our old wrapper (`~/.scraper61/native-host` or the migrated `~/.hasat/native-host`), then installs `io.hasat.daemon`.
- The README gets a "Coming from scraper61" block with the one-time user steps: re-register MCP as `hasat`, re-copy the skill, run `hasat install-native`.

## 4. Language

- Two dictionaries, `extension/src/ui/i18n/tr.ts` and `en.ts`, exporting the same keys; a `t(key, vars?)` function with `{name}` interpolation and simple plural forms (`{count, one|other}`).
- The language is `chrome.i18n.getUILanguage()` starting with `tr` → Turkish, otherwise English; Settings can pin it (`lang: "auto" | "tr" | "en"`).
- The manifest `name` stays "Hasat"; the manifest `description` is localized through `_locales/{en,tr}/messages.json`.
- Numbers and dates use `Intl` with the active language.
- A unit test fails when the two dictionaries' key sets differ or a value is empty.
- Data stays as scraped: column names, row values and MCP/daemon error texts are not translated.

## 5. Side panel

The panel handles work on the current page only. Width target: 320–420 px, no horizontal scroll at 320 px.

### 5.1 Header

Monogram + wordmark, a daemon status dot (connected / connecting / not paired / rejected, with a tooltip), and a "Masa" button that opens or focuses the Hasat masası tab. The DAEMON and ⚙ tabs are removed from the panel; they live in the masa.

### 5.2 Home

1. **"Bu sayfada" card** — on panel open and on tab change/navigation, a cheap probe of the active tab suggests the best tool:
   - Google Maps search (`isMapsUrl`) → Maps,
   - Shopify store (`/meta.json` / Shopify markers, the existing detector) → Shopify,
   - a repeating list (`detectLists`, best candidate) → List, with "N öğe" and whether a next-page/load-more control exists,
   - an article-like page (main text ≥ 300 words) → Text,
   - otherwise no suggestion, just the grid.
   The probe never navigates, never opens tabs and has a 3 s budget; `chrome://` and other non-http pages show "Bu sayfada çalışamıyorum" instead.
2. **Tool grid** — the seven tools (Liste, Sayfalar, İletişim, Metin, Görseller, Shopify, Maps) as icon tiles, three per row.
3. **Son çalıştırmalar** — the last three runs of this browser with status dot, name and row count; clicking one opens it in the masa.

### 5.3 Tool flows

Every tool uses the same three-step frame: **Seç → Ayarla → Çalıştır**, with a back arrow, the tool name, "2 / 3" and a thin progress bar.

- **Seç** — the existing picker / URL input / detection for that tool.
- **Ayarla** — the existing options, regrouped into cards (Alanlar, Sayfalama, Seçenekler). The editable preview keeps all four abilities (column drag-and-drop, rename/delete, cell edit, row reorder/delete).
- **Çalıştır** — live progress (rows, pages, elapsed), Stop, then the first rows, with actions "Masada aç", "Tarif yap" and a quick export (CSV; other formats in the masa).

Tool behaviour and messages to the service worker are unchanged; this is a presentation rewrite.

### 5.4 States

Each view defines its empty, loading, error and "daemon needed" states with a short sentence and one action (for example "Tarifler için daemon gerekli — Masa › Bağlantılar").

## 6. Hasat masası (workbench)

A full-page extension app, `masa.html`, opened from the panel header and from "Masada aç" (no context menu: it would need the `contextMenus` permission). `table.html?id=N` keeps working by redirecting to the masa run view. Layout: a header (monogram, "hasat masası", search), a left nav, and the content area; minimum useful width 960 px, nav collapses to icons below 1100 px.

### 6.1 Çalıştırmalar (runs)

- One list of panel runs (IndexedDB) and, when the daemon is connected, daemon runs (MCP, recipe, schedule). Columns: name, source chip (Panel / MCP / Tarif / Zamanlama), status chip, rows, started, duration. Filters by source and status; newest first; daemon runs page with `offset`/`limit` (§6.4).
- A run opens the **run view**: title, status, source, row count, actions (Dışa aktar ▾: CSV, Excel, JSON, JSONL, clipboard; Tarif yap; Sil for panel runs), then the data grid. The grid is today's table page restyled: sort, search, column drag, rename, delete, cell edit, row reorder/delete with undo. Daemon runs are read-only in the grid (edits apply to panel runs, as today).
- When a run belongs to a recipe that has a previous completed run, a one-line diff summary sits under the grid ("+3 yeni · −1 kalkan · 4 değişti") and expands into the added/removed/changed lists (`diff_runs`).

### 6.2 Tarifler (recipes)

The recipe list (name, mode, schedule in words — "her gün 08:00" — next run, last run status, sinks) and a recipe page: settings summary, schedule toggle and cron with its human reading and next three run times, Run now, run history with diffs, Import, Delete. Uses the existing daemon API; without a daemon the page shows the "daemon needed" state.

### 6.3 Bağlantılar and Ayarlar

- **Bağlantılar** — daemon status and port; "Otomatik eşleştir" (native messaging) with the manual token field as fallback; Unpair; the configured sinks as a read-only list (names and types only, never secrets); the headless proxy as "configured / not configured".
- **Ayarlar** — language, theme, the unblocker policy per blocker category, the opt-in captcha solver (provider, key, advanced endpoint) with the existing rules (key only in `chrome.storage.local`, https or localhost endpoints, 10 solves per run), and an About block (version, links, license).

### 6.4 Daemon change

`list_runs` gains `offset` (default 0) and `limit` (default 20, max 200) and a `total` in its answer; MCP keeps its current defaults. The masa calls the daemon's HTTP API with the stored token (extension pages are allowed by the `<all_urls>` host permission; the daemon's Host check already accepts `127.0.0.1:<port>`). No other daemon behaviour changes.

## 7. Components and file layout

```
extension/static/theme.css            tokens (light, dark), base element styles
extension/static/fonts/fraunces.woff2 subset
extension/static/masa.html            the workbench page
extension/static/_locales/{en,tr}/messages.json
extension/src/ui/i18n/{index,tr,en}.ts
extension/src/ui/icons.tsx            Tabler SVGs used by the UI
extension/src/ui/kit/                 Button, Card, Chip, Field, Select, Toggle, Stepper, Tabs, EmptyState, StatusDot, Logo
extension/src/ui/sidepanel/           Header, Home (ThisPage, ToolGrid, RecentRuns), tool flows on the Stepper frame
extension/src/ui/masa/                App (nav, routing by hash), Runs, RunView (DataGrid), Recipes, Connections, Settings
extension/src/ui/grid/                the data grid moved out of table/TableView.tsx so the masa can reuse it
```

Routing in the masa is hash-based (`#/runs`, `#/runs/panel/12`, `#/runs/daemon/<uuid>`, `#/recipes/<id>`, `#/connections`, `#/settings`). The old `extension/src/ui/table/` and the panel's DaemonView/SettingsView/RecipesView move into the masa; nothing else is kept as a second copy.

## 8. Accessibility

Keyboard reachable everything (focus ring in `--accent`), labelled icon-only buttons, `aria-live` for run progress, chips and dots never carry meaning by colour alone (text label or tooltip), `prefers-reduced-motion` respected, targets ≥ 28 px in the panel.

## 9. Testing

- Unit: i18n key parity; `t()` interpolation/plurals; theme selection logic; the "Bu sayfada" suggestion ranking with stubbed probes; masa routing; `list_runs` paging; migration (`~/.scraper61` → `~/.hasat`, db rename, explicit home untouched, recipe kind rewrite); legacy env names; webhook header names; install-native cleanup of the old host.
- Existing suites keep passing (unit, e2e over MCP, parity).
- Real Chrome (CDP harness, isolated profile): screenshots of the panel home, a list flow, the masa runs list, run view, recipes and settings — light and dark, Turkish and English, panel at 320 and 400 px; no console errors.

## 10. Milestones

- **A — Rename and migration:** §3 (identifiers, env fallback, data-dir and recipe-kind migration, webhook headers, native host, packages, skill, docs).
- **B — Design system and side panel:** §2, §4, §5 (theme, fonts, icons, kit, i18n, panel home, tool flows).
- **C — Hasat masası:** §6, §7 remainder (masa app, runs list with daemon runs, run view grid, recipes, connections, settings, `list_runs` paging).

Each milestone ends with a code review, a fix round, all gates (`npm test`, `npm run typecheck`, `npm run build`, `npm run test:e2e`), and for B and C the real-Chrome screenshot check.
