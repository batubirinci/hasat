# scraper61 Phase 1 — Core Engine + Extension Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A working MV3 Chrome extension with a click-to-pick List Extractor (auto fields, scroll/next-page/load-more pagination) and a Page Extractor (picked fields, JSON-LD/microdata, metadata, phones, parallel tabs). Results are stored in IndexedDB and shown in a table page with CSV/XLSX/JSON/clipboard export and no limits.

**Architecture:** All DOM logic lives in pure functions under `extension/src/core/`, unit-tested with Vitest + jsdom. A content script (`content.js`, IIFE) exposes those functions to the service worker over `chrome.tabs.sendMessage`. The service worker (`sw.js`) runs jobs, which means driving tabs, pagination and the concurrency pool, and writes rows to IndexedDB. The side panel and table page are small React apps. Shared recipe-level types live in `shared/` for the daemon to reuse in Phase 2.

**Tech Stack:** TypeScript 5.6, npm workspaces, esbuild 0.24, React 18.3, @tanstack/react-virtual 3, SheetJS 0.20.3 (CDN tarball), Vitest 2 + jsdom 25 + fake-indexeddb 6.

**Spec:** `docs/superpowers/specs/2026-10-19-scraper61-design.md` §3.2, §4, §11 phase 1. **Research:** `docs/research/2026-10-19-ultimate-web-scraper-re.md`.

---

## File structure

```
package.json                 workspaces + scripts (test, typecheck, build)
tsconfig.base.json
vitest.config.ts             jsdom env, url https://shop.test/laptops
shared/package.json
shared/src/index.ts          SelectorSet, Field, ListSpec, PaginationSpec, DetailsStep, RunOptions, Row, defaults
extension/package.json
extension/tsconfig.json
extension/build.mjs          esbuild: sw/sidepanel/table (esm) + content (iife), copies static/
extension/static/manifest.json, sidepanel.html, table.html, style.css
extension/src/core/dom.ts         norm, abs, readValue
extension/src/core/selectors.ts   stable classes, signatures, candidate generation, resolve (strict/lenient)
extension/src/core/detect.ts      itemsOf, findList (repeating container from one click)
extension/src/core/valuetype.ts   valueType, columnType
extension/src/core/fields.ts      autoFields, nameFor, fieldsForElement, unique, snake
extension/src/core/extract.ts     extractRow, extractList, ConcreteList
extension/src/core/structured.ts  JSON-LD/microdata, page metadata, phones
extension/src/core/clean.ts       data cleaning with the original's defaults
extension/src/core/export.ts      CSV/TSV/JSON serialisers (+ formula-injection guard)
extension/src/core/pool.ts        pool (worker ids, abort), jitter, sleep
extension/src/core/wait.ts        waitForContent (stable-text polling)
extension/src/db.ts               IndexedDB: tables + rows
extension/src/messages.ts         content-script message types
extension/src/jobs.ts             job / progress / result types
extension/src/content/picker.ts   hover/click overlay
extension/src/content/index.ts    message handler (pick, extractList, scrollBottom, click, extractPage)
extension/src/sw/tabs.ts          inject, send, waitLoaded, navigateTo
extension/src/sw/list.ts          runList (none/scroll/navigate/click_button)
extension/src/sw/details.ts       runDetails (tab pool)
extension/src/sw/job.ts           runJob (table lifecycle, cleaning)
extension/src/sw/index.ts         side-panel behaviour + "job" port
extension/src/ui/shared.ts        activeTab, toContent, pick, startJob, openTable, IMG, fmt, errMsg
extension/src/ui/sidepanel/{main.tsx,App.tsx,ListTool.tsx,PageTool.tsx,RunViews.tsx}
extension/src/ui/table/{main.tsx,TableView.tsx,TableList.tsx}
extension/test/load.ts, extension/test/fixtures/cards.html, extension/test/*.test.ts
README.md
```

Commit trailer for every commit in this plan: add `-m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"` after the subject `-m`.

---

### Task 1: Monorepo scaffold

**Files:**
- Create: `package.json`, `tsconfig.base.json`, `vitest.config.ts`, `shared/package.json`, `shared/src/index.ts`, `extension/package.json`, `extension/tsconfig.json`, `extension/build.mjs`, `extension/static/manifest.json`, `extension/static/sidepanel.html`, `extension/static/table.html`, `extension/static/style.css`
- Modify: `.gitignore`

- [ ] **Step 1: Root config files**

`package.json`:
```json
{
  "name": "scraper61",
  "private": true,
  "type": "module",
  "workspaces": ["shared", "extension"],
  "scripts": {
    "test": "vitest run --passWithNoTests",
    "typecheck": "tsc -p extension/tsconfig.json",
    "build": "npm run build -w @scraper61/extension"
  },
  "devDependencies": {
    "@types/chrome": "^0.0.287",
    "@types/node": "^22.10.0",
    "@types/react": "^18.3.12",
    "@types/react-dom": "^18.3.1",
    "esbuild": "^0.24.0",
    "fake-indexeddb": "^6.0.0",
    "jsdom": "^25.0.1",
    "typescript": "^5.6.3",
    "vitest": "^2.1.8"
  }
}
```

`tsconfig.base.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "lib": ["ES2023", "DOM", "DOM.Iterable"],
    "jsx": "react-jsx",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "isolatedModules": true,
    "types": ["chrome"]
  }
}
```

`vitest.config.ts`:
```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    environmentOptions: { jsdom: { url: "https://shop.test/laptops" } },
    include: ["extension/test/**/*.test.ts"],
  },
});
```

Append to `.gitignore`:
```
extension/dist/
```

- [ ] **Step 2: shared package**

`shared/package.json`:
```json
{ "name": "@scraper61/shared", "version": "0.1.0", "private": true, "type": "module", "main": "src/index.ts", "types": "src/index.ts" }
```

`shared/src/index.ts`:
```ts
export type SelectorCandidate = { type: "css" | "xpath"; value: string };
/** Ordered fallbacks. byteSize = outerHTML length at pick time; text = normalised text (buttons only). */
export type SelectorSet = { candidates: SelectorCandidate[]; byteSize?: number; text?: string };

export type FieldType = "text" | "number" | "price" | "link" | "image" | "date" | "email" | "phone";
/** selector null = the item element itself. attr: "text" | "href" | "src" | any attribute name. */
export type Field = { name: string; selector: SelectorSet | null; attr: string; type: FieldType };

/** item = signature "tag.class1.class2" of the repeating children of container. */
export type ListSpec = { container: SelectorSet; item: string; fields: Field[] | "auto" };

export type PaginationMethod = "none" | "scroll" | "navigate" | "click_button";
export type PaginationDelays = { navigationMs: number; pageLoadMs: number; contentLoadMs: number };
export type PaginationSpec = { method: PaginationMethod; next?: SelectorSet; maxPages?: number; delays?: Partial<PaginationDelays> };

export type DetailsAction = "json_ld" | "page_metadata" | "phone";
export type DetailsStep = { kind: "elements"; fields: Field[] } | { kind: "action"; action: DetailsAction };

export type RunOptions = { concurrency: number; delayMs: number; jitterPct: number; timeoutMs: number; maxItems?: number };
export type Row = Record<string, string>;

export const DEFAULT_OPTIONS: RunOptions = { concurrency: 3, delayMs: 1000, jitterPct: 50, timeoutMs: 30000 };
export const DEFAULT_DELAYS: PaginationDelays = { navigationMs: 1000, pageLoadMs: 1500, contentLoadMs: 1000 };
```

- [ ] **Step 3: extension package, tsconfig, build script**

`extension/package.json`:
```json
{
  "name": "@scraper61/extension",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": { "build": "node build.mjs", "dev": "node build.mjs --watch" },
  "dependencies": {
    "@scraper61/shared": "*",
    "@tanstack/react-virtual": "^3.10.9",
    "react": "^18.3.1",
    "react-dom": "^18.3.1",
    "xlsx": "https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz"
  }
}
```

`extension/tsconfig.json`:
```json
{ "extends": "../tsconfig.base.json", "include": ["src", "test"] }
```

`extension/build.mjs`:
```js
import * as esbuild from "esbuild";
import { cp, mkdir, rm } from "node:fs/promises";

const watch = process.argv.includes("--watch");
await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });
await cp("static", "dist", { recursive: true });

const common = {
  bundle: true,
  outdir: "dist",
  target: "chrome120",
  jsx: "automatic",
  minify: !watch,
  sourcemap: watch ? "inline" : false,
  logLevel: "info",
  define: { "process.env.NODE_ENV": watch ? '"development"' : '"production"' },
};
const builds = [
  { ...common, format: "esm", entryPoints: { sw: "src/sw/index.ts", sidepanel: "src/ui/sidepanel/main.tsx", table: "src/ui/table/main.tsx" } },
  // executeScript({files}) needs a classic script
  { ...common, format: "iife", entryPoints: { content: "src/content/index.ts" } },
];
if (watch) for (const b of builds) await (await esbuild.context(b)).watch();
else await Promise.all(builds.map((b) => esbuild.build(b)));
```

- [ ] **Step 4: static files**

`extension/static/manifest.json`:
```json
{
  "manifest_version": 3,
  "name": "scraper61",
  "version": "0.1.0",
  "description": "Open-source, local-first web scraper.",
  "minimum_chrome_version": "116",
  "permissions": ["sidePanel", "scripting", "storage", "clipboardWrite"],
  "host_permissions": ["<all_urls>"],
  "background": { "service_worker": "sw.js", "type": "module" },
  "side_panel": { "default_path": "sidepanel.html" },
  "action": { "default_title": "scraper61" }
}
```

`extension/static/sidepanel.html`:
```html
<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>scraper61</title><link rel="stylesheet" href="style.css"></head>
<body><div id="root"></div><script type="module" src="sidepanel.js"></script></body></html>
```

`extension/static/table.html`:
```html
<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>scraper61 · Data</title><link rel="stylesheet" href="style.css"></head>
<body><div id="root"></div><script type="module" src="table.js"></script></body></html>
```

`extension/static/style.css`:
```css
:root{--bg:#0b0f14;--panel:#121821;--line:#1f2a37;--text:#e6edf3;--muted:#8b98a5;--accent:#22d3a6;--accent-ink:#04221a;--danger:#f87171;font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;color-scheme:dark}
@media (prefers-color-scheme: light){:root{--bg:#f7f9fb;--panel:#fff;--line:#dfe5ec;--text:#0f1720;--muted:#5b6b7a;--accent:#0f9f7a;--accent-ink:#fff;color-scheme:light}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text)}
a{color:var(--accent)}
button,.button-like{font:inherit;color:inherit;background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:8px 12px;cursor:pointer;white-space:nowrap}
button:hover,.button-like:hover{border-color:var(--accent)}
button:disabled{opacity:.45;cursor:not-allowed}
button.primary{background:var(--accent);color:var(--accent-ink);border-color:var(--accent);font-weight:600;width:100%;padding:12px}
input,select,textarea{font:inherit;color:inherit;background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:7px 9px;width:100%}
h3{margin:0}
.app{padding:14px;display:flex;flex-direction:column;gap:12px}
.header{display:flex;align-items:center;justify-content:space-between;gap:8px}
.brand b{color:var(--accent);font-size:18px}.brand small{display:block;color:var(--muted)}
.tabs{display:flex;gap:6px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:12px;display:flex;flex-direction:column;gap:8px}
.tool{text-align:left;white-space:normal}.tool b{display:block;color:var(--accent);letter-spacing:.04em}.tool span{color:var(--muted)}
.muted{color:var(--muted)}.error{color:var(--danger)}
.chips{display:flex;flex-wrap:wrap;gap:6px}.chip{border:1px solid var(--line);border-radius:999px;padding:2px 8px;font-size:12px}
.row{display:flex;gap:8px;align-items:center}
.big{font-size:56px;font-weight:800;color:var(--accent);text-align:center;line-height:1}
.stats{display:grid;grid-template-columns:repeat(3,1fr);text-align:center}.stats b{display:block;font-size:18px}
.thumbs{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}.thumbs img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:8px}
.sample{overflow:auto;font-size:12px}.sample table{border-collapse:collapse}
.sample td,.sample th{border:1px solid var(--line);padding:3px 6px;white-space:nowrap;max-width:160px;overflow:hidden;text-overflow:ellipsis}
.toolbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.toolbar input{max-width:280px}
.tbl{height:calc(100vh - 90px);overflow:auto;border:1px solid var(--line);border-radius:10px}
.tr{display:grid;width:max-content;min-width:100%;border-bottom:1px solid var(--line)}
.th{position:sticky;top:0;background:var(--panel);z-index:1;font-weight:600}
.td{padding:6px 8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-right:1px solid var(--line);height:34px}
.td img{height:22px;vertical-align:middle;margin-right:6px;border-radius:4px}
```

- [ ] **Step 5: Install and verify**

Run: `npm install`
Expected: completes, creates `node_modules/@scraper61/shared` as a symlink to `shared`.

Run: `npm test`
Expected: `No test files found, exiting with code 0`.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "chore: scaffold scraper61 monorepo (shared + extension)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Selectors (dom helpers, candidates, resolve)

**Files:**
- Create: `extension/src/core/dom.ts`, `extension/src/core/selectors.ts`, `extension/test/load.ts`, `extension/test/fixtures/cards.html`
- Test: `extension/test/selectors.test.ts`

- [ ] **Step 1: Fixture and loader**

`extension/test/load.ts`:
```ts
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// not `new URL(template, import.meta.url)`: Vite rewrites that pattern into an asset path
const here = dirname(fileURLToPath(import.meta.url));

export function load(name: string): Document {
  document.documentElement.innerHTML = readFileSync(join(here, "fixtures", name), "utf8");
  return document;
}
```

`extension/test/fixtures/cards.html` (head + body only; it is assigned to `documentElement.innerHTML`):
```html
<head><title>Laptops</title></head>
<body>
<nav><ul class="menu"><li><a href="/">Home</a></li><li><a href="/laptops">Laptops</a></li><li><a href="/tablets">Tablets</a></li></ul></nav>
<div class="col-lg-9">
  <div class="row">
    <div class="col-md-4 product-wrapper">
      <div class="thumbnail">
        <img class="img-responsive" src="/img/1.png" alt="item">
        <div class="caption">
          <h4 class="price">$295.99</h4>
          <h4><a class="title" href="/product/60">Asus VivoBook</a></h4>
          <p class="description">Asus VivoBook X441NA, 14", 4GB</p>
        </div>
        <div class="ratings">
          <p class="review-count"><span itemprop="reviewCount">14</span> reviews</p>
          <p data-rating="3"><span class="star"></span><span class="star"></span><span class="star"></span></p>
        </div>
      </div>
    </div>
    <div class="col-md-4 product-wrapper">
      <div class="thumbnail">
        <img class="img-responsive" src="/img/2.png" alt="item">
        <div class="caption">
          <h4 class="price">$299</h4>
          <h4><a class="title" href="/product/61">Prestigio SmartBook</a></h4>
          <p class="description">Prestigio SmartBook 133S, 13.3"</p>
        </div>
        <div class="ratings">
          <p class="review-count"><span itemprop="reviewCount">8</span> reviews</p>
          <p data-rating="4"><span class="star"></span><span class="star"></span><span class="star"></span></p>
        </div>
      </div>
    </div>
    <div class="col-md-4 product-wrapper">
      <div class="thumbnail">
        <img class="img-responsive" src="/img/3.png" alt="item">
        <div class="caption">
          <h4 class="price">$306.99</h4>
          <h4><a class="title" href="/product/32">Aspire E1-510</a></h4>
          <p class="description">15.6", Pentium N3520, Linux</p>
        </div>
        <div class="ratings">
          <p class="review-count"><span itemprop="reviewCount">2</span> reviews</p>
          <p data-rating="1"><span class="star"></span><span class="star"></span><span class="star"></span></p>
        </div>
      </div>
    </div>
    <div class="col-md-4 product-wrapper">
      <div class="thumbnail">
        <img class="img-responsive" src="/img/4.png" alt="item">
        <div class="caption">
          <h4 class="price">$321.94</h4>
          <h4><a class="title" href="/product/63">Lenovo V110</a></h4>
          <p class="description">Lenovo V110-15IAP, 15.6" HD</p>
        </div>
        <div class="ratings">
          <p class="review-count"><span itemprop="reviewCount">5</span> reviews</p>
          <p data-rating="2"><span class="star"></span><span class="star"></span><span class="star"></span></p>
        </div>
      </div>
    </div>
  </div>
  <ul class="pagination"><li><a href="?page=1">1</a></li><li><a href="?page=2">2</a></li><li><a rel="next" aria-label="Next »" href="?page=2">›</a></li></ul>
</div>
</body>
```

- [ ] **Step 2: Write the failing test**

`extension/test/selectors.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import { load } from "./load";
import { queryAll, relSelector, resolve, selectorSetFor, semanticCss, signature, stableClasses } from "../src/core/selectors";

describe("selectors", () => {
  it("keeps only stable classes, sorted", () => {
    const el = document.createElement("div");
    el.className = "price css-1x2y3z sc-abc _hidden Ab12CD34 col-md-4 product-123";
    expect(stableClasses(el)).toEqual(["col-md-4", "price"]);
    expect(signature(el)).toBe("div.col-md-4.price");
  });

  it("builds container candidates: semantic css, xpath, nth-of-type", () => {
    const doc = load("cards.html");
    const row = doc.querySelector("div.row")!;
    const set = selectorSetFor(row);
    expect(set.candidates).toEqual([
      { type: "css", value: "div.row" },
      { type: "xpath", value: "/html/body/div/div" },
      { type: "css", value: "body:nth-of-type(1) > div:nth-of-type(1) > div:nth-of-type(1)" },
    ]);
    expect(set.byteSize).toBe(row.outerHTML.length);
    expect(set.text).toBeUndefined();
    for (const c of set.candidates) expect(queryAll(doc, c)[0]).toBe(row);
  });

  it("puts button candidates first and records the text", () => {
    const doc = load("cards.html");
    const set = selectorSetFor(doc.querySelector('a[rel="next"]')!, { button: true });
    expect(set.candidates.slice(0, 3)).toEqual([
      { type: "xpath", value: '//a[normalize-space(string())="›"]' },
      { type: "css", value: 'a[aria-label="Next »"]' },
      { type: "css", value: 'a[rel="next"]' },
    ]);
    expect(set.text).toBe("›");
  });

  it("relSelector falls back to :scope nth-of-type when nothing semantic is unique", () => {
    const doc = load("cards.html");
    const item = doc.querySelector(".product-wrapper")!;
    const rating = item.querySelector("[data-rating]")!;
    expect(semanticCss(rating, item)).toBeNull();
    const sel = relSelector(rating, item);
    expect(sel).toBe(":scope > div:nth-of-type(1) > div:nth-of-type(2) > p:nth-of-type(2)");
    expect(item.querySelector(sel)).toBe(rating);
    expect(relSelector(item.querySelector("h4.price")!, item)).toBe("h4.price");
  });

  it("resolve falls back to the next candidate when the first one breaks", () => {
    const doc = load("cards.html");
    const row = doc.querySelector("div.row")!;
    const set = selectorSetFor(row);
    set.candidates[0] = { type: "css", value: "div.renamed-class" };
    expect(resolve(doc, set)).toBe(row);
  });

  it("strict resolve refuses a different button; lenient would click it", () => {
    const doc = load("cards.html");
    const set = selectorSetFor(doc.querySelector('a[rel="next"]')!, { button: true });
    const last = new DOMParser().parseFromString(
      '<body><nav></nav><div class="col-lg-9"><div class="row"></div><ul class="pagination"><li><a href="?page=1">1</a></li><li><a href="?page=2">2</a></li><li><a href="?page=3">3</a></li></ul></div></body>',
      "text/html",
    );
    expect(resolve(last, set, { strict: true })).toBeNull();
    expect(resolve(last, set)?.textContent).toBe("3");
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npm test -- extension/test/selectors.test.ts`
Expected: FAIL, `Failed to resolve import "../src/core/selectors"`.

- [ ] **Step 4: Implement**

`extension/src/core/dom.ts`:
```ts
export const norm = (s: string | null | undefined): string => (s ?? "").replace(/\s+/g, " ").trim();

export function abs(doc: Document, href: string): string {
  try {
    return new URL(href, doc.baseURI).href;
  } catch {
    return href;
  }
}

export function readValue(el: Element, attr: string): string {
  if (attr === "text") return norm(el.textContent);
  if (attr === "href") {
    const h = el.getAttribute("href");
    return h ? abs(el.ownerDocument, h) : "";
  }
  if (attr === "src") {
    const s = (el as HTMLImageElement).currentSrc || el.getAttribute("src") || el.getAttribute("data-src") || "";
    return s ? abs(el.ownerDocument, s) : "";
  }
  return norm(el.getAttribute(attr));
}
```

`extension/src/core/selectors.ts`:
```ts
import type { SelectorCandidate, SelectorSet } from "@scraper61/shared";
import { norm } from "./dom";

const IDENT = /^[a-zA-Z][\w-]*$/;
// hashed / generated names: long digit runs, CSS-in-JS prefixes, long upper/digit runs
const UNSTABLE = /\d{3,}|^css-|^sc-|^jsx-|[A-Z0-9]{6,}/;

export function stableClasses(el: Element): string[] {
  return [...el.classList].filter((c) => IDENT.test(c) && !UNSTABLE.test(c)).sort();
}

export function signature(el: Element): string {
  return [el.tagName.toLowerCase(), ...stableClasses(el)].join(".");
}

function step(el: Element): string {
  if (el.id && IDENT.test(el.id) && !UNSTABLE.test(el.id)) return `#${el.id}`;
  return el.tagName.toLowerCase() + stableClasses(el).map((c) => `.${c}`).join("");
}

function first(root: Document | Element, sel: string): Element | null {
  try {
    return root.querySelector(sel);
  } catch {
    return null;
  }
}

/** Shortest ancestor chain whose first match under root is el; null if none within 6 steps. */
export function semanticCss(el: Element, root: Document | Element): string | null {
  const parts: string[] = [];
  for (let cur: Element | null = el; cur && cur !== root && cur.tagName !== "HTML" && parts.length < 6; cur = cur.parentElement) {
    parts.unshift(step(cur));
    const sel = parts.join(" > ");
    if (first(root, sel) === el) return sel;
  }
  return null;
}

export function nthCss(el: Element, root: Document | Element): string {
  const parts: string[] = [];
  for (let cur: Element | null = el; cur && cur !== root && cur.tagName !== "HTML"; cur = cur.parentElement) {
    const node = cur;
    const same = node.parentElement ? [...node.parentElement.children].filter((c) => c.tagName === node.tagName) : [node];
    parts.unshift(`${node.tagName.toLowerCase()}:nth-of-type(${same.indexOf(node) + 1})`);
  }
  return (root.nodeType === 1 ? ":scope > " : "") + parts.join(" > ");
}

export function xpath(el: Element): string {
  const parts: string[] = [];
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    const node = cur;
    const tag = node.tagName.toLowerCase();
    const same = node.parentElement ? [...node.parentElement.children].filter((c) => c.tagName === node.tagName) : [node];
    parts.unshift(same.length > 1 ? `${tag}[${same.indexOf(node) + 1}]` : tag);
  }
  return "/" + parts.join("/");
}

export function relSelector(el: Element, root: Element): string {
  return semanticCss(el, root) ?? nthCss(el, root);
}

const cssString = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

function xpathLiteral(s: string): string {
  if (!s.includes('"')) return `"${s}"`;
  if (!s.includes("'")) return `'${s}'`;
  return `concat(${s.split('"').map((p) => `"${p}"`).join(`, '"', `)})`;
}

function buttonCandidates(el: Element): SelectorCandidate[] {
  const tag = el.tagName.toLowerCase();
  const out: SelectorCandidate[] = [];
  const text = norm(el.textContent);
  if (text && text.length <= 40) out.push({ type: "xpath", value: `//${tag}[normalize-space(string())=${xpathLiteral(text)}]` });
  const aria = el.getAttribute("aria-label");
  if (aria) out.push({ type: "css", value: `${tag}[aria-label=${cssString(aria)}]` });
  if (el.getAttribute("rel") === "next") out.push({ type: "css", value: `${tag}[rel="next"]` });
  return out;
}

export function selectorSetFor(el: Element, opts: { button?: boolean } = {}): SelectorSet {
  const doc = el.ownerDocument;
  const all: SelectorCandidate[] = opts.button ? buttonCandidates(el) : [];
  const sem = semanticCss(el, doc);
  if (sem) all.push({ type: "css", value: sem });
  all.push({ type: "xpath", value: xpath(el) }, { type: "css", value: nthCss(el, doc) });
  const seen = new Set<string>();
  const candidates = all.filter((c) => {
    const k = c.type + "\u0000" + c.value;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { candidates, byteSize: el.outerHTML.length, ...(opts.button ? { text: norm(el.textContent) } : {}) };
}

export function queryAll(root: Document | Element, c: SelectorCandidate): Element[] {
  try {
    if (c.type === "css") return [...root.querySelectorAll(c.value)];
    const doc = (root.ownerDocument ?? root) as Document;
    const r = doc.evaluate(c.value, root, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
    const out: Element[] = [];
    for (let i = 0; i < r.snapshotLength; i++) {
      const n = r.snapshotItem(i);
      if (n && n.nodeType === 1) out.push(n as Element);
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * First candidate whose byteSize (±25%) and text (buttons) agree wins.
 * Lenient mode falls back to the first candidate that matched anything; strict mode returns null instead.
 */
export function resolve(root: Document | Element, set: SelectorSet, opts: { strict?: boolean } = {}): Element | null {
  let fallback: Element | null = null;
  for (const c of set.candidates) {
    const el = queryAll(root, c)[0];
    if (!el) continue;
    const ratio = set.byteSize ? el.outerHTML.length / set.byteSize : 1;
    const sizeOk = ratio >= 0.75 && ratio <= 1.25;
    // ponytail: exact text match; buttons with live counters ("Load more (24)") end pagination early — relax if that shows up
    const textOk = set.text === undefined || norm(el.textContent) === set.text;
    if (sizeOk && textOk) return el;
    if (!opts.strict) fallback ??= el;
  }
  return fallback;
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npm test -- extension/test/selectors.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat(core): selector candidates and strict/lenient resolution" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: List detection from one click

**Files:**
- Create: `extension/src/core/detect.ts`
- Test: `extension/test/detect.test.ts`

- [ ] **Step 1: Write the failing test**

`extension/test/detect.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import { load } from "./load";
import { findList } from "../src/core/detect";

describe("findList", () => {
  it("finds the product cards from a click on a price", () => {
    const doc = load("cards.html");
    const l = findList(doc.querySelectorAll("h4.price")[1])!;
    expect(l.container).toBe(doc.querySelector("div.row"));
    expect(l.item).toBe("div.col-md-4.product-wrapper");
    expect(l.items).toHaveLength(4);
  });

  it("skips repeating decorations (stars) and still finds the cards", () => {
    const l = findList(load("cards.html").querySelector("span.star")!)!;
    expect(l.item).toBe("div.col-md-4.product-wrapper");
  });

  it("falls back to plain repeating elements when nothing richer exists", () => {
    document.body.innerHTML = "<ul><li>Alpha</li><li>Beta</li><li>Gamma</li></ul>";
    const l = findList(document.querySelector("li")!)!;
    expect(l.items.map((e) => e.textContent)).toEqual(["Alpha", "Beta", "Gamma"]);
  });

  it("returns null when nothing repeats", () => {
    document.body.innerHTML = "<div><p>only</p></div>";
    expect(findList(document.querySelector("p")!)).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- extension/test/detect.test.ts`
Expected: FAIL, cannot resolve `../src/core/detect`.

- [ ] **Step 3: Implement**

`extension/src/core/detect.ts`:
```ts
import { signature } from "./selectors";

export type ListPick = { container: Element; item: string; items: Element[] };

export function itemsOf(container: Element, item: string): Element[] {
  return [...container.children].filter((c) => signature(c) === item);
}

// an item is "rich" when it has some structure (cards, rows), unlike icons or bare text nodes
const isRich = (items: Element[]) => items.filter((e) => e.querySelectorAll("*").length >= 2).length >= Math.ceil(items.length * 0.6);

/**
 * Walks up from the clicked element and collects every level where the ancestor repeats among its siblings.
 * ponytail: heuristic — lowest rich level with ≥3 items, else lowest level with ≥3, else ≥2. Picker hover shows the result, so users can retry.
 */
export function findList(clicked: Element): ListPick | null {
  const levels: ListPick[] = [];
  for (let cur: Element | null = clicked; cur?.parentElement && cur.tagName !== "BODY"; cur = cur.parentElement) {
    const item = signature(cur);
    const items = itemsOf(cur.parentElement, item);
    if (items.length >= 2) levels.push({ container: cur.parentElement, item, items });
  }
  return levels.find((l) => l.items.length >= 3 && isRich(l.items)) ?? levels.find((l) => l.items.length >= 3) ?? levels[0] ?? null;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- extension/test/detect.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(core): detect repeating list from one clicked element" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Value type detection

**Files:**
- Create: `extension/src/core/valuetype.ts`
- Test: `extension/test/valuetype.test.ts`

- [ ] **Step 1: Write the failing test**

`extension/test/valuetype.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import { columnType, valueType } from "../src/core/valuetype";

describe("valueType", () => {
  it.each([
    ["$295.99", "price"],
    ["1.299,00 €", "price"],
    ["249,90 TL", "price"],
    ["ada@example.io", "email"],
    ["2026-10-19", "date"],
    ["19.10.2026", "date"],
    ["Oct 19, 2026", "date"],
    ["14", "number"],
    ["4.8", "number"],
    ["+90 212 555 12 34", "phone"],
    ["Asus VivoBook", null],
    ["", null],
  ])("%s → %s", (v, t) => expect(valueType(v)).toBe(t));
});

describe("columnType", () => {
  it("needs 80% agreement among non-empty values", () => {
    expect(columnType(["14", "8", "", " 2 "])).toBe("number");
    expect(columnType(["14", "n/a"])).toBe("text");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- extension/test/valuetype.test.ts`
Expected: FAIL, cannot resolve `../src/core/valuetype`.

- [ ] **Step 3: Implement**

`extension/src/core/valuetype.ts`:
```ts
import type { FieldType } from "@scraper61/shared";

const CUR = "[$€£¥₺₹]|USD|EUR|GBP|TRY|TL";
const PRICE = new RegExp(`^(?:${CUR})\\s?\\d[\\d.,\\s]*$|^\\d[\\d.,\\s]*\\s?(?:${CUR})$`, "i");
const EMAIL = /^[\w.%+-]+@[\w.-]+\.[a-z]{2,}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+Z?)?$|^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$|^[A-Z][a-z]{2,8}\.? \d{1,2},? \d{4}$|^\d{1,2} [A-Z][a-z]{2,8}\.? \d{4}$/;
const NUMBER = /^[-+]?\d[\d.,]*%?$/;
const PHONE = /^\+?\(?\d[\d\s().-]{5,18}\d$/;

/** null = plain text. Order matters: dates look like numbers, numbers look like phones. */
export function valueType(v: string): FieldType | null {
  const s = v.trim();
  if (!s) return null;
  if (PRICE.test(s)) return "price";
  if (EMAIL.test(s)) return "email";
  if (DATE.test(s)) return "date";
  if (NUMBER.test(s)) return "number";
  const digits = s.replace(/\D/g, "").length;
  if (PHONE.test(s) && digits >= 7 && digits <= 15) return "phone";
  return null;
}

export function columnType(values: string[]): FieldType {
  const counts = new Map<FieldType, number>();
  let n = 0;
  for (const v of values) {
    if (!v.trim()) continue;
    n++;
    const t = valueType(v) ?? "text";
    counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  for (const [t, c] of counts) if (t !== "text" && c / n >= 0.8) return t;
  return "text";
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- extension/test/valuetype.test.ts`
Expected: PASS (13 tests).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(core): value and column type detection" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Automatic fields with semantic names

**Files:**
- Create: `extension/src/core/fields.ts`
- Test: `extension/test/fields.test.ts`

- [ ] **Step 1: Write the failing test**

`extension/test/fields.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import { load } from "./load";
import { autoFields, fieldsForElement, nameFor, snake, unique } from "../src/core/fields";

describe("autoFields", () => {
  it("derives semantic, typed fields from the cards", () => {
    const doc = load("cards.html");
    const fields = autoFields([...doc.querySelectorAll(".product-wrapper")]);
    expect(fields.map((f) => [f.name, f.attr, f.type])).toEqual([
      ["image", "src", "image"],
      ["price", "text", "price"],
      ["title", "text", "text"],
      ["title_url", "href", "link"],
      ["description", "text", "text"],
      ["review_count", "text", "text"],
      ["review_count_2", "text", "number"],
      ["rating", "data-rating", "number"],
    ]);
  });
});

describe("naming", () => {
  it("prefers itemprop, then class tokens, then data attrs, then type", () => {
    document.body.innerHTML = '<span itemprop="reviewCount">1</span><b class="card-title">x</b><i>3</i><img src="/a.png">';
    const [span, b, i, img] = [...document.body.children];
    expect(nameFor(span, "text", "number")).toBe("review_count");
    expect(nameFor(b, "text", "text")).toBe("title");
    expect(nameFor(b, "href", "link")).toBe("title_url");
    expect(nameFor(i, "text", "number")).toBe("number");
    expect(nameFor(i, "data-product-id", "text")).toBe("product_id");
    expect(nameFor(img, "src", "image")).toBe("image");
    expect(snake("reviewCount")).toBe("review_count");
  });

  it("unique() suffixes duplicates", () => {
    const used = new Set<string>();
    expect([unique("price", used), unique("price", used), unique("price", used)]).toEqual(["price", "price_2", "price_3"]);
  });

  it("fieldsForElement returns text + url for a link", () => {
    load("cards.html");
    const fields = fieldsForElement(document.querySelector("a.title")!);
    expect(fields.map((f) => [f.name, f.attr, f.type])).toEqual([["title", "text", "text"], ["title_url", "href", "link"]]);
    expect(fields[0].selector?.candidates[0]).toEqual({ type: "css", value: "a.title" });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- extension/test/fields.test.ts`
Expected: FAIL, cannot resolve `../src/core/fields`.

- [ ] **Step 3: Implement**

`extension/src/core/fields.ts`:
```ts
import type { Field, FieldType } from "@scraper61/shared";
import { readValue } from "./dom";
import { relSelector, selectorSetFor } from "./selectors";
import { columnType, valueType } from "./valuetype";

const VOCAB = ["price", "title", "name", "rating", "review", "reviews", "description", "date", "time", "author", "category", "brand", "image", "link", "url", "sku", "stock", "discount", "address", "phone", "email", "location", "company", "tag", "status", "count", "id"];
const TYPE_NAMES: Partial<Record<FieldType, string>> = { price: "price", date: "date", email: "email", phone: "phone", number: "number", link: "url", image: "image" };
const SKIP = "script,style,noscript,template,svg";

export const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").toLowerCase();
const tokens = (s: string) => s.toLowerCase().split(/[-_]/);

function baseName(el: Element): string | null {
  const prop = el.getAttribute("itemprop");
  if (prop) return snake(prop);
  for (const c of el.classList) {
    const t = tokens(c);
    const i = t.findIndex((x) => VOCAB.includes(x));
    if (i >= 0) return t.slice(i).join("_");
  }
  return null;
}

export function nameFor(el: Element, attr: string, type: FieldType): string {
  if (attr.startsWith("data-")) return snake(attr.slice(5));
  const base = baseName(el);
  if (attr === "href") return base && base !== "url" ? `${base}_url` : "url";
  if (attr === "src") return base ?? "image";
  return base ?? TYPE_NAMES[type] ?? el.tagName.toLowerCase();
}

export function unique(name: string, used: Set<string>): string {
  let n = name;
  for (let i = 2; used.has(n); i++) n = `${name}_${i}`;
  used.add(n);
  return n;
}

function dataAttr(el: Element): string | null {
  for (const a of el.attributes) {
    if (a.name.startsWith("data-") && a.value.trim() && tokens(a.name.slice(5)).some((t) => VOCAB.includes(t))) return a.name;
  }
  return null;
}

const ownText = (el: Element) => [...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? "").trim() !== "");

type Leaf = { key: string; el: Element; attr: string };

function leaves(item: Element): Leaf[] {
  const out: Leaf[] = [];
  for (const el of [item, ...item.querySelectorAll("*")]) {
    if (el.closest(SKIP)) continue;
    const rel = el === item ? "" : relSelector(el, item);
    const add = (attr: string) => out.push({ key: `${rel}|${attr}`, el, attr });
    const d = dataAttr(el);
    if (d) add(d);
    if (ownText(el)) add("text");
    if (el.tagName === "A" && el.getAttribute("href")) add("href");
    if (el.tagName === "IMG") add("src");
  }
  return out;
}

/** Fields present in ≥20% of (up to 50) items, in first-seen order. */
export function autoFields(items: Element[]): Field[] {
  const sample = items.slice(0, 50);
  const order: string[] = [];
  const hits = new Map<string, Leaf[]>();
  for (const it of sample) {
    for (const l of leaves(it)) {
      if (!hits.has(l.key)) {
        hits.set(l.key, []);
        order.push(l.key);
      }
      hits.get(l.key)!.push(l);
    }
  }
  const minHits = Math.max(1, Math.ceil(sample.length * 0.2));
  const used = new Set<string>();
  const fields: Field[] = [];
  for (const key of order) {
    const ls = hits.get(key)!;
    if (ls.length < minHits) continue;
    const { el, attr } = ls[0];
    const rel = key.slice(0, key.lastIndexOf("|"));
    const type: FieldType = attr === "src" ? "image" : attr === "href" ? "link" : columnType(ls.map((l) => readValue(l.el, l.attr)));
    fields.push({ name: unique(nameFor(el, attr, type), used), selector: rel ? { candidates: [{ type: "css", value: rel }] } : null, attr, type });
  }
  return fields;
}

/** Fields for one element picked on a detail page (absolute selectors). A link yields text + url. */
export function fieldsForElement(el: Element): Field[] {
  if (el.tagName === "IMG") return [{ name: nameFor(el, "src", "image"), selector: selectorSetFor(el), attr: "src", type: "image" }];
  const type = valueType(readValue(el, "text")) ?? "text";
  const out: Field[] = [{ name: nameFor(el, "text", type), selector: selectorSetFor(el), attr: "text", type }];
  const a = el.closest("a[href]");
  if (a) out.push({ name: nameFor(a, "href", "link"), selector: selectorSetFor(a), attr: "href", type: "link" });
  return out;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- extension/test/fields.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(core): automatic fields with semantic column names" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Row extraction

**Files:**
- Create: `extension/src/core/extract.ts`
- Test: `extension/test/extract.test.ts`

- [ ] **Step 1: Write the failing test**

`extension/test/extract.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import { load } from "./load";
import { findList } from "../src/core/detect";
import { extractList, type ConcreteList } from "../src/core/extract";
import { autoFields } from "../src/core/fields";
import { selectorSetFor } from "../src/core/selectors";

function pickCards(): ConcreteList {
  const l = findList(load("cards.html").querySelector("h4.price")!)!;
  return { container: selectorSetFor(l.container), item: l.item, fields: autoFields(l.items) };
}

describe("extractList", () => {
  it("extracts every card with the picked spec", () => {
    const rows = extractList(document, pickCards());
    expect(rows).toHaveLength(4);
    expect(rows[0]).toEqual({
      image: "https://shop.test/img/1.png",
      price: "$295.99",
      title: "Asus VivoBook",
      title_url: "https://shop.test/product/60",
      description: 'Asus VivoBook X441NA, 14", 4GB',
      review_count: "14 reviews",
      review_count_2: "14",
      rating: "3",
    });
  });

  it("reuses the spec on another page with the same structure", () => {
    const spec = pickCards();
    const card = (price: string, title: string) =>
      `<div class="col-md-4 product-wrapper"><div class="thumbnail"><img class="img-responsive" src="/x.png"><div class="caption"><h4 class="price">${price}</h4><h4><a class="title" href="/p">${title}</a></h4><p class="description">d</p></div><div class="ratings"><p class="review-count"><span itemprop="reviewCount">1</span> reviews</p><p data-rating="5"></p></div></div></div>`;
    const page2 = new DOMParser().parseFromString(
      `<body><nav></nav><div class="col-lg-9"><div class="row">${card("$1", "One")}${card("$2", "Two")}</div></div></body>`,
      "text/html",
    );
    const rows = extractList(page2, spec);
    expect(rows.map((r) => [r.price, r.title, r.rating])).toEqual([["$1", "One", "5"], ["$2", "Two", "5"]]);
  });

  it("returns [] when the container is gone", () => {
    const spec = pickCards();
    document.body.innerHTML = "<p>empty</p>";
    expect(extractList(document, spec)).toEqual([]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- extension/test/extract.test.ts`
Expected: FAIL, cannot resolve `../src/core/extract`.

- [ ] **Step 3: Implement**

`extension/src/core/extract.ts`:
```ts
import type { Field, ListSpec, Row } from "@scraper61/shared";
import { itemsOf } from "./detect";
import { readValue } from "./dom";
import { resolve } from "./selectors";

export type ConcreteList = ListSpec & { fields: Field[] };

export function extractRow(root: Document | Element, fields: Field[]): Row {
  const row: Row = {};
  for (const f of fields) {
    const el = f.selector ? resolve(root, f.selector) : root.nodeType === 1 ? (root as Element) : null;
    row[f.name] = el ? readValue(el, f.attr) : "";
  }
  return row;
}

export function extractList(doc: Document, list: ConcreteList): Row[] {
  const container = resolve(doc, list.container);
  return container ? itemsOf(container, list.item).map((i) => extractRow(i, list.fields)) : [];
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- extension/test/extract.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(core): extract rows from list items and pages" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Structured data, page metadata, phones

**Files:**
- Create: `extension/src/core/structured.ts`
- Test: `extension/test/structured.test.ts`

- [ ] **Step 1: Write the failing test**

`extension/test/structured.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import { automaticExtract, pageMetadata, phones } from "../src/core/structured";

const parse = (h: string) => new DOMParser().parseFromString(h, "text/html");

describe("automaticExtract", () => {
  it("reads a Product from JSON-LD inside @graph", () => {
    const doc = parse(`<head><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebSite","name":"Shop"},
      {"@type":"Product","name":"Asus VivoBook","description":"14 inch","sku":"X441","brand":{"@type":"Brand","name":"Asus"},
       "image":["https://shop.test/1.png"],"offers":{"@type":"Offer","price":"295.99","priceCurrency":"USD","availability":"https://schema.org/InStock"},
       "aggregateRating":{"@type":"AggregateRating","ratingValue":"3","reviewCount":"14"}}]}</script></head><body></body>`);
    expect(automaticExtract(doc)).toEqual({
      type: "Product", name: "Asus VivoBook", description: "14 inch", price: "295.99", currency: "USD", availability: "InStock",
      rating: "3", review_count: "14", image: "https://shop.test/1.png", sku: "X441", brand: "Asus",
    });
  });

  it("falls back to microdata (webscraper.io-style product page)", () => {
    const doc = parse(`<body><div itemscope itemtype="https://schema.org/Product"><h1 itemprop="name">Packard 255 G2</h1>
      <p itemprop="description">15.6", AMD E2</p>
      <div itemprop="offers" itemscope itemtype="https://schema.org/Offer"><span itemprop="price">416.99</span><meta itemprop="priceCurrency" content="USD"></div>
      <div itemprop="aggregateRating" itemscope itemtype="https://schema.org/AggregateRating"><span itemprop="reviewCount">2</span></div></div></body>`);
    expect(automaticExtract(doc)).toEqual({ type: "Product", name: "Packard 255 G2", description: '15.6", AMD E2', price: "416.99", currency: "USD", review_count: "2" });
  });

  it("returns {} with no structured data", () => {
    expect(automaticExtract(parse("<body><p>x</p></body>"))).toEqual({});
  });
});

describe("pageMetadata", () => {
  it("collects meta, canonical, lang, h1 and schema types", () => {
    const doc = parse(`<html lang="en"><head><title>Hello World | Blog</title><meta name="description" content="A post">
      <meta property="og:title" content="Hello World"><meta property="og:type" content="article"><meta property="og:site_name" content="Blog">
      <meta property="article:published_time" content="2026-10-01"><link rel="canonical" href="https://blog.test/hello"><link rel="icon" href="/favicon.ico">
      <script type="application/ld+json">{"@type":"BlogPosting","author":{"@type":"Person","name":"Ada"}}</script></head><body><h1> Hello   World </h1></body></html>`);
    const m = pageMetadata(doc);
    expect(m).toMatchObject({
      title: "Hello World", description: "A post", page_type: "article", site_name: "Blog", author: "Ada",
      published_date: "2026-10-01", canonical_url: "https://blog.test/hello", language: "en", title_tag: "Hello World | Blog",
      h1: "Hello World", schema_types: "BlogPosting",
    });
    expect(m.favicon).toMatch(/favicon\.ico$/);
  });
});

describe("phones", () => {
  it("collects tel: links and text numbers, skipping dates and short numbers", () => {
    const doc = parse('<body><p>Call +90 212 555 12 34 or (212) 555-1234.</p><p>Updated 2026-10-19, order 12345.</p><a href="tel:+905321112233">Mobile</a></body>');
    expect(phones(doc)).toEqual({ phones: "+905321112233; +90 212 555 12 34; (212) 555-1234" });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- extension/test/structured.test.ts`
Expected: FAIL, cannot resolve `../src/core/structured`.

- [ ] **Step 3: Implement**

`extension/src/core/structured.ts`:
```ts
import type { Row } from "@scraper61/shared";
import { abs, norm } from "./dom";

type Obj = Record<string, unknown>;
const SKIP = new Set(["WebSite", "WebPage", "BreadcrumbList", "Organization", "SearchAction", "ItemList", "SiteNavigationElement", "ImageObject", "ListItem"]);

const types = (o: Obj): string[] => {
  const t = o["@type"];
  return Array.isArray(t) ? t.map(String) : t ? [String(t)] : [];
};
const firstOf = (v: unknown): unknown => (Array.isArray(v) ? v[0] : v);

function str(v: unknown): string {
  const x = firstOf(v);
  if (x == null) return "";
  if (typeof x === "object") {
    const o = x as Obj;
    return str(o.name ?? o.url ?? o["@id"] ?? "");
  }
  return norm(String(x));
}

function flatten(x: unknown): Obj[] {
  if (Array.isArray(x)) return x.flatMap(flatten);
  if (x && typeof x === "object") {
    const o = x as Obj;
    return o["@graph"] ? flatten(o["@graph"]) : [o];
  }
  return [];
}

function allLd(doc: Document): Obj[] {
  const out: Obj[] = [];
  for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      out.push(...flatten(JSON.parse(s.textContent ?? "")));
    } catch {
      // invalid JSON-LD blocks are common; skip them
    }
  }
  return out;
}

export function jsonLdEntity(doc: Document): Obj | null {
  return allLd(doc).find((o) => types(o).some((t) => !SKIP.has(t))) ?? null;
}

function itempropValue(e: Element): string {
  const tag = e.tagName;
  const v =
    e.getAttribute("content") ??
    (tag === "A" || tag === "LINK" ? e.getAttribute("href") : tag === "IMG" ? e.getAttribute("src") : tag === "TIME" ? e.getAttribute("datetime") : null);
  return norm(v ?? e.textContent);
}

/** Flat view of the first non-boilerplate itemscope; nested scopes contribute their props (first value wins). */
export function microdataEntity(doc: Document): Obj | null {
  const scope = [...doc.querySelectorAll("[itemscope][itemtype]")].find((e) => !SKIP.has((e.getAttribute("itemtype") ?? "").split("/").pop() ?? ""));
  if (!scope) return null;
  const o: Obj = { "@type": (scope.getAttribute("itemtype") ?? "").split("/").pop() };
  for (const p of scope.querySelectorAll("[itemprop]")) {
    if (p.hasAttribute("itemscope")) continue;
    const k = p.getAttribute("itemprop")!;
    if (!(k in o)) o[k] = itempropValue(p);
  }
  return o;
}

export function productColumns(o: Obj): Row {
  const offers = (firstOf(o.offers) as Obj | undefined) ?? {};
  const rating = (o.aggregateRating as Obj | undefined) ?? {};
  const row: Row = {
    type: str(o["@type"]),
    name: str(o.name ?? o.headline),
    description: str(o.description),
    price: str(offers.price ?? offers.lowPrice ?? o.price),
    currency: str(offers.priceCurrency ?? o.priceCurrency),
    availability: str(offers.availability ?? o.availability).replace(/^https?:\/\/schema\.org\//, ""),
    rating: str(rating.ratingValue ?? o.ratingValue),
    review_count: str(rating.reviewCount ?? rating.ratingCount ?? o.reviewCount ?? o.ratingCount),
    image: str(o.image),
    sku: str(o.sku),
    brand: str(o.brand),
    author: str(o.author),
    date_published: str(o.datePublished),
    url: str(o.url),
  };
  return Object.fromEntries(Object.entries(row).filter(([, v]) => v !== ""));
}

export function automaticExtract(doc: Document): Row {
  const o = jsonLdEntity(doc) ?? microdataEntity(doc);
  return o ? productColumns(o) : {};
}

function meta(doc: Document, ...names: string[]): string {
  for (const n of names) {
    const c = doc.querySelector(`meta[name="${n}"],meta[property="${n}"]`)?.getAttribute("content");
    if (c?.trim()) return norm(c);
  }
  return "";
}

export function pageMetadata(doc: Document): Row {
  const ld = jsonLdEntity(doc);
  const icon = doc.querySelector('link[rel~="icon"]')?.getAttribute("href");
  return {
    title: meta(doc, "og:title", "twitter:title") || norm(doc.title),
    description: meta(doc, "description", "og:description", "twitter:description"),
    image: meta(doc, "og:image", "twitter:image"),
    site_name: meta(doc, "og:site_name"),
    page_type: meta(doc, "og:type"),
    author: meta(doc, "author", "article:author") || (ld ? str(ld.author) : ""),
    published_date: meta(doc, "article:published_time", "datePublished") || (ld ? str(ld.datePublished) : ""),
    modified_date: meta(doc, "article:modified_time", "dateModified") || (ld ? str(ld.dateModified) : ""),
    keywords: meta(doc, "keywords"),
    canonical_url: doc.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? "",
    language: doc.documentElement.getAttribute("lang") ?? "",
    title_tag: norm(doc.title),
    h1: norm(doc.querySelector("h1")?.textContent),
    favicon: icon ? abs(doc, icon) : "",
    robots: meta(doc, "robots"),
    twitter_card: meta(doc, "twitter:card"),
    schema_types: [...new Set(allLd(doc).flatMap(types))].join(", "),
  };
}

const PHONE_RE = /\+?\(?\d[\d\s().-]{6,18}\d/g;
const DATE_LIKE = /^\d{4}[-./]\d{1,2}[-./]\d{1,2}$|^\d{1,2}[-./]\d{1,2}[-./]\d{2,4}$/;

/** ponytail: regex heuristic — international formats only loosely; swap for libphonenumber if precision matters. */
export function phones(doc: Document): Row {
  const found = new Set<string>();
  for (const a of doc.querySelectorAll('a[href^="tel:"]')) found.add(decodeURIComponent(a.getAttribute("href")!.slice(4)).trim());
  for (const m of (doc.body?.textContent ?? "").matchAll(PHONE_RE)) {
    const s = m[0].trim();
    const digits = s.replace(/\D/g, "").length;
    if (digits >= 7 && digits <= 15 && !DATE_LIKE.test(s)) found.add(s);
  }
  return { phones: [...found].join("; ") };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- extension/test/structured.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(core): JSON-LD/microdata, page metadata and phone extraction" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Data cleaning

**Files:**
- Create: `extension/src/core/clean.ts`
- Test: `extension/test/clean.test.ts`

- [ ] **Step 1: Write the failing test**

`extension/test/clean.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import { clean } from "../src/core/clean";

describe("clean", () => {
  it("applies the original defaults", () => {
    const rows = Array.from({ length: 6 }, (_, i) => ({ name: `n${i}`, price: `${i}`, empty: "", sparse: i === 0 ? "x" : "", same: "USD", dup: `n${i}`, _url: `u${i}` }));
    rows.push({ name: "", price: "", empty: "", sparse: "", same: "", dup: "", _url: "" });
    const out = clean(rows);
    expect(out.columns).toEqual(["name", "price", "_url"]);
    expect(out.rows).toHaveLength(6);
    expect(out.rows[0]).toEqual({ name: "n0", price: "0", _url: "u0" });
  });

  it("never drops underscore columns and keeps error rows", () => {
    const rows = [{ title: "a", _error: "" }, { title: "b", _error: "" }, { title: "", _error: "timeout" }];
    const out = clean(rows);
    expect(out.columns).toContain("_error");
    expect(out.rows).toHaveLength(3);
  });

  it("does not treat a constant column as noise with fewer than 5 rows", () => {
    expect(clean([{ a: "1", c: "USD" }, { a: "2", c: "USD" }]).columns).toEqual(["a", "c"]);
  });

  it("sorts columns by fill density, stable for ties", () => {
    expect(clean([{ a: "", b: "1", c: "2" }, { a: "1", b: "1", c: "2" }], { ...clean.defaults, removeSparseColumns: false }).columns).toEqual(["b", "c", "a"]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- extension/test/clean.test.ts`
Expected: FAIL, cannot resolve `../src/core/clean`.

- [ ] **Step 3: Implement**

`extension/src/core/clean.ts`:
```ts
import type { Row } from "@scraper61/shared";

export type CleanOptions = {
  removeEmptyRows: boolean;
  removeEmptyColumns: boolean;
  removeDuplicateColumns: boolean;
  removeSparseColumns: boolean;
  removeRepeatingColumns: boolean;
  sortColumnsByDensity: boolean;
  /** drop a column when this share of rows is empty */
  sparseThreshold: number;
  /** drop a column when this share of rows holds the same value */
  repeatingThreshold: number;
};

const defaults: CleanOptions = {
  removeEmptyRows: true,
  removeEmptyColumns: true,
  removeDuplicateColumns: true,
  removeSparseColumns: true,
  removeRepeatingColumns: true,
  sortColumnsByDensity: true,
  sparseThreshold: 0.7,
  repeatingThreshold: 0.999,
};

/** Columns starting with "_" (_url, _error) are bookkeeping and never removed. */
export function clean(input: Row[], o: CleanOptions = defaults): { rows: Row[]; columns: string[] } {
  let columns = [...new Set(input.flatMap((r) => Object.keys(r)))];
  const rows = o.removeEmptyRows ? input.filter((r) => columns.some((c) => (r[c] ?? "") !== "")) : input;
  const n = rows.length;
  const filled = (c: string) => rows.filter((r) => (r[c] ?? "") !== "").length;
  const keep = (pred: (c: string) => boolean) => (columns = columns.filter((c) => c.startsWith("_") || pred(c)));

  if (o.removeEmptyColumns) keep((c) => filled(c) > 0);
  if (o.removeSparseColumns && n > 0) keep((c) => 1 - filled(c) / n < o.sparseThreshold);
  if (o.removeRepeatingColumns && n >= 5) {
    keep((c) => {
      const counts = new Map<string, number>();
      for (const r of rows) counts.set(r[c] ?? "", (counts.get(r[c] ?? "") ?? 0) + 1);
      return Math.max(...counts.values()) / n < o.repeatingThreshold;
    });
  }
  if (o.removeDuplicateColumns) {
    const seen = new Set<string>();
    keep((c) => {
      const sig = rows.map((r) => r[c] ?? "").join("\u0000");
      if (seen.has(sig)) return false;
      seen.add(sig);
      return true;
    });
  }
  if (o.sortColumnsByDensity) {
    const density = new Map(columns.map((c) => [c, filled(c)]));
    columns = [...columns].sort((a, b) => density.get(b)! - density.get(a)!);
  }
  return { rows: rows.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? ""]))), columns };
}
clean.defaults = defaults;
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- extension/test/clean.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(core): data cleaning with original defaults" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: Export serialisers

**Files:**
- Create: `extension/src/core/export.ts`
- Test: `extension/test/export.test.ts`

- [ ] **Step 1: Write the failing test**

`extension/test/export.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import { toCSV, toJSON, toTSV } from "../src/core/export";

describe("export", () => {
  it("writes RFC 4180 CSV with BOM and a formula-injection guard", () => {
    const csv = toCSV(["a", "b"], [{ a: 'x,"y"', b: "=1+1" }, { a: "-5", b: "line\nbreak" }]);
    expect(csv).toBe('﻿a,b\r\n"x,""y""",\'=1+1\r\n-5,"line\nbreak"');
  });

  it("writes TSV without tabs/newlines inside cells", () => {
    expect(toTSV(["a", "b"], [{ a: "x\ty", b: "@cmd" }])).toBe("a\tb\nx y\t'@cmd");
  });

  it("writes JSON in column order and fills missing cells", () => {
    expect(JSON.parse(toJSON(["b", "a"], [{ a: "1" }]))).toEqual([{ b: "", a: "1" }]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- extension/test/export.test.ts`
Expected: FAIL, cannot resolve `../src/core/export`.

- [ ] **Step 3: Implement**

`extension/src/core/export.ts`:
```ts
import type { Row } from "@scraper61/shared";

// Scraped text is untrusted: stop spreadsheets from evaluating it as a formula.
const guard = (v: string) => (/^[=+@\t\r]/.test(v) || (/^-/.test(v) && !/^-[\d.]/.test(v)) ? `'${v}` : v);
const matrix = (columns: string[], rows: Row[]) => rows.map((r) => columns.map((c) => guard(r[c] ?? "")));

export function toCSV(columns: string[], rows: Row[]): string {
  const esc = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return "﻿" + [columns, ...matrix(columns, rows)].map((l) => l.map(esc).join(",")).join("\r\n");
}

export function toTSV(columns: string[], rows: Row[]): string {
  return [columns, ...matrix(columns, rows)].map((l) => l.map((v) => v.replace(/[\t\r\n]+/g, " ")).join("\t")).join("\n");
}

export function toJSON(columns: string[], rows: Row[]): string {
  return JSON.stringify(rows.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? ""]))), null, 2);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- extension/test/export.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(core): CSV/TSV/JSON export with formula guard" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 10: Concurrency pool, jitter, content wait

**Files:**
- Create: `extension/src/core/pool.ts`, `extension/src/core/wait.ts`
- Test: `extension/test/pool.test.ts`, `extension/test/wait.test.ts`

- [ ] **Step 1: Write the failing tests**

`extension/test/pool.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import { jitter, pool } from "../src/core/pool";

const tick = () => new Promise((r) => setTimeout(r, 5));

describe("pool", () => {
  it("never runs more than n tasks at once and uses stable worker ids", async () => {
    let active = 0;
    let peak = 0;
    const workers = new Set<number>();
    const seen: number[] = [];
    await pool([1, 2, 3, 4, 5, 6, 7], 3, async (x, _i, w) => {
      active++;
      peak = Math.max(peak, active);
      workers.add(w);
      await tick();
      seen.push(x);
      active--;
    });
    expect(peak).toBe(3);
    expect([...workers].sort()).toEqual([0, 1, 2]);
    expect(seen.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("stops taking new items after abort", async () => {
    const ac = new AbortController();
    const done: number[] = [];
    await pool([1, 2, 3, 4, 5], 1, async (x) => {
      done.push(x);
      if (x === 2) ac.abort();
      await tick();
    }, ac.signal);
    expect(done).toEqual([1, 2]);
  });
});

describe("jitter", () => {
  it("stays within ±pct", () => {
    expect(jitter(1000, 50, () => 0)).toBe(500);
    expect(jitter(1000, 50, () => 1)).toBe(1500);
    expect(jitter(1000, 0)).toBe(1000);
  });
});
```

`extension/test/wait.test.ts`:
```ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { waitForContent } from "../src/core/wait";

afterEach(() => vi.useRealTimers());

describe("waitForContent", () => {
  it("resolves once body text is unchanged for 3 polls", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = "<p>ready</p>";
    let done = false;
    void waitForContent(document).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(600);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(600);
    expect(done).toBe(true);
  });

  it("gives up after maxMs on an empty page", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = "";
    let done = false;
    void waitForContent(document, 2000).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(1999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(700);
    expect(done).toBe(true);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- extension/test/pool.test.ts extension/test/wait.test.ts`
Expected: FAIL, cannot resolve `../src/core/pool` and `../src/core/wait`.

- [ ] **Step 3: Implement**

`extension/src/core/pool.ts`:
```ts
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Random delay in [ms - pct%, ms + pct%]. */
export function jitter(ms: number, pct: number, rnd: () => number = Math.random): number {
  const d = (ms * pct) / 100;
  return Math.max(0, Math.round(ms - d + rnd() * 2 * d));
}

/** Runs fn over items with at most n in flight. worker ∈ [0, n) is stable per lane (e.g. one tab per worker). */
export async function pool<T>(items: T[], n: number, fn: (item: T, index: number, worker: number) => Promise<void>, signal?: AbortSignal): Promise<void> {
  let next = 0;
  const lane = async (worker: number) => {
    while (next < items.length && !signal?.aborted) {
      const i = next++;
      await fn(items[i], i, worker);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, (_, w) => lane(w)));
}
```

`extension/src/core/wait.ts`:
```ts
import { sleep } from "./pool";

/** Waits until body text length is unchanged for `stablePolls` consecutive reads (SPA content settled), or maxMs. */
export async function waitForContent(doc: Document, maxMs = 8000, pollMs = 600, stablePolls = 3): Promise<void> {
  const end = Date.now() + maxMs;
  let last = -1;
  let stable = 0;
  while (Date.now() < end) {
    const len = doc.body?.textContent?.length ?? 0;
    stable = len > 0 && len === last ? stable + 1 : 0;
    last = len;
    if (stable >= stablePolls - 1) return;
    await sleep(pollMs);
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- extension/test/pool.test.ts extension/test/wait.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(core): concurrency pool, jitter and content-settle wait" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 11: IndexedDB storage

**Files:**
- Create: `extension/src/db.ts`
- Test: `extension/test/db.test.ts`

- [ ] **Step 1: Write the failing test**

`extension/test/db.test.ts`:
```ts
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { addRows, createTable, deleteTable, getRows, getTable, listTables, replaceRows, updateTable } from "../src/db";

describe("db", () => {
  it("stores tables and returns rows in index order", async () => {
    const id = await createTable({ name: "t", url: "u", kind: "list", createdAt: 1, columns: [], rowCount: 0, status: "running" });
    await addRows(id, 2, [{ a: "3" }]);
    await addRows(id, 0, [{ a: "1" }, { a: "2" }]);
    expect(await getRows(id)).toEqual([{ a: "1" }, { a: "2" }, { a: "3" }]);

    await replaceRows(id, [{ b: "x" }]);
    expect(await getRows(id)).toEqual([{ b: "x" }]);

    await updateTable(id, { status: "completed", rowCount: 1 });
    expect(await getTable(id)).toMatchObject({ id, name: "t", status: "completed", rowCount: 1 });
    expect((await listTables()).map((t) => t.id)).toContain(id);

    await deleteTable(id);
    expect(await getTable(id)).toBeUndefined();
    expect(await getRows(id)).toEqual([]);
  });

  it("keeps rows of different tables apart", async () => {
    const a = await createTable({ name: "a", url: "", kind: "list", createdAt: 1, columns: [], rowCount: 0, status: "running" });
    const b = await createTable({ name: "b", url: "", kind: "list", createdAt: 1, columns: [], rowCount: 0, status: "running" });
    await addRows(a, 0, [{ v: "a" }]);
    await addRows(b, 0, [{ v: "b" }]);
    expect(await getRows(a)).toEqual([{ v: "a" }]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- extension/test/db.test.ts`
Expected: FAIL, cannot resolve `../src/db`.

- [ ] **Step 3: Implement**

`extension/src/db.ts`:
```ts
import type { Row } from "@scraper61/shared";

export type TableStatus = "running" | "completed" | "partial" | "failed" | "cancelled";
export type TableMeta = {
  id?: number;
  name: string;
  url: string;
  kind: "list" | "details";
  createdAt: number;
  columns: string[];
  rowCount: number;
  status: TableStatus;
  ms?: number;
};
type StoreName = "tables" | "rows";

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  return (dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open("scraper61", 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore("tables", { keyPath: "id", autoIncrement: true });
      r.result.createObjectStore("rows", { keyPath: ["tableId", "idx"] });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }));
}

/** One transaction; fn issues its requests synchronously; resolves with the returned request's result on commit. */
async function run<T>(name: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const t = (await db()).transaction(name, mode);
  const req = fn(t.objectStore(name));
  return new Promise((resolve, reject) => {
    t.oncomplete = () => resolve(req ? req.result : (undefined as T));
    t.onerror = t.onabort = () => reject(t.error);
  });
}

const range = (tableId: number) => IDBKeyRange.bound([tableId, -Infinity], [tableId, Infinity]);

export const createTable = async (meta: Omit<TableMeta, "id">) => Number(await run("tables", "readwrite", (s) => s.add(meta)));
export const getTable = (id: number) => run<TableMeta | undefined>("tables", "readonly", (s) => s.get(id));
export const listTables = () => run<TableMeta[]>("tables", "readonly", (s) => s.getAll());

export function updateTable(id: number, patch: Partial<TableMeta>): Promise<void> {
  return run<void>("tables", "readwrite", (s) => {
    const g = s.get(id);
    g.onsuccess = () => s.put({ ...g.result, ...patch, id });
  });
}

export async function deleteTable(id: number): Promise<void> {
  await run("tables", "readwrite", (s) => s.delete(id));
  await run("rows", "readwrite", (s) => s.delete(range(id)));
}

export function addRows(tableId: number, startIdx: number, rows: Row[]): Promise<void> {
  return run<void>("rows", "readwrite", (s) => {
    rows.forEach((data, k) => s.put({ tableId, idx: startIdx + k, data }));
  });
}

export async function getRows(tableId: number): Promise<Row[]> {
  const all = await run<{ data: Row }[]>("rows", "readonly", (s) => s.getAll(range(tableId)));
  return all.map((r) => r.data);
}

export function replaceRows(tableId: number, rows: Row[]): Promise<void> {
  return run<void>("rows", "readwrite", (s) => {
    s.delete(range(tableId));
    rows.forEach((data, idx) => s.put({ tableId, idx, data }));
  });
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- extension/test/db.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: IndexedDB tables and rows" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 12: Content script (picker + message handler)

No unit test: this module is glue around the tested core plus overlay UI. Verification is typecheck + build here and the manual run in Task 16.

**Files:**
- Create: `extension/src/messages.ts`, `extension/src/content/picker.ts`, `extension/src/content/index.ts`

- [ ] **Step 1: Message types**

`extension/src/messages.ts`:
```ts
import type { DetailsStep, Field, Row, SelectorSet } from "@scraper61/shared";
import type { ConcreteList } from "./core/extract";

export type PickKind = "list" | "button" | "field";

export type ContentMsg =
  | { cmd: "pick"; kind: PickKind }
  | { cmd: "extractList"; list: ConcreteList }
  | { cmd: "scrollBottom" }
  | { cmd: "click"; target: SelectorSet }
  | { cmd: "extractPage"; steps: DetailsStep[] };

export type PickedList = { type: "picked"; kind: "list"; list: ConcreteList; count: number; sample: Row[] };
export type PickedButton = { type: "picked"; kind: "button"; selector: SelectorSet; text: string };
export type PickedField = { type: "picked"; kind: "field"; fields: Field[] };
export type PickCancelled = { type: "picked"; kind: PickKind; cancelled: true; error?: string };
export type Picked = PickedList | PickedButton | PickedField;
```

- [ ] **Step 2: Picker overlay**

`extension/src/content/picker.ts`:
```ts
import { findList } from "../core/detect";
import type { PickKind } from "../messages";

export const clickableOf = (el: Element): Element => el.closest("a,button,[role=button],input[type=button],input[type=submit]") ?? el;

const LABEL: Record<PickKind, string> = {
  list: "scraper61 · click one item of the list · Esc to cancel",
  button: "scraper61 · click the Next / Load more button · Esc to cancel",
  field: "scraper61 · click a field to extract · Esc to cancel",
};

/** Highlights what a click would select; returns a stop() that removes all listeners and the overlay. */
export function startPick(kind: PickKind, onPick: (el: Element) => void, onCancel: () => void): () => void {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647";
  const shadow = host.attachShadow({ mode: "open" });
  const label = document.createElement("div");
  label.style.cssText = "position:fixed;left:12px;bottom:12px;background:#0b0f14;color:#22d3a6;font:600 13px system-ui;padding:8px 12px;border-radius:8px";
  label.textContent = LABEL[kind];
  shadow.append(label);
  document.documentElement.append(host);

  const boxes: HTMLDivElement[] = [];
  const draw = (els: Element[]) => {
    const list = els.slice(0, 300);
    while (boxes.length < list.length) {
      const b = document.createElement("div");
      b.style.cssText = "position:fixed;border:2px solid #22d3a6;background:rgba(34,211,166,.12);border-radius:4px;pointer-events:none";
      shadow.append(b);
      boxes.push(b);
    }
    boxes.forEach((b, i) => {
      const el = list[i];
      if (!el) return void (b.style.display = "none");
      const r = el.getBoundingClientRect();
      Object.assign(b.style, { display: "block", left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    });
  };
  const targets = (el: Element): Element[] => (kind === "list" ? findList(el)?.items ?? [el] : kind === "button" ? [clickableOf(el)] : [el]);

  const onMove = (e: MouseEvent) => {
    if (e.target instanceof Element) draw(targets(e.target));
  };
  const block = (e: Event) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const onClick = (e: MouseEvent) => {
    block(e);
    if (!(e.target instanceof Element)) return;
    const el = kind === "button" ? clickableOf(e.target) : e.target;
    stop();
    onPick(el);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    stop();
    onCancel();
  };
  const opts = { capture: true } as const;
  addEventListener("mousemove", onMove, opts);
  addEventListener("mousedown", block, opts);
  addEventListener("mouseup", block, opts);
  addEventListener("click", onClick, opts);
  addEventListener("keydown", onKey, opts);

  function stop() {
    removeEventListener("mousemove", onMove, opts);
    removeEventListener("mousedown", block, opts);
    removeEventListener("mouseup", block, opts);
    removeEventListener("click", onClick, opts);
    removeEventListener("keydown", onKey, opts);
    host.remove();
  }
  return stop;
}
```

- [ ] **Step 3: Message handler**

`extension/src/content/index.ts`:
```ts
import type { DetailsStep, Row } from "@scraper61/shared";
import { findList } from "../core/detect";
import { norm } from "../core/dom";
import { extractList, extractRow } from "../core/extract";
import { autoFields, fieldsForElement } from "../core/fields";
import { resolve, selectorSetFor } from "../core/selectors";
import { automaticExtract, pageMetadata, phones } from "../core/structured";
import { waitForContent } from "../core/wait";
import type { ContentMsg, PickCancelled, Picked, PickKind } from "../messages";
import { clickableOf, startPick } from "./picker";

declare global {
  interface Window {
    __scraper61?: boolean;
  }
}

let stopPick: (() => void) | null = null;
const isDisabled = (el: Element) => !!el.closest('[disabled],[aria-disabled="true"],.disabled');
const notify = (m: Picked | PickCancelled) => void chrome.runtime.sendMessage(m).catch(() => {});

function picked(kind: PickKind, el: Element): Picked | PickCancelled {
  if (kind === "button") {
    const b = clickableOf(el);
    return { type: "picked", kind, selector: selectorSetFor(b, { button: true }), text: norm(b.textContent) };
  }
  if (kind === "field") return { type: "picked", kind, fields: fieldsForElement(el) };
  const l = findList(el);
  if (!l) return { type: "picked", kind, cancelled: true, error: "No repeating list found here — click a different item." };
  const fields = autoFields(l.items);
  return {
    type: "picked",
    kind,
    list: { container: selectorSetFor(l.container), item: l.item, fields },
    count: l.items.length,
    sample: l.items.slice(0, 3).map((i) => extractRow(i, fields)),
  };
}

async function extractPage(steps: DetailsStep[]): Promise<Row> {
  await waitForContent(document);
  const row: Row = {};
  for (const s of steps) {
    if (s.kind === "elements") Object.assign(row, extractRow(document, s.fields));
    else if (s.action === "json_ld") Object.assign(row, automaticExtract(document));
    else if (s.action === "page_metadata") Object.assign(row, pageMetadata(document));
    else Object.assign(row, phones(document));
  }
  return row;
}

async function handle(m: ContentMsg): Promise<unknown> {
  switch (m.cmd) {
    case "pick": {
      const kind = m.kind;
      stopPick?.();
      stopPick = startPick(
        kind,
        (el) => {
          stopPick = null;
          notify(picked(kind, el));
        },
        () => {
          stopPick = null;
          notify({ type: "picked", kind, cancelled: true });
        },
      );
      return { ok: true };
    }
    case "extractList":
      return { rows: extractList(document, m.list) };
    case "scrollBottom":
      window.scrollTo(0, document.documentElement.scrollHeight);
      return { ok: true };
    case "click": {
      const el = resolve(document, m.target, { strict: true });
      if (!(el instanceof HTMLElement) || isDisabled(el)) return { ok: false };
      el.scrollIntoView({ block: "center" });
      el.click();
      return { ok: true };
    }
    case "extractPage":
      return { row: await extractPage(m.steps) };
  }
}

// executeScript re-injects this file before every command; register the listener once per page
if (!window.__scraper61) {
  window.__scraper61 = true;
  chrome.runtime.onMessage.addListener((m: ContentMsg, _sender, reply) => {
    handle(m).then(reply, (e: unknown) => reply({ error: e instanceof Error ? e.message : String(e) }));
    return true;
  });
}
```

- [ ] **Step 4: Typecheck**

Run: `npm run typecheck`
Expected: exits 0. The `src/sw` and `src/ui` entry points don't exist yet; `tsc` only checks files that exist, so this is fine.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(content): picker overlay and content message handler" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 13: Service worker job runner

No unit test: this is chrome.tabs/scripting orchestration. The Phase 2 Playwright integration suite covers it; for now verify with typecheck and the manual parity run in Task 16.

**Files:**
- Create: `extension/src/jobs.ts`, `extension/src/sw/tabs.ts`, `extension/src/sw/list.ts`, `extension/src/sw/details.ts`, `extension/src/sw/job.ts`, `extension/src/sw/index.ts`

- [ ] **Step 1: Job types**

`extension/src/jobs.ts`:
```ts
import type { DetailsStep, PaginationSpec, Row, RunOptions } from "@scraper61/shared";
import type { ConcreteList } from "./core/extract";
import type { TableStatus } from "./db";

export type ListJob = { kind: "list"; title: string; url: string; tabId: number; list: ConcreteList; pagination: PaginationSpec; options: RunOptions; clean: boolean };
export type DetailsJob = { kind: "details"; title: string; url: string; urls: string[]; steps: DetailsStep[]; options: RunOptions; clean: boolean };
export type Job = ListJob | DetailsJob;

export type Emit = { rows(rows: Row[], startIdx: number): Promise<void>; progress(done: number, total?: number, message?: string): void };
export type JobProgress = { progress: true; count: number; done?: number; total?: number; message?: string };
export type JobResult = { finished: true; tableId: number; status: TableStatus; count: number; ms: number; error: string };
```

- [ ] **Step 2: Tab helpers**

`extension/src/sw/tabs.ts`:
```ts
import { sleep } from "../core/pool";
import type { ContentMsg } from "../messages";

export async function inject(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
}

export async function send<T>(tabId: number, msg: ContentMsg): Promise<T> {
  const r: unknown = await chrome.tabs.sendMessage(tabId, msg);
  if (r && typeof r === "object" && "error" in r) throw new Error(String((r as { error: unknown }).error));
  return r as T;
}

/**
 * Polls until the tab is "complete". With fromUrl, first waits up to urlChangeTimeoutMs for the URL to change or loading to start.
 * Returns whether a navigation was seen (false = same-document update, e.g. AJAX pagination).
 */
export async function waitLoaded(tabId: number, timeoutMs: number, fromUrl?: string, urlChangeTimeoutMs = 5000): Promise<boolean> {
  let navigated = fromUrl === undefined;
  const changeEnd = Date.now() + urlChangeTimeoutMs;
  while (!navigated && Date.now() < changeEnd) {
    const t = await chrome.tabs.get(tabId);
    if (t.status === "loading" || t.url !== fromUrl) navigated = true;
    else await sleep(100);
  }
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if ((await chrome.tabs.get(tabId)).status === "complete") return navigated;
    await sleep(200);
  }
  throw new Error("page load timeout");
}

export async function navigateTo(tabId: number, url: string, timeoutMs: number): Promise<void> {
  const from = (await chrome.tabs.get(tabId)).url;
  await chrome.tabs.update(tabId, { url });
  await waitLoaded(tabId, timeoutMs, from === url ? undefined : from);
}
```

- [ ] **Step 3: List runner**

`extension/src/sw/list.ts`:
```ts
import { DEFAULT_DELAYS, type Row } from "@scraper61/shared";
import { sleep } from "../core/pool";
import type { Emit, ListJob } from "../jobs";
import { inject, send, waitLoaded } from "./tabs";

export async function runList(job: ListJob, emit: Emit, signal: AbortSignal): Promise<void> {
  const { tabId, pagination: p, options: o } = job;
  const d = { ...DEFAULT_DELAYS, ...p.delays };
  const max = o.maxItems ?? Infinity;
  // ponytail: dedupe by full row — two genuinely identical items collapse into one; add a position key if that matters
  const seen = new Set<string>();
  let count = 0;
  let page = 1;

  async function extract(): Promise<number> {
    await inject(tabId);
    const { rows } = await send<{ rows: Row[] }>(tabId, { cmd: "extractList", list: job.list });
    const fresh = rows
      .filter((r) => {
        const k = JSON.stringify(r);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, max - count);
    if (fresh.length) {
      await emit.rows(fresh, count);
      count += fresh.length;
    }
    emit.progress(count, undefined, p.method === "none" ? "" : `${p.method === "scroll" ? "Scroll" : "Page"} ${page}`);
    return fresh.length;
  }

  await extract();
  const maxSteps = p.maxPages ?? (p.method === "scroll" ? 50 : 1000);
  let misses = 0;
  while (p.method !== "none" && page < maxSteps && count < max && !signal.aborted) {
    page++;
    if (p.method === "scroll") {
      await send(tabId, { cmd: "scrollBottom" });
      await sleep(d.contentLoadMs);
    } else {
      if (!p.next) throw new Error("This pagination mode needs a selected button.");
      const before = (await chrome.tabs.get(tabId)).url;
      // a click that navigates can drop the reply; treat that as a successful click
      const { ok } = await send<{ ok: boolean }>(tabId, { cmd: "click", target: p.next }).catch(() => ({ ok: true }));
      if (!ok) break; // button gone or disabled → last page
      if (p.method === "navigate") {
        await sleep(d.navigationMs);
        await waitLoaded(tabId, o.timeoutMs, before);
        await sleep(d.pageLoadMs);
      } else await sleep(d.contentLoadMs);
    }
    misses = (await extract()) ? 0 : misses + 1;
    if (misses >= (p.method === "navigate" ? 1 : 2)) break;
  }
}
```

- [ ] **Step 4: Details runner**

`extension/src/sw/details.ts`:
```ts
import type { Row } from "@scraper61/shared";
import { jitter, pool, sleep } from "../core/pool";
import type { DetailsJob, Emit } from "../jobs";
import { inject, navigateTo, send, waitLoaded } from "./tabs";

/** One background tab per worker; a failed URL becomes a row with _error instead of failing the run. */
export async function runDetails(job: DetailsJob, emit: Emit, signal: AbortSignal): Promise<void> {
  const o = job.options;
  const tabs: (number | undefined)[] = [];
  let done = 0;
  try {
    await pool(
      job.urls,
      o.concurrency,
      async (url, i, w) => {
        let row: Row;
        try {
          let tabId = tabs[w];
          if (tabId === undefined) {
            tabId = (await chrome.tabs.create({ url, active: false })).id!;
            tabs[w] = tabId;
            await waitLoaded(tabId, o.timeoutMs);
          } else await navigateTo(tabId, url, o.timeoutMs);
          await inject(tabId);
          row = { _url: url, ...(await send<{ row: Row }>(tabId, { cmd: "extractPage", steps: job.steps })).row };
        } catch (e) {
          row = { _url: url, _error: e instanceof Error ? e.message : String(e) };
        }
        await emit.rows([row], i);
        emit.progress(++done, job.urls.length, url);
        if (!signal.aborted) await sleep(jitter(o.delayMs, o.jitterPct));
      },
      signal,
    );
  } finally {
    await Promise.all(tabs.map((t) => (t === undefined ? undefined : chrome.tabs.remove(t).catch(() => {}))));
  }
}
```

- [ ] **Step 5: Job lifecycle and entry point**

`extension/src/sw/job.ts`:
```ts
import { clean } from "../core/clean";
import { addRows, createTable, getRows, replaceRows, updateTable, type TableStatus } from "../db";
import type { Emit, Job, JobProgress, JobResult } from "../jobs";
import { runDetails } from "./details";
import { runList } from "./list";

export async function runJob(job: Job, post: (m: JobProgress) => void, signal: AbortSignal): Promise<JobResult> {
  const t0 = Date.now();
  const tableId = await createTable({ name: job.title, url: job.url, kind: job.kind, createdAt: t0, columns: [], rowCount: 0, status: "running" });
  let count = 0;
  const emit: Emit = {
    async rows(rows, startIdx) {
      await addRows(tableId, startIdx, rows); // committed before progress is reported: a crash keeps them
      count += rows.length;
    },
    progress(done, total, message) {
      post({ progress: true, count, done, total, message });
    },
  };
  let status: TableStatus = "completed";
  let error = "";
  try {
    if (job.kind === "list") await runList(job, emit, signal);
    else await runDetails(job, emit, signal);
    if (signal.aborted) status = "cancelled";
  } catch (e) {
    status = count ? "partial" : "failed";
    error = e instanceof Error ? e.message : String(e);
  }
  const raw = await getRows(tableId);
  const out = job.clean ? clean(raw) : { rows: raw, columns: [...new Set(raw.flatMap((r) => Object.keys(r)))] };
  await replaceRows(tableId, out.rows);
  const ms = Date.now() - t0;
  await updateTable(tableId, { columns: out.columns, rowCount: out.rows.length, status, ms });
  return { finished: true, tableId, status, count: out.rows.length, ms, error };
}
```

`extension/src/sw/index.ts`:
```ts
import type { Job, JobResult } from "../jobs";
import { runJob } from "./job";

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

// The run continues if the panel closes; results land in IndexedDB either way.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "job") return;
  const ac = new AbortController();
  let open = true;
  port.onDisconnect.addListener(() => (open = false));
  const post = (m: unknown) => {
    if (open) port.postMessage(m);
  };
  port.onMessage.addListener((m: { start?: Job; cancel?: boolean }) => {
    if (m.cancel) ac.abort();
    else if (m.start) {
      runJob(m.start, post, ac.signal).then(post, (e: unknown) =>
        post({ finished: true, tableId: 0, status: "failed", count: 0, ms: 0, error: String(e) } satisfies JobResult),
      );
    }
  });
});
```

- [ ] **Step 6: Typecheck**

Run: `npm run typecheck`
Expected: exits 0.

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "feat(sw): list/details job runners with pagination and tab pool" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 14: Side panel UI

**Files:**
- Create: `extension/src/ui/shared.ts`, `extension/src/ui/sidepanel/main.tsx`, `extension/src/ui/sidepanel/App.tsx`, `extension/src/ui/sidepanel/ListTool.tsx`, `extension/src/ui/sidepanel/PageTool.tsx`, `extension/src/ui/sidepanel/RunViews.tsx`

- [ ] **Step 1: UI helpers**

`extension/src/ui/shared.ts`:
```ts
import type { Job, JobProgress, JobResult } from "../jobs";
import type { ContentMsg, PickCancelled, Picked, PickKind } from "../messages";

export const IMG = /^https?:\/\/\S+\.(?:png|jpe?g|webp|gif|avif|svg)(?:[?#]\S*)?$/i;
export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const fmt = (s: number) => (s < 60 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`);

export type ActiveTab = chrome.tabs.Tab & { id: number };

export async function activeTab(): Promise<ActiveTab> {
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!t?.id || !/^https?:/.test(t.url ?? "")) throw new Error("Open a regular web page (http/https) in this window first.");
  return t as ActiveTab;
}

export async function toContent<T>(tabId: number, msg: ContentMsg): Promise<T> {
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  return chrome.tabs.sendMessage(tabId, msg);
}

/** Starts the on-page picker and resolves with what the user clicked (rejects on Esc or when nothing usable was found). */
export async function pick<T extends Picked>(tabId: number, kind: PickKind): Promise<T> {
  let listener!: (m: Picked | PickCancelled) => void;
  const result = new Promise<T>((resolve, reject) => {
    listener = (m) => {
      if (m?.type !== "picked" || m.kind !== kind) return;
      chrome.runtime.onMessage.removeListener(listener);
      if ("cancelled" in m) reject(new Error(m.error ?? "Selection cancelled."));
      else resolve(m as T);
    };
  });
  chrome.runtime.onMessage.addListener(listener);
  try {
    await toContent(tabId, { cmd: "pick", kind });
  } catch (e) {
    chrome.runtime.onMessage.removeListener(listener);
    throw e;
  }
  return result;
}

export function startJob(job: Job, on: (m: JobProgress | JobResult) => void): () => void {
  const port = chrome.runtime.connect({ name: "job" });
  port.onMessage.addListener(on);
  port.postMessage({ start: job });
  return () => port.postMessage({ cancel: true });
}

export function openTable(id?: number): void {
  void chrome.tabs.create({ url: chrome.runtime.getURL(id ? `table.html?id=${id}` : "table.html") });
}
```

- [ ] **Step 2: Entry and shell**

`extension/src/ui/sidepanel/main.tsx`:
```tsx
import { createRoot } from "react-dom/client";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(<App />);
```

`extension/src/ui/sidepanel/App.tsx`:
```tsx
import { useRef, useState } from "react";
import type { Job, JobProgress, JobResult } from "../../jobs";
import { openTable, startJob } from "../shared";
import { ListTool } from "./ListTool";
import { PageTool } from "./PageTool";
import { Progress, Result } from "./RunViews";

type View = "menu" | "list" | "page" | "running" | "result";

export function App() {
  const [view, setView] = useState<View>("menu");
  const [progress, setProgress] = useState<JobProgress>({ progress: true, count: 0 });
  const [result, setResult] = useState<JobResult | null>(null);
  const cancel = useRef<() => void>(() => {});
  const t0 = useRef(0);

  function run(job: Job) {
    setProgress({ progress: true, count: 0 });
    t0.current = Date.now();
    setView("running");
    cancel.current = startJob(job, (m) => {
      if ("finished" in m) {
        setResult(m);
        setView("result");
      } else setProgress(m);
    });
  }

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <b>scraper61</b>
          <small>open-source web scraper</small>
        </div>
        <nav className="tabs">
          <button onClick={() => view !== "running" && setView("menu")}>MENU</button>
          <button onClick={() => openTable()}>DATA</button>
        </nav>
      </header>
      {view === "menu" && (
        <>
          <button className="tool card" onClick={() => setView("list")}>
            <b>LIST EXTRACTOR</b>
            <span>Click one item — get the whole list, across pages.</span>
          </button>
          <button className="tool card" onClick={() => setView("page")}>
            <b>PAGE EXTRACTOR</b>
            <span>Extract the same fields from many similar pages.</span>
          </button>
        </>
      )}
      {view === "list" && <ListTool onRun={run} />}
      {view === "page" && <PageTool onRun={run} />}
      {view === "running" && <Progress p={progress} t0={t0.current} onStop={() => cancel.current()} />}
      {view === "result" && result && <Result r={result} onDone={() => setView("menu")} />}
    </div>
  );
}
```

- [ ] **Step 3: List tool**

`extension/src/ui/sidepanel/ListTool.tsx`:
```tsx
import { useState } from "react";
import { DEFAULT_OPTIONS, type PaginationMethod, type Row, type SelectorSet } from "@scraper61/shared";
import type { ListJob } from "../../jobs";
import type { PickedButton, PickedList } from "../../messages";
import { activeTab, errMsg, pick, type ActiveTab } from "../shared";

const METHODS: { id: PaginationMethod; label: string; hint: string }[] = [
  { id: "none", label: "Single page", hint: "only the items visible now" },
  { id: "scroll", label: "Auto-scroll", hint: "scrolls down to load more items" },
  { id: "navigate", label: "Next page", hint: "clicks a next-page link and follows it" },
  { id: "click_button", label: "Load more", hint: "clicks a 'Load more' button on the same page" },
];

export function Sample({ rows }: { rows: Row[] }) {
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return (
    <div className="sample">
      <table>
        <thead>
          <tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>{cols.map((c) => <td key={c} title={r[c]}>{r[c]}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ListTool({ onRun }: { onRun: (job: ListJob) => void }) {
  const [tab, setTab] = useState<ActiveTab | null>(null);
  const [list, setList] = useState<PickedList | null>(null);
  const [method, setMethod] = useState<PaginationMethod>("none");
  const [next, setNext] = useState<PickedButton | null>(null);
  const [maxItems, setMaxItems] = useState("");
  const [clean, setClean] = useState(true);
  const [hint, setHint] = useState("");
  const [err, setErr] = useState("");

  async function selectList() {
    setErr("");
    try {
      const t = await activeTab();
      setTab(t);
      setHint("Hover the list on the page and click one item. Esc cancels.");
      setList(await pick<PickedList>(t.id, "list"));
      setNext(null);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setHint("");
    }
  }

  async function selectNext() {
    setErr("");
    try {
      const t = tab ?? (await activeTab());
      setHint("Click the next-page / load-more button on the page. Esc cancels.");
      setNext(await pick<PickedButton>(t.id, "button"));
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setHint("");
    }
  }

  const needsNext = method === "navigate" || method === "click_button";
  const ready = !!list && !!tab && (!needsNext || !!next);

  function start() {
    if (!list || !tab) return;
    const nextSel: SelectorSet | undefined = needsNext ? next?.selector : undefined;
    onRun({
      kind: "list",
      title: tab.title || "List",
      url: tab.url ?? "",
      tabId: tab.id,
      list: list.list,
      pagination: { method, next: nextSel },
      options: { ...DEFAULT_OPTIONS, maxItems: maxItems ? Number(maxItems) : undefined },
      clean,
    });
  }

  return (
    <div className="card">
      <h3>List extractor</h3>
      <button onClick={selectList}>{list ? "Re-select list" : "1 · Select list on page"}</button>
      {list && (
        <>
          <div className="muted">
            {list.count} items · {list.list.fields.length} fields
          </div>
          <div className="chips">
            {list.list.fields.map((f) => (
              <span className="chip" key={f.name}>{f.name}</span>
            ))}
          </div>
          <Sample rows={list.sample} />
        </>
      )}
      <div>2 · More items</div>
      {METHODS.map((m) => (
        <label key={m.id} className="row">
          <input type="radio" style={{ width: "auto" }} checked={method === m.id} onChange={() => setMethod(m.id)} />
          <span>
            <b>{m.label}</b> <span className="muted">{m.hint}</span>
          </span>
        </label>
      ))}
      {needsNext && <button onClick={selectNext}>{next ? `Button: “${next.text}” — re-select` : "Select the button on page"}</button>}
      <label className="row">
        <span style={{ whiteSpace: "nowrap" }}>Max items</span>
        <input type="number" min={1} placeholder="no limit" value={maxItems} onChange={(e) => setMaxItems(e.target.value)} />
      </label>
      <label className="row">
        <input type="checkbox" style={{ width: "auto" }} checked={clean} onChange={(e) => setClean(e.target.checked)} />
        Clean data (drop empty, duplicate and constant columns)
      </label>
      {hint && <div className="muted">{hint}</div>}
      {err && <div className="error">{err}</div>}
      <button className="primary" disabled={!ready} onClick={start}>
        Start extraction
      </button>
    </div>
  );
}
```

- [ ] **Step 4: Page tool**

`extension/src/ui/sidepanel/PageTool.tsx`:
```tsx
import { useEffect, useState } from "react";
import { DEFAULT_OPTIONS, type DetailsStep, type Field } from "@scraper61/shared";
import { unique } from "../../core/fields";
import { getRows, listTables, type TableMeta } from "../../db";
import type { DetailsJob } from "../../jobs";
import type { PickedField } from "../../messages";
import { activeTab, errMsg, pick } from "../shared";

const URL_RE = /https?:\/\/[^\s"'<>,]+/g;
const parseUrls = (s: string) => [...new Set(s.match(URL_RE) ?? [])];

export function PageTool({ onRun }: { onRun: (job: DetailsJob) => void }) {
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
  const [err, setErr] = useState("");

  useEffect(() => {
    listTables()
      .then((t) => setTables(t.filter((x) => x.rowCount > 0).sort((a, b) => b.createdAt - a.createdAt)))
      .catch(() => {});
  }, []);

  const urls = parseUrls(text);

  async function useColumn(id: number, col: string) {
    const rows = await getRows(id);
    setText(rows.map((r) => r[col]).filter(Boolean).join("\n"));
  }

  async function chooseTable(id: number) {
    const rows = await getRows(id);
    const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((c) => rows.some((r) => /^https?:\/\//.test(r[c] ?? "")));
    setSource({ id, columns: cols });
    if (cols.length === 1) await useColumn(id, cols[0]);
  }

  async function selectField() {
    setErr("");
    try {
      const t = await activeTab();
      setHint("Click a field on this page (one of the pages you will extract). Esc cancels.");
      const p = await pick<PickedField>(t.id, "field");
      setFields((cur) => {
        const used = new Set(cur.map((f) => f.name));
        return [...cur, ...p.fields.map((f) => ({ ...f, name: unique(f.name, used) }))];
      });
    } catch (e) {
      setErr(errMsg(e));
    } finally {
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
    onRun({
      kind: "details",
      title: `Pages · ${new URL(urls[0]).hostname}`,
      url: urls[0],
      urls,
      steps,
      options: { ...DEFAULT_OPTIONS, concurrency, delayMs },
      clean,
    });
  }

  return (
    <div className="card">
      <h3>Page extractor</h3>
      <div>
        1 · URLs <span className="muted">({urls.length})</span>
      </div>
      <textarea rows={5} placeholder="One URL per line" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="row">
        <select value={source?.id ?? ""} onChange={(e) => e.target.value && void chooseTable(Number(e.target.value))}>
          <option value="">From a previous extraction…</option>
          {tables.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} · {t.rowCount} rows
            </option>
          ))}
        </select>
        <label className="button-like">
          <input type="file" accept=".csv,.txt" hidden onChange={(e) => e.target.files?.[0] && void e.target.files[0].text().then((s) => setText(parseUrls(s).join("\n")))} />
          CSV…
        </label>
      </div>
      {source && source.columns.length > 1 && (
        <select defaultValue="" onChange={(e) => e.target.value && void useColumn(source.id, e.target.value)}>
          <option value="">URL column…</option>
          {source.columns.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      )}
      {source && source.columns.length === 0 && <div className="error">That extraction has no URL column.</div>}
      <div>2 · What to extract</div>
      <label className="row">
        <input type="checkbox" style={{ width: "auto" }} checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Automatic (schema.org / JSON-LD)
      </label>
      <label className="row">
        <input type="checkbox" style={{ width: "auto" }} checked={meta} onChange={(e) => setMeta(e.target.checked)} /> Page metadata
      </label>
      <label className="row">
        <input type="checkbox" style={{ width: "auto" }} checked={phone} onChange={(e) => setPhone(e.target.checked)} /> Phone numbers
      </label>
      <button onClick={selectField}>+ Select element on current page</button>
      {fields.length > 0 && (
        <div className="chips">
          {fields.map((f) => (
            <span className="chip" key={f.name}>
              {f.name}{" "}
              <a href="#" onClick={(e) => (e.preventDefault(), setFields(fields.filter((x) => x !== f)))}>×</a>
            </span>
          ))}
        </div>
      )}
      <div>3 · Speed</div>
      <label className="row">
        <span style={{ whiteSpace: "nowrap" }}>Parallel tabs</span>
        <input type="number" min={1} max={10} value={concurrency} onChange={(e) => setConcurrency(Math.min(10, Math.max(1, Number(e.target.value) || 1)))} />
      </label>
      <label className="row">
        <span style={{ whiteSpace: "nowrap" }}>Delay (ms)</span>
        <input type="number" min={0} step={100} value={delayMs} onChange={(e) => setDelayMs(Math.max(0, Number(e.target.value) || 0))} />
      </label>
      <label className="row">
        <input type="checkbox" style={{ width: "auto" }} checked={clean} onChange={(e) => setClean(e.target.checked)} /> Clean data
      </label>
      {hint && <div className="muted">{hint}</div>}
      {err && <div className="error">{err}</div>}
      <button className="primary" disabled={!ready} onClick={start}>
        Start extraction · {urls.length} URLs
      </button>
    </div>
  );
}
```

- [ ] **Step 5: Progress and result views**

`extension/src/ui/sidepanel/RunViews.tsx`:
```tsx
import { useEffect, useState } from "react";
import { getRows } from "../../db";
import type { JobProgress, JobResult } from "../../jobs";
import { fmt, IMG, openTable } from "../shared";

export function Progress({ p, t0, onStop }: { p: JobProgress; t0: number; onStop: () => void }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(i);
  }, []);
  const s = Math.max(1, (now - t0) / 1000);
  const pct = p.total ? Math.round((100 * (p.done ?? 0)) / p.total) : null;
  return (
    <div className="card">
      <div className="muted">EXTRACTION IN PROGRESS</div>
      <div className="big">{p.count}</div>
      <div className="muted" style={{ textAlign: "center" }}>ITEMS EXTRACTED</div>
      <div className="stats">
        <div>
          <b>{pct === null ? "—" : `${pct}%`}</b>
          <span className="muted">{p.total ? `${p.done}/${p.total}` : "progress"}</span>
        </div>
        <div>
          <b>{fmt(s)}</b>
          <span className="muted">elapsed</span>
        </div>
        <div>
          <b>{(p.count / s).toFixed(1)}/s</b>
          <span className="muted">rate</span>
        </div>
      </div>
      {p.message && <div className="muted" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.message}</div>}
      <button onClick={onStop}>Stop</button>
    </div>
  );
}

export function Result({ r, onDone }: { r: JobResult; onDone: () => void }) {
  const [thumbs, setThumbs] = useState<string[]>([]);
  useEffect(() => {
    getRows(r.tableId)
      .then((rows) => setThumbs([...new Set(rows.flatMap((x) => Object.values(x)).filter((v) => IMG.test(v)))].slice(0, 8)))
      .catch(() => {});
  }, [r.tableId]);
  return (
    <div className="card">
      <div style={{ textAlign: "center", fontSize: 40, color: "var(--accent)" }}>✓</div>
      <h3 style={{ textAlign: "center" }}>{r.status === "completed" ? "Extraction complete" : `Extraction ${r.status}`}</h3>
      <div className="big">{r.count}</div>
      <div className="muted" style={{ textAlign: "center" }}>ITEMS EXTRACTED</div>
      {thumbs.length > 0 && (
        <div className="thumbs">
          {thumbs.map((t) => (
            <img key={t} src={t} alt="" />
          ))}
        </div>
      )}
      <div className="stats">
        <div>
          <b>{r.count}</b>
          <span className="muted">items</span>
        </div>
        <div>
          <b>{fmt(r.ms / 1000)}</b>
          <span className="muted">time</span>
        </div>
        <div>
          <b>{r.status}</b>
          <span className="muted">status</span>
        </div>
      </div>
      {r.error && <div className="error">{r.error}</div>}
      {r.tableId > 0 && (
        <button className="primary" onClick={() => openTable(r.tableId)}>
          View data & export
        </button>
      )}
      <button onClick={onDone}>Done</button>
    </div>
  );
}
```

- [ ] **Step 6: Typecheck**

Run: `npm run typecheck`
Expected: exits 0.

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "feat(ui): side panel with list/page tools, progress and result card" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 15: Data table page

**Files:**
- Create: `extension/src/ui/table/main.tsx`, `extension/src/ui/table/TableView.tsx`, `extension/src/ui/table/TableList.tsx`

- [ ] **Step 1: Entry and list of tables**

`extension/src/ui/table/main.tsx`:
```tsx
import { createRoot } from "react-dom/client";
import { TableList } from "./TableList";
import { TableView } from "./TableView";

const id = Number(new URLSearchParams(location.search).get("id"));
createRoot(document.getElementById("root")!).render(id ? <TableView id={id} /> : <TableList />);
```

`extension/src/ui/table/TableList.tsx`:
```tsx
import { useEffect, useState } from "react";
import { deleteTable, listTables, type TableMeta } from "../../db";

export function TableList() {
  const [tables, setTables] = useState<TableMeta[]>([]);
  const load = () => listTables().then((t) => setTables(t.sort((a, b) => b.createdAt - a.createdAt)));
  useEffect(() => {
    void load();
  }, []);
  return (
    <div className="app">
      <h3>scraper61 · Data</h3>
      {tables.length === 0 && <p className="muted">No extractions yet.</p>}
      {tables.map((t) => (
        <div className="card row" key={t.id}>
          <div style={{ flex: 1 }}>
            <b>{t.name}</b>
            <div className="muted">
              {t.rowCount} rows · {new Date(t.createdAt).toLocaleString()} · {t.status}
            </div>
          </div>
          <button onClick={() => (location.search = `?id=${t.id}`)}>Open</button>
          <button
            onClick={async () => {
              if (!confirm(`Delete “${t.name}”?`)) return;
              await deleteTable(t.id!);
              await load();
            }}
          >
            Delete
          </button>
        </div>
      ))}
    </div>
  );
}
```

- [ ] **Step 2: Table view with virtual rows and export**

`extension/src/ui/table/TableView.tsx`:
```tsx
import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import * as XLSX from "xlsx";
import type { Row } from "@scraper61/shared";
import { toCSV, toJSON, toTSV } from "../../core/export";
import { getRows, getTable, replaceRows, updateTable, type TableMeta } from "../../db";
import { IMG } from "../shared";

function download(name: string, data: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ponytail: "1.299,00"-style EU numbers sort as text-ish; add locale parsing if users ask
const num = (s: string) => (/^\D{0,3}-?[\d.,]+\D{0,4}$/.test(s.trim()) ? parseFloat(s.replace(/[^\d.-]/g, "")) : NaN);
function compare(a: string, b: string): number {
  const x = num(a);
  const y = num(b);
  return !isNaN(x) && !isNaN(y) ? x - y : a.localeCompare(b);
}

function Cell({ v }: { v: string }) {
  if (IMG.test(v))
    return (
      <div className="td" title={v}>
        <img src={v} alt="" loading="lazy" />
        <a href={v} target="_blank" rel="noreferrer">{v}</a>
      </div>
    );
  if (/^https?:\/\//.test(v))
    return (
      <div className="td" title={v}>
        <a href={v} target="_blank" rel="noreferrer">{v}</a>
      </div>
    );
  return <div className="td" title={v}>{v}</div>;
}

export function TableView({ id }: { id: number }) {
  const [meta, setMeta] = useState<TableMeta | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ col: string; dir: 1 | -1 } | null>(null);
  const [note, setNote] = useState("");
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void (async () => {
      setMeta((await getTable(id)) ?? null);
      setRows(await getRows(id));
    })();
  }, [id]);

  const columns = useMemo(() => (meta?.columns.length ? meta.columns : [...new Set(rows.flatMap((r) => Object.keys(r)))]), [meta, rows]);
  const shown = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const r = ql ? rows.filter((x) => columns.some((c) => (x[c] ?? "").toLowerCase().includes(ql))) : rows;
    return sort ? [...r].sort((a, b) => sort.dir * compare(a[sort.col] ?? "", b[sort.col] ?? "")) : r;
  }, [rows, columns, q, sort]);
  const v = useVirtualizer({ count: shown.length, getScrollElement: () => scroller.current, estimateSize: () => 34, overscan: 20 });
  const grid = { gridTemplateColumns: `56px repeat(${columns.length}, minmax(160px, 1fr))` };

  async function save(cols: string[], data: Row[]) {
    await replaceRows(id, data);
    await updateTable(id, { columns: cols, rowCount: data.length });
    setMeta((m) => (m ? { ...m, columns: cols, rowCount: data.length } : m));
    setRows(data);
  }
  function rename(c: string) {
    const n = prompt("Rename column", c)?.trim();
    if (!n || n === c || columns.includes(n)) return;
    void save(columns.map((x) => (x === c ? n : x)), rows.map((r) => Object.fromEntries(columns.map((k) => [k === c ? n : k, r[k] ?? ""]))));
  }
  function remove(c: string) {
    if (!confirm(`Delete column “${c}”?`)) return;
    const cols = columns.filter((x) => x !== c);
    void save(cols, rows.map((r) => Object.fromEntries(cols.map((k) => [k, r[k] ?? ""]))));
  }

  const base = (meta?.name ?? "data").replace(/[^\w.-]+/g, "_").slice(0, 60) || "data";
  function exportXlsx() {
    const ws = XLSX.utils.json_to_sheet(shown.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? ""]))), { header: columns });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "data");
    XLSX.writeFile(wb, `${base}.xlsx`);
  }
  async function copy() {
    await navigator.clipboard.writeText(toTSV(columns, shown));
    setNote(`Copied ${shown.length} rows`);
  }

  if (!meta) return <div className="app muted">Loading…</div>;
  return (
    <div className="app">
      <div className="toolbar">
        <a href="table.html">← All data</a>
        <b>{meta.name}</b>
        <span className="muted">
          {shown.length}/{rows.length} rows · {meta.status}
        </span>
        <input placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button onClick={() => download(`${base}.csv`, toCSV(columns, shown), "text/csv;charset=utf-8")}>CSV</button>
        <button onClick={exportXlsx}>Excel</button>
        <button onClick={() => download(`${base}.json`, toJSON(columns, shown), "application/json")}>JSON</button>
        <button onClick={() => void copy()}>Copy</button>
        {note && <span className="muted">{note}</span>}
      </div>
      <div className="tbl" ref={scroller}>
        <div className="tr th" style={grid}>
          <div className="td">#</div>
          {columns.map((c) => (
            <div className="td" key={c} title="Click to sort · double-click to rename">
              <span
                style={{ cursor: "pointer" }}
                onClick={() => setSort((s) => (s?.col === c ? { col: c, dir: s.dir === 1 ? -1 : 1 } : { col: c, dir: 1 }))}
                onDoubleClick={() => rename(c)}
              >
                {c}
                {sort?.col === c ? (sort.dir === 1 ? " ↑" : " ↓") : ""}
              </span>{" "}
              <a href="#" title="Delete column" onClick={(e) => (e.preventDefault(), remove(c))}>×</a>
            </div>
          ))}
        </div>
        <div style={{ height: v.getTotalSize(), position: "relative" }}>
          {v.getVirtualItems().map((vi) => {
            const r = shown[vi.index];
            return (
              <div key={vi.key} className="tr" style={{ ...grid, position: "absolute", top: 0, left: 0, height: vi.size, transform: `translateY(${vi.start}px)` }}>
                <div className="td muted">{vi.index + 1}</div>
                {columns.map((c) => (
                  <Cell key={c} v={r[c] ?? ""} />
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 3: Typecheck, test, build**

Run: `npm run typecheck && npm test && npm run build`
Expected: typecheck exits 0; all test files pass (selectors, detect, valuetype, fields, extract, structured, clean, export, pool, wait, db); the build writes `extension/dist/{manifest.json,sw.js,content.js,sidepanel.js,table.js,sidepanel.html,table.html,style.css}`.

Run: `ls extension/dist`
Expected: the 8 files above.

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "feat(ui): data table page with virtual rows, sort, column edits and exports" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 16: Manual parity run and README

**Files:**
- Create: `README.md`

- [ ] **Step 1: Load the extension**

Run: `npm run build`
Then open `chrome://extensions` → enable Developer mode → **Load unpacked** → select `extension/dist`. Pin scraper61. Clicking the icon opens the side panel.

- [ ] **Step 2: List, single page**

Open `https://webscraper.io/test-sites/e-commerce/allinone/computers/laptops` → LIST EXTRACTOR → **Select list on page** → click any laptop card.
Expected: "117 items", fields that include `price`, `title`, `title_url`, `description`, `image`, and a 3-row sample with real values.
Choose **Single page** → Start. Expected: Extraction complete with 117 items, thumbnails shown, and **View data & export** opens the table with 117 rows.

- [ ] **Step 3: List, next page**

Open `https://webscraper.io/test-sites/e-commerce/static/computers/laptops` → select list (6 items) → **Next page** → **Select the button on page** → click `›` → Start.
Expected: 117 items after 20 pages. Progress shows "Page N" and the run ends on its own after the last page.

- [ ] **Step 4: List, auto-scroll and load more**

`https://webscraper.io/test-sites/e-commerce/scroll/computers/laptops` with **Auto-scroll** → expected 117.
`https://webscraper.io/test-sites/e-commerce/more/computers/laptops` with **Load more**, selecting the "More" button → expected 117.

- [ ] **Step 5: Page extractor over the list's URLs**

PAGE EXTRACTOR → **From a previous extraction…** → the static run → URL column `title_url` → keep **Automatic** → Parallel tabs 3 → Start.
Expected: 117/117 rows, no `_error` values, and columns that include `name`, `description`, `price`, `currency` and `review_count` (the original's six-field Product result, see research doc). Rough rate: ≥ 1 URL/s with 3 tabs.

- [ ] **Step 6: Table actions**

In the table: sort `price` ascending (numeric order), rename a column (double-click), delete a column (×), search, then export CSV, Excel and JSON and use Copy.
Expected: the files open correctly; the CSV opens in Excel/Numbers with UTF-8 characters intact (BOM); values starting with `=` are prefixed with `'`.

Record any mismatch with these numbers as a bug before marking Phase 1 done.

- [ ] **Step 7: README**

`README.md`:
````markdown
# scraper61

Open-source, local-first web scraper: a Chrome extension today; an MCP server, daemon and agent skill in the next phases (see `docs/superpowers/specs/2026-10-19-scraper61-design.md`).

## Build & load

```bash
npm install
npm run build
```

Chrome → `chrome://extensions` → Developer mode → **Load unpacked** → `extension/dist`.

## Use

- **List extractor:** click one item; scraper61 finds the whole list and its fields. Optionally follow next-page links, auto-scroll or click "load more".
- **Page extractor:** give it URLs (paste, CSV, or a column from a previous run); extract schema.org data, page metadata, phone numbers, or fields you click on a sample page. Runs in parallel tabs.
- **Data:** every run is stored locally (IndexedDB). Sort, search, rename or delete columns, and export to CSV, Excel, JSON or the clipboard. No limits, no account, no telemetry.

## Develop

```bash
npm test          # unit tests (Vitest + jsdom)
npm run typecheck
npm run dev -w @scraper61/extension   # rebuild on change
```
````

- [ ] **Step 8: Commit**

```bash
git add -A
git commit -m "docs: README for phase 1" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Phase 1 coverage vs spec §11

| Spec item | Task |
|---|---|
| picker | 12 |
| List (auto + fields), semantic naming | 3, 5, 6 |
| pagination scroll / navigate / click_button | 13 (`runList`), 12 (`click`, `scrollBottom`) |
| Page details + json_ld / metadata / phone | 7, 12 (`extractPage`), 13 (`runDetails`) |
| IndexedDB | 11 |
| table page, CSV/XLSX/JSON/clipboard | 9, 15 |
| cleaning | 8, 13 (`runJob`) |
| concurrency pool | 10, 13 |

Deferred to later phases per spec: recipes and legacy import (P3), daemon/MCP/headless (P2), contacts/Shopify/Maps/images/text/unblocker/solver (P4).
