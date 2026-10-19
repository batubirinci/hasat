# Hasat Milestone B Implementation Plan — design system and side panel

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Hasat its visual system (Tarla / Gece tarlası tokens, Fraunces wordmark and headings, the "h" monogram, Tabler icons), a Turkish/English UI, and a rebuilt side panel — header, "Bu sayfada" home, tool grid, recent runs and every tool on one Seç → Ayarla → Çalıştır frame — without changing tool behaviour or service-worker messages, keeping `npm test`, `npm run typecheck` and `npm run build` green after every commit.

**Architecture:** Tokens and base/kit styles live in `extension/static/theme.css` (light on `:root`, dark under `prefers-color-scheme` unless `data-theme="light"`, and under `data-theme="dark"`); `ui/theme.ts` maps the stored `theme` setting onto `data-theme`. `ui/i18n` holds two typed dictionaries and `t(key, vars)` with `{name}` and `{name, one|other}` (Intl.PluralRules / NumberFormat). `ui/icons.tsx` carries the 34 Tabler outline paths; `ui/kit/` the small components (Button, Card, Chip, StatusDot, Field, Select, Toggle, Tabs, EmptyState, Logo, Stepper). The panel (`ui/sidepanel/`) becomes Header + Home (ThisPage, ToolGrid, RecentRuns) + seven tool flows on `Stepper`, with a shared `RunStep` (live progress, Stop, outcome, editable first rows, "Masada aç", "Tarif yap", CSV). The only non-UI change is one new content-script command, `probe`, which reads the page as it is (Shopify markers, best list, word count) for the "Bu sayfada" card; the ranking itself is a pure, tested function. Brand assets (fonts, logo path, toolbar PNGs) are produced once by `extension/scripts/brand.mjs` and committed.

**Tech Stack:** React 18 + plain CSS, esbuild, TypeScript 5, Vitest 2 (jsdom; render tests with `react-dom/client` + `act`, no testing library), `@fontsource/fraunces` and `opentype.js` (devDependencies, brand script only), Playwright's Chromium (brand PNGs), Chrome MV3 (`chrome.runtime.getContexts`), real-Chrome check over CDP.

Spec: [docs/superpowers/specs/2026-10-19-hasat-redesign-design.md](../specs/2026-10-19-hasat-redesign-design.md) §2, §4, §5, §7 (theme.css, fonts, i18n, icons.tsx, kit/, sidepanel/), §8, §9 (the parts for the panel). The masa (§6) is milestone C.

---

## Decisions where the spec was open

| Question | Decision | Why |
|---|---|---|
| Where do DAEMON / Settings / Recipes live in B? (§5.1 removes them from the panel, but the masa is C) | They stay **in the panel**, behind a "Diğer" (More) icon button in the header and the daemon status dot, as tabs Tarifler · Bağlantı · Ayarlar. They are restyled and translated now; C moves the three files into `ui/masa/` and deletes the More view and button. | Least throwaway, and the only option that keeps automatic pairing working: the service worker's `pairFromPage` (`extension/src/sw/bridge.ts`) refuses senders with `sender.tab`, and a masa page in a tab has one. Changing that is a service-worker change, which B must not make (C relaxes it to the extension-origin check). |
| What do "Masa", "Masada aç" and a recent run open in B? | `openMasa(id?)` in `ui/shared.ts`: focuses an open `table.html` tab (found with `chrome.runtime.getContexts`, no `tabs` permission) or opens one; with an id it shows that run (`table.html?id=N`). C points the same helper at `masa.html#/runs/panel/N`. | One helper to retarget in C; no stub page to throw away. |
| Fonts: build-time copy or committed files? | **Committed** (`extension/static/fonts/fraunces-{latin,latin-ext}-{400,500}.woff2` + `OFL.txt`, 69 KB), produced by `npm run brand -w @hasat/extension` from `@fontsource/fraunces` 5.3.0. | The build stays a plain `cp static dist`; the shipped glyphs cannot drift with a dependency update; the OFL text ships next to the files. Spec §7 names `static/fonts/`. Latin + latin-ext with their `unicode-range`s cover Turkish (ı is in latin, ğ ş İ in latin-ext). |
| Logo glyph | The Fraunces 400 "h" outlined with `opentype.js` (it reads the `.woff`; same glyphs), centred on the 64-unit tile at the mockup's size 46 / baseline 50; leaf exactly as in the mockup. Written to `ui/kit/logoPath.ts`; `Logo` colours come from tokens (`--logo-tile/letter/leaf`), so it inverts in dark contexts. PNGs (soil tile) rendered by Playwright's Chromium. | No installed-font dependency; one generated source for SVG and PNGs. |
| Icons | Path data copied once from `@tabler/icons` 3.48.0 into `icons.tsx` (no dependency), each icon's paths joined into one `d`. | Spec §2.3: "no icon dependency". |
| "Bu sayfada" Shopify detection | The content `probe` reports Shopify **markers** (`cdn.shopify.com` assets, `shopify-digital-wallet` / `shopify-checkout-api-token` metas); only then does the panel ask `/meta.json` (the existing `shopifyInfo`) for the name. | Asking `/meta.json` on every site produced two 404s per page in the panel console (spec §9: no console errors) and pinged every site the user browses. Ceiling (marked `ponytail:`): a headless store without those markers is not suggested; the Shopify tool still works. |
| "Bu sayfada" page facts | A new content command `probe` (no waiting) instead of `detectLists` + `findNext` + `extractPage`, which each wait up to 8 s for the page to settle. | The 3 s budget. It is a content-script command; service-worker messages are unchanged. |
| The editable preview's four abilities (§5.3) | Ayarla (List): column chips — drag, ←/→, rename, delete — above the sample rows (they shape the job). Çalıştır: the **first rows of the finished run** with all four (column drag/rename/delete, cell edit, row reorder/delete), written back to IndexedDB exactly like the table page does. | Editing sample rows before the run would be discarded; on the result it is real data. |
| "Tarif yap" placement | Only on the Çalıştır step (spec §5.3), not on Ayarla as before. Maps keeps no recipe (as today). | Spec. |
| Language switch | Pinned in Ayarlar (`lang` in `chrome.storage.local`); a change reloads open extension pages (`initLang` listens). Theme changes apply live (`initTheme` listens). | A reload is cheaper than threading a language context through every component; it happens only from Settings. |
| Texts not translated | Column names, row values, daemon/MCP errors, service-worker progress messages ("Page 3"), the on-page picker's own messages (content script) and job titles' host part. | Spec §4 (data stays as scraped); the content script has no async language setup. |

### Spec issue found (not changed here)

The approved light tokens miss WCAG AA for small text in three pairs: `--text-2` on `--bg` **3.92:1** (on `--card` 4.12, on `--surface` 3.53), `--on-accent` on `--accent` **3.44:1** (primary buttons), `--accent` as text on `--bg` 3.41:1. Dark passes everywhere (lowest: `--text-2` on `--surface` 4.48). Tokens are used exactly as approved; darkening light `--text-2` to about `#75664A` and `--accent` to about `#9A6414` would fix it — a decision for the spec owner.

## Before you start: environment and gotchas

- **Safety:** run every npm/node command with a scratch `HOME` and `TMPDIR` (the daemon migrates `~/.scraper61` on start) and never use your real Chrome profile. Define once per shell (bash or zsh):

  ```bash
  SP=<your scratch dir>; mkdir -p $SP/home $SP/tmp
  PWB=$HOME/Library/Caches/ms-playwright   # the real Playwright browser cache (read only); a fake HOME hides it
  safe() { HOME=$SP/home TMPDIR=$SP/tmp PLAYWRIGHT_BROWSERS_PATH=$PWB npm_config_update_notifier=false "$@"; }
  ```

  `git` runs with your normal `HOME` (it needs your identity); `npm`, `npx` and `node` go through `safe`. Without `PLAYWRIGHT_BROWSERS_PATH`, Playwright under the fake HOME says "Executable doesn't exist … npx playwright install" (brand script, e2e).
- **Render tests** are `.test.tsx` files: Task 4 widens the Vitest include to `extension/test/**/*.test.{ts,tsx}`. They use `react-dom/client` + `act` (React 18.3 exports `act` from `react`) through `extension/test/render.tsx`; no `@testing-library` is added. `IS_REACT_ACT_ENVIRONMENT` is set in that helper.
- **`kit/Stepper.tsx` imports `Button` from `kit/index.tsx`**, so `index.tsx` must not re-export `Stepper` (an import cycle); tools import `Stepper`/`useStepper` from `../kit/Stepper`.
- **Dictionaries are complete in Task 3**: later tasks only use keys. `tr.ts` is typed `Record<Key, string>`, so a missing or extra Turkish key is a type error; the unit test also checks empty values and that both sides use the same `{variables}`. `t()` leaves an unknown `{variable}` as written — `images.namesHint` relies on that to show `{index}, {name}, …` literally.
- **`chrome.runtime.ContextType.TAB`** exists at runtime in Chrome ≥ 116 and in `@types/chrome` 0.0.287; it is never called in unit tests.
- **Real-Chrome check (Task 10):** Chrome ≥ 137 loads unpacked extensions only over `--remote-debugging-pipe` (`Extensions.loadUnpacked`). After rebuilding `dist`, **relaunch Chrome with a fresh profile** — `chrome.runtime.reload()` on a pipe-loaded extension left it unloaded (`chrome-error://` on its pages). The side panel width is emulated with `Emulation.setDeviceMetricsOverride` on the panel target. The Chrome window appears on screen: do not click into it while scripts drive it (a stray click once opened a tool mid-check).
- **npm 11** prints `npm warn install-scripts … esbuild` — harmless. Shells with an output-rewriting hook (rtk): use `rtk proxy git …` to see raw git output.

## File structure

| File | Responsibility | Task |
|---|---|---|
| `package.json`, `package-lock.json` | devDependencies `@fontsource/fraunces`, `opentype.js` | 1 |
| `extension/package.json` | `brand` script | 1 |
| `extension/scripts/brand.mjs` | one-off: fonts + OFL, outlined "h", logo.svg, toolbar PNGs | 1 |
| `extension/static/fonts/*` (generated) | Fraunces latin / latin-ext 400 / 500 woff2, `OFL.txt` | 1 |
| `extension/static/icons/*` (generated) | `icon-16/32/48/128.png`, `logo.svg` | 1 |
| `extension/src/ui/kit/logoPath.ts` (generated) | the monogram's "h" as an SVG path | 1 |
| `extension/static/manifest.json` | `icons`, `action.default_icon` | 1 |
| `extension/test/identity.test.ts` | icons exist, OFL ships | 1 |
| `extension/static/theme.css` | tokens, @font-face, base elements (2); kit styles (4) | 2, 4 |
| `extension/src/ui/theme.ts`, `extension/test/theme.test.ts` | `themeAttr`, `applyTheme`, `initTheme`; token table check | 2 |
| `extension/static/style.css`, `{table,confirm,pair,sidepanel}.html`, `extension/src/ui/table/main.tsx` | old pages on the new tokens | 2 |
| `extension/src/ui/i18n/{index,en,tr}.ts`, `extension/test/i18n.test.ts` | `t`, plurals, `pickLang`, Intl helpers, dictionaries | 3 |
| `extension/src/ui/icons.tsx` | Tabler outline icons | 4 |
| `extension/src/ui/kit/{index,Logo,Stepper}.tsx` | kit components, `backFrom`, `useStepper` | 4 |
| `vitest.config.ts`, `extension/test/render.tsx`, `extension/test/kit.test.tsx` | tsx tests, render helper, kit tests | 4 |
| `extension/src/messages.ts`, `extension/src/content/index.ts` | content command `probe`, `PageFacts` | 5 |
| `extension/src/ui/sidepanel/probe.ts`, `extension/test/probe.test.ts` | "Bu sayfada" ranking with a 3 s budget | 5 |
| `extension/src/ui/shared.ts` | translated errors, `openMasa` (6); `fmt`/`openTable` removed (9) | 6, 9 |
| `extension/src/ui/edit.tsx` | FieldChips: icons, labels, ←/→ | 6 |
| `extension/src/ui/sidepanel/{PreviewGrid,RunStep,SaveRecipe}.tsx`, `extension/test/preview.test.tsx` | editable preview, Çalıştır step, "Tarif yap" | 6 |
| `extension/src/ui/sidepanel/{Header,Home}.tsx`, `extension/test/home.test.tsx` | header with status dot, ThisPage, ToolGrid, RecentRuns | 7 |
| `extension/src/ui/sidepanel/{RecipesView,DaemonView,SettingsView}.tsx` | restyled, translated; language + theme settings | 8 |
| `extension/src/ui/sidepanel/{App,ListTool,PageTool,ModeTools,main}.tsx`, `RunViews.tsx` (deleted) | the panel shell and the seven tool flows | 9 |
| `extension/static/sidepanel.css`, `extension/static/sidepanel.html` | panel layout | 9 |

---
### Task 1: Brand assets — fonts, the "h" monogram, toolbar icons

**Files:**
- Modify: `package.json`, `package-lock.json` (devDependencies), `extension/package.json`, `extension/static/manifest.json`, `extension/test/identity.test.ts`
- Create: `extension/scripts/brand.mjs`
- Generated and committed: `extension/static/fonts/{fraunces-latin-400,fraunces-latin-500,fraunces-latin-ext-400,fraunces-latin-ext-500}.woff2`, `extension/static/fonts/OFL.txt`, `extension/static/icons/{icon-16,icon-32,icon-48,icon-128}.png`, `extension/static/icons/logo.svg`, `extension/src/ui/kit/logoPath.ts`

- [ ] **Step 1: Write the failing identity test**

In `extension/test/identity.test.ts`, replace:

```ts
import { readFileSync } from "node:fs";
```

with:

```ts
import { existsSync, readFileSync } from "node:fs";
```

In `extension/test/identity.test.ts`, replace:

```ts
  it("manifest key produces EXTENSION_ID", () => {
```

with:

```ts
  it("has the h monogram as toolbar and extension icon (16/32/48/128 PNGs) and ships the Fraunces licence", () => {
    for (const set of [manifest.icons, manifest.action.default_icon]) {
      expect(Object.keys(set)).toEqual(["16", "32", "48", "128"]);
      for (const file of Object.values(set) as string[]) expect(existsSync(join(STATIC, file)), file).toBe(true);
    }
    expect(readFileSync(join(STATIC, "fonts/OFL.txt"), "utf8")).toContain("SIL OPEN FONT LICENSE");
  });
  it("manifest key produces EXTENSION_ID", () => {
```

- [ ] **Step 2: Run it — expect FAIL** (`Cannot convert undefined or null to object`: no `manifest.icons`)

```bash
safe npx vitest run extension/test/identity.test.ts
```

- [ ] **Step 3: Add the brand tool dependencies and the script**

```bash
safe npm install -D --no-audit --no-fund @fontsource/fraunces@5.3.0 opentype.js@2.0.0
```

In `extension/package.json`, replace:

```json
"scripts": { "build": "node build.mjs", "dev": "node build.mjs --watch" },
```

with:

```json
"scripts": { "build": "node build.mjs", "dev": "node build.mjs --watch", "brand": "node scripts/brand.mjs" },
```

Create `extension/scripts/brand.mjs`:

```js
// One-off brand assets, committed: `npm run brand -w @hasat/extension` (run again only when the logo or the font changes).
// 1. Fraunces woff2 (latin + latin-ext, 400/500) and its OFL licence -> static/fonts/
// 2. the "h" monogram: the Fraunces "h" outlined to a path (no installed font needed) -> src/ui/kit/logoPath.ts, static/icons/logo.svg
// 3. toolbar PNGs 16/32/48/128 rendered by Playwright's Chromium -> static/icons/
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import opentype from "opentype.js";
import { chromium } from "playwright";

const require = createRequire(import.meta.url);
const FONTS = join(dirname(require.resolve("@fontsource/fraunces/package.json")), "files");
const LICENSE = require.resolve("@fontsource/fraunces/LICENSE");

await mkdir("static/fonts", { recursive: true });
await mkdir("static/icons", { recursive: true });
for (const subset of ["latin", "latin-ext"])
  for (const w of [400, 500]) await copyFile(join(FONTS, `fraunces-${subset}-${w}-normal.woff2`), `static/fonts/fraunces-${subset}-${w}.woff2`);
await copyFile(LICENSE, "static/fonts/OFL.txt");

// opentype.js reads woff (not woff2); the same glyphs ship in both
const buf = await readFile(join(FONTS, "fraunces-latin-400-normal.woff"));
const font = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const size = 46;
const probe = font.getPath("h", 0, 0, size).getBoundingBox();
const x = (64 - (probe.x2 - probe.x1)) / 2 - probe.x1; // centred on the 64-unit tile, baseline as in the approved mockup
const H_PATH = font.getPath("h", x, 50, size).toPathData(2);

await writeFile(
  "src/ui/kit/logoPath.ts",
  `// Generated by extension/scripts/brand.mjs from Fraunces (SIL OFL 1.1) — the lowercase "h" outlined on a 64×64 tile.\nexport const H_PATH = ${JSON.stringify(H_PATH)};\n`,
);
const svg = (tile, letter, leaf) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${tile}"/><path d="${H_PATH}" fill="${letter}"/><ellipse cx="45" cy="16" rx="4" ry="8" fill="${leaf}" transform="rotate(35 45 16)"/></svg>`;
const light = svg("#2A2418", "#FBF7EF", "#E2B05A");
await writeFile("static/icons/logo.svg", light + "\n");

const browser = await chromium.launch();
try {
  for (const px of [16, 32, 48, 128]) {
    const page = await browser.newPage({ viewport: { width: px, height: px } });
    await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${px}px;height:${px}px}</style>${light}`);
    await page.screenshot({ path: `static/icons/icon-${px}.png`, omitBackground: true });
    await page.close();
  }
} finally {
  await browser.close();
}
console.log("brand assets written");
```

- [ ] **Step 4: Generate the assets** (needs Playwright's Chromium: `PLAYWRIGHT_BROWSERS_PATH` from `safe`)

```bash
mkdir -p extension/src/ui/kit
safe npm run brand -w @hasat/extension
ls extension/static/fonts extension/static/icons && head -c 120 extension/src/ui/kit/logoPath.ts
```

Expected: `brand assets written`; four woff2 files (≈17 KB each) and `OFL.txt`; `icon-16/32/48/128.png` and `logo.svg`; `logoPath.ts` starts with `// Generated by extension/scripts/brand.mjs` and `export const H_PATH = "M26.84 17.27…`. Open `icon-128.png`: a cream serif "h" on a soil tile with a gold leaf top right.

- [ ] **Step 5: Wire the icons into the manifest**

In `extension/static/manifest.json`, replace:

```json
  "action": { "default_title": "Hasat" }
```

with:

```json
  "icons": { "16": "icons/icon-16.png", "32": "icons/icon-32.png", "48": "icons/icon-48.png", "128": "icons/icon-128.png" },
  "action": { "default_title": "Hasat", "default_icon": { "16": "icons/icon-16.png", "32": "icons/icon-32.png", "48": "icons/icon-48.png", "128": "icons/icon-128.png" } }
```

- [ ] **Step 6: Gates — expect PASS** (the identity test included; `dist/icons` and `dist/fonts` appear after the build)

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

- [ ] **Step 7: Commit**

```bash
git add -A package.json package-lock.json extension
git commit -m "feat(ext): h monogram, toolbar icons and Fraunces fonts (brand script)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Theme tokens (Tarla / Gece tarlası) and the theme setting

**Files:**
- Create: `extension/static/theme.css`, `extension/src/ui/theme.ts`, `extension/test/theme.test.ts`
- Modify: `extension/static/style.css`, `extension/static/{sidepanel,table,confirm,pair}.html`, `extension/src/ui/table/main.tsx`

- [ ] **Step 1: Write the failing test** — the token table of spec §2.1, read back from `theme.css`, and the setting → `data-theme` mapping

Create `extension/test/theme.test.ts`:

```ts
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { applyTheme, themeAttr } from "../src/ui/theme";

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../static/theme.css"), "utf8");
// spec §2.1, in table order
const LIGHT = { bg: "#FBF7EF", surface: "#F3EBDB", card: "#FFFDF8", border: "#E6D9BD", "border-strong": "#D9C49A", text: "#2A2418", "text-2": "#8A7A5C", accent: "#B7791F", "on-accent": "#FFF8EA", ok: "#4F7A3A", warn: "#C99A2E", danger: "#A8432A" };
const DARK = { bg: "#17150F", surface: "#221F17", card: "#1F1D17", border: "#2E2B23", "border-strong": "#3A362C", text: "#ECE5D3", "text-2": "#8C8573", accent: "#E2B05A", "on-accent": "#1A1405", ok: "#86B06B", warn: "#E9C46A", danger: "#E07A5F" };

/** The token values declared in the first rule whose selector matches. */
function tokens(selector: RegExp): Record<string, string> {
  const m = selector.exec(css);
  if (!m) throw new Error(`no rule ${selector}`);
  const body = css.slice(m.index + m[0].length, css.indexOf("}", m.index));
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*(#[0-9A-Fa-f]{6})/g)].filter(([, k]) => k in LIGHT).map(([, k, v]) => [k, v]));
}

describe("theme", () => {
  it("theme.css declares exactly the spec tokens: light on :root, dark under the media query and data-theme=dark", () => {
    expect(tokens(/\n:root\{/)).toEqual(LIGHT);
    expect(tokens(/:root:not\(\[data-theme="light"\]\)\{/)).toEqual(DARK);
    expect(tokens(/:root\[data-theme="dark"\]\{/)).toEqual(DARK);
  });
  it("a pinned theme sets data-theme; system (or anything else) removes it so prefers-color-scheme decides", () => {
    expect(themeAttr("light")).toBe("light");
    expect(themeAttr("dark")).toBe("dark");
    expect(themeAttr("system")).toBeNull();
    expect(themeAttr(undefined)).toBeNull();
    const root = document.createElement("html");
    applyTheme("dark", root);
    expect(root.dataset.theme).toBe("dark");
    applyTheme("system", root);
    expect(root.hasAttribute("data-theme")).toBe(false);
  });
});
```

- [ ] **Step 2: Run it — expect FAIL** (`Failed to resolve import "../src/ui/theme"`)

```bash
safe npx vitest run extension/test/theme.test.ts
```

- [ ] **Step 3: Create the tokens and base styles** (Task 4 appends the kit section to this file)

Create `extension/static/theme.css`:

```css
/* Hasat design tokens (spec §2.1): Tarla (light) and Gece tarlası (dark). "system" = no data-theme attribute. */
@font-face{font-family:"Fraunces";font-style:normal;font-weight:400;font-display:swap;src:url(fonts/fraunces-latin-400.woff2) format("woff2");unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD}
@font-face{font-family:"Fraunces";font-style:normal;font-weight:400;font-display:swap;src:url(fonts/fraunces-latin-ext-400.woff2) format("woff2");unicode-range:U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF}
@font-face{font-family:"Fraunces";font-style:normal;font-weight:500;font-display:swap;src:url(fonts/fraunces-latin-500.woff2) format("woff2");unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD}
@font-face{font-family:"Fraunces";font-style:normal;font-weight:500;font-display:swap;src:url(fonts/fraunces-latin-ext-500.woff2) format("woff2");unicode-range:U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF}

:root{
  color-scheme:light;
  --bg:#FBF7EF;--surface:#F3EBDB;--card:#FFFDF8;--border:#E6D9BD;--border-strong:#D9C49A;
  --text:#2A2418;--text-2:#8A7A5C;--accent:#B7791F;--on-accent:#FFF8EA;
  --ok:#4F7A3A;--warn:#C99A2E;--danger:#A8432A;
  --logo-tile:#2A2418;--logo-letter:#FBF7EF;--logo-leaf:#E2B05A;
  --serif:"Fraunces",Georgia,serif;
  --sans:system-ui,-apple-system,"Segoe UI",sans-serif;
  --mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
}
@media (prefers-color-scheme: dark){
  :root:not([data-theme="light"]){
    color-scheme:dark;
    --bg:#17150F;--surface:#221F17;--card:#1F1D17;--border:#2E2B23;--border-strong:#3A362C;
    --text:#ECE5D3;--text-2:#8C8573;--accent:#E2B05A;--on-accent:#1A1405;
    --ok:#86B06B;--warn:#E9C46A;--danger:#E07A5F;
    --logo-tile:#ECE5D3;--logo-letter:#17150F;--logo-leaf:#B7791F;
  }
}
:root[data-theme="dark"]{
  color-scheme:dark;
  --bg:#17150F;--surface:#221F17;--card:#1F1D17;--border:#2E2B23;--border-strong:#3A362C;
  --text:#ECE5D3;--text-2:#8C8573;--accent:#E2B05A;--on-accent:#1A1405;
  --ok:#86B06B;--warn:#E9C46A;--danger:#E07A5F;
  --logo-tile:#ECE5D3;--logo-letter:#17150F;--logo-leaf:#B7791F;
}

/* base elements */
*{box-sizing:border-box}
html{font:13px/1.45 var(--sans);color:var(--text);background:var(--bg)}
body{margin:0;background:var(--bg);color:var(--text)}
h1,h2,h3{font-family:var(--serif);font-weight:500;margin:0;line-height:1.2}
h2{font-size:17px}h3{font-size:15px}
a{color:var(--accent)}
code,.mono{font-family:var(--mono);font-size:.92em}
button,input,select,textarea{font:inherit;color:inherit}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
@media (prefers-reduced-motion: reduce){*,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important}}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
```

Create `extension/src/ui/theme.ts`:

```ts
export type ThemeSetting = "system" | "light" | "dark";

/** The data-theme value for a stored setting; null = follow prefers-color-scheme (theme.css's media query). */
export const themeAttr = (setting: unknown): "light" | "dark" | null => (setting === "light" || setting === "dark" ? setting : null);

export function applyTheme(setting: unknown, root: HTMLElement = document.documentElement): void {
  const a = themeAttr(setting);
  if (a) root.dataset.theme = a;
  else delete root.dataset.theme;
}

/** Applies chrome.storage.local `theme` now and whenever Settings changes it (every open extension page follows). */
export async function initTheme(): Promise<void> {
  const { theme } = await chrome.storage.local.get("theme");
  applyTheme(theme);
  chrome.storage.onChanged.addListener((c, area) => {
    if (area === "local" && c.theme) applyTheme(c.theme.newValue);
  });
}
```

- [ ] **Step 4: Run the test — expect PASS** (2 tests)

```bash
safe npx vitest run extension/test/theme.test.ts
```

- [ ] **Step 5: Put the pages that are not redesigned yet on the tokens** — `style.css` keeps its class rules and maps its old variable names onto `theme.css`, loaded first

In `extension/static/style.css`, replace:

```css
:root{--bg:#0b0f14;--panel:#121821;--line:#1f2a37;--text:#e6edf3;--muted:#8b98a5;--accent:#22d3a6;--accent-ink:#04221a;--danger:#f87171;font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;color-scheme:dark}
@media (prefers-color-scheme: light){:root{--bg:#f7f9fb;--panel:#fff;--line:#dfe5ec;--text:#0f1720;--muted:#5b6b7a;--accent:#0f9f7a;--accent-ink:#fff;color-scheme:light}}
```

with:

```css
/* Pages not yet redesigned (table, pair, confirm): their old variable names, mapped onto theme.css (loaded first). */
:root{--panel:var(--card);--line:var(--border);--muted:var(--text-2);--accent-ink:var(--on-accent);font:14px/1.45 var(--sans)}
```

In each of `extension/static/sidepanel.html`, `extension/static/table.html`, `extension/static/confirm.html` and `extension/static/pair.html`, replace the stylesheet link (it occurs once per file):

In `extension/static/sidepanel.html`, replace:

```html
<link rel="stylesheet" href="style.css">
```

with:

```html
<link rel="stylesheet" href="theme.css"><link rel="stylesheet" href="style.css">
```

In `extension/static/table.html`, replace:

```html
<link rel="stylesheet" href="style.css">
```

with:

```html
<link rel="stylesheet" href="theme.css"><link rel="stylesheet" href="style.css">
```

In `extension/static/confirm.html`, replace:

```html
<link rel="stylesheet" href="style.css">
```

with:

```html
<link rel="stylesheet" href="theme.css"><link rel="stylesheet" href="style.css">
```

In `extension/static/pair.html`, replace:

```html
<link rel="stylesheet" href="style.css">
```

with:

```html
<link rel="stylesheet" href="theme.css"><link rel="stylesheet" href="style.css">
```

In `extension/src/ui/table/main.tsx`, replace:

```tsx
import { createRoot } from "react-dom/client";
import { TableList } from "./TableList";
import { TableView } from "./TableView";

const id = Number(new URLSearchParams(location.search).get("id"));
```

with:

```tsx
import { createRoot } from "react-dom/client";
import { initTheme } from "../theme";
import { TableList } from "./TableList";
import { TableView } from "./TableView";

void initTheme();
const id = Number(new URLSearchParams(location.search).get("id"));
```

- [ ] **Step 6: Gates — expect PASS**

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

- [ ] **Step 7: Commit**

```bash
git add -A extension
git commit -m "feat(ext): theme tokens (Tarla / Gece tarlası) in theme.css, data-theme setting; old pages mapped onto them" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: i18n — `t()`, plurals, language choice, Turkish and English dictionaries

**Files:**
- Create: `extension/src/ui/i18n/index.ts`, `extension/src/ui/i18n/en.ts`, `extension/src/ui/i18n/tr.ts`, `extension/test/i18n.test.ts`

The dictionaries below are complete for the whole milestone; later tasks only use their keys.

- [ ] **Step 1: Write the failing test**

Create `extension/test/i18n.test.ts`:

```ts
import { afterEach, describe, expect, it } from "vitest";
import { duration, num, pickLang, setLang, t } from "../src/ui/i18n";
import { en } from "../src/ui/i18n/en";
import { tr } from "../src/ui/i18n/tr";

const vars = (s: string) => [...s.matchAll(/\{(\w+)/g)].map((m) => m[1]).sort();

describe("i18n dictionaries", () => {
  it("tr and en have the same keys, no empty value and the same {variables}", () => {
    expect(Object.keys(tr).sort()).toEqual(Object.keys(en).sort());
    for (const [k, v] of Object.entries(en)) {
      const other = (tr as Record<string, string>)[k];
      expect(v.trim(), `en ${k}`).not.toBe("");
      expect(other.trim(), `tr ${k}`).not.toBe("");
      expect([...new Set(vars(other))], k).toEqual([...new Set(vars(v))]);
    }
  });
});

describe("t()", () => {
  afterEach(() => setLang("en"));
  it("interpolates {name}, formats numbers with Intl and leaves unknown variables as written", () => {
    setLang("en");
    expect(t("recipe.saved", { name: "Laptops" })).toBe("Saved “Laptops” — see Recipes.");
    expect(t("home.rows", { count: 1234 })).toBe("1,234 rows");
    expect(t("images.namesHint", { example: "1-a.png" })).toContain("{index}, {name}");
    setLang("tr");
    expect(t("home.rows", { count: 1234 })).toBe("1.234 satır");
    expect(document.documentElement.lang).toBe("tr");
  });
  it("picks the plural form with Intl.PluralRules", () => {
    setLang("en");
    expect(t("home.rows", { count: 1 })).toBe("1 row");
    expect(t("home.rows", { count: 0 })).toBe("0 rows");
    expect(t("page.list", { count: 2 })).toBe("List · 2 items");
    setLang("tr");
    expect(t("page.list", { count: 1 })).toBe("Liste · 1 öğe");
  });
  it("durations and numbers follow the language", () => {
    setLang("tr");
    expect(duration(42.4)).toBe("42 sn");
    expect(duration(185)).toBe("3 dk 5 sn");
    expect(num(1234.5)).toBe("1.234,5");
    setLang("en");
    expect(duration(185)).toBe("3 min 5 s");
  });
});

describe("pickLang", () => {
  it("a pinned language wins; auto follows Chrome's UI language (tr* → Turkish, anything else → English)", () => {
    expect(pickLang("en", "tr")).toBe("en");
    expect(pickLang("tr", "en-US")).toBe("tr");
    expect(pickLang("auto", "tr")).toBe("tr");
    expect(pickLang(undefined, "tr-TR")).toBe("tr");
    expect(pickLang("auto", "de")).toBe("en");
    expect(pickLang("fr", "en-GB")).toBe("en");
  });
});
```

- [ ] **Step 2: Run it — expect FAIL** (`Failed to resolve import "../src/ui/i18n"`)

```bash
safe npx vitest run extension/test/i18n.test.ts
```

- [ ] **Step 3: Implement**

Create `extension/src/ui/i18n/index.ts`:

```ts
import { en, type Key } from "./en";
import { tr } from "./tr";

export type { Key };
export type Lang = "tr" | "en";
export type LangSetting = "auto" | Lang;

const DICTS: Record<Lang, Record<Key, string>> = { tr, en };
let lang: Lang = "en";

/** A pinned setting wins; "auto" (or nothing stored) = Chrome's UI language: Turkish for tr*, English otherwise. */
export const pickLang = (setting: unknown, uiLanguage: string): Lang => (setting === "tr" || setting === "en" ? setting : uiLanguage.toLowerCase().startsWith("tr") ? "tr" : "en");

export const getLang = (): Lang => lang;
export function setLang(l: Lang): void {
  lang = l;
  document.documentElement.lang = l;
}

export const num = (n: number): string => new Intl.NumberFormat(lang).format(n);
export const dateTime = (ms: number): string => new Intl.DateTimeFormat(lang, { dateStyle: "short", timeStyle: "short" }).format(ms);

/**
 * The text for key in the active language. `{name}` is replaced by vars.name (numbers formatted with Intl);
 * `{name, one|other}` picks a plural form with Intl.PluralRules. An unknown variable is left as written.
 */
export function t(key: Key, vars: Record<string, string | number> = {}): string {
  return DICTS[lang][key].replace(/\{(\w+)(?:,\s*([^}]*))?\}/g, (whole, name: string, forms: string | undefined) => {
    const v = vars[name];
    if (v === undefined) return whole;
    if (forms === undefined) return typeof v === "number" ? num(v) : v;
    const [one, other = one] = forms.split("|");
    return new Intl.PluralRules(lang).select(Number(v)) === "one" ? one : other;
  });
}

/** Elapsed seconds as "42 sn" / "3 dk 5 sn" (or "42 s" / "3 min 5 s"). */
export function duration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return s < 60 ? t("time.s", { s }) : t("time.ms", { m: Math.floor(s / 60), s: s % 60 });
}

/** Sets the language from chrome.storage.local `lang`; a later change reloads the page (cheaper than re-rendering every string). */
export async function initLang(): Promise<void> {
  const { lang: setting } = await chrome.storage.local.get("lang");
  setLang(pickLang(setting, chrome.i18n.getUILanguage()));
  chrome.storage.onChanged.addListener((c, area) => {
    if (area === "local" && c.lang && pickLang(c.lang.newValue, chrome.i18n.getUILanguage()) !== lang) location.reload();
  });
}
```

Create `extension/src/ui/i18n/en.ts`:

```ts
// English UI texts. tr.ts has exactly the same keys (a unit test checks it). Syntax: {name} = a value,
// {name, one|other} = a plural form chosen for that number. Data (column names, rows, daemon errors) is never translated.
export const en = {
  "common.back": "Back",
  "common.next": "Next",
  "common.save": "Save",
  "common.cancel": "Cancel",
  "common.delete": "Delete",
  "common.loading": "Loading…",
  "common.cancelPick": "Cancel selection",

  "time.s": "{s} s",
  "time.ms": "{m} min {s} s",

  "err.openPage": "Open a regular web page (http/https) in this window first.",
  "err.pickCancelled": "Selection cancelled.",
  "err.workerLost": "Connection to the background worker was lost",

  "header.masa": "Masa",
  "header.more": "More",
  "more.recipes": "Recipes",
  "more.connections": "Connection",
  "more.settings": "Settings",

  "daemon.connected": "Connected to the local daemon",
  "daemon.connecting": "Daemon not reachable — retrying",
  "daemon.unpaired": "Daemon not paired",
  "daemon.unauthorized": "Token rejected or daemon not trusted",
  "daemon.about": "The daemon lets AI agents (MCP) drive Hasat in this browser and runs your recipes on a schedule.",
  "daemon.auto": "Pair automatically",
  "daemon.autoHow": "Once, in the Hasat folder:",
  "daemon.autoOk": "Got the token and port from the native host.",
  "daemon.autoFail": "No answer from the native host — run `node daemon/dist/cli.mjs install-native` in the Hasat folder, then reload the extension.",
  "daemon.manual": "Pair with a token",
  "daemon.manualHow": "Start the daemon (MCP clients start it for you), then copy the token it prints with",
  "daemon.token": "Pairing token",
  "daemon.port": "Port (default 7878)",
  "daemon.pair": "Pair",
  "daemon.unpair": "Unpair",
  "daemon.badToken": "The token is 64 hex characters — run `node daemon/dist/cli.mjs token` in the Hasat folder.",
  "daemon.badPort": "Port must be 1–65535.",

  "tool.list": "List",
  "tool.pages": "Pages",
  "tool.contacts": "Contacts",
  "tool.text": "Text",
  "tool.images": "Images",
  "tool.shopify": "Shopify",
  "tool.maps": "Maps",

  "home.tools": "Tools",
  "home.recent": "Recent runs",
  "home.allRuns": "All",
  "home.noRuns": "No runs yet. Pick a tool to start.",
  "home.rows": "{count} {count, row|rows}",

  "page.title": "On this page",
  "page.looking": "Looking at the page…",
  "page.cant": "I can't work on this page.",
  "page.cantWhy": "Hasat works on regular web pages (http and https).",
  "page.maps": "Google Maps search",
  "page.mapsHint": "Places with rating, address and phone",
  "page.shopify": "Shopify store",
  "page.list": "List · {count} {count, item|items}",
  "page.listMore": "Has a next-page or load-more control",
  "page.listOne": "No next-page control found",
  "page.text": "Article",
  "page.words": "{count} {count, word|words}",

  "page.go.maps": "Extract places",
  "page.go.shopify": "Extract products",
  "page.go.list": "Extract the list",
  "page.go.text": "Extract text",

  "step.pick": "Select",
  "step.setup": "Set up",
  "step.run": "Run",
  "step.count": "{step} / {total}",
  "step.progress": "Step",

  "card.fields": "Fields",
  "card.paging": "Pages",
  "card.options": "Options",

  "chips.hint": "Drag a column (or ←/→) to reorder it; double-click or the pencil renames it.",
  "chips.rename": "Rename {name}",
  "chips.remove": "Remove {name}",

  "preview.label": "Preview",
  "preview.rowTools": "Row tools",
  "preview.moveRow": "Move row {n} (drag, or ↑/↓)",
  "preview.deleteRow": "Delete row {n}",

  "opt.maxItems": "Maximum items",
  "opt.noLimit": "no limit",
  "opt.clean": "Clean data (drop empty and duplicate columns)",
  "opt.parallel": "Parallel tabs",
  "opt.delay": "Delay between pages (ms)",

  "list.intro": "Click one item of the list on the page — Hasat finds the whole list and its fields.",
  "list.pick": "Select the list",
  "list.repick": "Select again",
  "list.pickHint": "Hover the list on the page and click one item. Esc cancels.",
  "list.counts": "{items} items · {fields} fields",
  "list.pickNext": "Select the button on the page",
  "list.nextPicked": "Button: “{text}” — select again",
  "list.nextHint": "Click the next-page or load-more button on the page. Esc cancels.",

  "paging.none": "Single page",
  "paging.none.hint": "only the items visible now",
  "paging.scroll": "Auto-scroll",
  "paging.scroll.hint": "scrolls down to load more items",
  "paging.navigate": "Next page",
  "paging.navigate.hint": "clicks a next-page link and follows it",
  "paging.click_button": "Load more",
  "paging.click_button.hint": "clicks a “Load more” button on the same page",

  "urls.title": "Addresses",
  "urls.count": "{count} {count, URL|URLs}",
  "urls.placeholder": "One URL per line",
  "urls.file": "From a CSV or text file",

  "pages.intro": "The same fields from many similar pages: give their addresses.",
  "pages.fromRun": "From a previous run",
  "pages.chooseRun": "Choose a run…",
  "pages.urlColumn": "URL column",
  "pages.chooseColumn": "Choose a column…",
  "pages.noUrlColumn": "That run has no URL column.",
  "pages.auto": "Automatic (schema.org / JSON-LD)",
  "pages.meta": "Page metadata",
  "pages.phone": "Phone numbers",
  "pages.pick": "Select a field on this page",
  "pages.pickHint": "Click a field on this page (one of the pages you will extract). Esc cancels.",

  "contacts.intro": "Emails and social profiles of pages and their sub-pages.",
  "contacts.emails": "Emails",
  "contacts.emailsHint": "plain, mailto and obfuscated (“name [at] site [dot] com”)",
  "contacts.social": "Social profiles",
  "contacts.socialHint": "LinkedIn, X, Facebook, Instagram, YouTube, TikTok, GitHub, Pinterest",
  "contacts.depth": "Sub-page depth",
  "contacts.perPage": "Sub-pages per page",
  "contacts.sameDomain": "Stay on the same domain",

  "text.intro": "The main text of pages, with word count and metadata.",
  "text.clean": "Clean text (whitespace, repeated lines)",
  "text.ads": "Remove ads and share / cookie blocks",
  "text.nav": "Remove navigation, header and footer",
  "text.meta": "Include page metadata",

  "shopify.intro": "A Shopify store's products as an import-ready CSV.",
  "shopify.url": "Store address",
  "shopify.detect": "Find the store",
  "shopify.notStore": "Not a Shopify store (no /meta.json or /products.json).",
  "shopify.products": "{count} {count, product|products}",
  "shopify.collections": "{count} {count, collection|collections}",
  "shopify.detail": "Detail pass",
  "shopify.detailHint": "barcodes and inventory: one request per product",
  "shopify.inStock": "In-stock variants only",
  "shopify.collectionsField": "Collections (optional)",
  "shopify.collectionsHint": "handles, separated by commas",
  "shopify.maxRows": "Maximum rows",
  "shopify.maxRowsHint": "stops after a whole product",

  "maps.intro": "Search Google Maps in this tab (for example “coffee in Berlin”), then continue.",
  "maps.how": "The results list is scrolled in this tab; each place is opened in a background tab.",
  "maps.notMaps": "Open Google Maps in this tab and search for places first.",
  "maps.max": "Maximum places",

  "images.intro": "Every image of the page, grouped by size: download them or put them in a table.",
  "images.scan": "Scan this page",
  "images.rescan": "Scan again",
  "images.none": "No images found on this page.",
  "images.groups": "Groups",
  "images.chosen": "{count} chosen",
  "images.names": "File names",
  "images.namesHint": "Example: {example} · {index}, {name}, {alt}, {width}, {height}, {group}, {size}, {host} or any column",
  "images.download": "Download {count} {count, image|images}",
  "images.needPermission": "Downloading needs the downloads permission.",
  "images.started": "{count} downloads started → Downloads/{folder}",
  "images.toTable": "Put in a table",

  "run.start": "Run",
  "run.startCount": "Run · {count} {count, URL|URLs}",
  "run.running": "Running",
  "run.rows": "rows",
  "run.pages": "pages",
  "run.elapsed": "elapsed",
  "run.liveText": "{count} rows, pages {pages}",
  "run.stop": "Stop",
  "run.openInMasa": "Open in masa",
  "run.firstRows": "First rows",
  "run.editHint": "Changes here are saved to the run.",
  "run.notSaved": "Not saved: {error}",
  "run.again": "Change settings",
  "run.done": "Done",

  "status.completed": "Completed",
  "status.partial": "Partly completed",
  "status.running": "Running",
  "status.failed": "Failed",
  "status.cancelled": "Stopped",

  "recipe.make": "Make a recipe",
  "recipe.name": "Recipe name",
  "recipe.schedule": "Schedule (cron, optional)",
  "recipe.scheduleHint": "for example 0 8 * * * — every day at 08:00",
  "recipe.key": "Key column for diffs (optional)",
  "recipe.noKey": "No key column",
  "recipe.nothing": "Select what to extract first.",
  "recipe.saved": "Saved “{name}” — see Recipes.",
  "recipe.downloaded": "No daemon connected: downloaded a .recipe.json file instead (import it in Recipes once paired).",

  "recipes.title": "Recipes",
  "recipes.needDaemon": "Recipes need the daemon: it stores them and runs their schedules.",
  "recipes.import": "Import",
  "recipes.empty": "No recipes yet — use “Make a recipe” after a run.",
  "recipes.urlsAtRun": "addresses given at run time",
  "recipes.lastRun": "Last run: {status}, {count} {count, row|rows}",
  "recipes.schedule": "Schedule",
  "recipes.runNow": "Run now",
  "recipes.running": "Running…",
  "recipes.confirmDelete": "Really delete",
  "recipes.ran": "{name}: {status}, {count} {count, row|rows}",
  "recipes.sinkErrors": "sink errors: {errors}",
  "recipes.imported": "Imported “{name}”",

  "settings.look": "Language and theme",
  "settings.lang": "Language",
  "settings.langAuto": "Automatic (browser language)",
  "settings.theme": "Theme",
  "settings.themeSystem": "Follow the system",
  "settings.themeLight": "Light (Tarla)",
  "settings.themeDark": "Dark (Gece tarlası)",
  "settings.blockers": "Blockers before extraction",
  "settings.blockersHow": "Handle = remove or wait · Warn = close if possible · Fail = the page fails",
  "settings.solver": "Captcha solver (optional, off by default)",
  "settings.solverHow": "Solves reCAPTCHA v2, hCaptcha and Turnstile with your own 2Captcha or CapSolver account. Every solved captcha is billed by the provider (roughly $1–3 per 1,000); at most {max} are solved per run. The key stays in this browser and goes only to the provider — never to the daemon, recipes or logs.",
  "settings.useSolver": "Use the solver",
  "settings.provider": "Provider",
  "settings.key": "API key",
  "settings.endpoint": "API address (advanced)",
  "settings.endpointHint": "a compatible service; https, http only for localhost",
  "settings.needKey": "Enter your solver API key, or turn the solver off.",
  "settings.badEndpoint": "The API address must be https (http only for localhost).",
  "settings.saved": "Saved.",

  "action.handle": "Handle",
  "action.warn": "Warn",
  "action.error": "Fail",

  "blocker.consent_banner": "Cookie / consent banner",
  "blocker.age_verification": "Age gate",
  "blocker.newsletter_popup": "Newsletter popup",
  "blocker.other_popup": "Other popup",
  "blocker.country_chooser": "Country chooser",
  "blocker.cloudflare_turnstile": "Cloudflare Turnstile",
  "blocker.recaptcha_v2": "reCAPTCHA v2",
  "blocker.hcaptcha": "hCaptcha",
  "blocker.recaptcha_v3": "reCAPTCHA v3",
  "blocker.datadome": "DataDome",
  "blocker.custom_captcha": "Other captcha",
} as const;

export type Key = keyof typeof en;
```

Create `extension/src/ui/i18n/tr.ts`:

```ts
import type { Key } from "./en";

// Türkçe arayüz metinleri; anahtarlar en.ts ile birebir aynı. Türkçede sayıdan sonra çoğul eki gelmez: "3 satır".
export const tr: Record<Key, string> = {
  "common.back": "Geri",
  "common.next": "İleri",
  "common.save": "Kaydet",
  "common.cancel": "Vazgeç",
  "common.delete": "Sil",
  "common.loading": "Yükleniyor…",
  "common.cancelPick": "Seçimi iptal et",

  "time.s": "{s} sn",
  "time.ms": "{m} dk {s} sn",

  "err.openPage": "Önce bu pencerede normal bir web sayfası (http/https) açın.",
  "err.pickCancelled": "Seçim iptal edildi.",
  "err.workerLost": "Arka plan işçisiyle bağlantı koptu",

  "header.masa": "Masa",
  "header.more": "Diğer",
  "more.recipes": "Tarifler",
  "more.connections": "Bağlantı",
  "more.settings": "Ayarlar",

  "daemon.connected": "Yerel daemon'a bağlı",
  "daemon.connecting": "Daemon'a ulaşılamıyor — yeniden deneniyor",
  "daemon.unpaired": "Daemon eşleştirilmedi",
  "daemon.unauthorized": "Anahtar reddedildi ya da daemon güvenilir değil",
  "daemon.about": "Daemon, yapay zekâ ajanlarının (MCP) bu tarayıcıda Hasat'ı kullanmasını sağlar ve tariflerinizi zamanında çalıştırır.",
  "daemon.auto": "Otomatik eşleştir",
  "daemon.autoHow": "Bir kez, Hasat klasöründe:",
  "daemon.autoOk": "Anahtar ve port yerel yardımcıdan alındı.",
  "daemon.autoFail": "Yerel yardımcı yanıt vermedi — Hasat klasöründe `node daemon/dist/cli.mjs install-native` çalıştırın, sonra eklentiyi yeniden yükleyin.",
  "daemon.manual": "Anahtarla eşleştir",
  "daemon.manualHow": "Daemon'u başlatın (MCP istemcileri kendisi başlatır), sonra şu komutun verdiği anahtarı kopyalayın:",
  "daemon.token": "Eşleştirme anahtarı",
  "daemon.port": "Port (varsayılan 7878)",
  "daemon.pair": "Eşleştir",
  "daemon.unpair": "Eşleştirmeyi kaldır",
  "daemon.badToken": "Anahtar 64 onaltılık karakterdir — Hasat klasöründe `node daemon/dist/cli.mjs token` çalıştırın.",
  "daemon.badPort": "Port 1–65535 arasında olmalı.",

  "tool.list": "Liste",
  "tool.pages": "Sayfalar",
  "tool.contacts": "İletişim",
  "tool.text": "Metin",
  "tool.images": "Görseller",
  "tool.shopify": "Shopify",
  "tool.maps": "Maps",

  "home.tools": "Araçlar",
  "home.recent": "Son çalıştırmalar",
  "home.allRuns": "Tümü",
  "home.noRuns": "Henüz çalıştırma yok. Başlamak için bir araç seçin.",
  "home.rows": "{count} satır",

  "page.title": "Bu sayfada",
  "page.looking": "Sayfaya bakılıyor…",
  "page.cant": "Bu sayfada çalışamıyorum.",
  "page.cantWhy": "Hasat normal web sayfalarında (http ve https) çalışır.",
  "page.maps": "Google Maps araması",
  "page.mapsHint": "Puan, adres ve telefonuyla yerler",
  "page.shopify": "Shopify mağazası",
  "page.list": "Liste · {count} öğe",
  "page.listMore": "Sonraki sayfa ya da daha fazla düğmesi var",
  "page.listOne": "Sonraki sayfa düğmesi bulunamadı",
  "page.text": "Makale",
  "page.words": "{count} kelime",

  "page.go.maps": "Yerleri çıkar",
  "page.go.shopify": "Ürünleri çıkar",
  "page.go.list": "Listeyi çıkar",
  "page.go.text": "Metni çıkar",

  "step.pick": "Seç",
  "step.setup": "Ayarla",
  "step.run": "Çalıştır",
  "step.count": "{step} / {total}",
  "step.progress": "Adım",

  "card.fields": "Alanlar",
  "card.paging": "Sayfalama",
  "card.options": "Seçenekler",

  "chips.hint": "Sütunu sürükleyerek (ya da ←/→ ile) taşıyın; çift tıklama ya da kalem adını değiştirir.",
  "chips.rename": "{name} adını değiştir",
  "chips.remove": "{name} sütununu kaldır",

  "preview.label": "Önizleme",
  "preview.rowTools": "Satır araçları",
  "preview.moveRow": "{n}. satırı taşı (sürükleyin ya da ↑/↓)",
  "preview.deleteRow": "{n}. satırı sil",

  "opt.maxItems": "En fazla öğe",
  "opt.noLimit": "sınırsız",
  "opt.clean": "Veriyi temizle (boş ve yinelenen sütunları at)",
  "opt.parallel": "Paralel sekme",
  "opt.delay": "Sayfalar arası bekleme (ms)",

  "list.intro": "Sayfadaki listeden bir öğeye tıklayın — Hasat listenin tamamını ve alanlarını bulur.",
  "list.pick": "Listeyi seç",
  "list.repick": "Yeniden seç",
  "list.pickHint": "Fareyi sayfadaki listenin üzerine getirip bir öğeye tıklayın. Esc iptal eder.",
  "list.counts": "{items} öğe · {fields} alan",
  "list.pickNext": "Sayfadaki düğmeyi seç",
  "list.nextPicked": "Düğme: “{text}” — yeniden seç",
  "list.nextHint": "Sayfadaki sonraki sayfa ya da daha fazla yükle düğmesine tıklayın. Esc iptal eder.",

  "paging.none": "Tek sayfa",
  "paging.none.hint": "yalnızca şu an görünen öğeler",
  "paging.scroll": "Otomatik kaydırma",
  "paging.scroll.hint": "daha fazla öğe yüklemek için aşağı kaydırır",
  "paging.navigate": "Sonraki sayfa",
  "paging.navigate.hint": "sonraki sayfa bağlantısına tıklayıp onu izler",
  "paging.click_button": "Daha fazla yükle",
  "paging.click_button.hint": "aynı sayfadaki “Daha fazla” düğmesine tıklar",

  "urls.title": "Adresler",
  "urls.count": "{count} adres",
  "urls.placeholder": "Her satıra bir adres",
  "urls.file": "CSV ya da metin dosyasından",

  "pages.intro": "Birbirine benzeyen birçok sayfadan aynı alanlar: adreslerini verin.",
  "pages.fromRun": "Önceki bir çalıştırmadan",
  "pages.chooseRun": "Bir çalıştırma seçin…",
  "pages.urlColumn": "Adres sütunu",
  "pages.chooseColumn": "Bir sütun seçin…",
  "pages.noUrlColumn": "Bu çalıştırmada adres sütunu yok.",
  "pages.auto": "Otomatik (schema.org / JSON-LD)",
  "pages.meta": "Sayfa bilgileri (meta)",
  "pages.phone": "Telefon numaraları",
  "pages.pick": "Bu sayfadan bir alan seç",
  "pages.pickHint": "Bu sayfada bir alana tıklayın (çıkaracağınız sayfalardan biri olmalı). Esc iptal eder.",

  "contacts.intro": "Sayfaların ve alt sayfalarının e-postaları ve sosyal medya profilleri.",
  "contacts.emails": "E-postalar",
  "contacts.emailsHint": "düz, mailto ve gizlenmiş (“ad [at] site [dot] com”)",
  "contacts.social": "Sosyal medya profilleri",
  "contacts.socialHint": "LinkedIn, X, Facebook, Instagram, YouTube, TikTok, GitHub, Pinterest",
  "contacts.depth": "Alt sayfa derinliği",
  "contacts.perPage": "Sayfa başına alt sayfa",
  "contacts.sameDomain": "Aynı alan adında kal",

  "text.intro": "Sayfaların ana metni, kelime sayısı ve sayfa bilgileriyle.",
  "text.clean": "Metni temizle (boşluklar, yinelenen satırlar)",
  "text.ads": "Reklamları ve paylaşım / çerez bloklarını çıkar",
  "text.nav": "Menüyü, üst ve alt bilgiyi çıkar",
  "text.meta": "Sayfa bilgilerini ekle",

  "shopify.intro": "Bir Shopify mağazasının ürünleri, içe aktarmaya hazır CSV olarak.",
  "shopify.url": "Mağaza adresi",
  "shopify.detect": "Mağazayı bul",
  "shopify.notStore": "Bu bir Shopify mağazası değil (/meta.json ya da /products.json yok).",
  "shopify.products": "{count} ürün",
  "shopify.collections": "{count} koleksiyon",
  "shopify.detail": "Ayrıntılı tarama",
  "shopify.detailHint": "barkod ve stok: ürün başına bir istek",
  "shopify.inStock": "Yalnızca stoktaki varyantlar",
  "shopify.collectionsField": "Koleksiyonlar (isteğe bağlı)",
  "shopify.collectionsHint": "kısa adlar, virgülle ayrılmış",
  "shopify.maxRows": "En fazla satır",
  "shopify.maxRowsHint": "bir ürünün tamamından sonra durur",

  "maps.intro": "Bu sekmede Google Maps'te arama yapın (örneğin “Kadıköy kahve”), sonra devam edin.",
  "maps.how": "Sonuç listesi bu sekmede kaydırılır; her yer arka planda bir sekmede açılır.",
  "maps.notMaps": "Önce bu sekmede Google Maps'i açıp yer arayın.",
  "maps.max": "En fazla yer",

  "images.intro": "Sayfadaki tüm görseller, boyutlarına göre gruplanmış: indirin ya da tabloya alın.",
  "images.scan": "Bu sayfayı tara",
  "images.rescan": "Yeniden tara",
  "images.none": "Bu sayfada görsel bulunamadı.",
  "images.groups": "Gruplar",
  "images.chosen": "{count} seçili",
  "images.names": "Dosya adları",
  "images.namesHint": "Örnek: {example} · {index}, {name}, {alt}, {width}, {height}, {group}, {size}, {host} ya da herhangi bir sütun",
  "images.download": "{count} görseli indir",
  "images.needPermission": "İndirmek için indirme izni gerekiyor.",
  "images.started": "{count} indirme başladı → İndirilenler/{folder}",
  "images.toTable": "Tabloya al",

  "run.start": "Çalıştır",
  "run.startCount": "Çalıştır · {count} adres",
  "run.running": "Çalışıyor",
  "run.rows": "satır",
  "run.pages": "sayfa",
  "run.elapsed": "süre",
  "run.liveText": "{count} satır, sayfa {pages}",
  "run.stop": "Durdur",
  "run.openInMasa": "Masada aç",
  "run.firstRows": "İlk satırlar",
  "run.editHint": "Buradaki değişiklikler çalıştırmaya kaydedilir.",
  "run.notSaved": "Kaydedilmedi: {error}",
  "run.again": "Ayarları değiştir",
  "run.done": "Bitti",

  "status.completed": "Tamamlandı",
  "status.partial": "Kısmen tamamlandı",
  "status.running": "Çalışıyor",
  "status.failed": "Başarısız",
  "status.cancelled": "Durduruldu",

  "recipe.make": "Tarif yap",
  "recipe.name": "Tarif adı",
  "recipe.schedule": "Zamanlama (cron, isteğe bağlı)",
  "recipe.scheduleHint": "örneğin 0 8 * * * — her gün 08:00",
  "recipe.key": "Fark için anahtar sütun (isteğe bağlı)",
  "recipe.noKey": "Anahtar sütun yok",
  "recipe.nothing": "Önce neyin çıkarılacağını seçin.",
  "recipe.saved": "“{name}” kaydedildi — Tarifler'de.",
  "recipe.downloaded": "Bağlı daemon yok: bunun yerine bir .recipe.json dosyası indirildi (eşleştirdikten sonra Tarifler'den içe aktarın).",

  "recipes.title": "Tarifler",
  "recipes.needDaemon": "Tarifler için daemon gerekli: onları o saklar ve zamanında çalıştırır.",
  "recipes.import": "İçe aktar",
  "recipes.empty": "Henüz tarif yok — bir çalıştırmadan sonra “Tarif yap”ı kullanın.",
  "recipes.urlsAtRun": "adresler çalıştırırken verilir",
  "recipes.lastRun": "Son çalıştırma: {status}, {count} satır",
  "recipes.schedule": "Zamanlama",
  "recipes.runNow": "Şimdi çalıştır",
  "recipes.running": "Çalışıyor…",
  "recipes.confirmDelete": "Gerçekten sil",
  "recipes.ran": "{name}: {status}, {count} satır",
  "recipes.sinkErrors": "teslim hataları: {errors}",
  "recipes.imported": "“{name}” içe aktarıldı",

  "settings.look": "Dil ve tema",
  "settings.lang": "Dil",
  "settings.langAuto": "Otomatik (tarayıcı dili)",
  "settings.theme": "Tema",
  "settings.themeSystem": "Sistemi izle",
  "settings.themeLight": "Açık (Tarla)",
  "settings.themeDark": "Koyu (Gece tarlası)",
  "settings.blockers": "Çıkarmadan önce engeller",
  "settings.blockersHow": "Hallet = kaldır ya da bekle · Uyar = mümkünse kapat · Hata = sayfa başarısız olur",
  "settings.solver": "Captcha çözücü (isteğe bağlı, varsayılan kapalı)",
  "settings.solverHow": "reCAPTCHA v2, hCaptcha ve Turnstile'ı kendi 2Captcha ya da CapSolver hesabınızla çözer. Çözülen her captcha sağlayıcı tarafından ücretlendirilir (1.000 başına yaklaşık 1–3 $); bir çalıştırmada en fazla {max} tane çözülür. Anahtar bu tarayıcıda kalır ve yalnızca sağlayıcıya gider — daemon'a, tariflere ya da kayıtlara asla.",
  "settings.useSolver": "Çözücüyü kullan",
  "settings.provider": "Sağlayıcı",
  "settings.key": "API anahtarı",
  "settings.endpoint": "API adresi (gelişmiş)",
  "settings.endpointHint": "uyumlu bir servis; https, http yalnızca localhost için",
  "settings.needKey": "Çözücü API anahtarınızı girin ya da çözücüyü kapatın.",
  "settings.badEndpoint": "API adresi https olmalı (http yalnızca localhost için).",
  "settings.saved": "Kaydedildi.",

  "action.handle": "Hallet",
  "action.warn": "Uyar",
  "action.error": "Hata",

  "blocker.consent_banner": "Çerez / onay bandı",
  "blocker.age_verification": "Yaş doğrulama",
  "blocker.newsletter_popup": "Bülten penceresi",
  "blocker.other_popup": "Diğer açılır pencere",
  "blocker.country_chooser": "Ülke seçici",
  "blocker.cloudflare_turnstile": "Cloudflare Turnstile",
  "blocker.recaptcha_v2": "reCAPTCHA v2",
  "blocker.hcaptcha": "hCaptcha",
  "blocker.recaptcha_v3": "reCAPTCHA v3",
  "blocker.datadome": "DataDome",
  "blocker.custom_captcha": "Diğer captcha",
};
```

- [ ] **Step 4: Run the test — expect PASS** (5 tests)

```bash
safe npx vitest run extension/test/i18n.test.ts
```

- [ ] **Step 5: Gates — expect PASS**

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

- [ ] **Step 6: Commit**

```bash
git add -A extension
git commit -m "feat(ext): Turkish and English UI dictionaries, t() with plurals, language from Chrome or the lang setting" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Icons and the kit (Button, Card, Chip, StatusDot, Field, Select, Toggle, Tabs, EmptyState, Logo, Stepper)

**Files:**
- Create: `extension/src/ui/icons.tsx`, `extension/src/ui/kit/index.tsx`, `extension/src/ui/kit/Logo.tsx`, `extension/src/ui/kit/Stepper.tsx`, `extension/test/render.tsx`, `extension/test/kit.test.tsx`
- Modify: `vitest.config.ts`, `extension/static/theme.css` (append the kit section)

- [ ] **Step 1: Let Vitest run `.test.tsx` files**

In `vitest.config.ts`, replace:

```ts
    include: ["extension/test/**/*.test.ts", "daemon/test/**/*.test.ts"],
```

with:

```ts
    include: ["extension/test/**/*.test.{ts,tsx}", "daemon/test/**/*.test.ts"],
```

- [ ] **Step 2: Write the render helper and the failing kit test**

Create `extension/test/render.tsx`:

```tsx
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Renders into a fresh container with react-dom (no testing library); returns it and an unmount. */
export function render(ui: ReactElement): { el: HTMLElement; unmount: () => void } {
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  act(() => root.render(ui));
  return {
    el,
    unmount: () => {
      act(() => root.unmount());
      el.remove();
    },
  };
}

export const click = (el: Element | null | undefined) => act(() => void (el as HTMLElement).click());
export const key = (el: Element | null | undefined, k: string) => act(() => void el!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));
export const byText = (root: ParentNode, sel: string, text: string) => [...root.querySelectorAll(sel)].find((e) => e.textContent?.trim() === text);
```

Create `extension/test/kit.test.tsx`:

```tsx
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLang } from "../src/ui/i18n";
import { Button, StatusDot, Toggle } from "../src/ui/kit";
import { backFrom, Stepper } from "../src/ui/kit/Stepper";
import { click, render } from "./render";

beforeEach(() => setLang("tr"));
afterEach(() => (document.body.innerHTML = ""));

describe("stepper", () => {
  it("back goes one step back, home from step 1, nowhere while step 3 runs", () => {
    expect(backFrom(1, false)).toBe("home");
    expect(backFrom(2, false)).toBe(1);
    expect(backFrom(3, false)).toBe(2);
    expect(backFrom(3, true)).toBe(3);
  });
  it("shows the tool name, 2 / 3, the step names and an accessible progress bar", () => {
    const onBack = vi.fn();
    const { el } = render(
      <Stepper title="Liste" step={2} onBack={onBack}>
        <p>içerik</p>
      </Stepper>,
    );
    expect(el.querySelector("h2")?.textContent).toBe("Liste");
    expect(el.querySelector(".stepper-count")?.textContent).toBe("2 / 3");
    expect([...el.querySelectorAll(".stepper-steps li")].map((li) => li.textContent)).toEqual(["Seç", "Ayarla", "Çalıştır"]);
    expect(el.querySelector('[aria-current="step"]')?.textContent).toBe("Ayarla");
    const bar = el.querySelector('[role="progressbar"]')!;
    expect(bar.getAttribute("aria-valuenow")).toBe("2");
    expect(bar.getAttribute("aria-valuetext")).toBe("Ayarla");
    click(el.querySelector('button[aria-label="Geri"]'));
    expect(onBack).toHaveBeenCalledOnce();
  });
  it("disables the back arrow while the run step is running", () => {
    const { el } = render(<Stepper title="Liste" step={3} running onBack={() => {}}>{null}</Stepper>);
    expect((el.querySelector('button[aria-label="Geri"]') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("kit", () => {
  it("an icon-only button is named by its label; the icon is hidden from screen readers", () => {
    const { el } = render(<Button icon="more" label="Diğer" />);
    const b = el.querySelector("button")!;
    expect(b.getAttribute("aria-label")).toBe("Diğer");
    expect(b.getAttribute("type")).toBe("button");
    expect(b.classList.contains("btn-icon")).toBe(true);
    expect(b.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });
  it("a toggle is a switch", () => {
    const onChange = vi.fn();
    const { el } = render(<Toggle label="Veriyi temizle" checked={false} onChange={onChange} />);
    const input = el.querySelector('input[role="switch"]')!;
    click(input);
    expect(onChange).toHaveBeenCalledWith(true);
  });
  it("a status dot carries its meaning as text, not only colour", () => {
    const { el } = render(<StatusDot tone="ok" label="Tamamlandı" />);
    const dot = el.querySelector(".dot")!;
    expect(dot.getAttribute("aria-label")).toBe("Tamamlandı");
    expect(dot.getAttribute("title")).toBe("Tamamlandı");
  });
});
```

- [ ] **Step 3: Run it — expect FAIL** (`Failed to resolve import "../src/ui/kit"`)

```bash
safe npx vitest run extension/test/kit.test.tsx
```

- [ ] **Step 4: Implement the icons and the kit**

Create `extension/src/ui/icons.tsx`:

```tsx
// Tabler Icons, outline set — MIT License, Copyright (c) 2020-2026 Paweł Kuna, https://tabler.io/icons.
// Path data copied from @tabler/icons 3.48.0 (each icon's <path> elements joined into one d; the empty frame path dropped).
const PATHS = {
  list: "M13 5h8M13 9h5M13 15h8M13 19h5M3 5a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1l0 -4M3 15a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1l0 -4",
  pages: "M15 3v4a1 1 0 0 0 1 1h4M18 17h-7a2 2 0 0 1 -2 -2v-10a2 2 0 0 1 2 -2h4l5 5v7a2 2 0 0 1 -2 2M16 17v2a2 2 0 0 1 -2 2h-7a2 2 0 0 1 -2 -2v-10a2 2 0 0 1 2 -2h2",
  contacts: "M20 6v12a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2v-12a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2M10 16h6M11 11a2 2 0 1 0 4 0a2 2 0 1 0 -4 0M4 8h3M4 12h3M4 16h3",
  text: "M14 3v4a1 1 0 0 0 1 1h4M17 21h-10a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2M9 9l1 0M9 13l6 0M9 17l6 0",
  images: "M15 8h.01M3 6a3 3 0 0 1 3 -3h12a3 3 0 0 1 3 3v12a3 3 0 0 1 -3 3h-12a3 3 0 0 1 -3 -3v-12M3 16l5 -5c.928 -.893 2.072 -.893 3 0l5 5M14 14l1 -1c.928 -.893 2.072 -.893 3 0l3 3",
  shopify: "M6.331 8h11.339a2 2 0 0 1 1.977 2.304l-1.255 8.152a3 3 0 0 1 -2.966 2.544h-6.852a3 3 0 0 1 -2.965 -2.544l-1.255 -8.152a2 2 0 0 1 1.977 -2.304M9 11v-5a3 3 0 0 1 6 0v5",
  maps: "M9 11a3 3 0 1 0 6 0a3 3 0 0 0 -6 0M17.657 16.657l-4.243 4.243a2 2 0 0 1 -2.827 0l-4.244 -4.243a8 8 0 1 1 11.314 0",
  back: "M5 12l14 0M5 12l6 6M5 12l6 -6",
  next: "M5 12l14 0M13 18l6 -6M13 6l6 6",
  masa: "M3 5a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-14M3 10h18M10 3v18",
  more: "M4 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0M11 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0M18 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0",
  close: "M18 6l-12 12M6 6l12 12",
  edit: "M4 20h4l10.5 -10.5a2.828 2.828 0 1 0 -4 -4l-10.5 10.5v4M13.5 6.5l4 4",
  grip: "M8 5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0M8 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0M8 19a1 1 0 1 0 2 0a1 1 0 1 0 -2 0M14 5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0M14 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0M14 19a1 1 0 1 0 2 0a1 1 0 1 0 -2 0",
  trash: "M4 7l16 0M10 11l0 6M14 11l0 6M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2 -2l1 -12M9 7v-3a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v3",
  download: "M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2M7 11l5 5l5 -5M12 4l0 12",
  check: "M5 12l5 5l10 -10",
  warn: "M12 9v4M10.363 3.591l-8.106 13.534a1.914 1.914 0 0 0 1.636 2.871h16.214a1.914 1.914 0 0 0 1.636 -2.87l-8.106 -13.536a1.914 1.914 0 0 0 -3.274 0M12 16h.01",
  ok: "M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0M9 12l2 2l4 -4",
  fail: "M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0M10 10l4 4m0 -4l-4 4",
  plug: "M7 12l5 5l-1.5 1.5a3.536 3.536 0 1 1 -5 -5l1.5 -1.5M17 12l-5 -5l1.5 -1.5a3.536 3.536 0 1 1 5 5l-1.5 1.5M3 21l2.5 -2.5M18.5 5.5l2.5 -2.5M10 11l-2 2M13 14l-2 2",
  pick: "M8 13v-8.5a1.5 1.5 0 0 1 3 0v7.5M11 11.5v-2a1.5 1.5 0 0 1 3 0v2.5M14 10.5a1.5 1.5 0 0 1 3 0v1.5M17 11.5a1.5 1.5 0 0 1 3 0v4.5a6 6 0 0 1 -6 6h-2h.208a6 6 0 0 1 -5.012 -2.7l-.196 -.3c-.312 -.479 -1.407 -2.388 -3.286 -5.728a1.5 1.5 0 0 1 .536 -2.022a1.867 1.867 0 0 1 2.28 .28l1.47 1.47M5 3l-1 -1M4 7h-1M14 3l1 -1M15 6h1",
  refresh: "M20 11a8.1 8.1 0 0 0 -15.5 -2m-.5 -4v4h4M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4",
  upload: "M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2M7 9l5 -5l5 5M12 4l0 12",
  plus: "M12 5l0 14M5 12l14 0",
  external: "M12 6h-6a2 2 0 0 0 -2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-6M11 13l9 -9M15 4h5v5",
  recipe: "M12 3c1.918 0 3.52 1.35 3.91 3.151a4 4 0 0 1 2.09 7.723l0 7.126h-12v-7.126a4 4 0 1 1 2.092 -7.723a4 4 0 0 1 3.908 -3.151M6.161 17.009l11.839 -.009",
  stop: "M5 7a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v10a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2l0 -10",
  settings: "M10.325 4.317c.426 -1.756 2.924 -1.756 3.35 0a1.724 1.724 0 0 0 2.573 1.066c1.543 -.94 3.31 .826 2.37 2.37a1.724 1.724 0 0 0 1.065 2.572c1.756 .426 1.756 2.924 0 3.35a1.724 1.724 0 0 0 -1.066 2.573c.94 1.543 -.826 3.31 -2.37 2.37a1.724 1.724 0 0 0 -2.572 1.065c-.426 1.756 -2.924 1.756 -3.35 0a1.724 1.724 0 0 0 -2.573 -1.066c-1.543 .94 -3.31 -.826 -2.37 -2.37a1.724 1.724 0 0 0 -1.065 -2.572c-1.756 -.426 -1.756 -2.924 0 -3.35a1.724 1.724 0 0 0 1.066 -2.573c-.94 -1.543 .826 -3.31 2.37 -2.37c1 .608 2.296 .07 2.572 -1.065M9 12a3 3 0 1 0 6 0a3 3 0 0 0 -6 0",
  clock: "M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0M12 7v5l3 3",
  offline: "M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0M3.6 9h16.8M3.6 15h16.8M11.5 3a17 17 0 0 0 0 18M12.5 3a17 17 0 0 1 0 18",
  info: "M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0M12 9h.01M11 12h1v4h1",
  spinner: "M12 3a9 9 0 1 0 9 9",
  undo: "M9 14l-4 -4l4 -4M5 10h11a4 4 0 1 1 0 8h-1",
} as const;

export type IconName = keyof typeof PATHS;

/** A 24×24 outline icon in currentColor. Decorative (aria-hidden) unless label is given. */
export function Icon({ name, size = 18, label }: { name: IconName; size?: number; label?: string }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
```

Create `extension/src/ui/kit/index.tsx`:

```tsx
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Icon, type IconName } from "../icons";

export { Logo } from "./Logo";

export type Tone = "neutral" | "accent" | "ok" | "warn" | "danger";

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> & { variant?: "primary" | "secondary" | "ghost" | "danger"; icon?: IconName; label?: string };

/** A button; `label` is the accessible name and tooltip (required in practice for icon-only buttons). */
export function Button({ variant = "secondary", icon, label, className, children, ...rest }: ButtonProps) {
  const cls = ["btn", `btn-${variant}`, children ? "" : "btn-icon", className ?? ""].filter(Boolean).join(" ");
  return (
    <button type="button" className={cls} aria-label={label} title={label} {...rest}>
      {icon && <Icon name={icon} />}
      {children}
    </button>
  );
}

export function Card({ title, actions, className, children }: { title?: ReactNode; actions?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={className ? `card ${className}` : "card"}>
      {(title || actions) && (
        <header className="card-head">
          {title && <h3>{title}</h3>}
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

/** A small tinted label; the text carries the meaning, the tone only underlines it. */
export const Chip = ({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) => <span className={`tag tone-${tone}`}>{children}</span>;

/** A coloured dot with its meaning as tooltip and accessible name (never colour alone). */
export const StatusDot = ({ tone, label }: { tone: Tone; label: string }) => <span className={`dot tone-${tone}`} role="img" aria-label={label} title={label} />;

/** A labelled form control: the label wraps the control, an optional hint sits under it. */
export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function Select<V extends string>({ value, options, onChange, label }: { value: V; options: { value: V; label: string }[]; onChange: (v: V) => void; label?: string }) {
  return (
    <select className="input" value={value} aria-label={label} onChange={(e) => onChange(e.target.value as V)}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/** A checkbox drawn as a switch (role=switch, so screen readers say on/off). */
export function Toggle({ label, hint, checked, disabled, onChange }: { label: ReactNode; hint?: ReactNode; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="toggle">
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle-track" aria-hidden="true" />
      <span className="toggle-text">
        {label}
        {hint && <span className="field-hint">{hint}</span>}
      </span>
    </label>
  );
}

export function Tabs<V extends string>({ value, tabs, onChange, label }: { value: V; tabs: { value: V; label: string }[]; onChange: (v: V) => void; label: string }) {
  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {tabs.map((tab) => (
        <button key={tab.value} type="button" role="tab" aria-selected={tab.value === value} className="tab" onClick={() => onChange(tab.value)}>
          {tab.label}
        </button>
      ))}
    </div>
  );
}

/** Empty, error and "daemon needed" states: an icon, one short sentence and at most one action. */
export function EmptyState({ icon, tone = "neutral", text, action }: { icon: IconName; tone?: Tone; text: ReactNode; action?: ReactNode }) {
  return (
    <div className={`empty tone-${tone}`}>
      <Icon name={icon} size={22} />
      <p>{text}</p>
      {action}
    </div>
  );
}
```

Create `extension/src/ui/kit/Logo.tsx`:

```tsx
import { H_PATH } from "./logoPath";

/** The "h" monogram. Colours come from theme.css (soil tile on light, cream tile on dark). */
export function Logo({ size = 28, label }: { size?: number; label?: string }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 64 64" focusable="false" {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}>
      <rect width="64" height="64" rx="14" fill="var(--logo-tile)" />
      <path d={H_PATH} fill="var(--logo-letter)" />
      <ellipse cx="45" cy="16" rx="4" ry="8" fill="var(--logo-leaf)" transform="rotate(35 45 16)" />
    </svg>
  );
}
```

Create `extension/src/ui/kit/Stepper.tsx`:

```tsx
import { useState, type ReactNode } from "react";
import { t } from "../i18n";
import { Button } from "./index";

export type Step = 1 | 2 | 3;

/** Where the back arrow leads: the previous step, home from step 1, and nowhere while step 3 is running. */
export const backFrom = (step: Step, running: boolean): Step | "home" => (step === 1 ? "home" : step === 3 && running ? 3 : ((step - 1) as Step));

/** The step state of a tool flow and its back action (onHome leaves the tool). */
export function useStepper(onHome: () => void, running: boolean): [Step, (s: Step) => void, () => void] {
  const [step, setStep] = useState<Step>(1);
  const back = () => {
    const to = backFrom(step, running);
    if (to === "home") onHome();
    else setStep(to);
  };
  return [step, setStep, back];
}

/** The shared Seç → Ayarla → Çalıştır frame: back arrow, tool name, "2 / 3", a thin progress bar and the step names. */
export function Stepper({ title, step, running = false, onBack, children }: { title: string; step: Step; running?: boolean; onBack: () => void; children: ReactNode }) {
  const names = [t("step.pick"), t("step.setup"), t("step.run")];
  return (
    <div className="stepper">
      <div className="stepper-head">
        <Button variant="ghost" icon="back" label={t("common.back")} disabled={backFrom(step, running) === step} onClick={onBack} />
        <h2>{title}</h2>
        <span className="stepper-count">{t("step.count", { step, total: 3 })}</span>
      </div>
      <div className="stepper-bar" role="progressbar" aria-label={t("step.progress")} aria-valuemin={1} aria-valuemax={3} aria-valuenow={step} aria-valuetext={names[step - 1]}>
        <span style={{ width: `${(step / 3) * 100}%` }} />
      </div>
      <ol className="stepper-steps">
        {names.map((n, i) => (
          <li key={n} aria-current={i + 1 === step ? "step" : undefined}>
            {n}
          </li>
        ))}
      </ol>
      {children}
    </div>
  );
}
```

Append the kit section to the end of `extension/static/theme.css` (after the `.sr-only` line):

```bash
cat >> extension/static/theme.css <<'EOF'

/* kit (extension/src/ui/kit) */
.tone-neutral{--tone:var(--text-2)}.tone-accent{--tone:var(--accent)}.tone-ok{--tone:var(--ok)}.tone-warn{--tone:var(--warn)}.tone-danger{--tone:var(--danger)}
.icon{flex:none;display:block}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:32px;padding:5px 12px;border-radius:8px;border:1px solid var(--border-strong);background:var(--card);color:var(--text);font-weight:500;cursor:pointer;white-space:nowrap;text-decoration:none}
.btn:hover{border-color:var(--accent)}
.btn:disabled{opacity:.45;cursor:not-allowed}
.btn-primary{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
.btn-primary:hover{filter:brightness(1.06)}
.btn-ghost{background:transparent;border-color:transparent;color:var(--text-2)}
.btn-ghost:hover{background:var(--surface);border-color:transparent;color:var(--text)}
.btn-danger{border-color:var(--danger);color:var(--danger);background:transparent}
.btn-icon{width:32px;padding:0}
.card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:12px;display:flex;flex-direction:column;gap:10px;min-width:0}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:24px}
.card-head h3{font-size:14px}
.tag{display:inline-flex;align-items:center;gap:4px;border-radius:999px;padding:1px 8px;font-size:12px;font-weight:500;background:color-mix(in srgb,var(--tone) 16%,transparent);color:color-mix(in srgb,var(--tone) 62%,var(--text))}
.dot{display:inline-block;flex:none;width:9px;height:9px;border-radius:50%;background:var(--tone)}
.field{display:flex;flex-direction:column;gap:4px;min-width:0}
.field-label{font-weight:500}
.field-hint{display:block;color:var(--text-2);font-size:12px;font-weight:400}
.input{width:100%;min-height:32px;padding:6px 9px;border:1px solid var(--border-strong);border-radius:8px;background:var(--card);color:var(--text)}
textarea.input{resize:vertical;min-height:80px}
.toggle{display:flex;align-items:flex-start;gap:10px;cursor:pointer;min-height:28px;position:relative}
.toggle input{position:absolute;opacity:0;width:34px;height:20px;margin:0;cursor:pointer}
.toggle-track{flex:none;width:34px;height:20px;border-radius:999px;background:var(--border-strong);position:relative;transition:background .15s}
.toggle-track::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:var(--card);transition:transform .15s}
.toggle input:checked+.toggle-track{background:var(--accent)}
.toggle input:checked+.toggle-track::after{transform:translateX(14px)}
.toggle input:focus-visible+.toggle-track{outline:2px solid var(--accent);outline-offset:2px}
.toggle input:disabled+.toggle-track{opacity:.45}
.toggle-text{padding-top:1px;min-width:0}
.tabs{display:flex;gap:4px;border-bottom:1px solid var(--border);overflow-x:auto}
.tab{background:none;border:0;border-bottom:2px solid transparent;padding:8px 10px;min-height:32px;color:var(--text-2);font-weight:500;cursor:pointer;white-space:nowrap}
.tab[aria-selected="true"]{color:var(--text);border-bottom-color:var(--accent)}
.empty{display:flex;flex-direction:column;align-items:center;text-align:center;gap:8px;padding:14px 8px;color:var(--text-2)}
.empty .icon{color:var(--tone)}
.empty p{margin:0;color:var(--text)}
.logo{flex:none;display:block}
.stepper{display:flex;flex-direction:column;gap:10px}
.stepper-head{display:flex;align-items:center;gap:6px}
.stepper-head h2{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.stepper-count{color:var(--text-2);font-variant-numeric:tabular-nums}
.stepper-bar{height:3px;border-radius:2px;background:var(--border);overflow:hidden}
.stepper-bar span{display:block;height:100%;background:var(--accent);transition:width .2s}
.stepper-steps{display:flex;justify-content:space-between;margin:0;padding:0;list-style:none;color:var(--text-2);font-size:12px}
.stepper-steps [aria-current="step"]{color:var(--text);font-weight:500}
.chips{display:flex;flex-wrap:wrap;gap:6px}
.chip{display:inline-flex;align-items:center;gap:0;min-height:30px;border:1px solid var(--border-strong);border-radius:999px;padding:0 2px 0 10px;background:var(--surface);font-size:12px;cursor:grab;max-width:100%}
.chip>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.chip input{width:9em;min-height:22px;padding:0 6px;font-size:12px;border:1px solid var(--accent);border-radius:6px;background:var(--card)}
.chip-btn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:6px;background:none;color:var(--text-2);cursor:pointer}
.chip-btn:hover{color:var(--accent);background:var(--card)}
.drop-before{box-shadow:inset 3px 0 0 var(--accent)}.drop-after{box-shadow:inset -3px 0 0 var(--accent)}
tr.drop-before{box-shadow:inset 0 3px 0 var(--accent)}tr.drop-after{box-shadow:inset 0 -3px 0 var(--accent)}
.muted{color:var(--text-2)}
.error{color:var(--danger);overflow-wrap:anywhere}
p{margin:0}
.row{display:flex;align-items:center;gap:8px;min-width:0}
.actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.ellipsis{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
EOF
```

- [ ] **Step 5: Run the test — expect PASS** (6 tests)

```bash
safe npx vitest run extension/test/kit.test.tsx
```

- [ ] **Step 6: Gates — expect PASS**

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

- [ ] **Step 7: Commit**

```bash
git add -A vitest.config.ts extension
git commit -m "feat(ext): Tabler icons and the UI kit (button, card, chip, status dot, field, select, toggle, tabs, empty state, logo, stepper)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: "Bu sayfada" probe — content command and ranking

**Files:**
- Modify: `extension/src/messages.ts`, `extension/src/content/index.ts`
- Create: `extension/src/ui/sidepanel/probe.ts`, `extension/test/probe.test.ts`

- [ ] **Step 1: Write the failing test** (stubbed probes; a 30 ms budget for the late-probe case)

Create `extension/test/probe.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import type { ShopInfo } from "../src/core/shopify";
import type { PageFacts } from "../src/messages";
import { suggest, type Probes } from "../src/ui/sidepanel/probe";

const shop: ShopInfo = { name: "Kahve Dükkanı", domain: "kahve.myshopify.com", products: 12, collections: 2, currency: "TRY", location: "" };
const facts = (f: Partial<PageFacts>): PageFacts => ({ shopify: false, list: null, words: 0, ...f });
const probes = (s: ShopInfo | null, p: PageFacts): Probes => ({ shopify: async () => s, page: async () => p });
const never = <T,>() => new Promise<T>(() => {});

describe("Bu sayfada suggestion", () => {
  it("chrome:// and other non-http pages are unsupported, without probing", async () => {
    const p = { shopify: vi.fn(), page: vi.fn() };
    for (const url of ["chrome://extensions/", "about:blank", "file:///tmp/a.html", undefined]) expect(await suggest(url, p)).toEqual({ kind: "unsupported" });
    expect(p.shopify).not.toHaveBeenCalled();
    expect(p.page).not.toHaveBeenCalled();
  });
  it("a Google Maps search is Maps, from the URL alone", async () => {
    const p = { shopify: vi.fn(), page: vi.fn() };
    expect(await suggest("https://www.google.com/maps/search/kahve", p)).toEqual({ kind: "maps" });
    expect(p.page).not.toHaveBeenCalled();
  });
  it("ranks Shopify over a list over text; the store is asked at the page's origin, only when the page has Shopify markers", async () => {
    const shopify = vi.fn(async () => shop);
    const rich = { list: { count: 24, next: true }, words: 900 };
    expect(await suggest("https://kahve.test/collections/all?page=2", { shopify, page: async () => facts({ shopify: true, ...rich }) })).toEqual({ kind: "shopify", name: "Kahve Dükkanı" });
    expect(shopify).toHaveBeenCalledWith("https://kahve.test", expect.any(AbortSignal));
    shopify.mockClear();
    expect(await suggest("https://shop.test/", { shopify, page: async () => facts(rich) })).toEqual({ kind: "list", count: 24, next: true });
    expect(shopify).not.toHaveBeenCalled();
    expect(await suggest("https://shop.test/", probes(null, facts({ shopify: true, ...rich })))).toEqual({ kind: "list", count: 24, next: true });
    expect(await suggest("https://blog.test/post", probes(null, facts({ words: 300 })))).toEqual({ kind: "text", words: 300 });
  });
  it("suggests nothing below 300 words and no list", async () => {
    expect(await suggest("https://blog.test/", probes(null, facts({ words: 299 })))).toEqual({ kind: "none" });
  });
  it("a failing or late probe counts as nothing found; the budget aborts the store request", async () => {
    let signal: AbortSignal | undefined;
    const slowShop: Probes["shopify"] = (_o, s) => ((signal = s), never());
    const t0 = Date.now();
    expect(await suggest("https://shop.test/", { shopify: slowShop, page: async () => facts({ shopify: true, list: { count: 5, next: false } }) }, 30)).toEqual({ kind: "list", count: 5, next: false });
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(signal?.aborted).toBe(true);
    expect(await suggest("https://shop.test/", { shopify: async () => shop, page: () => never() }, 30)).toEqual({ kind: "none" });
    expect(await suggest("https://shop.test/", { shopify: async () => shop, page: async () => Promise.reject(new Error("no content script")) }, 30)).toEqual({ kind: "none" });
  });
});
```

- [ ] **Step 2: Run it — expect FAIL** (`Failed to resolve import "../src/ui/sidepanel/probe"`)

```bash
safe npx vitest run extension/test/probe.test.ts
```

- [ ] **Step 3: Add the content command** (no waiting: the panel gives the whole probe 3 s)

In `extension/src/messages.ts`, replace:

```ts
  | { cmd: "unblock"; policy: UnblockerPolicy };
```

with:

```ts
  | { cmd: "unblock"; policy: UnblockerPolicy }
  | { cmd: "probe" };

/** The panel's "Bu sayfada" probe: Shopify markers in the page, the best detected list (items, next/load-more control present) and the main text's word count. */
export type PageFacts = { shopify: boolean; list: { count: number; next: boolean } | null; words: number };
```

In `extension/src/content/index.ts`, replace:

```ts
import type { DetailsStep, Row } from "@hasat/shared";
```

with:

```ts
import { DEFAULT_TEXT, type DetailsStep, type Row } from "@hasat/shared";
```

In `extension/src/content/index.ts`, replace:

```ts
import type { ContentMsg, PickCancelled, Picked, PickKind } from "../messages";
```

with:

```ts
import type { ContentMsg, PageFacts, PickCancelled, Picked, PickKind } from "../messages";
```

In `extension/src/content/index.ts`, replace:

```ts
    case "unblock":
      return unblockPage(document, m.policy);
```

with:

```ts
    case "unblock":
      return unblockPage(document, m.policy);
    case "probe": {
      // the page as it is now (no waiting): the panel gives the whole probe 3 s
      const [best] = detectLists(document, 1);
      const container = best ? resolve(document, best.list.container) : null;
      const facts: PageFacts = {
        // ponytail: theme-asset markers only; a headless (Hydrogen) store without them is not suggested — the Shopify tool still works
        shopify: !!document.querySelector('link[href*="cdn.shopify.com"],script[src*="cdn.shopify.com"],meta[name="shopify-digital-wallet"],meta[name="shopify-checkout-api-token"]'),
        list: best ? { count: best.count, next: !!findNextButton(document, container) } : null,
        words: Number(mainText(document, { ...DEFAULT_TEXT, includeMetadata: false }).word_count),
      };
      return facts;
    }
```

- [ ] **Step 4: Implement the ranking**

Create `extension/src/ui/sidepanel/probe.ts`:

```ts
import { isMapsUrl } from "../../core/maps";
import type { ShopInfo } from "../../core/shopify";
import type { PageFacts } from "../../messages";

export type Suggestion =
  | { kind: "unsupported" }
  | { kind: "none" }
  | { kind: "maps" }
  | { kind: "shopify"; name: string }
  | { kind: "list"; count: number; next: boolean }
  | { kind: "text"; words: number };

/** The two probes that need the page or the network; stubbed in tests. */
export type Probes = { shopify: (origin: string, signal: AbortSignal) => Promise<ShopInfo | null>; page: () => Promise<PageFacts> };

export const TEXT_WORDS = 300;

/**
 * What the "Bu sayfada" card suggests for a tab, best first: a Google Maps search, a Shopify store, a repeating list, an
 * article (main text ≥ 300 words). Never navigates or opens tabs. The store's /meta.json is asked only when the page carries
 * Shopify markers (no 404s on every other site). Both probes share one budget; a probe that fails or is late counts as
 * "nothing found". Non-http(s) pages are "unsupported".
 */
export async function suggest(url: string | undefined, probes: Probes, budgetMs = 3000): Promise<Suggestion> {
  if (!url || !/^https?:\/\//.test(url)) return { kind: "unsupported" };
  if (isMapsUrl(url)) return { kind: "maps" };
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      ac.abort();
      resolve(null);
    }, budgetMs);
  });
  const within = <T>(p: Promise<T>) => Promise.race([p.catch(() => null), deadline]);
  try {
    const page = await within(probes.page());
    const shop = page?.shopify ? await within(probes.shopify(new URL(url).origin, ac.signal)) : null;
    if (shop) return { kind: "shopify", name: shop.name };
    if (page?.list) return { kind: "list", ...page.list };
    if (page && page.words >= TEXT_WORDS) return { kind: "text", words: page.words };
    return { kind: "none" };
  } finally {
    clearTimeout(timer);
  }
}
```

- [ ] **Step 5: Run the test — expect PASS** (5 tests)

```bash
safe npx vitest run extension/test/probe.test.ts
```

- [ ] **Step 6: Gates — expect PASS**

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

- [ ] **Step 7: Commit**

```bash
git add -A extension
git commit -m "feat(ext): Bu sayfada probe — content command probe (Shopify markers, best list, word count) and its 3 s ranking" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Shared helpers, editable preview, Çalıştır step and "Tarif yap"

**Files:**
- Modify: `extension/src/ui/shared.ts`, `extension/src/ui/edit.tsx`
- Replace: `extension/src/ui/sidepanel/SaveRecipe.tsx` (same props; the old tools keep using it until Task 9)
- Create: `extension/src/ui/sidepanel/PreviewGrid.tsx`, `extension/src/ui/sidepanel/RunStep.tsx`, `extension/test/preview.test.tsx`

- [ ] **Step 1: Write the failing preview test**

Create `extension/test/preview.test.tsx`:

```tsx
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLang } from "../src/ui/i18n";
import { PreviewGrid } from "../src/ui/sidepanel/PreviewGrid";
import { click, key, render } from "./render";

beforeEach(() => setLang("tr"));
afterEach(() => (document.body.innerHTML = ""));

describe("editable preview", () => {
  const cols = [
    { name: "title", from: "title" },
    { name: "price", from: "price" },
  ];
  const rows = [
    { title: "A", price: "1" },
    { title: "B", price: "2" },
    { title: "C", price: "3" },
  ];
  it("renames a column from its chip (Enter saves)", () => {
    const onCols = vi.fn();
    const { el } = render(<PreviewGrid cols={cols} rows={rows} onCols={onCols} />);
    click(el.querySelector('button[aria-label="price adını değiştir"]'));
    const input = el.querySelector(".chip input") as HTMLInputElement;
    input.value = "fiyat";
    key(input, "Enter");
    expect(onCols).toHaveBeenCalledWith([cols[0], { name: "fiyat", from: "price" }]);
  });
  it("without onRows the rows are read-only; with it rows can be deleted, moved with ↑/↓ and cells edited", () => {
    expect(render(<PreviewGrid cols={cols} rows={rows} onCols={() => {}} />).el.querySelector(".rowctl")).toBeNull();
    const onRows = vi.fn();
    const { el } = render(<PreviewGrid cols={cols} rows={rows} onCols={() => {}} onRows={onRows} />);
    click(el.querySelector('button[aria-label="2. satırı sil"]'));
    expect(onRows).toHaveBeenLastCalledWith([rows[0], rows[2]]);
    key(el.querySelector('button[aria-label^="1. satırı taşı"]'), "ArrowDown");
    expect(onRows).toHaveBeenLastCalledWith([rows[1], rows[0], rows[2]]);
    const cell = el.querySelectorAll("tbody tr")[2].querySelectorAll("td")[2];
    key(cell, "Enter");
    const input = el.querySelector("td.editing input") as HTMLInputElement;
    act(() => {
      input.value = "30";
    });
    key(input, "Enter");
    expect(onRows).toHaveBeenLastCalledWith([rows[0], rows[1], { title: "C", price: "30" }]);
  });
});
```

- [ ] **Step 2: Run it — expect FAIL** (`Failed to resolve import "../src/ui/sidepanel/PreviewGrid"`)

```bash
safe npx vitest run extension/test/preview.test.tsx
```

- [ ] **Step 3: Translate the shared errors and add `openMasa`** (`fmt` and `openTable` stay until Task 9: the old panel still uses them)

In `extension/src/ui/shared.ts`, replace:

```ts
import type { ContentMsg, PickCancelled, Picked, PickKind } from "../messages";
```

with:

```ts
import type { ContentMsg, PickCancelled, Picked, PickKind } from "../messages";
import { t } from "./i18n";
```

In `extension/src/ui/shared.ts`, replace:

```ts
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!t?.id || !/^https?:/.test(t.url ?? "")) throw new Error("Open a regular web page (http/https) in this window first.");
  return t as ActiveTab;
```

with:

```ts
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !/^https?:/.test(tab.url ?? "")) throw new Error(t("err.openPage"));
  return tab as ActiveTab;
```

In `extension/src/ui/shared.ts`, replace:

```ts
      if ("cancelled" in m) reject(new Error(m.error ?? "Selection cancelled."));
```

with:

```ts
      if ("cancelled" in m) reject(new Error(m.error ?? t("err.pickCancelled")));
```

In `extension/src/ui/shared.ts`, replace:

```ts
    if (!finished) on({ finished: true, tableId: 0, status: "failed", count: 0, ms: 0, error: "Connection to the background worker was lost" });
```

with:

```ts
    if (!finished) on({ finished: true, tableId: 0, status: "failed", count: 0, ms: 0, error: t("err.workerLost") });
```

In `extension/src/ui/shared.ts`, replace:

```ts
export function openTable(id?: number): void {
  void chrome.tabs.create({ url: chrome.runtime.getURL(id ? `table.html?id=${id}` : "table.html") });
}
```

with:

```ts
export function openTable(id?: number): void {
  void chrome.tabs.create({ url: chrome.runtime.getURL(id ? `table.html?id=${id}` : "table.html") });
}

/**
 * Opens the masa, or focuses its tab when one is open; id = show that run. Until the masa exists (milestone C) this is the
 * data page, table.html. getContexts finds our own tabs without the "tabs" permission.
 */
export async function openMasa(id?: number): Promise<void> {
  const base = chrome.runtime.getURL("table.html");
  const url = id ? `${base}?id=${id}` : base;
  const open = (await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.TAB] })).find((c) => c.documentUrl?.startsWith(base) && c.tabId >= 0);
  if (!open) return void (await chrome.tabs.create({ url }));
  await chrome.tabs.update(open.tabId, { active: true, ...(open.documentUrl === url ? {} : { url }) });
  await chrome.windows.update(open.windowId, { focused: true });
}
```

- [ ] **Step 4: Field chips — icons instead of ✎/×, translated labels, ←/→ to reorder**

In `extension/src/ui/edit.tsx`, replace:

```tsx
import { useRef, useState } from "react";
import { moveItem } from "../core/arrange";
import { unique } from "../core/fields";
```

with:

```tsx
import { useRef, useState } from "react";
import { moveItem } from "../core/arrange";
import { unique } from "../core/fields";
import { t } from "./i18n";
import { Icon } from "./icons";
```

In `extension/src/ui/edit.tsx`, replace:

```tsx
/** Field chips with rename (double-click or ✎), delete (×) and drag-to-reorder. Names stay non-empty and unique. */
```

with:

```tsx
/** Field chips with rename (double-click or the pencil), delete and reorder (drag, or ←/→ on a focused chip). Names stay non-empty and unique. */
```

In `extension/src/ui/edit.tsx`, replace:

```tsx
          className={`chip${over === i && drag !== null && drag !== i ? ` drop-${drag < i ? "after" : "before"}` : ""}`}
          key={f.name}
          draggable={editing === null}
          title="Drag to reorder · double-click to rename"
```

with:

```tsx
          className={`chip mono${over === i && drag !== null && drag !== i ? ` drop-${drag < i ? "after" : "before"}` : ""}`}
          key={f.name}
          draggable={editing === null}
          tabIndex={editing === null ? 0 : -1}
          title={t("chips.hint")}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
            e.preventDefault();
            onChange(moveItem(items, i, e.key === "ArrowLeft" ? i - 1 : i + 1));
          }}
```

In `extension/src/ui/edit.tsx`, replace:

```tsx
              <span onDoubleClick={() => setEditing(i)}>{f.name}</span>
              <button className="chip-btn" title="Rename" onClick={() => setEditing(i)}>✎</button>
              <button className="chip-btn" title="Remove" onClick={() => onChange(items.filter((_, k) => k !== i))}>×</button>
```

with:

```tsx
              <span onDoubleClick={() => setEditing(i)}>{f.name}</span>
              <button type="button" className="chip-btn" aria-label={t("chips.rename", { name: f.name })} title={t("chips.rename", { name: f.name })} onClick={() => setEditing(i)}>
                <Icon name="edit" size={14} />
              </button>
              <button type="button" className="chip-btn" aria-label={t("chips.remove", { name: f.name })} title={t("chips.remove", { name: f.name })} onClick={() => onChange(items.filter((_, k) => k !== i))}>
                <Icon name="close" size={14} />
              </button>
```

- [ ] **Step 5: The editable preview, the Çalıştır step and "Tarif yap"**

Create `extension/src/ui/sidepanel/PreviewGrid.tsx`:

```tsx
import { useState } from "react";
import type { Row } from "@hasat/shared";
import { moveItem, reshapeRows } from "../../core/arrange";
import { FieldChips, InlineEdit } from "../edit";
import { t } from "../i18n";
import { Icon } from "../icons";
import { IMG } from "../shared";

/** A preview column: its current name and the key it has in the rows (they differ after a rename until the rows are rewritten). */
export type Col = { name: string; from: string };

/**
 * The editable preview: column chips (drag, rename, delete) above the first `limit` rows. With onRows, rows can also be
 * edited (double-click or Enter on a cell), reordered (drag the handle, or ↑/↓ on it) and deleted; indexes are those of
 * `rows`, so the caller applies the change to its full row list.
 */
export function PreviewGrid<C extends Col>({ cols, rows, limit = 5, onCols, onRows }: { cols: C[]; rows: Row[]; limit?: number; onCols: (next: C[]) => void; onRows?: (next: Row[]) => void }) {
  const [edit, setEdit] = useState<{ i: number; col: Col } | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const shown = reshapeRows(rows.slice(0, limit), cols.map((c) => [c.from, c.name]));
  const reset = () => (setDrag(null), setOver(null));

  function save(i: number, col: Col, v: string) {
    setEdit(null);
    if (onRows && v !== (rows[i][col.from] ?? "")) onRows(rows.map((r, k) => (k === i ? { ...r, [col.from]: v } : r)));
  }

  return (
    <div className="preview">
      <FieldChips items={cols} onChange={onCols} />
      <div className="preview-scroll" role="region" aria-label={t("preview.label")} tabIndex={0}>
        <table>
          <thead>
            <tr>
              {onRows && (
                <th>
                  <span className="sr-only">{t("preview.rowTools")}</span>
                </th>
              )}
              {cols.map((c) => (
                <th key={c.name} className="mono">
                  {c.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r, i) => (
              <tr
                key={i}
                className={drag !== null && over === i && drag !== i ? `drop-${drag < i ? "after" : "before"}` : undefined}
                onDragOver={drag === null ? undefined : (e) => (e.preventDefault(), setOver(i))}
                onDrop={(e) => {
                  e.preventDefault();
                  if (onRows && drag !== null && drag !== i) onRows(moveItem(rows, drag, i));
                  reset();
                }}
              >
                {onRows && (
                  <td className="rowctl">
                    <button
                      type="button"
                      className="chip-btn handle"
                      draggable
                      aria-label={t("preview.moveRow", { n: i + 1 })}
                      title={t("preview.moveRow", { n: i + 1 })}
                      onDragStart={(e) => {
                        setDrag(i);
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", String(i));
                      }}
                      onDragEnd={reset}
                      onKeyDown={(e) => {
                        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                        e.preventDefault();
                        onRows(moveItem(rows, i, e.key === "ArrowUp" ? i - 1 : i + 1));
                      }}
                    >
                      <Icon name="grip" size={14} />
                    </button>
                    <button type="button" className="chip-btn" aria-label={t("preview.deleteRow", { n: i + 1 })} title={t("preview.deleteRow", { n: i + 1 })} onClick={() => onRows(rows.filter((_, k) => k !== i))}>
                      <Icon name="trash" size={14} />
                    </button>
                  </td>
                )}
                {cols.map((c) =>
                  edit?.i === i && edit.col.name === c.name ? (
                    <td key={c.name} className="editing">
                      <InlineEdit value={r[c.name] ?? ""} onSave={(v) => save(i, c, v)} onCancel={() => setEdit(null)} />
                    </td>
                  ) : (
                    <td
                      key={c.name}
                      title={r[c.name]}
                      tabIndex={onRows ? 0 : undefined}
                      onDoubleClick={onRows ? () => setEdit({ i, col: c }) : undefined}
                      onKeyDown={onRows ? (e) => e.key === "Enter" && setEdit({ i, col: c }) : undefined}
                    >
                      {IMG.test(r[c.name] ?? "") ? <img className="thumb" src={r[c.name]} alt="" loading="lazy" /> : r[c.name]}
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
```

Create `extension/src/ui/sidepanel/RunStep.tsx`:

```tsx
import { useEffect, useState } from "react";
import type { Row } from "@hasat/shared";
import { reshapeRows } from "../../core/arrange";
import { toCSV } from "../../core/export";
import { getRows, getTable, replaceRows, updateTable, type TableStatus } from "../../db";
import type { Job, JobProgress, JobResult } from "../../jobs";
import { duration, num, t } from "../i18n";
import { Icon, type IconName } from "../icons";
import { Button, Card, type Tone } from "../kit";
import { errMsg, openMasa } from "../shared";
import { PreviewGrid } from "./PreviewGrid";
import { SaveRecipe, type RecipeDraft } from "./SaveRecipe";

/** The panel's one run: live progress until the result arrives. */
export type RunState = { running: true; progress: JobProgress; t0: number } | { running: false; result: JobResult };
/** What every tool flow gets from the panel. */
export type ToolProps = { run: RunState | null; onRun: (job: Job) => void; onStop: () => void; onHome: () => void };
export type RecipeOffer = { draft: () => RecipeDraft | null; columns: string[]; defaultName: string };

export const STATUS_TONE: Record<TableStatus, Tone> = { completed: "ok", partial: "warn", running: "warn", failed: "danger", cancelled: "neutral" };
const STATUS_ICON: Record<TableStatus, IconName> = { completed: "ok", partial: "warn", running: "spinner", failed: "fail", cancelled: "stop" };

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <b>{value}</b>
      <span>{label}</span>
    </div>
  );
}

function Live({ p, t0, onStop }: { p: JobProgress; t0: number; onStop: () => void }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(i);
  }, []);
  const pages = p.total ? `${num(p.done ?? 0)} / ${num(p.total)}` : "—";
  return (
    <Card title={t("run.running")}>
      <p className="sr-only" aria-live="polite">
        {t("run.liveText", { count: p.count, pages })}
      </p>
      <div className="stats">
        <Stat label={t("run.rows")} value={num(p.count)} />
        <Stat label={t("run.pages")} value={pages} />
        <Stat label={t("run.elapsed")} value={duration((now - t0) / 1000)} />
      </div>
      {p.total ? (
        <div className="meter" aria-hidden="true">
          <span style={{ width: `${Math.round((100 * (p.done ?? 0)) / p.total)}%` }} />
        </div>
      ) : null}
      {p.message && <p className="muted ellipsis">{p.message}</p>}
      <Button variant="danger" icon="stop" onClick={onStop}>
        {t("run.stop")}
      </Button>
    </Card>
  );
}

/** The first rows of a finished run, editable in place; every change is written back to the run (IndexedDB). */
function FirstRows({ id }: { id: number }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [cols, setCols] = useState<string[]>([]);
  const [name, setName] = useState("data");
  const [note, setNote] = useState("");
  useEffect(() => {
    void (async () => {
      try {
        const [m, r] = await Promise.all([getTable(id), getRows(id)]);
        setCols(m?.columns.length ? m.columns : [...new Set(r.flatMap((x) => Object.keys(x)))]);
        if (m) setName(m.name);
        setRows(r);
      } catch (e) {
        setNote(errMsg(e));
        setRows([]);
      }
    })();
  }, [id]);

  async function save(nextCols: string[], data: Row[]) {
    setCols(nextCols);
    setRows(data);
    setNote("");
    try {
      await replaceRows(id, data);
      await updateTable(id, { columns: nextCols, rowCount: data.length });
    } catch (e) {
      setNote(t("run.notSaved", { error: errMsg(e) }));
    }
  }
  function csv() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([toCSV(cols, rows ?? [])], { type: "text/csv;charset=utf-8" }));
    a.download = `${name.replace(/[^\w.-]+/g, "_").slice(0, 60) || "data"}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  if (!rows) return <p className="muted">{t("common.loading")}</p>;
  if (!rows.length) return note ? <p className="error">{note}</p> : null;
  return (
    <Card
      title={t("run.firstRows")}
      actions={
        <Button icon="download" onClick={csv}>
          CSV
        </Button>
      }
    >
      <PreviewGrid
        cols={cols.map((c) => ({ name: c, from: c }))}
        rows={rows}
        onCols={(next) => void save(next.map((c) => c.name), reshapeRows(rows, next.map((c) => [c.from, c.name])))}
        onRows={(next) => void save(cols, next)}
      />
      <p className="muted">{t("run.editHint")}</p>
      {note && <p className="error">{note}</p>}
    </Card>
  );
}

/** Step 3 of every tool: live progress and Stop, then the outcome, the first rows and the actions. */
export function RunStep({ run, onStop, recipe, onAgain, onHome }: { run: RunState | null; onStop: () => void; recipe?: RecipeOffer; onAgain: () => void; onHome: () => void }) {
  if (!run) return null;
  if (run.running) return <Live p={run.progress} t0={run.t0} onStop={onStop} />;
  const r = run.result;
  return (
    <>
      <Card>
        <div className={`outcome tone-${STATUS_TONE[r.status]}`} role="status">
          <Icon name={STATUS_ICON[r.status]} size={22} />
          <strong>{t(`status.${r.status}` as const)}</strong>
        </div>
        <div className="stats">
          <Stat label={t("run.rows")} value={num(r.count)} />
          <Stat label={t("run.elapsed")} value={duration(r.ms / 1000)} />
        </div>
        {r.error && <p className="error">{r.error}</p>}
        <div className="actions">
          {r.tableId > 0 && (
            <Button variant="primary" icon="masa" onClick={() => void openMasa(r.tableId)}>
              {t("run.openInMasa")}
            </Button>
          )}
          {recipe && r.tableId > 0 && <SaveRecipe {...recipe} />}
        </div>
      </Card>
      {r.tableId > 0 && <FirstRows id={r.tableId} />}
      <div className="actions">
        <Button icon="back" onClick={onAgain}>
          {t("run.again")}
        </Button>
        <Button variant="ghost" onClick={onHome}>
          {t("run.done")}
        </Button>
      </div>
    </>
  );
}
```

Replace `extension/src/ui/sidepanel/SaveRecipe.tsx` with:

```tsx
import { useState } from "react";
import type { Recipe } from "@hasat/shared";
import { daemonCall, daemonConnected, downloadRecipe } from "../daemon";
import { t } from "../i18n";
import { Button, Card, Field, Select } from "../kit";
import { errMsg } from "../shared";

/** What a tool contributes to a recipe; name, key, schedule and id are filled in here. */
export type RecipeDraft = Omit<Recipe, "kind" | "schemaVersion" | "id" | "name" | "key" | "schedule">;

/** "Tarif yap": saves to the daemon when connected (name, optional cron schedule, key column), otherwise downloads a .recipe.json file. */
export function SaveRecipe({ draft, columns, defaultName }: { draft: () => RecipeDraft | null; columns: string[]; defaultName: string }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [cron, setCron] = useState("");
  const [key, setKey] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  async function save() {
    const d = draft();
    if (!d) return setErr(t("recipe.nothing"));
    setErr("");
    const recipe: Recipe = {
      kind: "hasat/recipe",
      schemaVersion: 1,
      id: `rcp_${crypto.randomUUID()}`,
      name: name.trim() || defaultName,
      ...d,
      ...(key ? { key } : {}),
      ...(cron.trim() ? { schedule: { cron: cron.trim(), enabled: true } } : {}),
    };
    try {
      if (await daemonConnected()) {
        await daemonCall("save_recipe", recipe);
        setMsg(t("recipe.saved", { name: recipe.name }));
      } else {
        downloadRecipe(recipe);
        setMsg(t("recipe.downloaded"));
      }
      setOpen(false);
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  if (!open)
    return (
      <>
        <Button
          icon="recipe"
          onClick={() => {
            setName(defaultName);
            setMsg("");
            setOpen(true);
          }}
        >
          {t("recipe.make")}
        </Button>
        {msg && (
          <p className="muted" role="status">
            {msg}
          </p>
        )}
      </>
    );
  return (
    <Card title={t("recipe.make")} className="recipe-form">
      <Field label={t("recipe.name")}>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label={t("recipe.schedule")} hint={t("recipe.scheduleHint")}>
        <input className="input mono" placeholder="0 8 * * *" value={cron} onChange={(e) => setCron(e.target.value)} />
      </Field>
      <Field label={t("recipe.key")}>
        <Select value={key} options={[{ value: "", label: t("recipe.noKey") }, ...columns.map((c) => ({ value: c, label: c }))]} onChange={setKey} />
      </Field>
      {err && <p className="error">{err}</p>}
      <div className="actions">
        <Button variant="primary" onClick={() => void save()}>
          {t("common.save")}
        </Button>
        <Button variant="ghost" onClick={() => setOpen(false)}>
          {t("common.cancel")}
        </Button>
      </div>
    </Card>
  );
}
```

- [ ] **Step 6: Run the test — expect PASS** (2 tests)

```bash
safe npx vitest run extension/test/preview.test.tsx
```

- [ ] **Step 7: Gates — expect PASS**

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

- [ ] **Step 8: Commit**

```bash
git add -A extension
git commit -m "feat(ext): editable preview, Çalıştır step (live progress, outcome, first rows, Masada aç, CSV), Tarif yap; openMasa" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Header and home (Bu sayfada, tool grid, recent runs)

**Files:**
- Create: `extension/src/ui/sidepanel/Header.tsx`, `extension/src/ui/sidepanel/Home.tsx`, `extension/test/home.test.tsx`

Not wired into the panel yet (Task 9); typecheck and the render tests cover them now.

- [ ] **Step 1: Write the failing test**

Create `extension/test/home.test.tsx`:

```tsx
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TableMeta } from "../src/db";
import { setLang } from "../src/ui/i18n";
import { RecentRuns, ThisPage, ToolGrid } from "../src/ui/sidepanel/Home";
import { byText, click, render } from "./render";

beforeEach(() => setLang("tr"));
afterEach(() => (document.body.innerHTML = ""));

describe("home", () => {
  it("the tool grid has the seven tools, named in the UI language", () => {
    const onOpen = vi.fn();
    const { el } = render(<ToolGrid onOpen={onOpen} />);
    expect([...el.querySelectorAll(".tool-tile")].map((b) => b.textContent)).toEqual(["Liste", "Sayfalar", "İletişim", "Metin", "Görseller", "Shopify", "Maps"]);
    click(byText(el, ".tool-tile", "Görseller"));
    expect(onOpen).toHaveBeenCalledWith("images");
  });
  it("Bu sayfada: a list offer with its item count and next-page note opens the List tool", () => {
    const onOpen = vi.fn();
    const { el } = render(<ThisPage suggestion={{ kind: "list", count: 24, next: true }} onOpen={onOpen} />);
    expect(el.textContent).toContain("Bu sayfada");
    expect(el.textContent).toContain("Liste · 24 öğe");
    expect(el.textContent).toContain("Sonraki sayfa ya da daha fazla düğmesi var");
    click(el.querySelector(".btn-primary"));
    expect(onOpen).toHaveBeenCalledWith("list");
  });
  it("Bu sayfada: non-http pages say so; no suggestion renders nothing", () => {
    expect(render(<ThisPage suggestion={{ kind: "unsupported" }} onOpen={() => {}} />).el.textContent).toContain("Bu sayfada çalışamıyorum.");
    expect(render(<ThisPage suggestion={{ kind: "none" }} onOpen={() => {}} />).el.innerHTML).toBe("");
  });
  it("recent runs: status as dot + label, name and rows; empty state", () => {
    const runs: TableMeta[] = [{ id: 7, name: "Dizüstüler", url: "https://shop.test/", kind: "list", createdAt: 1, columns: [], rowCount: 117, status: "completed" }];
    const { el } = render(<RecentRuns runs={runs} />);
    expect(el.querySelector(".dot")?.getAttribute("aria-label")).toBe("Tamamlandı");
    expect(el.querySelector(".run-row")?.textContent).toContain("Dizüstüler");
    expect(el.querySelector(".run-row")?.textContent).toContain("117 satır");
    expect(render(<RecentRuns runs={[]} />).el.textContent).toContain("Henüz çalıştırma yok");
  });
});
```

- [ ] **Step 2: Run it — expect FAIL** (`Failed to resolve import "../src/ui/sidepanel/Home"`)

```bash
safe npx vitest run extension/test/home.test.tsx
```

- [ ] **Step 3: Implement**

Create `extension/src/ui/sidepanel/Header.tsx`:

```tsx
import { useEffect, useState } from "react";
import type { BridgeStatus } from "../../sw/bridge";
import { t } from "../i18n";
import { Button, Logo, type Tone } from "../kit";
import { openMasa } from "../shared";

const TONE: Record<BridgeStatus, Tone> = { connected: "ok", connecting: "warn", unpaired: "neutral", unauthorized: "danger" };

/** The service worker's daemon bridge status, polled (it changes without an event the panel could listen to). */
export function useBridgeStatus(everyMs = 2000): BridgeStatus {
  const [status, setStatus] = useState<BridgeStatus>("unpaired");
  useEffect(() => {
    const tick = () =>
      chrome.runtime
        .sendMessage({ type: "bridgeStatus" })
        .then((r: { status?: BridgeStatus } | undefined) => setStatus(r?.status ?? "unpaired"))
        .catch(() => {});
    void tick();
    const i = setInterval(tick, everyMs);
    return () => clearInterval(i);
  }, [everyMs]);
  return status;
}

/** Monogram + wordmark, the daemon dot (opens Bağlantılar), "Masa", and — until milestone C moves them to the masa — "Diğer" (recipes, connection, settings). */
export function Header({ locked, onConnections, onMore }: { locked: boolean; onConnections: () => void; onMore: () => void }) {
  const status = useBridgeStatus();
  const label = t(`daemon.${status}` as const);
  return (
    <header className="ph">
      <div className="brand">
        <Logo size={26} />
        <span className="wordmark">hasat</span>
      </div>
      <div className="ph-actions">
        <button type="button" className="btn btn-ghost btn-icon" aria-label={label} title={label} disabled={locked} onClick={onConnections}>
          <span className={`dot tone-${TONE[status]}`} aria-hidden="true" />
        </button>
        <Button icon="masa" onClick={() => void openMasa()}>
          {t("header.masa")}
        </Button>
        <Button variant="ghost" icon="more" label={t("header.more")} disabled={locked} onClick={onMore} />
      </div>
    </header>
  );
}
```

Create `extension/src/ui/sidepanel/Home.tsx`:

```tsx
import { useEffect, useState } from "react";
import { shopifyInfo, type ShopInfo } from "../../core/shopify";
import { listTables, type TableMeta } from "../../db";
import type { PageFacts } from "../../messages";
import { t } from "../i18n";
import { Icon, type IconName } from "../icons";
import { Button, Card, EmptyState, StatusDot } from "../kit";
import { openMasa, toContent } from "../shared";
import { suggest, type Probes, type Suggestion } from "./probe";
import { STATUS_TONE } from "./RunStep";

export type ToolId = "list" | "pages" | "contacts" | "text" | "images" | "shopify" | "maps";
export const TOOLS: { id: ToolId; icon: IconName }[] = [
  { id: "list", icon: "list" },
  { id: "pages", icon: "pages" },
  { id: "contacts", icon: "contacts" },
  { id: "text", icon: "text" },
  { id: "images", icon: "images" },
  { id: "shopify", icon: "shopify" },
  { id: "maps", icon: "maps" },
];

// per panel session: a store is asked once per origin; aborted (late) answers are not kept
const shops = new Map<string, Promise<ShopInfo | null>>();
const liveProbes = (tabId: number): Probes => ({
  shopify(origin, signal) {
    let p = shops.get(origin);
    if (!p) {
      p = shopifyInfo(origin, signal).catch((e: unknown) => {
        shops.delete(origin);
        throw e;
      });
      shops.set(origin, p);
    }
    return p;
  },
  async page() {
    const r = await toContent<PageFacts | { error: string }>(tabId, { cmd: "probe" });
    if ("error" in r) throw new Error(r.error);
    return r;
  },
});

/** Re-probes on panel open, tab switch and finished navigation; a newer probe wins over a slower older one. */
function useSuggestion(): Suggestion | "loading" {
  const [s, setS] = useState<Suggestion | "loading">("loading");
  useEffect(() => {
    let seq = 0;
    const check = async () => {
      const n = ++seq;
      setS("loading");
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
      const r = await suggest(tab?.url, liveProbes(tab?.id ?? -1));
      if (n === seq) setS(r);
    };
    const onActivated = () => void check();
    const onUpdated = (_id: number, info: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab) => void (tab.active && info.status === "complete" && check());
    void check();
    chrome.tabs.onActivated.addListener(onActivated);
    chrome.tabs.onUpdated.addListener(onUpdated);
    return () => {
      seq++;
      chrome.tabs.onActivated.removeListener(onActivated);
      chrome.tabs.onUpdated.removeListener(onUpdated);
    };
  }, []);
  return s;
}

const OFFER: Record<"maps" | "shopify" | "list" | "text", { tool: ToolId; icon: IconName }> = {
  maps: { tool: "maps", icon: "maps" },
  shopify: { tool: "shopify", icon: "shopify" },
  list: { tool: "list", icon: "list" },
  text: { tool: "text", icon: "text" },
};

function describe(s: Exclude<Suggestion, { kind: "unsupported" | "none" }>): [string, string] {
  if (s.kind === "maps") return [t("page.maps"), t("page.mapsHint")];
  if (s.kind === "shopify") return [t("page.shopify"), s.name];
  if (s.kind === "list") return [t("page.list", { count: s.count }), s.next ? t("page.listMore") : t("page.listOne")];
  return [t("page.text"), t("page.words", { count: s.words })];
}

export function ThisPage({ suggestion, onOpen }: { suggestion: Suggestion | "loading"; onOpen: (tool: ToolId) => void }) {
  if (suggestion === "loading")
    return (
      <Card title={t("page.title")} className="this-page">
        <p className="muted row">
          <Icon name="spinner" /> {t("page.looking")}
        </p>
      </Card>
    );
  if (suggestion.kind === "none") return null;
  if (suggestion.kind === "unsupported")
    return (
      <Card title={t("page.title")} className="this-page">
        <EmptyState icon="offline" text={<><strong>{t("page.cant")}</strong> {t("page.cantWhy")}</>} />
      </Card>
    );
  const offer = OFFER[suggestion.kind];
  const [what, detail] = describe(suggestion);
  return (
    <Card title={t("page.title")} className="this-page">
      <div className="offer">
        <span className="offer-icon">
          <Icon name={offer.icon} size={22} />
        </span>
        <span className="offer-text">
          <strong>{what}</strong>
          <span className="muted">{detail}</span>
        </span>
        <Button variant="primary" onClick={() => onOpen(offer.tool)}>
          {t(`page.go.${suggestion.kind}` as const)}
        </Button>
      </div>
    </Card>
  );
}

export function ToolGrid({ onOpen }: { onOpen: (tool: ToolId) => void }) {
  return (
    <nav className="tool-grid" aria-label={t("home.tools")}>
      {TOOLS.map((x) => (
        <button key={x.id} type="button" className="tool-tile" onClick={() => onOpen(x.id)}>
          <Icon name={x.icon} size={22} />
          <span>{t(`tool.${x.id}` as const)}</span>
        </button>
      ))}
    </nav>
  );
}

export function RecentRuns({ runs }: { runs: TableMeta[] | null }) {
  return (
    <Card
      title={t("home.recent")}
      actions={
        <Button variant="ghost" onClick={() => void openMasa()}>
          {t("home.allRuns")}
        </Button>
      }
    >
      {runs === null ? (
        <p className="muted">{t("common.loading")}</p>
      ) : runs.length === 0 ? (
        <p className="muted">{t("home.noRuns")}</p>
      ) : (
        <ul className="runs">
          {runs.map((r) => (
            <li key={r.id}>
              <button type="button" className="run-row" onClick={() => void openMasa(r.id)}>
                <StatusDot tone={STATUS_TONE[r.status]} label={t(`status.${r.status}` as const)} />
                <span className="run-name">{r.name}</span>
                <span className="muted">{t("home.rows", { count: r.rowCount })}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** The panel's home: what this page offers, the seven tools, the last three runs. */
export function Home({ onOpen }: { onOpen: (tool: ToolId) => void }) {
  const suggestion = useSuggestion();
  const [runs, setRuns] = useState<TableMeta[] | null>(null);
  useEffect(() => {
    listTables()
      .then((all) => setRuns(all.sort((a, b) => b.createdAt - a.createdAt).slice(0, 3)))
      .catch(() => setRuns([]));
  }, []);
  return (
    <>
      <ThisPage suggestion={suggestion} onOpen={onOpen} />
      <ToolGrid onOpen={onOpen} />
      <RecentRuns runs={runs} />
    </>
  );
}
```

- [ ] **Step 4: Run the test — expect PASS** (4 tests)

```bash
safe npx vitest run extension/test/home.test.tsx
```

- [ ] **Step 5: Gates — expect PASS**

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

- [ ] **Step 6: Commit**

```bash
git add -A extension
git commit -m "feat(ext): panel header (monogram, wordmark, daemon dot, Masa) and home (Bu sayfada, tool grid, recent runs)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Recipes, connection and settings — restyled, translated, language and theme

**Files:**
- Replace: `extension/src/ui/sidepanel/RecipesView.tsx`, `extension/src/ui/sidepanel/DaemonView.tsx`, `extension/src/ui/sidepanel/SettingsView.tsx`

Behaviour is unchanged (same storage keys, same daemon calls, same `pairNative` / `bridgeStatus` messages); Settings gains Dil (`lang`) and Tema (`theme`), saved at once. RecipesView's "daemon needed" state offers a jump to Bağlantı (`onConnections`, optional, so the old panel still renders it).

- [ ] **Step 1: Replace the three views**

Replace `extension/src/ui/sidepanel/RecipesView.tsx` with:

```tsx
import { useEffect, useState } from "react";
import type { Recipe } from "@hasat/shared";
import { daemonCall, daemonConnected } from "../daemon";
import { t } from "../i18n";
import { Button, Card, Chip, EmptyState, Toggle } from "../kit";
import { errMsg } from "../shared";

type Summary = { id: string; name: string; mode: string; url?: string; schedule?: Recipe["schedule"]; last_run?: { status: string; row_count: number } };
type RunView = { status: string; row_count: number; error?: string; sink_errors?: string[] };

/** Recipes live in the daemon (it runs their schedules): list, run now in this Chrome, toggle the schedule, delete, import. */
export function RecipesView({ onConnections }: { onConnections?: () => void }) {
  const [connected, setConnected] = useState<boolean | null>(null);
  const [recipes, setRecipes] = useState<Summary[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [armed, setArmed] = useState<string | null>(null); // delete needs a second click
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  async function load() {
    const ok = await daemonConnected();
    setConnected(ok);
    if (ok) setRecipes((await daemonCall<{ recipes: Summary[] }>("list_recipes")).recipes);
  }
  useEffect(() => void load().catch((e: unknown) => setErr(errMsg(e))), []);

  async function act(id: string, fn: () => Promise<string | void>) {
    setBusy(id);
    setErr("");
    setMsg("");
    setArmed(null);
    try {
      const m = await fn();
      if (m) setMsg(m);
      await load();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  const runNow = (r: Summary) =>
    act(r.id, async () => {
      const v = await daemonCall<RunView>("run_recipe", { id: r.id, browser: "chrome", wait_seconds: 60 });
      const sinks = v.sink_errors?.length ? ` · ${t("recipes.sinkErrors", { errors: v.sink_errors.join("; ") })}` : "";
      return `${t("recipes.ran", { name: r.name, status: v.status, count: v.row_count })}${v.error ? ` (${v.error})` : ""}${sinks}`;
    });
  const toggle = (r: Summary) =>
    act(r.id, async () => {
      const { recipe } = await daemonCall<{ recipe: Recipe }>("get_recipe", { id: r.id });
      if (recipe.schedule) await daemonCall("save_recipe", { ...recipe, schedule: { ...recipe.schedule, enabled: !recipe.schedule.enabled } });
    });
  const remove = (r: Summary) =>
    act(r.id, async () => {
      await daemonCall("delete_recipe", { id: r.id });
    });
  const importFile = (f: File) =>
    act("import", async () => {
      const { recipe, warnings } = await daemonCall<{ recipe: Recipe; warnings: string[] }>("import_recipe", { json: await f.text() });
      return `${t("recipes.imported", { name: recipe.name })}${warnings.length ? ` — ${warnings.join("; ")}` : ""}`;
    });

  if (connected === null) return <p className="muted">{t("common.loading")}</p>;
  if (!connected)
    return (
      <Card title={t("recipes.title")}>
        <EmptyState
          icon="plug"
          text={t("recipes.needDaemon")}
          action={
            onConnections && (
              <Button icon="plug" onClick={onConnections}>
                {t("more.connections")}
              </Button>
            )
          }
        />
      </Card>
    );
  return (
    <Card
      title={t("recipes.title")}
      actions={
        <label className="btn btn-secondary">
          <input
            type="file"
            accept=".json"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void importFile(f);
            }}
          />
          {t("recipes.import")}
        </label>
      }
    >
      {recipes.length === 0 && <EmptyState icon="recipe" text={t("recipes.empty")} />}
      <ul className="recipe-list">
        {recipes.map((r) => (
          <li key={r.id} className="recipe">
            <div className="recipe-head">
              <b>{r.name}</b>
              <Chip>{r.mode}</Chip>
            </div>
            <span className="muted mono ellipsis">{r.url ?? t("recipes.urlsAtRun")}</span>
            {r.last_run && <span className="muted">{t("recipes.lastRun", { status: r.last_run.status, count: r.last_run.row_count })}</span>}
            {r.schedule && <Toggle label={<>{t("recipes.schedule")} <code>{r.schedule.cron}</code></>} checked={r.schedule.enabled} disabled={busy !== null} onChange={() => void toggle(r)} />}
            <div className="actions">
              <Button disabled={busy !== null || !r.url} onClick={() => void runNow(r)}>
                {busy === r.id ? t("recipes.running") : t("recipes.runNow")}
              </Button>
              <Button variant={armed === r.id ? "danger" : "ghost"} icon="trash" disabled={busy !== null} onClick={() => (armed === r.id ? void remove(r) : setArmed(r.id))}>
                {armed === r.id ? t("recipes.confirmDelete") : t("common.delete")}
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {msg && (
        <p className="muted" role="status">
          {msg}
        </p>
      )}
      {err && (
        <p className="error" role="alert">
          {err}
        </p>
      )}
    </Card>
  );
}
```

Replace `extension/src/ui/sidepanel/DaemonView.tsx` with:

```tsx
import { useEffect, useState } from "react";
import { t } from "../i18n";
import { Button, Card, Field, StatusDot } from "../kit";
import { useBridgeStatus } from "./Header";

const TONE = { connected: "ok", connecting: "warn", unpaired: "neutral", unauthorized: "danger" } as const;

/** Bağlantılar: the daemon status, automatic pairing (native messaging) and the manual token as fallback. */
export function DaemonView() {
  const status = useBridgeStatus(1500);
  const [token, setToken] = useState("");
  const [port, setPort] = useState("");
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");

  useEffect(() => {
    void chrome.storage.local.get("daemonPort").then((s) => setPort(s.daemonPort ? String(s.daemonPort) : ""));
  }, []);

  async function save() {
    const tk = token.trim();
    if (!/^[a-f0-9]{64}$/.test(tk)) return setErr(t("daemon.badToken"));
    const p = port.trim() ? Number(port) : undefined;
    if (p !== undefined && !(Number.isInteger(p) && p > 0 && p < 65536)) return setErr(t("daemon.badPort"));
    setErr("");
    setToken("");
    await chrome.storage.local.remove(p === undefined ? ["daemonPort", "autoPairOff"] : "autoPairOff");
    await chrome.storage.local.set({ daemonToken: tk, instance: "chrome", ...(p === undefined ? {} : { daemonPort: p }) });
  }

  async function auto() {
    setErr("");
    setNote("");
    await chrome.storage.local.remove("autoPairOff");
    const r: { ok?: boolean } | undefined = await chrome.runtime.sendMessage({ type: "pairNative" }).catch(() => undefined);
    if (r?.ok) setNote(t("daemon.autoOk"));
    else setErr(t("daemon.autoFail"));
  }

  return (
    <Card title={t("more.connections")}>
      <p className="row">
        <StatusDot tone={TONE[status]} label={t(`daemon.${status}` as const)} />
        <span>{t(`daemon.${status}` as const)}</span>
      </p>
      <p className="muted">{t("daemon.about")}</p>
      <Button variant="primary" icon="plug" onClick={() => void auto()}>
        {t("daemon.auto")}
      </Button>
      <p className="muted">
        {t("daemon.autoHow")} <code>node daemon/dist/cli.mjs install-native</code>
      </p>
      <details className="manual">
        <summary>{t("daemon.manual")}</summary>
        <p className="muted">
          {t("daemon.manualHow")} <code>node daemon/dist/cli.mjs token</code>
        </p>
        <Field label={t("daemon.token")}>
          <input className="input mono" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
        </Field>
        <Field label={t("daemon.port")}>
          <input className="input" type="number" placeholder="7878" value={port} onChange={(e) => setPort(e.target.value)} />
        </Field>
        <Button onClick={() => void save()}>{t("daemon.pair")}</Button>
      </details>
      {err && (
        <p className="error" role="alert">
          {err}
        </p>
      )}
      {note && (
        <p className="muted" role="status">
          {note}
        </p>
      )}
      {status !== "unpaired" && (
        <Button variant="ghost" onClick={() => void chrome.storage.local.set({ autoPairOff: true }).then(() => chrome.storage.local.remove(["daemonToken"]))}>
          {t("daemon.unpair")}
        </Button>
      )}
    </Card>
  );
}
```

Replace `extension/src/ui/sidepanel/SettingsView.tsx` with:

```tsx
import { useEffect, useState } from "react";
import { BLOCKER_CATEGORIES, DEFAULT_UNBLOCKER, type BlockerAction, type UnblockerPolicy } from "@hasat/shared";
import { MAX_SOLVES, okEndpoint, type SolverConfig } from "../../sw/solver";
import { t, type LangSetting } from "../i18n";
import { Button, Card, Field, Select, Toggle } from "../kit";
import type { ThemeSetting } from "../theme";

const ACTIONS: BlockerAction[] = ["handle", "warn", "error"];

/** Settings in chrome.storage.local: language and theme (applied at once), the unblocker policy ("unblocker") and the opt-in captcha solver ("solver", key included). */
export function SettingsView() {
  const [lang, setLang] = useState<LangSetting>("auto");
  const [theme, setTheme] = useState<ThemeSetting>("system");
  const [policy, setPolicy] = useState<UnblockerPolicy>(DEFAULT_UNBLOCKER);
  const [solver, setSolver] = useState<SolverConfig>({ enabled: false, provider: "2captcha", key: "" });
  const [msg, setMsg] = useState("");
  useEffect(() => {
    void chrome.storage.local.get(["unblocker", "solver", "lang", "theme"]).then((s) => {
      setPolicy({ ...DEFAULT_UNBLOCKER, ...(s.unblocker as Partial<UnblockerPolicy> | undefined) });
      if (s.solver) setSolver(s.solver as SolverConfig);
      if (s.lang === "tr" || s.lang === "en") setLang(s.lang);
      if (s.theme === "light" || s.theme === "dark") setTheme(s.theme);
    });
  }, []);
  async function save() {
    if (solver.enabled && !solver.key.trim()) return setMsg(t("settings.needKey"));
    if (solver.endpoint && !okEndpoint(solver.endpoint)) return setMsg(t("settings.badEndpoint"));
    await chrome.storage.local.set({ unblocker: policy, solver: { ...solver, key: solver.key.trim() } });
    setMsg(t("settings.saved"));
  }
  return (
    <>
      <Card title={t("settings.look")}>
        <Field label={t("settings.lang")}>
          <Select<LangSetting>
            value={lang}
            options={[
              { value: "auto", label: t("settings.langAuto") },
              { value: "tr", label: "Türkçe" },
              { value: "en", label: "English" },
            ]}
            onChange={(v) => (setLang(v), void chrome.storage.local.set({ lang: v }))}
          />
        </Field>
        <Field label={t("settings.theme")}>
          <Select<ThemeSetting>
            value={theme}
            options={[
              { value: "system", label: t("settings.themeSystem") },
              { value: "light", label: t("settings.themeLight") },
              { value: "dark", label: t("settings.themeDark") },
            ]}
            onChange={(v) => (setTheme(v), void chrome.storage.local.set({ theme: v }))}
          />
        </Field>
      </Card>
      <Card title={t("settings.blockers")}>
        <p className="muted">{t("settings.blockersHow")}</p>
        {BLOCKER_CATEGORIES.map((c) => (
          <div key={c} className="setting-row">
            <span>{t(`blocker.${c}` as const)}</span>
            <Select<BlockerAction> label={t(`blocker.${c}` as const)} value={policy[c]} options={ACTIONS.map((a) => ({ value: a, label: t(`action.${a}` as const) }))} onChange={(a) => setPolicy({ ...policy, [c]: a })} />
          </div>
        ))}
      </Card>
      <Card title={t("settings.solver")}>
        <p className="muted">{t("settings.solverHow", { max: MAX_SOLVES })}</p>
        <Toggle label={t("settings.useSolver")} checked={solver.enabled} onChange={(enabled) => setSolver({ ...solver, enabled })} />
        <Field label={t("settings.provider")}>
          <Select<SolverConfig["provider"]>
            value={solver.provider}
            options={[
              { value: "2captcha", label: "2Captcha" },
              { value: "capsolver", label: "CapSolver" },
            ]}
            onChange={(provider) => setSolver({ ...solver, provider, endpoint: undefined })}
          />
        </Field>
        <Field label={t("settings.key")}>
          <input className="input mono" type="password" autoComplete="off" value={solver.key} onChange={(e) => setSolver({ ...solver, key: e.target.value })} />
        </Field>
        <Field label={t("settings.endpoint")} hint={t("settings.endpointHint")}>
          <input className="input mono" value={solver.endpoint ?? ""} onChange={(e) => setSolver({ ...solver, endpoint: e.target.value.trim() || undefined })} />
        </Field>
      </Card>
      <div className="actions">
        <Button variant="primary" onClick={() => void save()}>
          {t("common.save")}
        </Button>
      </div>
      {msg && (
        <p className="muted" role="status">
          {msg}
        </p>
      )}
    </>
  );
}
```

- [ ] **Step 2: Gates — expect PASS**

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

- [ ] **Step 3: Commit**

```bash
git add -A extension
git commit -m "feat(ext): recipes, connection and settings views on the kit, translated; language and theme settings" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: The panel shell and the seven tool flows on the Stepper

**Files:**
- Replace: `extension/src/ui/sidepanel/App.tsx`, `extension/src/ui/sidepanel/main.tsx`, `extension/src/ui/sidepanel/ListTool.tsx`, `extension/src/ui/sidepanel/PageTool.tsx`, `extension/src/ui/sidepanel/ModeTools.tsx`, `extension/static/sidepanel.html`
- Create: `extension/static/sidepanel.css`
- Delete: `extension/src/ui/sidepanel/RunViews.tsx`
- Modify: `extension/src/ui/shared.ts` (drop `fmt`, `openTable`)

Every job object, recipe draft and pick/cancel call is the one the old tool built; only the layout, the step state and the texts change (job titles use the translated tool name: they are the run's name in IndexedDB).

- [ ] **Step 1: The tool flows**

Replace `extension/src/ui/sidepanel/ListTool.tsx` with:

```tsx
import { useEffect, useRef, useState } from "react";
import { DEFAULT_OPTIONS, type Field, type PaginationMethod, type SelectorSet } from "@hasat/shared";
import type { PickedButton, PickedList } from "../../messages";
import { t } from "../i18n";
import { Button, Card, Field as FieldRow, Toggle } from "../kit";
import { Stepper, useStepper } from "../kit/Stepper";
import { activeTab, cancelPick, errMsg, pick, type ActiveTab } from "../shared";
import { PreviewGrid } from "./PreviewGrid";
import { RunStep, type ToolProps } from "./RunStep";
import type { RecipeDraft } from "./SaveRecipe";

/** A picked field plus the name it had when picked (the key of the sample rows). */
type Edited = Field & { from: string };

const METHODS: PaginationMethod[] = ["none", "scroll", "navigate", "click_button"];

export function ListTool({ run, onRun, onStop, onHome }: ToolProps) {
  const running = !!run?.running;
  const [step, setStep, back] = useStepper(onHome, running);
  const [tab, setTab] = useState<ActiveTab | null>(null);
  const [list, setList] = useState<PickedList | null>(null);
  const [fields, setFields] = useState<Edited[]>([]); // editable copy of list.list.fields; reset on every pick
  const [method, setMethod] = useState<PaginationMethod>("none");
  const [next, setNext] = useState<PickedButton | null>(null);
  const [maxItems, setMaxItems] = useState("");
  const [clean, setClean] = useState(true);
  const [hint, setHint] = useState("");
  const [pending, setPending] = useState<number | null>(null); // tab id of a pick in progress
  const [err, setErr] = useState("");
  const pendingRef = useRef<number | null>(null);
  pendingRef.current = pending;
  useEffect(() => () => void (pendingRef.current !== null && cancelPick(pendingRef.current)), []); // leaving the tool must not leave the overlay on the page

  async function selectList() {
    setErr("");
    try {
      const at = await activeTab();
      setTab(at);
      setPending(at.id);
      setHint(t("list.pickHint"));
      const p = await pick<PickedList>(at.id, "list");
      setList(p);
      setFields(p.list.fields.map((f) => ({ ...f, from: f.name })));
      setNext(null);
      setStep(2);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setPending(null);
      setHint("");
    }
  }

  async function selectNext() {
    setErr("");
    try {
      const at = tab ?? (await activeTab());
      setPending(at.id);
      setHint(t("list.nextHint"));
      setNext(await pick<PickedButton>(at.id, "button"));
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setPending(null);
      setHint("");
    }
  }

  const needsNext = method === "navigate" || method === "click_button";
  const ready = !!list && !!tab && fields.length > 0 && (!needsNext || !!next);

  const nextSel: SelectorSet | undefined = needsNext ? next?.selector : undefined;
  const options = { ...DEFAULT_OPTIONS, maxItems: Number(maxItems) > 0 ? Math.floor(Number(maxItems)) || undefined : undefined };
  const picked = () => (list ? { ...list.list, fields: fields.map(({ from: _, ...f }) => f) } : null);

  function start() {
    const l = picked();
    if (!l || !tab) return;
    setStep(3);
    onRun({ kind: "list", title: tab.title || t("tool.list"), url: tab.url ?? "", tabId: tab.id, list: l, pagination: { method, next: nextSel }, options, clean });
  }

  /** The same extraction as a recipe: the picked list and next button as is. */
  function draft(): RecipeDraft | null {
    const l = picked();
    if (!l || !tab?.url) return null;
    return { mode: "list", start: { urls: [tab.url] }, list: l, pagination: { method, next: nextSel }, options, ...(clean ? {} : { cleaning: false as const }) };
  }

  const picking = (
    <>
      {hint && (
        <p className="muted" role="status">
          {hint}
        </p>
      )}
      {pending !== null && (
        <Button variant="ghost" onClick={() => void cancelPick(pending)}>
          {t("common.cancelPick")}
        </Button>
      )}
      {err && (
        <p className="error" role="alert">
          {err}
        </p>
      )}
    </>
  );

  return (
    <Stepper title={t("tool.list")} step={step} running={running} onBack={back}>
      {step === 1 && (
        <Card>
          <p>{t("list.intro")}</p>
          <Button variant="primary" icon="pick" disabled={pending !== null} onClick={() => void selectList()}>
            {list ? t("list.repick") : t("list.pick")}
          </Button>
          {list && pending === null && (
            <Button icon="next" onClick={() => setStep(2)}>
              {t("common.next")}
            </Button>
          )}
          {picking}
        </Card>
      )}
      {step === 2 && list && (
        <>
          <Card title={t("card.fields")} actions={<span className="muted">{t("list.counts", { items: list.count, fields: fields.length })}</span>}>
            <PreviewGrid cols={fields} rows={list.sample} onCols={setFields} />
            <p className="muted">{t("chips.hint")}</p>
          </Card>
          <Card title={t("card.paging")}>
            <div className="choices" role="radiogroup" aria-label={t("card.paging")}>
              {METHODS.map((m) => (
                <label key={m} className="choice">
                  <input type="radio" name="paging" checked={method === m} onChange={() => setMethod(m)} />
                  <span>
                    <b>{t(`paging.${m}` as const)}</b>
                    <span className="muted">{t(`paging.${m}.hint` as const)}</span>
                  </span>
                </label>
              ))}
            </div>
            {needsNext && (
              <Button icon="pick" disabled={pending !== null} onClick={() => void selectNext()}>
                {next ? t("list.nextPicked", { text: next.text }) : t("list.pickNext")}
              </Button>
            )}
          </Card>
          <Card title={t("card.options")}>
            <FieldRow label={t("opt.maxItems")}>
              <input className="input" type="number" min={1} placeholder={t("opt.noLimit")} value={maxItems} onChange={(e) => setMaxItems(e.target.value)} />
            </FieldRow>
            <Toggle label={t("opt.clean")} checked={clean} onChange={setClean} />
          </Card>
          {picking}
          <div className="actions">
            <Button variant="primary" icon="next" disabled={!ready || running} onClick={start}>
              {t("run.start")}
            </Button>
          </div>
        </>
      )}
      {step === 3 && <RunStep run={run} onStop={onStop} recipe={{ draft, columns: fields.map((f) => f.name), defaultName: tab?.title || t("tool.list") }} onAgain={() => setStep(2)} onHome={onHome} />}
    </Stepper>
  );
}
```

Replace `extension/src/ui/sidepanel/PageTool.tsx` with:

```tsx
import { useEffect, useRef, useState, type ReactNode } from "react";
import { DEFAULT_OPTIONS, type DetailsStep, type Field } from "@hasat/shared";
import { unique } from "../../core/fields";
import { getRows, listTables, type TableMeta } from "../../db";
import type { PickedField } from "../../messages";
import { FieldChips } from "../edit";
import { t } from "../i18n";
import { Button, Card, Field as FieldRow, Select, Toggle } from "../kit";
import { Stepper, useStepper } from "../kit/Stepper";
import { activeTab, cancelPick, errMsg, pick } from "../shared";
import { RunStep, type ToolProps } from "./RunStep";
import type { RecipeDraft } from "./SaveRecipe";

const URL_RE = /https?:\/\/[^\s"'<>,]+/g;
export const parseUrls = (s: string) => [...new Set((s.match(URL_RE) ?? []).map((u) => u.replace(/[).,;:'"]+$/, "")))];

/** The URL list of a tool's Seç step: one per line, or from a CSV / text file. */
export function UrlsCard({ text, setText, count, children }: { text: string; setText: (s: string) => void; count: number; children?: ReactNode }) {
  return (
    <Card title={t("urls.title")} actions={<span className="muted">{t("urls.count", { count })}</span>}>
      <textarea className="input mono" rows={5} aria-label={t("urls.title")} placeholder={t("urls.placeholder")} value={text} onChange={(e) => setText(e.target.value)} />
      <div className="actions">
        <label className="btn btn-secondary">
          <input type="file" accept=".csv,.txt" hidden onChange={(e) => e.target.files?.[0] && void e.target.files[0].text().then((s) => setText(parseUrls(s).join("\n")))} />
          {t("urls.file")}
        </label>
      </div>
      {children}
    </Card>
  );
}

export function PageTool({ run, onRun, onStop, onHome }: ToolProps) {
  const running = !!run?.running;
  const [step, setStep, back] = useStepper(onHome, running);
  const [text, setText] = useState("");
  const [tables, setTables] = useState<TableMeta[]>([]);
  const [source, setSource] = useState<{ id: number; columns: string[] } | null>(null);
  const [auto, setAuto] = useState(true);
  const [meta, setMeta] = useState(false);
  const [phone, setPhone] = useState(false);
  const [fields, setFields] = useState<Field[]>([]);
  const [concurrency, setConcurrency] = useState(DEFAULT_OPTIONS.concurrency);
  const [delayMs, setDelayMs] = useState(DEFAULT_OPTIONS.delayMs);
  const [clean, setClean] = useState(true);
  const [hint, setHint] = useState("");
  const [pending, setPending] = useState<number | null>(null); // tab id of a pick in progress
  const [err, setErr] = useState("");
  const pendingRef = useRef<number | null>(null);
  pendingRef.current = pending;
  useEffect(() => () => void (pendingRef.current !== null && cancelPick(pendingRef.current)), []); // leaving the tool must not leave the overlay on the page

  useEffect(() => {
    listTables()
      .then((all) => setTables(all.filter((x) => x.rowCount > 0).sort((a, b) => b.createdAt - a.createdAt)))
      .catch(() => {});
  }, []);

  const urls = parseUrls(text);

  async function useColumn(id: number, col: string) {
    setErr("");
    try {
      const rows = await getRows(id);
      setText(rows.map((r) => r[col]).filter(Boolean).join("\n"));
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  async function chooseTable(id: number) {
    setErr("");
    try {
      const rows = await getRows(id);
      const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((c) => rows.some((r) => /^https?:\/\//.test(r[c] ?? "")));
      setSource({ id, columns: cols });
      if (cols.length === 1) await useColumn(id, cols[0]);
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  async function selectField() {
    setErr("");
    try {
      const at = await activeTab();
      setPending(at.id);
      setHint(t("pages.pickHint"));
      const p = await pick<PickedField>(at.id, "field");
      setFields((cur) => {
        const used = new Set(cur.map((f) => f.name));
        return [...cur, ...p.fields.map((f) => ({ ...f, name: unique(f.name, used) }))];
      });
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setPending(null);
      setHint("");
    }
  }

  const steps: DetailsStep[] = [];
  if (fields.length) steps.push({ kind: "elements", fields });
  if (auto) steps.push({ kind: "action", action: "json_ld" });
  if (meta) steps.push({ kind: "action", action: "page_metadata" });
  if (phone) steps.push({ kind: "action", action: "phone" });
  const ready = urls.length > 0 && steps.length > 0;

  function start() {
    const host = URL.canParse(urls[0]) ? new URL(urls[0]).hostname : "";
    setStep(3);
    onRun({ kind: "details", title: host ? `${t("tool.pages")} · ${host}` : t("tool.pages"), url: urls[0], urls, steps, options: { ...DEFAULT_OPTIONS, concurrency, delayMs }, clean });
  }

  const draft = (): RecipeDraft => ({ mode: "details", start: { urls }, details: { steps }, options: { ...DEFAULT_OPTIONS, concurrency, delayMs }, ...(clean ? {} : { cleaning: false as const }) });
  const error = err && (
    <p className="error" role="alert">
      {err}
    </p>
  );

  return (
    <Stepper title={t("tool.pages")} step={step} running={running} onBack={back}>
      {step === 1 && (
        <>
          <p className="muted">{t("pages.intro")}</p>
          <UrlsCard text={text} setText={setText} count={urls.length}>
            {tables.length > 0 && (
              <FieldRow label={t("pages.fromRun")}>
                <Select
                  value={source ? String(source.id) : ""}
                  options={[{ value: "", label: t("pages.chooseRun") }, ...tables.map((x) => ({ value: String(x.id), label: `${x.name} · ${t("home.rows", { count: x.rowCount })}` }))]}
                  onChange={(v) => v && void chooseTable(Number(v))}
                />
              </FieldRow>
            )}
            {source && source.columns.length > 1 && (
              <FieldRow label={t("pages.urlColumn")}>
                <select key={source.id} className="input" defaultValue="" onChange={(e) => e.target.value && void useColumn(source.id, e.target.value)}>
                  <option value="">{t("pages.chooseColumn")}</option>
                  {source.columns.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </FieldRow>
            )}
            {source && source.columns.length === 0 && <p className="error">{t("pages.noUrlColumn")}</p>}
          </UrlsCard>
          {error}
          <div className="actions">
            <Button variant="primary" icon="next" disabled={!urls.length} onClick={() => setStep(2)}>
              {t("common.next")}
            </Button>
          </div>
        </>
      )}
      {step === 2 && (
        <>
          <Card title={t("card.fields")}>
            <Toggle label={t("pages.auto")} checked={auto} onChange={setAuto} />
            <Toggle label={t("pages.meta")} checked={meta} onChange={setMeta} />
            <Toggle label={t("pages.phone")} checked={phone} onChange={setPhone} />
            <Button icon="pick" disabled={pending !== null} onClick={() => void selectField()}>
              {t("pages.pick")}
            </Button>
            {hint && (
              <p className="muted" role="status">
                {hint}
              </p>
            )}
            {pending !== null && (
              <Button variant="ghost" onClick={() => void cancelPick(pending)}>
                {t("common.cancelPick")}
              </Button>
            )}
            {fields.length > 0 && <FieldChips items={fields} onChange={setFields} />}
          </Card>
          <Card title={t("card.options")}>
            <FieldRow label={t("opt.parallel")}>
              <input className="input" type="number" min={1} max={10} value={concurrency} onChange={(e) => setConcurrency(Math.min(10, Math.max(1, Number(e.target.value) || 1)))} />
            </FieldRow>
            <FieldRow label={t("opt.delay")}>
              <input className="input" type="number" min={0} max={10000} step={100} value={delayMs} onChange={(e) => setDelayMs(Math.min(10000, Math.max(0, Number(e.target.value) || 0)))} />
            </FieldRow>
            <Toggle label={t("opt.clean")} checked={clean} onChange={setClean} />
          </Card>
          {error}
          <div className="actions">
            <Button variant="primary" icon="next" disabled={!ready || running} onClick={start}>
              {t("run.startCount", { count: urls.length })}
            </Button>
          </div>
        </>
      )}
      {step === 3 && <RunStep run={run} onStop={onStop} recipe={{ draft, columns: ["_url", ...fields.map((f) => f.name)], defaultName: t("tool.pages") }} onAgain={() => setStep(2)} onHome={onHome} />}
    </Stepper>
  );
}
```

Replace `extension/src/ui/sidepanel/ModeTools.tsx` with:

```tsx
import { useEffect, useState } from "react";
import { DEFAULT_CONTACTS, DEFAULT_OPTIONS, DEFAULT_SHOPIFY, DEFAULT_TEXT, imageFileName, type ContactsOptions, type RemoteJob, type Row, type ShopifyOptions, type TextOptions } from "@hasat/shared";
import { imageRow, type FoundImage } from "../../core/images";
import { isMapsUrl } from "../../core/maps";
import { shopifyInfo, type ShopInfo } from "../../core/shopify";
import type { ModeJob } from "../../jobs";
import { num, t } from "../i18n";
import { Button, Card, Field, Toggle } from "../kit";
import { Stepper, useStepper } from "../kit/Stepper";
import { activeTab, errMsg, toContent } from "../shared";
import { parseUrls, UrlsCard } from "./PageTool";
import { RunStep, type ToolProps } from "./RunStep";

const host = (u: string) => (URL.canParse(u) ? new URL(u).hostname : "");
const modeJob = (title: string, url: string, job: RemoteJob, tabId?: number): ModeJob => ({ kind: "mode", title, url, job, clean: false, tabId });

function Num({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <Field label={label}>
      <input className="input" type="number" min={min} max={max} value={value} onChange={(e) => onChange(Math.min(max, Math.max(min, Math.floor(Number(e.target.value)) || min)))} />
    </Field>
  );
}

const Err = ({ text }: { text: string }) =>
  text ? (
    <p className="error" role="alert">
      {text}
    </p>
  ) : null;

/** A URL list, prefilled with the current tab. */
function useUrls(): [string, (s: string) => void, string[]] {
  const [text, setText] = useState("");
  useEffect(() => void activeTab().then((tab) => setText((s) => s || (tab.url ?? "")), () => {}), []);
  return [text, setText, parseUrls(text)];
}

function NextButton({ disabled, onClick }: { disabled?: boolean; onClick: () => void }) {
  return (
    <div className="actions">
      <Button variant="primary" icon="next" disabled={disabled} onClick={onClick}>
        {t("common.next")}
      </Button>
    </div>
  );
}

function RunButton({ disabled, onClick, children }: { disabled?: boolean; onClick: () => void; children?: string }) {
  return (
    <div className="actions">
      <Button variant="primary" icon="next" disabled={disabled} onClick={onClick}>
        {children ?? t("run.start")}
      </Button>
    </div>
  );
}

export function ContactsTool({ run, onRun, onStop, onHome }: ToolProps) {
  const running = !!run?.running;
  const [step, setStep, back] = useStepper(onHome, running);
  const [text, setText, urls] = useUrls();
  const [o, setO] = useState<ContactsOptions>(DEFAULT_CONTACTS);
  const set = (p: Partial<ContactsOptions>) => setO({ ...o, ...p });
  const start = () => {
    setStep(3);
    onRun(modeJob(`${t("tool.contacts")} · ${host(urls[0])}`, urls[0], { mode: "contacts", urls, contacts: o, options: DEFAULT_OPTIONS }));
  };
  return (
    <Stepper title={t("tool.contacts")} step={step} running={running} onBack={back}>
      {step === 1 && (
        <>
          <p className="muted">{t("contacts.intro")}</p>
          <UrlsCard text={text} setText={setText} count={urls.length} />
          <NextButton disabled={!urls.length} onClick={() => setStep(2)} />
        </>
      )}
      {step === 2 && (
        <>
          <Card title={t("card.fields")}>
            <Toggle label={t("contacts.emails")} hint={t("contacts.emailsHint")} checked={o.emails} onChange={(emails) => set({ emails })} />
            <Toggle label={t("contacts.social")} hint={t("contacts.socialHint")} checked={o.social} onChange={(social) => set({ social })} />
          </Card>
          <Card title={t("card.options")}>
            <Num label={t("contacts.depth")} value={o.maxDepth} min={0} max={3} onChange={(maxDepth) => set({ maxDepth })} />
            <Num label={t("contacts.perPage")} value={o.maxLinksPerPage} min={1} max={50} onChange={(maxLinksPerPage) => set({ maxLinksPerPage })} />
            <Toggle label={t("contacts.sameDomain")} checked={o.stayOnDomain} onChange={(stayOnDomain) => set({ stayOnDomain })} />
          </Card>
          <RunButton disabled={!urls.length || running} onClick={start}>
            {t("run.startCount", { count: urls.length })}
          </RunButton>
        </>
      )}
      {step === 3 && (
        <RunStep
          run={run}
          onStop={onStop}
          recipe={{ draft: () => ({ mode: "contacts", start: { urls }, contacts: o, options: DEFAULT_OPTIONS }), columns: ["_url", "emails"], defaultName: t("tool.contacts") }}
          onAgain={() => setStep(2)}
          onHome={onHome}
        />
      )}
    </Stepper>
  );
}

export function TextTool({ run, onRun, onStop, onHome }: ToolProps) {
  const running = !!run?.running;
  const [step, setStep, back] = useStepper(onHome, running);
  const [text, setText, urls] = useUrls();
  const [o, setO] = useState<TextOptions>(DEFAULT_TEXT);
  const set = (p: Partial<TextOptions>) => setO({ ...o, ...p });
  const start = () => {
    setStep(3);
    onRun({ kind: "details", title: `${t("tool.text")} · ${host(urls[0])}`, url: urls[0], urls, steps: [{ kind: "text", options: o }], options: DEFAULT_OPTIONS, clean: false });
  };
  return (
    <Stepper title={t("tool.text")} step={step} running={running} onBack={back}>
      {step === 1 && (
        <>
          <p className="muted">{t("text.intro")}</p>
          <UrlsCard text={text} setText={setText} count={urls.length} />
          <NextButton disabled={!urls.length} onClick={() => setStep(2)} />
        </>
      )}
      {step === 2 && (
        <>
          <Card title={t("card.options")}>
            <Toggle label={t("text.clean")} checked={o.cleanText} onChange={(cleanText) => set({ cleanText })} />
            <Toggle label={t("text.ads")} checked={o.removeAds} onChange={(removeAds) => set({ removeAds })} />
            <Toggle label={t("text.nav")} checked={o.removeNavigation} onChange={(removeNavigation) => set({ removeNavigation })} />
            <Toggle label={t("text.meta")} checked={o.includeMetadata} onChange={(includeMetadata) => set({ includeMetadata })} />
          </Card>
          <RunButton disabled={!urls.length || running} onClick={start}>
            {t("run.startCount", { count: urls.length })}
          </RunButton>
        </>
      )}
      {step === 3 && (
        <RunStep
          run={run}
          onStop={onStop}
          recipe={{ draft: () => ({ mode: "text", start: { urls }, text: o, options: DEFAULT_OPTIONS }), columns: ["_url", "title"], defaultName: t("tool.text") }}
          onAgain={() => setStep(2)}
          onHome={onHome}
        />
      )}
    </Stepper>
  );
}

export function ShopifyTool({ run, onRun, onStop, onHome }: ToolProps) {
  const running = !!run?.running;
  const [step, setStep, back] = useStepper(onHome, running);
  const [url, setUrl] = useState("");
  const [info, setInfo] = useState<ShopInfo | null>(null);
  const [o, setO] = useState<ShopifyOptions>(DEFAULT_SHOPIFY);
  const [collections, setCollections] = useState("");
  const [maxRows, setMaxRows] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => void activeTab().then((tab) => setUrl((s) => s || (tab.url ? new URL(tab.url).origin : "")), () => {}), []);
  const options = { ...DEFAULT_OPTIONS, maxItems: Number(maxRows) > 0 ? Math.floor(Number(maxRows)) || undefined : undefined };
  const opts: ShopifyOptions = { ...o, ...(collections.trim() ? { collections: collections.split(/[\s,]+/).filter(Boolean) } : {}) };
  async function detect() {
    setErr("");
    setInfo(null);
    setBusy(true);
    try {
      const i = await shopifyInfo(new URL(url).origin);
      if (!i) throw new Error(t("shopify.notStore"));
      setInfo(i);
      setStep(2);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }
  const start = () => {
    setStep(3);
    onRun(modeJob(`Shopify · ${host(url)}`, url, { mode: "shopify", url, shopify: opts, options }));
  };
  return (
    <Stepper title={t("tool.shopify")} step={step} running={running} onBack={back}>
      {step === 1 && (
        <Card>
          <p className="muted">{t("shopify.intro")}</p>
          <Field label={t("shopify.url")}>
            <input className="input mono" placeholder="https://shop.example.com" value={url} onChange={(e) => (setUrl(e.target.value), setInfo(null))} />
          </Field>
          <Button variant="primary" icon="shopify" disabled={busy || !URL.canParse(url)} onClick={() => void detect()}>
            {t("shopify.detect")}
          </Button>
          <Err text={err} />
        </Card>
      )}
      {step === 2 && info && (
        <>
          <Card title={info.name}>
            <p className="muted">
              {[info.domain, info.products === null ? "" : t("shopify.products", { count: info.products }), info.collections === null ? "" : t("shopify.collections", { count: info.collections }), info.currency, info.location].filter(Boolean).join(" · ")}
            </p>
          </Card>
          <Card title={t("card.options")}>
            <Toggle label={t("shopify.detail")} hint={t("shopify.detailHint")} checked={o.detailPass} onChange={(detailPass) => setO({ ...o, detailPass })} />
            <Toggle label={t("shopify.inStock")} checked={o.inStockOnly} onChange={(inStockOnly) => setO({ ...o, inStockOnly })} />
            <Field label={t("shopify.collectionsField")} hint={t("shopify.collectionsHint")}>
              <input className="input mono" value={collections} onChange={(e) => setCollections(e.target.value)} />
            </Field>
            <Field label={t("shopify.maxRows")} hint={t("shopify.maxRowsHint")}>
              <input className="input" type="number" min={1} placeholder={t("opt.noLimit")} value={maxRows} onChange={(e) => setMaxRows(e.target.value)} />
            </Field>
          </Card>
          <RunButton disabled={running} onClick={start} />
        </>
      )}
      {step === 3 && (
        <RunStep
          run={run}
          onStop={onStop}
          recipe={{ draft: () => ({ mode: "shopify", start: { urls: [url] }, shopify: opts, options }), columns: ["Handle", "Variant SKU"], defaultName: info?.name || "Shopify" }}
          onAgain={() => setStep(2)}
          onHome={onHome}
        />
      )}
    </Stepper>
  );
}

export function MapsTool({ run, onRun, onStop, onHome }: ToolProps) {
  const running = !!run?.running;
  const [step, setStep, back] = useStepper(onHome, running);
  const [max, setMax] = useState(100);
  const [err, setErr] = useState("");
  async function check() {
    setErr("");
    try {
      const tab = await activeTab();
      if (!isMapsUrl(tab.url ?? "")) throw new Error(t("maps.notMaps"));
      setStep(2);
    } catch (e) {
      setErr(errMsg(e));
    }
  }
  async function start() {
    setErr("");
    try {
      const tab = await activeTab();
      if (!isMapsUrl(tab.url ?? "")) throw new Error(t("maps.notMaps"));
      setStep(3);
      onRun(modeJob(`Maps · ${tab.title ?? "places"}`, tab.url!, { mode: "maps", url: tab.url!, options: { ...DEFAULT_OPTIONS, maxItems: max } }, tab.id));
    } catch (e) {
      setErr(errMsg(e));
    }
  }
  return (
    <Stepper title={t("tool.maps")} step={step} running={running} onBack={back}>
      {step === 1 && (
        <>
          <Card>
            <p>{t("maps.intro")}</p>
            <p className="muted">{t("maps.how")}</p>
            <Err text={err} />
          </Card>
          <NextButton onClick={() => void check()} />
        </>
      )}
      {step === 2 && (
        <>
          <Card title={t("card.options")}>
            <Num label={t("maps.max")} value={max} min={1} max={1000} onChange={setMax} />
          </Card>
          <Err text={err} />
          <RunButton disabled={running} onClick={() => void start()} />
        </>
      )}
      {step === 3 && <RunStep run={run} onStop={onStop} onAgain={() => setStep(2)} onHome={onHome} />}
    </Stepper>
  );
}

export function ImagesTool({ run, onRun, onStop, onHome }: ToolProps) {
  const running = !!run?.running;
  const [step, setStep, back] = useStepper(onHome, running);
  const [page, setPage] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [off, setOff] = useState<Set<string>>(new Set()); // unchecked groups
  const [template, setTemplate] = useState("{index}-{name}");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const byGroup = new Map<string, Row[]>();
  for (const r of rows) byGroup.set(r.group, [...(byGroup.get(r.group) ?? []), r]);
  const groups = [...byGroup].sort((a, b) => b[1].length - a[1].length);
  const chosen = rows.filter((r) => !off.has(r.group));

  async function scan() {
    setErr("");
    setBusy(true);
    try {
      const tab = await activeTab();
      const { images } = await toContent<{ images: FoundImage[] }>(tab.id, { cmd: "images" });
      const reps: [number, number][] = [];
      setPage(tab.url ?? "");
      setRows(images.map((i) => imageRow(i, tab.url ?? "", reps)));
      setOff(new Set());
      if (images.length) setStep(2);
      else setErr(t("images.none"));
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  async function download() {
    setErr("");
    try {
      // first: the click is the gesture permissions.request needs
      if (!(await chrome.permissions.request({ permissions: ["downloads"] }))) throw new Error(t("images.needPermission"));
      const folder = `hasat-${host(page) || "images"}-${new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 19).replace(/[:T]/g, "-")}`;
      for (const [k, r] of chosen.entries()) await chrome.downloads.download({ url: r.url, filename: `${folder}/${imageFileName(template, r, k + 1)}`, conflictAction: "uniquify" });
      setMsg(t("images.started", { count: chosen.length, folder }));
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  const start = () => {
    setStep(3);
    onRun(modeJob(`${t("tool.images")} · ${host(page)}`, page, { mode: "images", urls: [page], options: DEFAULT_OPTIONS }));
  };

  return (
    <Stepper title={t("tool.images")} step={step} running={running} onBack={back}>
      {step === 1 && (
        <Card>
          <p className="muted">{t("images.intro")}</p>
          <Button variant="primary" icon="images" disabled={busy} onClick={() => void scan()}>
            {rows.length ? t("images.rescan") : t("images.scan")}
          </Button>
          <Err text={err} />
        </Card>
      )}
      {step === 2 && (
        <>
          <Card title={t("images.groups")} actions={<span className="muted">{t("images.chosen", { count: chosen.length })}</span>}>
            {groups.map(([g, items]) => (
              <label key={g} className="choice">
                <input type="checkbox" checked={!off.has(g)} onChange={(e) => setOff((s) => (e.target.checked ? new Set([...s].filter((x) => x !== g)) : new Set([...s, g])))} />
                <span className="grow">
                  <b>{g}</b>
                  <span className="muted">
                    {num(items.length)} · {items[0].size}
                  </span>
                </span>
                {items.slice(0, 3).map((i) => (
                  <img key={i.url} className="thumb" src={i.url} alt="" />
                ))}
              </label>
            ))}
          </Card>
          <Card title={t("card.options")}>
            <Field label={t("images.names")} hint={t("images.namesHint", { example: chosen[0] ? imageFileName(template, chosen[0], 1) : "—" })}>
              <input className="input mono" value={template} onChange={(e) => setTemplate(e.target.value)} />
            </Field>
            <Button icon="download" disabled={!chosen.length} onClick={() => void download()}>
              {t("images.download", { count: chosen.length })}
            </Button>
            {msg && (
              <p className="muted" role="status">
                {msg}
              </p>
            )}
          </Card>
          <Err text={err} />
          <RunButton disabled={running || !page} onClick={start}>
            {t("images.toTable")}
          </RunButton>
        </>
      )}
      {step === 3 && (
        <RunStep
          run={run}
          onStop={onStop}
          recipe={{ draft: () => ({ mode: "images", start: { urls: [page] }, options: DEFAULT_OPTIONS, sinks: [{ type: "images_dir", template }] }), columns: ["url"], defaultName: t("tool.images") }}
          onAgain={() => setStep(2)}
          onHome={onHome}
        />
      )}
    </Stepper>
  );
}
```

- [ ] **Step 2: The shell** — header, home, tool views, the More view (until C), one run at a time; language and theme before the first render

Replace `extension/src/ui/sidepanel/App.tsx` with:

```tsx
import { useRef, useState } from "react";
import type { Job } from "../../jobs";
import { t } from "../i18n";
import { Button, Tabs } from "../kit";
import { startJob } from "../shared";
import { DaemonView } from "./DaemonView";
import { Header } from "./Header";
import { Home, type ToolId } from "./Home";
import { ListTool } from "./ListTool";
import { ContactsTool, ImagesTool, MapsTool, ShopifyTool, TextTool } from "./ModeTools";
import { PageTool } from "./PageTool";
import { RecipesView } from "./RecipesView";
import type { RunState, ToolProps } from "./RunStep";
import { SettingsView } from "./SettingsView";

type More = "recipes" | "connections" | "settings";
type View = { home: true } | { tool: ToolId } | { more: More };

const TOOL_VIEWS: Record<ToolId, (p: ToolProps) => JSX.Element> = { list: ListTool, pages: PageTool, contacts: ContactsTool, text: TextTool, images: ImagesTool, shopify: ShopifyTool, maps: MapsTool };

/** Recipes, connection and settings stay in the panel until milestone C moves them to the masa. */
function MoreView({ tab, setTab, onHome }: { tab: More; setTab: (m: More) => void; onHome: () => void }) {
  return (
    <div className="more">
      <div className="stepper-head">
        <Button variant="ghost" icon="back" label={t("common.back")} onClick={onHome} />
        <h2>{t("header.more")}</h2>
      </div>
      <Tabs<More>
        label={t("header.more")}
        value={tab}
        tabs={[
          { value: "recipes", label: t("more.recipes") },
          { value: "connections", label: t("more.connections") },
          { value: "settings", label: t("more.settings") },
        ]}
        onChange={setTab}
      />
      <div role="tabpanel">
        {tab === "recipes" && <RecipesView onConnections={() => setTab("connections")} />}
        {tab === "connections" && <DaemonView />}
        {tab === "settings" && <SettingsView />}
      </div>
    </div>
  );
}

export function App() {
  const [view, setView] = useState<View>({ home: true });
  const [run, setRun] = useState<RunState | null>(null);
  const cancel = useRef<() => void>(() => {});
  const running = !!run?.running;

  function onRun(job: Job) {
    const t0 = Date.now();
    setRun({ running: true, progress: { progress: true, count: 0 }, t0 });
    cancel.current = startJob(job, (m) => setRun("finished" in m ? { running: false, result: m } : { running: true, progress: m, t0 }));
  }
  /** Leaving a tool forgets its finished run; a running one keeps the panel in the tool. */
  const go = (v: View) => {
    if (running) return;
    setRun(null);
    setView(v);
  };
  const home = () => go({ home: true });

  const Tool = "tool" in view ? TOOL_VIEWS[view.tool] : null;
  return (
    <div className="panel">
      <Header locked={running} onConnections={() => go({ more: "connections" })} onMore={() => go({ more: "recipes" })} />
      <main className="panel-body">
        {"home" in view && <Home onOpen={(tool) => go({ tool })} />}
        {Tool && <Tool run={run} onRun={onRun} onStop={() => cancel.current()} onHome={home} />}
        {"more" in view && <MoreView tab={view.more} setTab={(more) => setView({ more })} onHome={home} />}
      </main>
    </div>
  );
}
```

Replace `extension/src/ui/sidepanel/main.tsx` with:

```tsx
import { createRoot } from "react-dom/client";
import { initLang } from "../i18n";
import { initTheme } from "../theme";
import { App } from "./App";

// language and theme first, so the first render is already in the right ones
await Promise.all([initLang(), initTheme()]).catch(() => {}); // a storage error must not leave the panel blank
createRoot(document.getElementById("root")!).render(<App />);
```

- [ ] **Step 3: Remove what nothing uses any more**

```bash
git rm -q extension/src/ui/sidepanel/RunViews.tsx
```

In `extension/src/ui/shared.ts`, replace:

```ts
export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const fmt = (s: number) => (s < 60 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`);
```

with:

```ts
export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
```

In `extension/src/ui/shared.ts`, replace:

```ts
export function openTable(id?: number): void {
  void chrome.tabs.create({ url: chrome.runtime.getURL(id ? `table.html?id=${id}` : "table.html") });
}

/**
 * Opens the masa
```

with:

```ts
/**
 * Opens the masa
```


- [ ] **Step 4: Panel styles and page** — the panel no longer loads `style.css`

Create `extension/static/sidepanel.css`:

```css
/* the side panel (extension/src/ui/sidepanel); tokens and kit in theme.css. Target width 320–420px. */
html,body{min-width:0}
.panel{display:flex;flex-direction:column;min-height:100vh}
.ph{position:sticky;top:0;z-index:2;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;background:var(--bg);border-bottom:1px solid var(--border)}
.brand{display:flex;align-items:center;gap:8px;min-width:0}
.wordmark{font-family:var(--serif);font-size:21px;font-weight:500;letter-spacing:.01em;line-height:1}
.ph-actions{display:flex;align-items:center;gap:2px}
.panel-body{display:flex;flex-direction:column;gap:12px;padding:12px}
.offer{display:flex;align-items:center;gap:10px}
.offer-icon{flex:none;display:grid;place-items:center;width:38px;height:38px;border-radius:10px;background:var(--surface);color:var(--accent)}
.offer-text{flex:1;display:flex;flex-direction:column;min-width:0}
.offer-text>*{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tool-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.tool-tile{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;min-height:72px;padding:10px 4px;border:1px solid var(--border);border-radius:12px;background:var(--surface);color:var(--text);font-weight:500;cursor:pointer}
.tool-tile .icon{color:var(--accent)}
.tool-tile:hover{border-color:var(--accent)}
.tool-tile span{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.runs{list-style:none;margin:0;padding:0;display:flex;flex-direction:column}
.run-row{display:flex;align-items:center;gap:8px;width:100%;min-height:32px;padding:4px 6px;border:0;border-radius:8px;background:none;color:inherit;text-align:left;cursor:pointer}
.run-row:hover{background:var(--surface)}
.run-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(70px,1fr));gap:8px;text-align:center}
.stat b{display:block;font-family:var(--serif);font-size:22px;font-weight:500;font-variant-numeric:tabular-nums}
.stat span{color:var(--text-2);font-size:12px}
.meter{height:4px;border-radius:2px;background:var(--border);overflow:hidden}
.meter span{display:block;height:100%;background:var(--accent);transition:width .3s}
.outcome{display:flex;align-items:center;justify-content:center;gap:8px;color:var(--tone);font-size:15px}
.outcome strong{color:var(--text);font-weight:500}
.preview{display:flex;flex-direction:column;gap:8px;min-width:0}
.preview-scroll{overflow:auto;max-height:240px;border:1px solid var(--border);border-radius:8px}
.preview table{border-collapse:collapse;font-size:12px;width:max-content;min-width:100%}
.preview th{position:sticky;top:0;background:var(--surface);text-align:left;font-weight:500}
.preview th,.preview td{padding:4px 8px;border-bottom:1px solid var(--border);white-space:nowrap;max-width:180px;overflow:hidden;text-overflow:ellipsis}
.preview td.editing{padding:1px}
.preview td.editing input{width:12em;min-height:24px;padding:0 6px;border:1px solid var(--accent);border-radius:4px;background:var(--card)}
.preview td.rowctl{padding:0 2px;max-width:none}
.handle{cursor:grab}
.thumb{width:24px;height:24px;object-fit:cover;border-radius:4px;vertical-align:middle}
.choices{display:flex;flex-direction:column;gap:2px}
.choice{display:flex;align-items:center;gap:10px;min-height:32px;padding:4px 6px;border-radius:8px;cursor:pointer}
.choice:hover{background:var(--surface)}
.choice input{flex:none;width:16px;height:16px;margin:0;accent-color:var(--accent)}
.choice>span{display:flex;flex-direction:column;min-width:0}
.grow{flex:1}
.recipe-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
.recipe{display:flex;flex-direction:column;gap:6px;padding-bottom:10px;border-bottom:1px solid var(--border)}
.recipe:last-child{border-bottom:0;padding-bottom:0}
.recipe-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.setting-row{display:flex;align-items:center;justify-content:space-between;gap:8px}
.setting-row .input{width:auto;max-width:50%}
.manual summary{cursor:pointer;font-weight:500;min-height:28px;display:flex;align-items:center}
.manual[open]{display:flex;flex-direction:column;gap:8px}
.more{display:flex;flex-direction:column;gap:12px}
.more [role="tabpanel"]{display:flex;flex-direction:column;gap:12px}
```

Replace `extension/static/sidepanel.html` with:

```html
<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hasat</title><link rel="stylesheet" href="theme.css"><link rel="stylesheet" href="sidepanel.css"></head>
<body><div id="root"></div><script type="module" src="sidepanel.js"></script></body></html>
```

- [ ] **Step 5: Check nothing still references the removed pieces** — expect no output

```bash
grep -rn 'openTable\|RunViews\|\bfmt\b' extension/src extension/test || true
```

- [ ] **Step 6: Gates — expect PASS**

```bash
safe npm test && safe npm run typecheck && safe npm run build
```

- [ ] **Step 7: Commit**

```bash
git add -A extension
git commit -m "feat(ext): side panel on the new design — header, home, seven tools on Seç → Ayarla → Çalıştır, More (recipes, connection, settings until the masa)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 10: All gates and the real-Chrome screenshot check

**Files:** none in the repository (helper scripts and screenshots in the scratch dir).

- [ ] **Step 1: All gates, e2e included** (~80 s for e2e; it builds first)

```bash
safe npm test && safe npm run typecheck && safe npm run build && safe npm run test:e2e
```

Expected: unit `Tests  424 passed`, typecheck and build clean, e2e `Tests  … passed` with 0 failed (the e2e suite drives the daemon over MCP and is untouched by B; it proves the content script and service worker still behave).

- [ ] **Step 2: Helper scripts for the isolated Chrome** — next to the existing harness in `$SP/tools` (`cdp.mjs`, `ui.mjs`, `pclick.mjs` are reused as they are). Extension id `mmighnkhdbjchimcjjmadacfbkdkehlo` (fixed by the manifest `key`).

Create `$SP/tools/launchB.mjs`:

```js
// node launchB.mjs <profile-dir> <unpacked-extension-dir>  — isolated Chrome on :9333; Chrome 137+ only loads unpacked extensions over the pipe
import { spawn } from "node:child_process";
const [, , profile, ext] = process.argv;
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  `--user-data-dir=${profile}`, "--remote-debugging-pipe", "--remote-debugging-port=9333",
  "--enable-unsafe-extension-debugging", "--no-first-run", "--no-default-browser-check", "about:blank",
], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
const [, , , w, r] = chrome.stdio;
let buf = "";
r.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\0")) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (m.id === 1) console.log("LOAD", JSON.stringify(m)); } });
setTimeout(() => w.write(JSON.stringify({ id: 1, method: "Extensions.loadUnpacked", params: { path: ext } }) + "\0"), 2500);
chrome.on("exit", (c) => { console.log("chrome exit", c); process.exit(0); });
```

Create `$SP/tools/openB.mjs`:

```js
// node openB.mjs [url]  — navigate the first web tab to url, then open Hasat's side panel in its window
import { connect, sleep } from "./cdp.mjs";
const ID = "mmighnkhdbjchimcjjmadacfbkdkehlo";
const url = process.argv[2] || "https://webscraper.io/test-sites/e-commerce/allinone/computers/laptops";
const c = await connect();
const page = (await c.targets()).find((t) => t.type === "page" && !t.url.startsWith("chrome-extension"));
const ps = await c.attach(page.targetId);
await c.send("Page.navigate", { url }, ps);
await sleep(4000);
if (!(await c.targets()).some((t) => t.url.includes(ID + "/sidepanel.html"))) {
  const { targetId: tmp } = await c.send("Target.createTarget", { url: `chrome-extension://${ID}/table.html` });
  await sleep(2500);
  const ts = await c.attach(tmp);
  console.log("sidePanel.open:", await c.evaluate(ts, `(async()=>{const w=await chrome.windows.getCurrent();await chrome.sidePanel.open({windowId:w.id});return "opened "+w.id})()`, true).catch((e) => "ERR " + e.message));
  await sleep(1500);
  await c.send("Target.closeTarget", { targetId: tmp });
}
await c.send("Target.activateTarget", { targetId: page.targetId });
await sleep(2000);
for (const t of await c.targets()) if (t.url.includes(ID) || t.type === "page") console.log(t.type, t.url.slice(0, 90));
c.close();
```

Create `$SP/tools/shotB.mjs`:

```js
// node shotB.mjs <width> <file.png> [height]  — emulate the side panel at <width> px and screenshot it (whole scroll height);
// also prints whether the page scrolls horizontally and the console errors seen so far
import { writeFileSync } from "node:fs";
import { connect, sleep } from "./cdp.mjs";
const [, , width, file, height = "900"] = process.argv;
const c = await connect();
const t = (await c.targets()).find((x) => x.url.includes("/sidepanel.html"));
if (!t) { console.log("no side panel"); process.exit(1); }
const s = await c.attach(t.targetId);
await c.send("Emulation.setDeviceMetricsOverride", { width: Number(width), height: Number(height), deviceScaleFactor: 2, mobile: false }, s);
await sleep(800);
const m = await c.evaluate(s, `({scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth, h: document.documentElement.scrollHeight})`);
const { data } = await c.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: Number(width), height: Math.max(Number(height), m.h), scale: 1 } }, s);
writeFileSync(file, Buffer.from(data, "base64"));
console.log("saved", file, JSON.stringify(m), m.scrollW > m.clientW ? "HORIZONTAL SCROLL" : "no horizontal scroll");
await c.send("Emulation.clearDeviceMetricsOverride", {}, s);
c.close();
```

Create `$SP/tools/consoleB.mjs`:

```js
// node consoleB.mjs [target-substring]  — reload the target (default: the side panel) and print console errors / exceptions for 5 s
import { connect, sleep } from "./cdp.mjs";
const match = process.argv[2] || "/sidepanel.html";
const c = await connect();
const t = (await c.targets()).find((x) => x.url.includes(match));
if (!t) { console.log("no target", match); process.exit(1); }
const s = await c.attach(t.targetId);
const errors = [];
c.on((m) => {
  if (m.sessionId !== s) return;
  if (m.method === "Runtime.exceptionThrown") errors.push("exception: " + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errors.push("console.error: " + m.params.args.map((a) => a.value ?? a.description).join(" "));
  if (m.method === "Log.entryAdded" && m.params.entry.level === "error") errors.push("log: " + m.params.entry.text);
});
await c.send("Runtime.enable", {}, s);
await c.send("Log.enable", {}, s);
await c.send("Page.reload", {}, s);
await sleep(5000);
console.log(errors.length ? errors.join("\n") : "no console errors");
c.close();
```

- [ ] **Step 3: Launch Chrome with a fresh profile and the built extension, open the panel on a list page**

```bash
REPO=$PWD; SHOTS=$SP/hasatB-shots; mkdir -p $SHOTS; rm -rf $SP/profB; mkdir -p $SP/profB
(cd $SP/tools && node launchB.mjs $SP/profB $REPO/extension/dist > $SP/launchB.log 2>&1 &); sleep 6; cat $SP/launchB.log
cd $SP/tools && node openB.mjs && node consoleB.mjs
```

Expected: `LOAD {"id":1,"result":{"id":"mmighnkhdbjchimcjjmadacfbkdkehlo"}}`, a `page …/sidepanel.html` target, `no console errors`.

- [ ] **Step 4: Screenshots — home and one list flow, light and dark, tr and en, 320 and 400 px**

`shot` takes the panel at a width; `set` pins language and theme (a language change reloads the panel); the list flow picks the first product card on the page through the on-page picker and runs a single-page extraction.

```bash
cd $SP/tools
set_prefs() { node ui.mjs sidepanel.html eval "chrome.storage.local.set({lang:'$1',theme:'$2'})" >/dev/null; sleep 3; node ui.mjs sidepanel.html eval 'location.reload()' >/dev/null; sleep 4; }
shots() { node shotB.mjs 320 $SHOTS/$1-320.png; node shotB.mjs 400 $SHOTS/$1-400.png; }
list_flow() {  # $1 = file prefix
  node ui.mjs sidepanel.html clicksel '.tool-tile' >/dev/null                     # Liste / List
  node pclick.mjs sidepanel.html '.stepper .btn-primary' >/dev/null; sleep 2       # Listeyi seç / Select the list
  node pclick.mjs webscraper.io '.thumbnail .caption, .card-body' 0 >/dev/null; sleep 3
  shots $1-list-setup
  node ui.mjs sidepanel.html eval '[...document.querySelectorAll(".actions .btn-primary")].pop().click()' >/dev/null; sleep 8
  shots $1-list-result
  node ui.mjs sidepanel.html eval 'location.reload()' >/dev/null; sleep 4
}
for lang in tr en; do for theme in light dark; do
  set_prefs $lang $theme; shots home-$lang-$theme; list_flow $lang-$theme
done; done
node consoleB.mjs; ls $SHOTS | wc -l
```

Expected: every `shotB` line says `no horizontal scroll`; `no console errors`; 24 PNGs in `$SP/hasatB-shots`. Look at them:

- Home: monogram + lowercase serif "hasat", grey dot (daemon not paired) with its tooltip, "Masa", "…"; "Bu sayfada / On this page" card with "Liste · 117 öğe / List · 117 items" and "Listeyi çıkar / Extract the list"; 7 tiles 3 per row; "Son çalıştırmalar / Recent runs" (after the first flow: the run with a green dot and "117 satır / rows").
- Setup: back arrow, "Liste", "2 / 3", 2/3 bar, "Ayarla / Set up" bold; Alanlar with mono chips and the sample table (scrolls inside its frame, not the page); Sayfalama radios; Seçenekler; "Çalıştır / Run".
- Result: "Tamamlandı / Completed", 117 rows, "Masada aç / Open in masa", "Tarif yap / Make a recipe", "İlk satırlar / First rows" with CSV and row handles.
- Light = cream `#FBF7EF` page, soil-tile logo; dark = `#17150F` page, cream-tile logo, gold accents.

- [ ] **Step 5: Spot checks**

```bash
cd $SP/tools
node ui.mjs sidepanel.html clicksel '.ph-actions .btn-secondary' >/dev/null; node ui.mjs sidepanel.html clicksel '.ph-actions .btn-secondary' >/dev/null
node -e 'import("./cdp.mjs").then(async({connect})=>{const c=await connect();console.log((await c.targets()).filter(t=>t.url.includes("table.html")).length,"table tab(s)");c.close()})'
node -e 'import("./cdp.mjs").then(async({connect,sleep})=>{const c=await connect();const p=(await c.targets()).find(t=>t.type==="page"&&/^https?:/.test(t.url));const s=await c.attach(p.targetId);await c.send("Page.navigate",{url:"chrome://version/"},s);await sleep(3000);c.close()})'
node ui.mjs sidepanel.html eval 'document.querySelector(".this-page")?.innerText'
pkill -f "user-data-dir=$SP/profB"
```

Expected: `1 table tab(s)` (Masa twice focuses the same tab), then the "can't work here" text (`Bu sayfada çalışamıyorum.` or `I can't work on this page.`) for `chrome://version`.

No commit in this task.

---

## Hand-off to milestone C

- Move `RecipesView`, `DaemonView`, `SettingsView` into `extension/src/ui/masa/` (Tarifler, Bağlantılar, Ayarlar); delete `MoreView`, the header's "Diğer" button and point the status dot at the masa's Bağlantılar. Before that, relax `pairFromPage` in `extension/src/sw/bridge.ts` from `sender.tab || !sender.url?.startsWith(origin)` to the origin check alone (content scripts carry the page URL, so the origin check still excludes them), or "Otomatik eşleştir" stops working in a masa tab.
- Point `openMasa` at `masa.html` (`#/runs`, `#/runs/panel/<id>`); `table.html?id=N` redirects there (§6).
- `theme.css` (tokens + kit) is shared; the masa adds its own layout file like `sidepanel.css`. `style.css` goes away with `table/`.
- Revisit the light-theme contrast of `--text-2` and `--on-accent` (see "Spec issue found").
