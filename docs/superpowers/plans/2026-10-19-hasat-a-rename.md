# Hasat Milestone A Implementation Plan — rename and migration

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rename the product from scraper61 to Hasat everywhere it is visible (spec §3.1) and migrate existing installs without user data loss (spec §3.2), keeping `npm test`, `npm run typecheck` and `npm run build` green after every commit.

**Architecture:** Mechanical renames (npm scopes, prose, docs) are done with `perl -pi` over explicit file lists and proven complete by an allow-list grep at the end. Everything with behaviour is test-first: `loadConfig` reads `HASAT_*` then `SCRAPER61_*` and moves the default `~/.scraper61` to `~/.hasat` (SQLite file and WAL renamed to `hasat.db*`); the store rewrites old recipe kinds on open and `import_recipe` accepts both kinds; webhook headers, the native messaging host (with cleanup of our old `io.scraper61.daemon` manifests), the MCP server name and the extension manifest (localized description) get their new names. Invisible storage identifiers (IndexedDB name, the bridge alarm name) stay.

**Tech Stack:** TypeScript, npm workspaces, esbuild, Vitest 2 (jsdom + node), `node:sqlite` (JSON1 `json_set`), Zod, MCP TypeScript SDK, Chrome MV3 (`_locales`), Playwright (e2e).

Spec: [docs/superpowers/specs/2026-10-19-hasat-redesign-design.md](../specs/2026-10-19-hasat-redesign-design.md) §3, §9 (and the manifest description from §4, pulled into this milestone).

---

## Before you start: gotchas found while validating this plan

- **Never touch the real `~/.scraper61` / `~/.hasat`.** `loadConfig()` falls back to `os.homedir()`. In Task 4 the new tests set `HASAT_HOME`, which the *old* code does not read, so a red run without a fake `HOME` would open the real `~/.scraper61`. The test file therefore gives every test a fresh fake `HOME` in `beforeEach` — write the whole test block of Task 4 Step 1 before running anything. (`os.homedir()` reads `$HOME` on every call on macOS/Linux, so this works at runtime.)
- **`node:sqlite` is loaded with `createRequire`** in `daemon/src/store.ts` and in tests (Vite 5 strips the `node:` prefix on a static import). Keep that pattern in any new test that opens SQLite directly. The bundled SQLite has JSON1, so `json_set` / `json_extract` work in SQL.
- **Do not restructure `new URL("../../extension/dist", import.meta.url)`** in `daemon/src/config.ts`: Vite rewrites `new URL(…, import.meta.url)` patterns in tests; the existing line works, only the env lookup in front of it changes. Tests read sibling files via `dirname(fileURLToPath(import.meta.url))` as `extension/test/identity.test.ts` already does.
- **`daemon/test/skill.test.ts` cross-checks `skill/SKILL.md`:** every message quoted in its "When something fails" table must occur in `daemon/src` or `extension/src`. So daemon messages and `SKILL.md` are renamed in the same task (Task 2). The same file checks that every `skill/recipes/*.recipe.json` has the current recipe kind, so those files change in the recipe-kind task (Task 5).
- **e2e and parity harnesses** pass `SCRAPER61_HOME` / `SCRAPER61_PORT` to the spawned CLI (`daemon/e2e/mcp.e2e.test.ts`, `daemon/parity/webscraper.parity.test.ts`); they move to `HASAT_*` in Task 4. `daemon/e2e/native.e2e.test.ts` builds a wrapper in a temp home — it moves to `.hasat` in Task 7. The e2e suite (`npm run test:e2e`, ~80 s, needs `npx playwright install chromium`) is run in Task 9; the native e2e file alone is fast and is run in Task 7.
- **`.map(manifestPath)`** stops being safe once `manifestPath` gets a second, defaulted parameter (`Array.map` passes the index as the 2nd argument). Task 7 writes `.map((d) => manifestPath(d))`.
- **Lockfile drift:** `package-lock.json` at `df17ede` is slightly stale (missing root `"license": "MIT"`, `@scraper61/daemon` version `0.2.0` instead of `1.0.0`). The `npm install` in Task 1 fixes both; that is expected in the diff.
- **npm 11** prints `npm warn install-scripts … esbuild … (postinstall …)`; esbuild still works through its platform package — ignore the warning.
- **Shells with an output-rewriting hook (rtk):** for the verification commands, call `rtk proxy git …` (or `git --no-pager …` without the hook) so you see raw output.

## Inventory: every `scraper61` occurrence and what happens to it

`git grep -n -i scraper61 -- . ':!docs/superpowers/plans' ':!package-lock.json'` at `df17ede` gives 284 lines in 116 files — the 266 lines in 115 files of the pre-spec tree plus 18 lines in the new Hasat spec itself.

| Class | Where | Decision | Task |
|---|---|---|---|
| Rename (bulk) | `@scraper61/*` package names and imports (82 files incl. `README.md`, `daemon/build.mjs`), root package name, CLI bin | `@hasat/*`, `hasat` | 1 |
| Rename (bulk) | prose and messages in `daemon/src`, `daemon/test`, `daemon/e2e`, `daemon/parity`, `extension/src`, `extension/static/*.html`, `extension/test`, `shared/src`, `skill/SKILL.md` | product name "Hasat"; program/command contexts (`hasat: …` error prefix, `usage: hasat`, `` `hasat stop` ``, `` `hasat install-native` ``, `` `hasat daemon` ``) lowercase | 2 |
| Rename | MCP server name, sitemap user agent | `"hasat"` | 2 |
| Rename | manifest `name`, `action.default_title`; description | `"Hasat"`; `__MSG_extDescription__` + `_locales/{en,tr}`, `default_locale: "en"` | 3 |
| Rename (invisible, no persistence) | content-script guard flags `__scraper61`, `__scraper61relay`, main-world message tag `NET_TAG = "__scraper61net"`, images download folder prefix `scraper61-<host>-…` | `__hasat`, `__hasatrelay`, `__hasatnet`, `hasat-<host>-…` (nothing stored under them; the tag is visible to pages) | 3 |
| Logic + legacy alias | `SCRAPER61_HOME/PORT/EXTENSION/HEADLESS_IDLE_MS`; `~/.scraper61`; `scraper61.db` | `HASAT_*` first, `SCRAPER61_*` fallback; default home migrated; db renamed (default home) or kept in use (explicit home) | 4 |
| Logic + legacy alias | recipe kind `scraper61/recipe` | `hasat/recipe`; store rewrite on open; `import_recipe` accepts both | 5 |
| Logic | webhook headers `x-scraper61-timestamp/-signature` | `x-hasat-*` | 6 |
| Logic + legacy alias | native host `io.scraper61.daemon`, wrapper env | `io.hasat.daemon`, `HASAT_HOME/PORT` pinned; old manifests pointing at our wrapper removed by `install-native` | 7 |
| Rename (docs) | `README.md` (+ "Coming from scraper61" block), `LICENSE` | Hasat | 8 |
| Keep (invisible storage) | `indexedDB.open("scraper61", 1)` (`extension/src/db.ts`) and its test; alarm `"scraper61-bridge"` (`extension/src/sw/index.ts`; Chrome may keep alarms across an update, a renamed one would leave the old one waking the worker) | unchanged, with a comment saying why | 8 |
| `chrome.storage` keys | none contain `scraper61` | nothing to do | — |
| Historical docs | `docs/superpowers/plans/*` (phase 1–5) | untouched | — |
| Historical docs | `docs/superpowers/specs/2026-10-19-scraper61-design.md` | kept as written, a "Historical" note at the top points to the Hasat spec §3 | 8 |
| Spec | `docs/superpowers/specs/2026-10-19-hasat-redesign-design.md` | untouched | — |

## File structure

| File | Responsibility | Change |
|---|---|---|
| `package.json`, `shared/package.json`, `extension/package.json`, `daemon/package.json`, `package-lock.json` | workspace names `@hasat/*`, root `hasat`, bin `hasat` | modify (1) |
| 82 importers of `@scraper61/*` (listed by `git grep`) | imports | modify (1) |
| `daemon/src/{api,cli,daemon,headless,hub,mcp,native,recipe,scheduler,schemas,server,sinks,sitemap}.ts`, `shared/src/{protocol,recipe}.ts` | user-facing texts, MCP name, user agent | modify (2) |
| `extension/src/content/picker.ts`, `extension/src/sw/bridge.ts`, `extension/src/ui/{pair.ts,sidepanel/App.tsx,sidepanel/DaemonView.tsx,sidepanel/RecipesView.tsx,table/TableList.tsx}`, `extension/static/{confirm,pair,sidepanel,table}.html` | UI texts | modify (2) |
| `skill/SKILL.md` | skill name `hasat`, texts | modify (2) |
| `extension/static/manifest.json`, `extension/static/_locales/en/messages.json`, `extension/static/_locales/tr/messages.json` | name, localized description | modify / create (3) |
| `extension/src/content/{index,netrelay}.ts`, `extension/src/core/nethook.ts`, `extension/src/ui/sidepanel/ModeTools.tsx` | runtime tags, download folder prefix | modify (3) |
| `daemon/src/config.ts` | `env()` fallback, default-home migration, `dbFile()` | modify (4) |
| `daemon/src/daemon.ts`, `daemon/src/headless.ts` | use `dbFile()`, `env()` | modify (4) |
| `daemon/src/store.ts`, `daemon/src/api.ts`, `daemon/src/recipe.ts`, `shared/src/recipe.ts`, `extension/src/ui/sidepanel/SaveRecipe.tsx`, `skill/recipes/*.recipe.json` | recipe kind | modify (5) |
| `daemon/src/sinks.ts` | webhook headers | modify (6) |
| `shared/src/protocol.ts`, `daemon/src/native.ts`, `daemon/src/cli.ts` | native host name, wrapper env, legacy cleanup | modify (7) |
| `README.md`, `LICENSE`, `docs/superpowers/specs/2026-10-19-scraper61-design.md`, `extension/src/db.ts`, `extension/src/sw/index.ts` | docs, historical note, keep-comments | modify (8) |
| Tests: `daemon/test/{config,store,api,recipe,scheduler,skill,sinks,native}.test.ts`, `daemon/e2e/{mcp,native}.e2e.test.ts`, `daemon/parity/webscraper.parity.test.ts`, `extension/test/{identity,bridge}.test.ts` | follow the renames, new migration / legacy tests | modify |

---

### Task 1: npm workspaces `@hasat/*`, root package `hasat`, CLI bin `hasat`

**Files:**
- Modify: `package.json`, `shared/package.json`, `extension/package.json`, `daemon/package.json`, `package-lock.json`, `README.md`, `daemon/build.mjs` and every importer of `@scraper61/*` (82 files including the four `package.json` files that mention it)

- [ ] **Step 1: Rename the scope everywhere it is referenced (code, package.json files, README dev command, build comment)**

```bash
git grep -lz '@scraper61/' -- . ':!docs/superpowers' ':!package-lock.json' | xargs -0 perl -pi -e 's#\@scraper61/#\@hasat/#g'
```

- [ ] **Step 2: Rename the root package and the CLI bin**

```bash
perl -pi -e 's/"name": "scraper61"/"name": "hasat"/' package.json
perl -pi -e 's#"scraper61": "dist/cli.mjs"#"hasat": "dist/cli.mjs"#' daemon/package.json
```

`daemon/package.json` now has `"name": "@hasat/daemon"`, `"bin": { "hasat": "dist/cli.mjs" }`, `"@hasat/shared": "*"`; root `package.json` has `"name": "hasat"` and `"build": "npm run build -w @hasat/extension && npm run build -w @hasat/daemon"`.

- [ ] **Step 3: Refresh `node_modules` links and the lockfile**

```bash
npm install
rmdir node_modules/@scraper61   # npm leaves the old scope as an empty directory
```

Expected effect: `node_modules/@hasat/{daemon,extension,shared}` are symlinks to the workspaces. `node_modules/.bin/hasat -> ../@hasat/daemon/dist/cli.mjs` appears only if `daemon/dist/cli.mjs` already existed when `npm install` ran (npm skips a bin whose target is missing; a later `npm install` after a build creates it) — nothing in the repo uses it, the README calls `node daemon/dist/cli.mjs`. A `.bin/scraper61` link, if there was one, is removed. `package-lock.json` renames the three `node_modules/@scraper61/*` link entries and the workspace names to `@hasat/*`, the bin to `hasat`, and also fixes the two stale fields noted above (root `license`, daemon `version` `1.0.0`).

- [ ] **Step 4: Verify nothing points at the old scope**

Run: `git grep -c '@scraper61' -- . ':!docs/superpowers' | wc -l; grep -c -i scraper61 package-lock.json`
Expected: `0` and `0`.

Run: `git diff --stat | tail -1`
Expected: `83 files changed, 108 insertions(+), 107 deletions(-)`

- [ ] **Step 5: Gates**

Run: `npm test && npm run typecheck && npm run build`
Expected: `Test Files  47 passed (47)`, `Tests  381 passed (381)`; typecheck silent; build prints three `⚡ Done`.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "refactor: rename npm workspaces to @hasat/* and the CLI bin to hasat" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Say "Hasat" in daemon, CLI, MCP, extension and skill texts; MCP server name `hasat`; skill name `hasat`

The rules leave alone every identifier that later tasks change with tests (`SCRAPER61_*`, `"scraper61/recipe"`, `x-scraper61-*`, `io.scraper61.daemon`, `".scraper61"`, `"scraper61.db"`) and the quoted identifiers (`"scraper61"`, `"scraper61-bridge"`, `__scraper61…`): the last rule skips a match preceded by a word character, `.`, `/`, `@` or `-`, or followed by a word character, `/`, `.`, `"` or `-`.

**Files:**
- Modify (by the perl command, 33 files): `daemon/e2e/mcp.e2e.test.ts`, `daemon/e2e/native.e2e.test.ts`, `daemon/src/{api,cli,config,daemon,headless,hub,mcp,native,recipe,scheduler,schemas,server,sinks}.ts`, `daemon/test/{api,sinks,skill}.test.ts`, `extension/src/content/picker.ts`, `extension/src/sw/bridge.ts`, `extension/src/ui/pair.ts`, `extension/src/ui/sidepanel/{App,DaemonView,RecipesView}.tsx`, `extension/src/ui/table/TableList.tsx`, `extension/static/{confirm,pair,sidepanel,table}.html`, `extension/test/identity.test.ts`, `shared/src/{protocol,recipe}.ts`, `skill/SKILL.md`
- Modify (by hand): `daemon/src/mcp.ts:26`, `daemon/src/sitemap.ts:50`, `daemon/e2e/mcp.e2e.test.ts` (server-name assertion)

- [ ] **Step 1: Run the text rename**

```bash
git grep -lz scraper61 -- daemon extension shared skill/SKILL.md | xargs -0 perl -pi -e '
  s/name: scraper61\b/name: hasat/g;
  s/mcp add scraper61 /mcp add hasat /g;
  s#/path/to/scraper61/#/path/to/hasat/#g;
  s#~/\.scraper61#~/.hasat#g;
  s/\bscraper61(?=: | <| stop`| install-native| daemon`)/hasat/g;
  s/(?<![\w.\/\@-])scraper61(?![\w\/."-])/Hasat/g'
```

Run: `git diff --stat | tail -1`
Expected: `33 files changed, 75 insertions(+), 75 deletions(-)`

Spot-check: each of these lines must now exist (`git grep -F -n '<line>'` finds it):

```text
daemon/src/cli.ts:          console.error(`hasat: ${e instanceof Error ? e.message : String(e)}`);
daemon/src/cli.ts:          console.error(`Hasat daemon listening on http://127.0.0.1:${cfg.port}`);
daemon/src/cli.ts:          console.error(r?.ok ? "Hasat daemon stopped" : "Hasat daemon is not running");
daemon/src/cli.ts:          console.error("usage: hasat <daemon|mcp|token|stop|install-native|uninstall-native>");
daemon/src/mcp.ts:          throw new Error(`Hasat daemon did not start on port ${cfg.port}`);
daemon/src/headless.ts:      * changing it needs `hasat stop`. Chromium sends loopback (the daemon's WebSocket) around the proxy.
extension/src/content/picker.ts:  list: "Hasat · click one item of the list · Esc to cancel",
daemon/test/skill.test.ts:  expect(md()).toMatch(/^---\nname: hasat\ndescription: [^\n]{40,1024}\n---\n/);
skill/SKILL.md:             name: hasat
skill/SKILL.md:             | `No Chrome with the Hasat extension is connected` | …
skill/SKILL.md:             | `Hasat daemon did not start on port` | …
```

- [ ] **Step 2: MCP server name** — in `daemon/src/mcp.ts` replace

```ts
  const server = new McpServer({ name: "scraper61", version: "1.0.0" });
```

with

```ts
  const server = new McpServer({ name: "hasat", version: "1.0.0" });
```

- [ ] **Step 3: Sitemap user agent** — in `daemon/src/sitemap.ts` replace `headers: { "user-agent": "scraper61" }` with `headers: { "user-agent": "hasat" }` (one occurrence, line 50).

- [ ] **Step 4: e2e assertion for the server name** — in `daemon/e2e/mcp.e2e.test.ts` replace

```ts
  it("exposes the tools", async () => {
    const { tools } = await client.listTools();
```

with

```ts
  it("exposes the tools", async () => {
    expect(client.getServerVersion()?.name).toBe("hasat");
    const { tools } = await client.listTools();
```

(This runs with the e2e suite in Task 9.)

- [ ] **Step 5: Verify what is left is only the identifiers later tasks handle**

Run: `git grep -n -i scraper61 -- daemon extension shared skill | grep -v -E 'SCRAPER61_|scraper61/recipe|x-scraper61-' | cut -d: -f1,2`
Expected exactly:

```
daemon/e2e/native.e2e.test.ts:13
daemon/src/daemon.ts:15
daemon/test/native.test.ts:72
daemon/test/native.test.ts:152
extension/src/content/index.ts:20
extension/src/content/index.ts:149
extension/src/content/index.ts:150
extension/src/content/netrelay.ts:6
extension/src/content/netrelay.ts:7
extension/src/core/nethook.ts:2
extension/src/db.ts:21
extension/src/sw/index.ts:18
extension/src/ui/sidepanel/ModeTools.tsx:185
extension/static/manifest.json:3
extension/static/manifest.json:13
extension/test/bridge.test.ts:145
extension/test/db.test.ts:63
shared/src/protocol.ts:9
```

- [ ] **Step 6: Gates**

Run: `npm test && npm run typecheck && npm run build`
Expected: `Tests  381 passed (381)` (the api, sinks and skill tests were updated by the same rules), typecheck silent, build `⚡ Done` ×3.

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "refactor: say Hasat in daemon, CLI, MCP, extension and skill texts" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

Expected: `34 files changed, 78 insertions(+), 77 deletions(-)`.

---

### Task 3: Extension identity — name "Hasat", localized description, runtime tags

**Files:**
- Modify: `extension/test/identity.test.ts`, `extension/static/manifest.json`, `extension/src/content/index.ts`, `extension/src/content/netrelay.ts`, `extension/src/core/nethook.ts`, `extension/src/ui/sidepanel/ModeTools.tsx`
- Create: `extension/static/_locales/en/messages.json`, `extension/static/_locales/tr/messages.json`

- [ ] **Step 1: Write the failing test** — in `extension/test/identity.test.ts` replace

```ts
const manifest = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../static/manifest.json"), "utf8"));

describe("extension identity", () => {
```

with

```ts
const STATIC = join(dirname(fileURLToPath(import.meta.url)), "../static");
const manifest = JSON.parse(readFileSync(join(STATIC, "manifest.json"), "utf8"));

describe("extension identity", () => {
  it("is named Hasat; the description is localized (en default, tr)", () => {
    expect(manifest.name).toBe("Hasat");
    expect(manifest.action.default_title).toBe("Hasat");
    expect(manifest.default_locale).toBe("en");
    expect(manifest.description).toBe("__MSG_extDescription__");
    for (const lang of ["en", "tr"]) {
      const messages = JSON.parse(readFileSync(join(STATIC, "_locales", lang, "messages.json"), "utf8"));
      expect(messages.extDescription.message, lang).toMatch(/\S{3}/);
    }
  });
```

- [ ] **Step 2: Run it to see it fail**

Run: `npx vitest run extension/test/identity.test.ts`
Expected: 1 failed, 3 passed — `AssertionError: expected 'scraper61' to be 'Hasat'`.

- [ ] **Step 3: Manifest** — in `extension/static/manifest.json` replace

```json
  "name": "scraper61",
  "version": "1.0.0",
  "description": "Open-source, local-first web scraper.",
```

with

```json
  "name": "Hasat",
  "version": "1.0.0",
  "description": "__MSG_extDescription__",
  "default_locale": "en",
```

and replace `"action": { "default_title": "scraper61" }` with `"action": { "default_title": "Hasat" }`. Leave `key` untouched: it fixes the extension ID, so `chrome.storage` and IndexedDB survive.

- [ ] **Step 4: Create `extension/static/_locales/en/messages.json`**

```json
{
  "extDescription": {
    "message": "Open-source, local-first web scraper.",
    "description": "Extension description shown in chrome://extensions and the Chrome Web Store."
  }
}
```

- [ ] **Step 5: Create `extension/static/_locales/tr/messages.json`**

```json
{
  "extDescription": {
    "message": "Açık kaynaklı, verisini yerelde tutan web kazıyıcı.",
    "description": "Extension description shown in chrome://extensions and the Chrome Web Store."
  }
}
```

`extension/build.mjs` copies `static/` recursively into `dist/`, so `dist/_locales/{en,tr}/messages.json` ship without build changes.

- [ ] **Step 6: Runtime tags and the images folder prefix** (nothing is stored under these names)

```bash
perl -pi -e 's/__scraper61/__hasat/g' extension/src/content/index.ts extension/src/content/netrelay.ts extension/src/core/nethook.ts
perl -pi -e 's/`scraper61-\$\{host\(page\)/`hasat-\${host(page)/' extension/src/ui/sidepanel/ModeTools.tsx
```

Result: `window.__hasat` (content/index.ts lines 20, 149, 150), `w.__hasatrelay` (netrelay.ts 6, 7), `export const NET_TAG = "__hasatnet";` (nethook.ts 2), and in ModeTools.tsx line 185 ``const folder = `hasat-${host(page) || "images"}-…``.

- [ ] **Step 7: Run the tests and gates**

Run: `npx vitest run extension/test/identity.test.ts` → 4 passed.
Run: `npm test && npm run typecheck && npm run build && ls extension/dist/_locales/en extension/dist/_locales/tr`
Expected: `Tests  382 passed (382)`, typecheck silent, build OK, both `messages.json` listed.

- [ ] **Step 8: Commit**

```bash
git add -A
git commit -m "feat(extension): name the extension Hasat, localize its description (en, tr)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: `HASAT_*` env with `SCRAPER61_*` fallback; `~/.scraper61` → `~/.hasat` and `scraper61.db` → `hasat.db`

Behaviour (spec §3.1, §3.2):
- `env(name)` = `HASAT_<name>` ?? `SCRAPER61_<name>`, for `HOME`, `PORT`, `EXTENSION`, `HEADLESS_IDLE_MS`.
- No explicit home → default `~/.hasat`; before creating it: if `~/.hasat` does not exist and `~/.scraper61` does, rename the directory (one atomic rename on the same filesystem). Then, if `scraper61.db` exists in it and `hasat.db` does not, rename `-wal`, `-shm`, then the db itself (the store runs in WAL mode: renaming only the main file would drop un-checkpointed writes; the main file goes last so an interrupted rename is finished at the next start). A rename that loses a race to another process doing the same move is accepted.
- Explicit home (`HASAT_HOME` or `SCRAPER61_HOME`) → used as is: nothing is moved or renamed, and `dbFile()` keeps using a `scraper61.db` found there when there is no `hasat.db` (so an explicit legacy home does not silently start with an empty database).

**Files:**
- Modify: `daemon/test/config.test.ts`, `daemon/src/config.ts`, `daemon/src/daemon.ts`, `daemon/src/headless.ts`, `daemon/e2e/mcp.e2e.test.ts`, `daemon/parity/webscraper.parity.test.ts`

- [ ] **Step 1: Write the failing tests** — in `daemon/test/config.test.ts` replace everything from line 1 through the end of `describe("loadConfig", …)` (the line `});` before `describe("loadFileConfig"`) with the block below. `describe("loadFileConfig", …)` stays as is.

```ts
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dbFile, loadConfig, loadFileConfig } from "../src/config";

const HOME = process.env.HOME;
// every test gets a fake user home: neither this code nor the code before it may ever touch the real ~/.scraper61 or ~/.hasat
beforeEach(() => {
  process.env.HOME = mkdtempSync(join(tmpdir(), "s61-home-"));
});
afterEach(() => {
  for (const k of ["HASAT_HOME", "HASAT_PORT", "SCRAPER61_HOME", "SCRAPER61_PORT"]) delete process.env[k];
  process.env.HOME = HOME;
});

describe("loadConfig", () => {
  it("creates a 64-hex token with mode 0600 and keeps it", () => {
    process.env.HASAT_HOME = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    const a = loadConfig();
    expect(a.token).toMatch(/^[a-f0-9]{64}$/);
    expect(statSync(join(a.home, "token")).mode & 0o777).toBe(0o600);
    expect(loadConfig().token).toBe(a.token);
  });

  it("keeps an existing token and tightens its mode to 0600", () => {
    const home = (process.env.HASAT_HOME = mkdtempSync(join(tmpdir(), "s61-cfg-")));
    writeFileSync(join(home, "token"), "cd".repeat(32), { mode: 0o644 });
    expect(loadConfig().token).toBe("cd".repeat(32));
    expect(statSync(join(home, "token")).mode & 0o777).toBe(0o600);
  });

  it("resolves a relative HASAT_HOME to an absolute path", () => {
    const home = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    process.env.HASAT_HOME = relative(process.cwd(), home);
    expect(loadConfig().home).toBe(home);
  });

  it("reads the port from HASAT_PORT, default 7878", () => {
    process.env.HASAT_HOME = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    expect(loadConfig().port).toBe(7878);
    process.env.HASAT_PORT = "17999";
    expect(loadConfig().port).toBe(17999);
  });

  it("still reads SCRAPER61_HOME / SCRAPER61_PORT when the HASAT_ name is unset; HASAT_ wins", () => {
    const legacy = (process.env.SCRAPER61_HOME = mkdtempSync(join(tmpdir(), "s61-cfg-")));
    process.env.SCRAPER61_PORT = "17998";
    expect(loadConfig()).toMatchObject({ home: legacy, port: 17998 });
    const home = (process.env.HASAT_HOME = mkdtempSync(join(tmpdir(), "s61-cfg-")));
    process.env.HASAT_PORT = "17997";
    expect(loadConfig()).toMatchObject({ home, port: 17997 });
  });
});

describe("migration from scraper61", () => {
  /** A fake user home holding a scraper61 data dir. */
  function oldHome() {
    const user = process.env.HOME as string;
    const old = join(user, ".scraper61");
    mkdirSync(join(old, "headless-profile"), { recursive: true });
    writeFileSync(join(old, "token"), "ef".repeat(32), { mode: 0o600 });
    for (const f of ["scraper61.db", "scraper61.db-wal", "headless-profile/Local State"]) writeFileSync(join(old, f), f);
    return { user, old, hasat: join(user, ".hasat") };
  }

  it("moves ~/.scraper61 to ~/.hasat once, and scraper61.db (with its WAL) to hasat.db", () => {
    const { old, hasat } = oldHome();
    const cfg = loadConfig();
    expect(cfg).toMatchObject({ home: hasat, token: "ef".repeat(32) });
    expect(existsSync(old)).toBe(false);
    expect(readFileSync(join(hasat, "hasat.db"), "utf8")).toBe("scraper61.db");
    expect(readFileSync(join(hasat, "hasat.db-wal"), "utf8")).toBe("scraper61.db-wal");
    expect(existsSync(join(hasat, "scraper61.db"))).toBe(false);
    expect(readFileSync(join(hasat, "headless-profile/Local State"), "utf8")).toBe("headless-profile/Local State");
    expect(loadConfig().token).toBe("ef".repeat(32));
  });

  it("finishes a db rename that was interrupted after the directory move", () => {
    const user = process.env.HOME as string;
    mkdirSync(join(user, ".hasat"));
    writeFileSync(join(user, ".hasat", "scraper61.db"), "db");
    loadConfig();
    expect(readFileSync(join(user, ".hasat", "hasat.db"), "utf8")).toBe("db");
    expect(existsSync(join(user, ".hasat", "scraper61.db"))).toBe(false);
  });

  it("leaves ~/.scraper61 alone when ~/.hasat already exists", () => {
    const { old, hasat } = oldHome();
    mkdirSync(hasat);
    expect(loadConfig().home).toBe(hasat);
    expect(existsSync(join(old, "scraper61.db"))).toBe(true);
    expect(existsSync(join(hasat, "hasat.db"))).toBe(false);
  });

  it("an explicit HASAT_HOME or SCRAPER61_HOME is used as is: nothing is moved or renamed", () => {
    const { old, hasat } = oldHome();
    process.env.SCRAPER61_HOME = old;
    expect(loadConfig().home).toBe(old);
    process.env.HASAT_HOME = old;
    expect(loadConfig().home).toBe(old);
    expect(existsSync(join(old, "scraper61.db"))).toBe(true);
    expect(existsSync(hasat)).toBe(false);
  });
});

describe("dbFile", () => {
  it("is hasat.db; a home that holds only a scraper61.db (explicit, not migrated) keeps using it", () => {
    const home = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    expect(dbFile(home)).toBe(join(home, "hasat.db"));
    writeFileSync(join(home, "scraper61.db"), "");
    expect(dbFile(home)).toBe(join(home, "scraper61.db"));
    writeFileSync(join(home, "hasat.db"), "");
    expect(dbFile(home)).toBe(join(home, "hasat.db"));
  });
});
```

- [ ] **Step 2: Run them to see them fail (safely)**

Run: `ls -d ~/.hasat 2>/dev/null; npx vitest run daemon/test/config.test.ts; ls -d ~/.hasat 2>/dev/null`
Expected: 8 failed, 5 passed (e.g. `expected '…' to be 'cdcd…'`, `expected 7878 to be 17999`, `dbFile is not a function`); no `~/.hasat` printed before or after — the fake `HOME` keeps the old code away from your real data.

- [ ] **Step 3: Implement in `daemon/src/config.ts`** — replace the fs import

```ts
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
```

with

```ts
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
```

then replace

```ts
/** ~/.hasat (override: SCRAPER61_HOME), token file 0600, port (SCRAPER61_PORT), built extension (SCRAPER61_EXTENSION). */
export function loadConfig(): Config {
  const home = resolve(process.env.SCRAPER61_HOME ?? join(homedir(), ".scraper61")); // absolute: install-native pins it
  mkdirSync(home, { recursive: true, mode: 0o700 });
```

with

```ts
/** HASAT_<name>, else the pre-rename SCRAPER61_<name> (still read until a later release drops it). */
export const env = (name: string): string | undefined => process.env[`HASAT_${name}`] ?? process.env[`SCRAPER61_${name}`];

/** renameSync that accepts losing the race to another process doing the same move. */
function move(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch (e) {
    if (existsSync(from) || !existsSync(to)) throw e;
  }
}

/** One-time move of the default home from scraper61: ~/.scraper61 → ~/.hasat (one atomic rename), scraper61.db (+ WAL files) → hasat.db. */
function migrateDefaultHome(home: string): void {
  const legacy = join(homedir(), ".scraper61");
  if (!existsSync(home) && existsSync(legacy)) move(legacy, home);
  const [from, to] = [join(home, "scraper61.db"), join(home, "hasat.db")];
  // the db itself last: an interrupted rename is finished by the next start
  if (existsSync(from) && !existsSync(to)) for (const s of ["-wal", "-shm", ""]) if (existsSync(from + s)) move(from + s, to + s);
}

/** The SQLite file: hasat.db. An explicit home is used as is, so one that holds only a scraper61.db keeps using that. */
export function dbFile(home: string): string {
  const legacy = join(home, "scraper61.db");
  return !existsSync(join(home, "hasat.db")) && existsSync(legacy) ? legacy : join(home, "hasat.db");
}

/** ~/.hasat (override: HASAT_HOME), token file 0600, port (HASAT_PORT), built extension (HASAT_EXTENSION); see env() for the old names. */
export function loadConfig(): Config {
  const explicit = env("HOME");
  const home = resolve(explicit ?? join(homedir(), ".hasat")); // absolute: install-native pins it
  if (explicit === undefined) migrateDefaultHome(home);
  mkdirSync(home, { recursive: true, mode: 0o700 });
```

and replace

```ts
  const port = Number(process.env.SCRAPER61_PORT) || DEFAULT_PORT;
  // bundled at daemon/dist/cli.mjs → repo/extension/dist
  const extensionDir = process.env.SCRAPER61_EXTENSION ?? fileURLToPath(new URL("../../extension/dist", import.meta.url));
```

with

```ts
  const port = Number(env("PORT")) || DEFAULT_PORT;
  // bundled at daemon/dist/cli.mjs → repo/extension/dist
  const extensionDir = env("EXTENSION") ?? fileURLToPath(new URL("../../extension/dist", import.meta.url));
```

- [ ] **Step 4: Run the config tests**

Run: `npx vitest run daemon/test/config.test.ts`
Expected: 13 passed.

- [ ] **Step 5: The daemon opens `dbFile()`** — in `daemon/src/daemon.ts` replace

```ts
import { join } from "node:path";
import { runScheduled, type Deps } from "./api";
import { loadFileConfig, type Config } from "./config";
```

with

```ts
import { runScheduled, type Deps } from "./api";
import { dbFile, loadFileConfig, type Config } from "./config";
```

and replace `const store = openStore(join(cfg.home, "scraper61.db"));` with `const store = openStore(dbFile(cfg.home));`.

- [ ] **Step 6: Headless idle timeout via `env()`** — in `daemon/src/headless.ts` replace `import type { Config } from "./config";` with `import { env, type Config } from "./config";` and replace `const idleMs = Number(process.env.SCRAPER61_HEADLESS_IDLE_MS) || 5 * 60_000;` with `const idleMs = Number(env("HEADLESS_IDLE_MS")) || 5 * 60_000;`.

- [ ] **Step 7: e2e and parity harnesses use the new names**

```bash
perl -pi -e 's/SCRAPER61_HOME: home/HASAT_HOME: home/; s/SCRAPER61_PORT: String\(port\)/HASAT_PORT: String(port)/' daemon/e2e/mcp.e2e.test.ts daemon/parity/webscraper.parity.test.ts
```

Result: `HASAT_HOME: home,` / `HASAT_PORT: String(port),` in `mcp.e2e.test.ts` lines 48–49, and `env: { ...process.env, HASAT_HOME: home, HASAT_PORT: String(port) }` in the parity test.

- [ ] **Step 8: Gates**

Run: `npm test && npm run typecheck && npm run build`
Expected: `Tests  388 passed (388)`, typecheck silent, build OK.

- [ ] **Step 9: Commit**

```bash
git add -A
git commit -m "feat(daemon): HASAT_* env with SCRAPER61_* fallback; migrate ~/.scraper61 to ~/.hasat and scraper61.db to hasat.db" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Recipe kind `hasat/recipe`; import and stored recipes accept `scraper61/recipe`

**Files:**
- Modify: `daemon/test/{api,recipe,scheduler,store,skill}.test.ts`, `shared/src/recipe.ts`, `daemon/src/recipe.ts`, `daemon/src/api.ts`, `daemon/src/store.ts`, `daemon/src/mcp.ts`, `extension/src/ui/sidepanel/SaveRecipe.tsx`, `skill/recipes/{contacts-crawl,details-chain,infinite-scroll,paginated-list,shopify-catalogue}.recipe.json`

- [ ] **Step 1: Tests expect the new kind**

```bash
perl -pi -e 's#kind: "scraper61/recipe"#kind: "hasat/recipe"#g; s#toBe\("scraper61/recipe"\)#toBe("hasat/recipe")#g' daemon/test/api.test.ts daemon/test/recipe.test.ts daemon/test/scheduler.test.ts daemon/test/store.test.ts daemon/test/skill.test.ts
```

- [ ] **Step 2: Test that import still takes the old kind** — in `daemon/test/api.test.ts` (test "import_recipe saves our format and converts legacy files") replace

```ts
    expect(importRecipe(d, { json: JSON.stringify({ kind: "hasat/recipe", schemaVersion: 1, ...listRecipe }) }).recipe).toMatchObject({ name: "Laptops", item: "div.card" });
    const legacy = {
```

with

```ts
    expect(importRecipe(d, { json: JSON.stringify({ kind: "hasat/recipe", schemaVersion: 1, ...listRecipe }) }).recipe).toMatchObject({ name: "Laptops", item: "div.card" });
    // files saved before the rename to Hasat
    expect(importRecipe(d, { json: { kind: "scraper61/recipe", schemaVersion: 1, ...listRecipe, name: "Old kind" } }).recipe).toMatchObject({ kind: "hasat/recipe", name: "Old kind" });
    const legacy = {
```

and in the same test replace

```ts
    expect(() => importRecipe(d, { json: { kind: "other" } })).toThrow(/not a recipe/);
    expect(listRecipes(d, {}).recipes).toHaveLength(2);
```

with

```ts
    expect(() => importRecipe(d, { json: { kind: "other" } })).toThrow(/not a recipe/);
    expect(listRecipes(d, {}).recipes).toHaveLength(3);
```

- [ ] **Step 3: Test the rewrite of stored recipes** — in `daemon/test/store.test.ts` insert before `  it("adds the recipe columns to a Phase-2 database", () => {`:

```ts
  it("rewrites recipes saved as scraper61/recipe to hasat/recipe when it opens", () => {
    const f = file();
    const r = { kind: "hasat/recipe", schemaVersion: 1, id: "rcp1", name: "A", mode: "list", start: { urls: ["https://a.test"] }, options: DEFAULT_OPTIONS } as Recipe;
    const s = openStore(f);
    s.saveRecipe({ ...r, kind: "scraper61/recipe" } as unknown as Recipe);
    s.saveRecipe({ ...r, id: "rcp2" });
    s.close();
    const s2 = openStore(f);
    expect(s2.getRecipe("rcp1")).toEqual(r);
    expect(s2.getRecipe("rcp2")).toEqual({ ...r, id: "rcp2" });
    s2.close();
  });

```

- [ ] **Step 4: Run them to see them fail**

Run: `npx vitest run daemon/test`
Expected: 10 failed — `recipeSchema > fills kind, version and run options`, `store > rewrites recipes saved as scraper61/recipe…`, the 5 `skill example recipes > … is a valid Hasat recipe…`, and `recipes > save_recipe assigns an id…`, `recipes > import_recipe saves our format…`, `recipes > import_recipe saves a schedule disabled…`.

- [ ] **Step 5: Rename the kind in the type, the schema, the side panel, the skill recipes and the MCP description**

```bash
perl -pi -e 's#  kind: "scraper61/recipe";#  kind: "hasat/recipe";#' shared/src/recipe.ts
perl -pi -e 's#kind: z\.literal\("scraper61/recipe"\)\.default\("scraper61/recipe"\),#kind: z.literal("hasat/recipe").default("hasat/recipe"),#' daemon/src/recipe.ts
perl -pi -e 's#      kind: "scraper61/recipe",#      kind: "hasat/recipe",#' extension/src/ui/sidepanel/SaveRecipe.tsx
perl -pi -e 's#^  "kind": "scraper61/recipe",$#  "kind": "hasat/recipe",#' skill/recipes/*.recipe.json
perl -pi -e 's#save it: Hasat \(kind "scraper61/recipe"\) or#save it: Hasat (kind "hasat/recipe", or "scraper61/recipe" from before the rename) or#' daemon/src/mcp.ts
```

- [ ] **Step 6: `import_recipe` accepts both kinds** — in `daemon/src/api.ts` (`importRecipe`) replace

```ts
  } else if (j?.kind !== "scraper61/recipe") throw new Error('not a recipe: kind must be "scraper61/recipe" or "ultimate-web-scraper/recipe"');
```

with

```ts
  } else if (j?.kind === "scraper61/recipe") input = { ...j, kind: "hasat/recipe" }; // a file saved before the rename to Hasat
  else if (j?.kind !== "hasat/recipe") throw new Error('not a recipe: kind must be "hasat/recipe" (or the older "scraper61/recipe") or "ultimate-web-scraper/recipe"');
```

- [ ] **Step 7: The store rewrites old kinds when it opens** — in `daemon/src/store.ts` replace

```ts
  if (!cols.includes("sink_errors")) db.exec("ALTER TABLE runs ADD COLUMN sink_errors TEXT");
```

with

```ts
  if (!cols.includes("sink_errors")) db.exec("ALTER TABLE runs ADD COLUMN sink_errors TEXT");
  // recipes saved before the rename to Hasat
  db.exec(`UPDATE recipes SET data = json_set(data, '$.kind', 'hasat/recipe') WHERE json_extract(data, '$.kind') = 'scraper61/recipe'`);
```

- [ ] **Step 8: Gates**

Run: `npm test && npm run typecheck && npm run build`
Expected: `Tests  389 passed (389)`, typecheck silent (the shared `Recipe` type now requires `"hasat/recipe"`, so a missed producer would fail here), build OK.

Run: `git grep -n "scraper61/recipe" -- . ':!docs' | cut -d: -f1,2`
Expected exactly: `daemon/src/api.ts:296`, `daemon/src/api.ts:297`, `daemon/src/mcp.ts:81`, `daemon/src/store.ts:35`, `daemon/test/api.test.ts:165`, `daemon/test/store.test.ts:66`, `daemon/test/store.test.ts:70`.

- [ ] **Step 9: Commit**

```bash
git add -A
git commit -m "feat: recipe kind hasat/recipe; import and stored recipes accept scraper61/recipe" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Webhook headers `x-hasat-timestamp` / `x-hasat-signature`

**Files:**
- Modify: `daemon/test/sinks.test.ts`, `daemon/e2e/mcp.e2e.test.ts`, `daemon/src/sinks.ts`

- [ ] **Step 1: Tests expect the new header names**

```bash
perl -pi -e 's/x-scraper61-(timestamp|signature)/x-hasat-$1/g' daemon/test/sinks.test.ts daemon/e2e/mcp.e2e.test.ts
```

(`sinks.test.ts` lines 75, 77 now read `g.headers["x-hasat-timestamp"]` / `g.headers["x-hasat-signature"]`, and `mcp.e2e.test.ts` lines 214, 216 `hook.headers["x-hasat-timestamp"]` / `hook.headers["x-hasat-signature"]`.)

- [ ] **Step 2: Run to see it fail**

Run: `npx vitest run daemon/test/sinks.test.ts`
Expected: 1 failed (`webhook sink > posts batches of ≤500 rows signed with HMAC-SHA256…`), 15 passed.

- [ ] **Step 3: Implement**

```bash
perl -pi -e 's/x-scraper61-(timestamp|signature)/x-hasat-$1/g' daemon/src/sinks.ts
```

`toWebhook` now sends `{ "content-type": "application/json", "x-hasat-timestamp": ts }` and sets `headers["x-hasat-signature"]`; its doc comment names the new headers.

- [ ] **Step 4: Run the test and the gates**

Run: `npx vitest run daemon/test/sinks.test.ts` → 16 passed.
Run: `npm test && npm run typecheck && npm run build` → `Tests  389 passed (389)`, typecheck silent, build OK.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(daemon): webhook headers x-hasat-timestamp and x-hasat-signature" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Native host `io.hasat.daemon`; `install-native` removes our old `io.scraper61.daemon`

Old manifests (`<browser dir>/NativeMessagingHosts/io.scraper61.daemon.json`) are removed only when their `path` is our wrapper: `~/.scraper61/native-host` (before the data dir moved), `~/.hasat/native-host` (the same file after the move) or the wrapper of the current, possibly explicit, home. Another install's manifest is left alone. The new wrapper pins `HASAT_HOME` / `HASAT_PORT` (it overwrites the migrated `~/.hasat/native-host`, which still exported the old names).

**Files:**
- Modify: `daemon/test/native.test.ts`, `daemon/e2e/native.e2e.test.ts`, `extension/test/bridge.test.ts`, `shared/src/protocol.ts`, `daemon/src/native.ts`, `daemon/src/cli.ts`

- [ ] **Step 1: Tests follow the new names**

```bash
perl -pi -e 's/const scraperHome = join\(homeDir, "\.scraper61"\);/const scraperHome = join(homeDir, ".hasat");/; s/export SCRAPER61_(HOME|PORT)=/export HASAT_$1=/g; s#path: "/elsewhere/\.scraper61/native-host"#path: "/elsewhere/.hasat/native-host"#; s/home: process\.env\.SCRAPER61_HOME, got/home: process.env.HASAT_HOME, got/' daemon/test/native.test.ts
perl -pi -e 's/const home = join\(homeDir, "\.scraper61"\);/const home = join(homeDir, ".hasat");/' daemon/e2e/native.e2e.test.ts
perl -pi -e 's/"io\.scraper61\.daemon"/"io.hasat.daemon"/' extension/test/bridge.test.ts
perl -0pi -e 's/import \{ join, relative \} from "node:path";/import { dirname, join, relative } from "node:path";/; s/import \{ encodeMessage, installNative, readMessage, runNativeHost, stableNodePath, uninstallNative \} from "..\/src\/native";/import { encodeMessage, installNative, readMessage, removeLegacyNative, runNativeHost, stableNodePath, uninstallNative } from "..\/src\/native";/' daemon/test/native.test.ts
```

- [ ] **Step 2: Test the cleanup of the old host** — in `daemon/test/native.test.ts` insert before `  it("no browser installed: says which dirs it checked", () => {`:

```ts
  it("removeLegacyNative removes the io.scraper61.daemon manifests that point at our old or migrated wrapper, nothing else", () => {
    const { base, opts } = setup("darwin", ["Google/Chrome", "Chromium", "Microsoft Edge", "BraveSoftware/Brave-Browser"]);
    const legacy = (b: string) => join(base, b, "NativeMessagingHosts", "io.scraper61.daemon.json");
    const write = (b: string, path: string) => {
      mkdirSync(dirname(legacy(b)), { recursive: true });
      writeFileSync(legacy(b), JSON.stringify({ name: "io.scraper61.daemon", path }));
    };
    write("Google/Chrome", join(opts.homeDir, ".scraper61", "native-host")); // before the data dir moved
    write("Chromium", join(opts.homeDir, ".hasat", "native-host")); // the same wrapper after the move
    write("Microsoft Edge", "/elsewhere/.scraper61/native-host"); // another install
    write("BraveSoftware/Brave-Browser", "/custom/home/native-host"); // an explicit SCRAPER61_HOME
    expect(removeLegacyNative(opts).sort()).toEqual([legacy("Chromium"), legacy("Google/Chrome")].sort());
    expect(existsSync(legacy("Microsoft Edge"))).toBe(true);
    expect(removeLegacyNative({ ...opts, scraperHome: "/custom/home" })).toEqual([legacy("BraveSoftware/Brave-Browser")]);
    expect(removeLegacyNative(opts)).toEqual([]);
    expect(existsSync(legacy("Microsoft Edge"))).toBe(true);
  });

```

- [ ] **Step 3: Run to see them fail**

Run: `npx vitest run daemon/test/native.test.ts extension/test/bridge.test.ts`
Expected: 5 failed — `native pairing > unpaired: asks the host once per worker start…` (bridge), `darwin: writes the wrapper…`, `linux: uses ~/.config…`, `removeLegacyNative removes…`, `the installed wrapper runs node with the cli…`.

- [ ] **Step 4: Host name and wrapper env**

```bash
perl -pi -e 's/export const NATIVE_HOST = "io\.scraper61\.daemon";/export const NATIVE_HOST = "io.hasat.daemon";/' shared/src/protocol.ts
perl -pi -e 's/const env = `export SCRAPER61_HOME=\$\{sq\(home\)\}\\nexport SCRAPER61_PORT=/const env = `export HASAT_HOME=\${sq(home)}\\nexport HASAT_PORT=/' daemon/src/native.ts
```

Result in `daemon/src/native.ts`: ``const env = `export HASAT_HOME=${sq(home)}\nexport HASAT_PORT=${sq(String(o.port))}\n`;``

- [ ] **Step 5: Manifest helpers** — in `daemon/src/native.ts` replace

```ts
const manifestPath = (dir: string) => join(dir, "NativeMessagingHosts", `${NATIVE_HOST}.json`);
const wrapperPath = (o: NativeOpts) => join(resolve(o.scraperHome), "native-host"); // Chrome needs an absolute manifest `path`
```

with

```ts
const manifestPath = (dir: string, host = NATIVE_HOST) => join(dir, "NativeMessagingHosts", `${host}.json`);
const wrapperPath = (o: NativeOpts) => join(resolve(o.scraperHome), "native-host"); // Chrome needs an absolute manifest `path`
/** The `path` a host manifest points at; undefined when it is not readable JSON. */
const manifestTarget = (f: string): unknown => {
  try {
    return (JSON.parse(readFileSync(f, "utf8")) as { path?: unknown }).path;
  } catch {
    return undefined;
  }
};
```

- [ ] **Step 6: `uninstallNative` uses the helper; add `removeLegacyNative`** — in `daemon/src/native.ts` replace

```ts
export function uninstallNative(o: NativeOpts): { removed: string[]; kept: string[] } {
  const wrapper = wrapperPath(o);
  const ours = (f: string) => {
    try {
      return (JSON.parse(readFileSync(f, "utf8")) as { path?: unknown }).path === wrapper;
    } catch {
      return false;
    }
  };
  const manifests = browserDirs(o).map(manifestPath).filter((f) => existsSync(f));
  const removed = [...manifests.filter(ours), ...(existsSync(wrapper) ? [wrapper] : [])];
  for (const f of removed) rmSync(f);
  return { removed, kept: manifests.filter((f) => !removed.includes(f)) };
}
```

with

```ts
export function uninstallNative(o: NativeOpts): { removed: string[]; kept: string[] } {
  const wrapper = wrapperPath(o);
  const manifests = browserDirs(o)
    .map((d) => manifestPath(d))
    .filter((f) => existsSync(f));
  const removed = [...manifests.filter((f) => manifestTarget(f) === wrapper), ...(existsSync(wrapper) ? [wrapper] : [])];
  for (const f of removed) rmSync(f);
  return { removed, kept: manifests.filter((f) => !removed.includes(f)) };
}

/**
 * Removes the pre-rename host (io.scraper61.daemon) of this install: its manifests whose `path` is our wrapper before the
 * data dir moved (~/.scraper61/native-host), after it (~/.hasat/native-host) or in an explicit home. Returns the files removed.
 */
export function removeLegacyNative(o: NativeOpts): string[] {
  const ours = [wrapperPath(o), join(o.homeDir, ".scraper61", "native-host"), join(o.homeDir, ".hasat", "native-host")];
  const removed = browserDirs(o)
    .map((d) => manifestPath(d, "io.scraper61.daemon"))
    .filter((f) => ours.includes(manifestTarget(f) as string));
  for (const f of removed) rmSync(f);
  return removed;
}
```

(`.map((d) => manifestPath(d))`, not `.map(manifestPath)`: `map` would pass the index as `host`.)

- [ ] **Step 7: `install-native` cleans up first and prints the new env names** — in `daemon/src/cli.ts` replace

```ts
import { installNative, runNativeHost, stableNodePath, uninstallNative } from "./native";
```

with

```ts
import { installNative, removeLegacyNative, runNativeHost, stableNodePath, uninstallNative } from "./native";
```

and replace

```ts
      for (const f of installNative(o)) console.log(f);
      console.log(`Pinned SCRAPER61_HOME=${cfg.home} SCRAPER61_PORT=${cfg.port} — run install-native with the same SCRAPER61_HOME/SCRAPER61_PORT your daemon / MCP config uses.`);
```

with

```ts
      for (const f of removeLegacyNative(o)) console.log(`removed ${f} (the old scraper61 host)`);
      for (const f of installNative(o)) console.log(f);
      console.log(`Pinned HASAT_HOME=${cfg.home} HASAT_PORT=${cfg.port} — run install-native with the same HASAT_HOME/HASAT_PORT your daemon / MCP config uses.`);
```

- [ ] **Step 8: Run the tests, the gates and the native e2e**

Run: `npx vitest run daemon/test/native.test.ts extension/test/bridge.test.ts` → all pass.
Run: `npm test && npm run typecheck && npm run build` → `Tests  390 passed (390)`, typecheck silent, build OK.
Run: `npx vitest run -c vitest.e2e.config.ts daemon/e2e/native.e2e.test.ts` → `✓ install-native wrapper + built cli answer a framed pair request with the token and port` (temp dirs only; never your browser or home).

- [ ] **Step 9: Commit**

```bash
git add -A
git commit -m "feat(native): host io.hasat.daemon; install-native removes our old io.scraper61.daemon manifests" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: README (with "Coming from scraper61"), LICENSE, historical note, keep-comments

**Files:**
- Modify: `README.md`, `LICENSE`, `docs/superpowers/specs/2026-10-19-scraper61-design.md`, `extension/src/db.ts`, `extension/src/sw/index.ts`

- [ ] **Step 1: Rename in README and LICENSE**

```bash
perl -pi -e '
  s#~/\.scraper61#~/.hasat#g;
  s/x-scraper61-/x-hasat-/g;
  s/SCRAPER61_(HOME|PORT)/HASAT_$1/g;
  s/mcp add scraper61 /mcp add hasat /g;
  s#/path/to/scraper61/#/path/to/hasat/#g;
  s#skills/scraper61#skills/hasat#g;
  s/(?<![\w.\/\@-])scraper61(?![\w\/."-])/Hasat/g' README.md LICENSE
```

Result: `# Hasat`, `claude mcp add hasat -- node /absolute/path/to/hasat/daemon/dist/cli.mjs mcp`, `rm -rf ~/.claude/skills/hasat && cp -R skill ~/.claude/skills/hasat`, `~/.hasat/…` paths, `x-hasat-timestamp` / `x-hasat-signature`, `HASAT_HOME` / `HASAT_PORT` in the install-native paragraph, `| Hasat (headless) |` in the parity table; `LICENSE` reads `Copyright (c) 2026 Hasat contributors`. Left as is: the links to `2026-10-19-scraper61-design.md` and `2026-10-19-scraper61-phase1.md` (file names of historical documents).

- [ ] **Step 2: Spec links and the "Coming from scraper61" block** — in `README.md` replace

```markdown
and an agent skill that tells them how (see [the design spec](docs/superpowers/specs/2026-10-19-scraper61-design.md)).

No account, no limits, no telemetry. Runs started in the side panel are stored in your browser's IndexedDB; runs started over MCP or from recipes are stored in `~/.hasat` (SQLite).
```

with

````markdown
and an agent skill that tells them how (see [the design spec](docs/superpowers/specs/2026-10-19-scraper61-design.md) and [the Hasat redesign](docs/superpowers/specs/2026-10-19-hasat-redesign-design.md)).

No account, no limits, no telemetry. Runs started in the side panel are stored in your browser's IndexedDB; runs started over MCP or from recipes are stored in `~/.hasat` (SQLite).

## Coming from scraper61

Hasat is the new name of scraper61. Your data moves by itself: the first `node daemon/dist/cli.mjs …` command (the MCP server included) renames `~/.scraper61` to `~/.hasat` and `scraper61.db` to `hasat.db` in it. A home set with `HASAT_HOME` (or the old `SCRAPER61_HOME`) is used as is and never moved. The extension keeps its ID, so the side panel's runs, settings and pairing stay. Once, in this folder:

```bash
node daemon/dist/cli.mjs stop        # with the old build still in place: stop a running scraper61 daemon
git pull && npm install && npm run build
claude mcp remove scraper61
claude mcp add hasat -- node /absolute/path/to/hasat/daemon/dist/cli.mjs mcp
rm -rf ~/.claude/skills/scraper61 && mkdir -p ~/.claude/skills && cp -R skill ~/.claude/skills/hasat
node daemon/dist/cli.mjs install-native   # registers io.hasat.daemon and removes our old io.scraper61.daemon (macOS/Linux)
```

Then reload the extension in `chrome://extensions`. Also: `SCRAPER61_HOME` / `SCRAPER61_PORT` / `SCRAPER61_EXTENSION` still work but are now `HASAT_HOME` / `HASAT_PORT` / `HASAT_EXTENSION`; webhook receivers get `x-hasat-timestamp` / `x-hasat-signature` instead of the `x-scraper61-*` headers; recipe files with `"kind": "scraper61/recipe"` still import.
````

(`npm install` after the pull is required: it relinks the renamed `@hasat/*` workspaces.)

- [ ] **Step 3: Historical note on the old design spec** (the text below the note is not rewritten)

```bash
perl -0pi -e 's/\A# scraper61 — Design Spec\n/# scraper61 — Design Spec\n\n> **Historical.** scraper61 is now **Hasat**. The renamed identifiers (CLI, data directory, environment variables, MCP server, recipe kind, webhook headers, native host, packages) are in [the Hasat redesign spec, §3](2026-10-19-hasat-redesign-design.md#3-rename). This document is kept as written for v1.0.0.\n/' docs/superpowers/specs/2026-10-19-scraper61-design.md
```

The file now starts:

```markdown
# scraper61 — Design Spec

> **Historical.** scraper61 is now **Hasat**. The renamed identifiers (CLI, data directory, environment variables, MCP server, recipe kind, webhook headers, native host, packages) are in [the Hasat redesign spec, §3](2026-10-19-hasat-redesign-design.md#3-rename). This document is kept as written for v1.0.0.
```

- [ ] **Step 4: Say why the two invisible identifiers keep the old name**

```bash
perl -pi -e 's/^    const r = indexedDB\.open\("scraper61", 1\);$/    const r = indexedDB.open("scraper61", 1); \/\/ the pre-Hasat name, kept: a new name would orphan the stored panel runs/' extension/src/db.ts
perl -pi -e 's/^const ALARM = "scraper61-bridge";$/const ALARM = "scraper61-bridge"; \/\/ the pre-Hasat name, kept: Chrome may keep an alarm across an update, and a renamed one would leave it firing/' extension/src/sw/index.ts
```

- [ ] **Step 5: Gates**

Run: `npm test && npm run typecheck && npm run build` → `Tests  390 passed (390)`, typecheck silent, build OK.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "docs: README, LICENSE and specs for the rename to Hasat (with a Coming from scraper61 block)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: Completeness check, all gates, migration check on a temp HOME

**Files:** none changed (verification only; fix and amend the relevant task's commit if anything differs).

- [ ] **Step 1: Every remaining `scraper61` is on the allow-list**

Run: `git grep -c -i scraper61 -- . ':!docs/superpowers/plans' ':!docs/superpowers/specs'; grep -c -i scraper61 package-lock.json`
Expected exactly (file:matching lines), then `0`:

```
README.md:9
daemon/src/api.ts:2
daemon/src/cli.ts:1
daemon/src/config.ts:7
daemon/src/mcp.ts:1
daemon/src/native.ts:4
daemon/src/store.ts:1
daemon/test/api.test.ts:1
daemon/test/config.test.ts:23
daemon/test/native.test.ts:6
daemon/test/store.test.ts:2
extension/src/db.ts:1
extension/src/sw/index.ts:1
extension/test/db.test.ts:1
0
```

What each one is:
- `README.md` — the two historical file links (lines 3 and the last line) and the "Coming from scraper61" block (heading, intro, `stop` comment, `mcp remove`, `rm -rf …/skills/scraper61`, `install-native` comment, closing paragraph).
- `daemon/src/api.ts` — `importRecipe` accepting `"scraper61/recipe"` (+ its error text); `daemon/src/mcp.ts` — the `import_recipe` description saying so; `daemon/src/store.ts` — the kind rewrite on open.
- `daemon/src/config.ts` — `env()` fallback (doc + code), `migrateDefaultHome` (doc, `~/.scraper61`, `scraper61.db`), `dbFile` (doc + code).
- `daemon/src/native.ts` — `removeLegacyNative` (doc ×2, `.scraper61` wrapper path, `io.scraper61.daemon`); `daemon/src/cli.ts` — its output line.
- Tests of those legacy paths: `daemon/test/{api,config,native,store}.test.ts`.
- Kept storage identifiers: `extension/src/db.ts` (IndexedDB name), `extension/test/db.test.ts` (deletes that database), `extension/src/sw/index.ts` (alarm name).

Docs not checked here on purpose: `docs/superpowers/plans/*` (historical, untouched), `docs/superpowers/specs/2026-10-19-scraper61-design.md` (historical, with the note), `docs/superpowers/specs/2026-10-19-hasat-redesign-design.md` (describes the rename).

- [ ] **Step 2: All gates**

Run: `npm test && npm run typecheck && npm run build && npm run test:e2e`
Expected: unit `Test Files  47 passed (47)` / `Tests  390 passed (390)`; typecheck silent; build OK; e2e `Test Files  2 passed (2)` / `Tests  26 passed (26)` (~80 s; it includes the new `getServerVersion()?.name === "hasat"` check, the `x-hasat-*` webhook check, the headless Chromium loading the manifest with `__MSG_extDescription__`, and the native wrapper with `HASAT_HOME`). If Chromium is missing: `npx playwright install chromium`. `npm run test:parity` needs the network and stays manual.

- [ ] **Step 3: Migration check on a temp HOME** (never the real home: `HOME` points at a temp dir and both `*_HOME` are unset)

```bash
T=$(mktemp -d)
mkdir -p "$T/.scraper61/headless-profile"
openssl rand -hex 32 > "$T/.scraper61/token" && chmod 600 "$T/.scraper61/token"
touch "$T/.scraper61/headless-profile/Local State"
node -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("CREATE TABLE recipes (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL)");
db.prepare("INSERT INTO recipes VALUES (?, ?, ?)").run("rcp_old", JSON.stringify({ kind: "scraper61/recipe", schemaVersion: 1, id: "rcp_old", name: "Old", mode: "list", start: { urls: ["https://a.test"] } }), Date.now());
db.close();' "$T/.scraper61/scraper61.db"
OLD=$(cat "$T/.scraper61/token")
NEW=$(env -u HASAT_HOME -u SCRAPER61_HOME HOME="$T" node daemon/dist/cli.mjs token)
[ "$OLD" = "$NEW" ] && echo "token kept" || echo "TOKEN CHANGED"
ls -A "$T"; ls -A "$T/.hasat"
(env -u HASAT_HOME -u SCRAPER61_HOME HOME="$T" HASAT_PORT=17871 node daemon/dist/cli.mjs daemon &)
sleep 2
env -u HASAT_HOME -u SCRAPER61_HOME HOME="$T" HASAT_PORT=17871 node daemon/dist/cli.mjs stop
node -e 'const { DatabaseSync } = require("node:sqlite"); console.log(new DatabaseSync(process.argv[1]).prepare("SELECT json_extract(data, ?) AS kind FROM recipes").get("$.kind").kind)' "$T/.hasat/hasat.db"
rm -rf "$T"
```

Expected output:

```
token kept
.hasat
hasat.db
headless-profile
token
Hasat daemon listening on http://127.0.0.1:17871
Hasat daemon stopped
hasat/recipe
```

(`.scraper61` is gone, `.hasat` holds the same token, the profile and `hasat.db`; the daemon's store rewrote the old recipe kind. If port 17871 is taken, pick another free port in both commands.)

- [ ] **Step 4: Milestone wrap-up** — request a code review of the milestone (spec §10), fix its findings in new commits, and re-run Step 2.
