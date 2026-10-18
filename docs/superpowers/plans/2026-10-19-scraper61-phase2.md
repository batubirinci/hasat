# scraper61 Phase 2 — Daemon + MCP + Bridge + Headless Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** AI agents can scrape through MCP. The tools are `detect_lists`, `scrape` (list + pagination, or detail pages), `get_run` and `export_run`, and they run either in the user's own Chrome (through the extension) or in a headless Chromium that the daemon launches with the same extension.

**Architecture:** All DOM work stays in the extension. `scraper61 daemon` is a long-lived Node process with these parts:
- SQLite (`node:sqlite`)
- an HTTP API on 127.0.0.1:7878, protected by a bearer token
- a WebSocket endpoint `/ext`, open only to the extension origin, plus the token
- a Playwright launcher for headless mode

The extension service worker connects to `/ext`, receives `detect` and `run` messages, runs the existing Phase-1 runners in background tabs, and streams the rows back. `scraper61 mcp` is a thin stdio MCP server that forwards tool calls to the HTTP API and starts the daemon if it isn't running. One code path serves both browsers: headless is Chromium with the extension loaded and paired through `pair.html`.

**Tech Stack:**
- Node ≥ 22.13 (`node:sqlite`, global `fetch`)
- `ws` 8, `playwright` 1.49+ (Chromium download, ~150 MB, in Task 7)
- `@modelcontextprotocol/sdk` 1.x + `zod` 3
- SheetJS for `.xlsx`
- esbuild bundles the daemon into one file

**Spec:** `docs/superpowers/specs/2026-10-19-scraper61-design.md` §2, §3.3, §5, §6, §8, §11 phase 2.

**Deviations from spec, decided here:**
- (a) Row batches are written to SQLite synchronously when they arrive, so there is no separate ack message. WebSocket ordering plus synchronous commits give the same "committed before counted" guarantee.
- (b) A run whose extension disconnects becomes `partial` if it has any rows, otherwise `failed`.
- (c) The tools are `detect_lists`, `scrape`, `get_run` and `export_run`. Recipes, `diff_runs`, `capture_api` and `discover_urls` stay in Phase 3, as the spec says.
- (d) `scrape` does not take selector blobs. It takes a `candidate` index and re-detects the list on the page. Optional `fields` are plain CSS.

---

## File structure

```
shared/src/index.ts           + re-exports clean, export, protocol
shared/src/clean.ts           (moved from extension/src/core/clean.ts)
shared/src/export.ts          (moved from extension/src/core/export.ts)
shared/src/protocol.ts        EXTENSION_ID, DEFAULT_PORT, RemoteJob, Candidate, ToDaemon, ToExtension
extension/src/core/clean.ts   re-export shim
extension/src/core/export.ts  re-export shim
extension/static/manifest.json  + "key" (fixed ID), "alarms", version 0.2.0
extension/static/pair.html, extension/src/ui/pair.ts   stores daemon token (opened by the daemon for headless)
extension/src/core/detect.ts  export levelAt, isRich
extension/src/core/autodetect.ts  detectLists (no click), findNextButton
extension/src/core/fields.ts  + cssFields
extension/src/messages.ts     + detectLists, findNext commands
extension/src/content/index.ts  handles them
extension/src/sw/remote.ts    detectRemote, runRemote (background tabs, existing runners)
extension/src/sw/bridge.ts    WebSocket client: hello/ping/reconnect, dispatch
extension/src/sw/index.ts     start bridge, alarms keep-alive, bridgeStatus message
extension/src/ui/sidepanel/DaemonView.tsx + App.tsx   DAEMON tab: status + token pairing
daemon/package.json, tsconfig.json, build.mjs
daemon/src/config.ts   home dir, token file (0600), port, extension dir
daemon/src/store.ts    SQLite runs/rows
daemon/src/hub.ts      extension connections, detect requests, run event routing
daemon/src/exportfile.ts  csv/json/jsonl/xlsx files
daemon/src/schemas.ts  zod input shapes (shared by MCP and HTTP)
daemon/src/api.ts      tool implementations + toRemoteJob
daemon/src/headless.ts Playwright Chromium + extension + pairing, idle shutdown
daemon/src/server.ts   HTTP API + /ext WebSocket upgrade
daemon/src/daemon.ts   wiring
daemon/src/mcp.ts      stdio MCP server → HTTP
daemon/src/cli.ts      scraper61 daemon|mcp|token|stop
daemon/test/*.test.ts  unit tests (node env)
daemon/e2e/fixtures.ts, daemon/e2e/mcp.e2e.test.ts   offline end-to-end via MCP client + headless
vitest.config.ts (node env for daemon), vitest.e2e.config.ts
```

Every commit ends with `-m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`.

---

### Task 1: Shared protocol; move clean/export into `shared`

**Files:**
- Move: `extension/src/core/clean.ts` → `shared/src/clean.ts`, `extension/src/core/export.ts` → `shared/src/export.ts`
- Create: `shared/src/protocol.ts`, `extension/src/core/clean.ts` (shim), `extension/src/core/export.ts` (shim)
- Modify: `shared/src/index.ts`

- [ ] **Step 1: Move the files and fix their imports**

```bash
git mv extension/src/core/clean.ts shared/src/clean.ts
git mv extension/src/core/export.ts shared/src/export.ts
sed -i '' 's|from "@scraper61/shared"|from "./index"|' shared/src/clean.ts shared/src/export.ts
grep -n 'from "./index"' shared/src/clean.ts shared/src/export.ts
```
Expected: one `import type { Row } from "./index";` line in each file. (On Linux use `sed -i` without `''`.)

- [ ] **Step 2: Shims so existing extension imports and tests keep working**

`extension/src/core/clean.ts`:
```ts
export { clean, type CleanOptions } from "@scraper61/shared";
```

`extension/src/core/export.ts`:
```ts
export { toCSV, toJSON, toTSV } from "@scraper61/shared";
```

- [ ] **Step 3: Protocol types**

`shared/src/protocol.ts`:
```ts
import type { DetailsAction, PaginationMethod, Row, RunOptions } from "./index";

/** Derived from the "key" in extension/static/manifest.json; the daemon accepts WebSocket connections only from this origin. */
export const EXTENSION_ID = "mmighnkhdbjchimcjjmadacfbkdkehlo";
export const DEFAULT_PORT = 7878;

export type Instance = "chrome" | "headless";
/** A field given as plain CSS (by an agent): relative to the list item in list mode, to the document in details mode. */
export type CssField = { name: string; css: string; attr?: string };
export type RemotePagination = { method: PaginationMethod | "auto"; nextCss?: string; maxPages?: number };
export type RemoteJob =
  | { mode: "list"; url: string; candidate: number; fields?: CssField[]; pagination: RemotePagination; options: RunOptions }
  | { mode: "details"; urls: string[]; fields?: CssField[]; actions: DetailsAction[]; options: RunOptions };
/** One list found on a page by detect_lists, best first. */
export type Candidate = { index: number; count: number; fields: string[]; sample: Row[] };
export type RemoteStatus = "completed" | "failed" | "cancelled";

/** extension → daemon */
export type ToDaemon =
  | { type: "hello"; token: string; instance: Instance; version: string }
  | { type: "ping" }
  | { type: "reply"; reqId: string; ok: boolean; result?: unknown; error?: string }
  | { type: "rows"; runId: string; startIdx: number; rows: Row[] }
  | { type: "progress"; runId: string; done: number; total?: number; message?: string }
  | { type: "done"; runId: string; status: RemoteStatus; error?: string };

/** daemon → extension */
export type ToExtension =
  | { type: "welcome"; instanceId: string }
  | { type: "pong" }
  | { type: "detect"; reqId: string; url: string }
  | { type: "run"; runId: string; job: RemoteJob }
  | { type: "cancel"; runId: string };
```

Append to `shared/src/index.ts`:
```ts

export * from "./clean";
export * from "./export";
export * from "./protocol";
```

- [ ] **Step 4: Verify nothing changed behaviourally**

Run: `npm test && npm run typecheck && npm run build`
Expected: all existing tests pass (same count as before), typecheck exits 0, build writes `extension/dist`.

- [ ] **Step 5: Commit**

```bash
git add -A shared extension/src/core/clean.ts extension/src/core/export.ts
git commit -m "refactor(shared): move clean/export to shared; add daemon protocol types" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Fixed extension identity + pairing page

**Files:**
- Modify: `extension/static/manifest.json`, `extension/build.mjs`
- Create: `extension/static/pair.html`, `extension/src/ui/pair.ts`
- Test: `extension/test/identity.test.ts`

- [ ] **Step 1: Write the failing test** (the manifest key must hash to `EXTENSION_ID`)

`extension/test/identity.test.ts`:
```ts
/// <reference types="node" />
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EXTENSION_ID } from "@scraper61/shared";

const manifest = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../static/manifest.json"), "utf8"));

describe("extension identity", () => {
  it("manifest key produces EXTENSION_ID", () => {
    const hex = createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex").slice(0, 32);
    const id = [...hex].map((h) => String.fromCharCode(97 + parseInt(h, 16))).join("");
    expect(id).toBe(EXTENSION_ID);
  });
  it("asks for alarms (keep-alive) and does not expose pair.html to the web", () => {
    expect(manifest.permissions).toContain("alarms");
    expect(manifest.web_accessible_resources).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `npm test -- extension/test/identity.test.ts`
Expected: FAIL (`manifest.key` is undefined).

- [ ] **Step 3: Manifest, pairing page, build entry**

`extension/static/manifest.json`:
```json
{
  "manifest_version": 3,
  "name": "scraper61",
  "version": "0.2.0",
  "description": "Open-source, local-first web scraper.",
  "key": "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAiwleRc0neFG/MwRv58KlNR8EuotLZotIab68CIYeJBbupcs9bGzrvvNH7ZIDS3Nptkxp4pgoTLIk5GpeApZ0QQZn/DgRU4G3L699cuJbtf0ySt022Lwyjs6r4gzk/fShsQCmU5Ru/fTlFOlfz1BVmSpyTHJlEH5LlY9zG0p53lGZjrKhVjMuQMPx0TClArwM+uMfvCcDKsqT6FJAebq20aTcB4izJVaYj4OGbXXgBNy1GSaxwcuXT1QI04VuzxPwxAOhA6CTLsfZGLjka7ICJGRJh6FYS+gtXpCKpoiDX/lGHmGNVHvocs55TyKOsY/XOwrmNYnXSJe7Ajll1+K3gQIDAQAB",
  "minimum_chrome_version": "116",
  "permissions": ["sidePanel", "scripting", "storage", "clipboardWrite", "alarms"],
  "host_permissions": ["<all_urls>"],
  "background": { "service_worker": "sw.js", "type": "module" },
  "side_panel": { "default_path": "sidepanel.html" },
  "action": { "default_title": "scraper61" }
}
```

`extension/static/pair.html`:
```html
<!doctype html>
<html><head><meta charset="utf-8"><title>scraper61 · Pair</title><link rel="stylesheet" href="style.css"></head>
<body><div class="app"><h3>scraper61</h3><p id="out" class="muted">Pairing…</p></div><script type="module" src="pair.js"></script></body></html>
```

`extension/src/ui/pair.ts`:
```ts
// Opened by the daemon for headless mode: pair.html#token=…&port=…&instance=headless.
// Not listed in web_accessible_resources, so ordinary web pages cannot open it.
const p = new URLSearchParams(location.hash.slice(1));
const token = p.get("token") ?? "";
const port = Number(p.get("port")) || undefined;
const instance = p.get("instance") === "headless" ? "headless" : "chrome";
const out = document.getElementById("out")!;

if (!/^[a-f0-9]{64}$/.test(token)) out.textContent = "Missing or invalid pairing token.";
else
  void chrome.storage.local.set({ daemonToken: token, daemonPort: port, instance }).then(() => {
    history.replaceState(null, "", location.pathname); // keep the token out of history
    out.textContent = "Paired with the local scraper61 daemon. You can close this tab.";
  });
```

In `extension/build.mjs` replace
```js
  { ...common, format: "esm", entryPoints: { sw: "src/sw/index.ts", sidepanel: "src/ui/sidepanel/main.tsx", table: "src/ui/table/main.tsx" } },
```
with
```js
  { ...common, format: "esm", entryPoints: { sw: "src/sw/index.ts", sidepanel: "src/ui/sidepanel/main.tsx", table: "src/ui/table/main.tsx", pair: "src/ui/pair.ts" } },
```

- [ ] **Step 4: Verify**

Run: `npm test -- extension/test/identity.test.ts && npm run typecheck && npm run build && ls extension/dist`
Expected: 2 tests pass; `extension/dist` additionally contains `pair.html` and `pair.js`.

- [ ] **Step 5: Commit**

```bash
git add extension/static/manifest.json extension/static/pair.html extension/src/ui/pair.ts extension/build.mjs extension/test/identity.test.ts
git commit -m "feat(ext): fixed extension id, alarms permission, daemon pairing page" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Click-free list detection, next-button detection, CSS fields

**Files:**
- Modify: `extension/src/core/detect.ts`, `extension/src/core/fields.ts`
- Create: `extension/src/core/autodetect.ts`
- Test: `extension/test/autodetect.test.ts`, `extension/test/cssfields.test.ts`

- [ ] **Step 1: Write the failing tests**

`extension/test/autodetect.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import { load } from "./load";
import { detectLists, findNextButton } from "../src/core/autodetect";
import { resolve } from "../src/core/selectors";

describe("detectLists", () => {
  it("ranks the product cards first and skips nav/pagination", () => {
    const lists = detectLists(load("cards.html"));
    expect(lists[0]).toMatchObject({ count: 4, list: { item: "div.col-md-4.product-wrapper" } });
    expect(lists[0].list.fields.map((f) => f.name)).toEqual(expect.arrayContaining(["price", "title", "title_url"]));
    expect(lists[0].sample[0].title).toBe("Asus VivoBook");
    expect(lists.every((l) => !l.list.item.startsWith("li"))).toBe(true);
  });

  it("finds items whose extra classes vary (woo)", () => {
    expect(detectLists(load("woo.html"))[0].count).toBe(8);
  });

  it("returns [] when nothing repeats", () => {
    document.body.innerHTML = "<main><p>one</p></main>";
    expect(detectLists(document)).toEqual([]);
  });
});

describe("findNextButton", () => {
  it("finds rel=next and reports that it navigates", () => {
    const doc = load("cards.html");
    const n = findNextButton(doc)!;
    expect(n.navigates).toBe(true);
    expect(resolve(doc, n.selector, { strict: true })?.getAttribute("rel")).toBe("next");
  });

  it("finds a load-more button that stays on the page", () => {
    document.body.innerHTML = '<div><a href="/a">A</a></div><button class="x">Load more</button>';
    const n = findNextButton(document)!;
    expect(n.navigates).toBe(false);
    expect(n.selector.text).toBe("Load more");
  });

  it("ignores disabled next links and returns null without one", () => {
    document.body.innerHTML = '<a rel="next" class="disabled" href="?p=3">›</a><a href="/x">x</a>';
    expect(findNextButton(document)).toBeNull();
  });
});
```

`extension/test/cssfields.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import { cssFields } from "../src/core/fields";

describe("cssFields", () => {
  it("turns agent-provided CSS fields into Fields (text by default)", () => {
    expect(cssFields([{ name: "price", css: "h4.price" }, { name: "link", css: "a.title", attr: "href" }])).toEqual([
      { name: "price", selector: { candidates: [{ type: "css", value: "h4.price" }] }, attr: "text", type: "text" },
      { name: "link", selector: { candidates: [{ type: "css", value: "a.title" }] }, attr: "href", type: "text" },
    ]);
  });
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `npm test -- extension/test/autodetect.test.ts extension/test/cssfields.test.ts`
Expected: FAIL, `../src/core/autodetect` cannot be resolved and `cssFields` is not exported.

- [ ] **Step 3: Implement**

In `extension/src/core/detect.ts`:
- Change `const isRich =` to `export const isRich =`.
- Add after `itemSignature`:
```ts
/** The list in which el is one item: its parent and the siblings that share el's item signature. */
export function levelAt(el: Element): ListPick | null {
  if (!el.parentElement) return null;
  const item = itemSignature(el);
  return { container: el.parentElement, item, items: itemsOf(el.parentElement, item) };
}
```
- In `findList`, replace
```ts
    const item = itemSignature(cur);
    const items = itemsOf(cur.parentElement, item);
    if (items.length >= 2) levels.push({ container: cur.parentElement, item, items });
```
with
```ts
    const level = levelAt(cur);
    if (level && level.items.length >= 2) levels.push(level);
```

`extension/src/core/autodetect.ts`:
```ts
import type { Row, SelectorSet } from "@scraper61/shared";
import { isRich, levelAt, type ListPick } from "./detect";
import { norm } from "./dom";
import { extractRow, type ConcreteList } from "./extract";
import { autoFields } from "./fields";
import { selectorSetFor } from "./selectors";

export type DetectedList = { list: ConcreteList; count: number; sample: Row[] };
export type NextButton = { selector: SelectorSet; navigates: boolean };

const SKIP_ZONES = "nav,header,footer,aside,form,select,[role=navigation],[role=menu],[role=menubar],.pagination,script,style,noscript,template,svg";
const avgText = (items: Element[]) => items.reduce((n, e) => n + Math.min(norm(e.textContent).length, 300), 0) / items.length;

/**
 * Finds repeating, content-rich sibling groups without a click and ranks them best-first.
 * ponytail: score = count × log2(2 + avg text) × (0.5 + share of items with a link/image); tune on real pages if the wrong list wins.
 */
export function detectLists(doc: Document, max = 5): DetectedList[] {
  const found: { pick: ListPick; score: number }[] = [];
  for (const parent of doc.body.querySelectorAll("*")) {
    if (parent.children.length < 3 || parent.closest(SKIP_ZONES)) continue;
    const tried: string[] = [];
    for (const child of parent.children) {
      if (tried.some((sel) => child.matches(sel))) continue;
      const pick = levelAt(child);
      if (!pick) continue;
      tried.push(pick.item);
      if (pick.items.length < 3 || !isRich(pick.items)) continue;
      const media = pick.items.filter((e) => e.querySelector("a[href],img")).length / pick.items.length;
      found.push({ pick, score: pick.items.length * Math.log2(2 + avgText(pick.items)) * (0.5 + media) });
    }
  }
  found.sort((a, b) => b.score - a.score);
  const chosen: ListPick[] = [];
  for (const { pick } of found) {
    // nested lists (rows inside a chosen grid, or the grid around a chosen row) are the same data
    if (!chosen.some((c) => c.container.contains(pick.container) || pick.container.contains(c.container))) chosen.push(pick);
    if (chosen.length >= max) break;
  }
  return chosen.map((p) => {
    const fields = autoFields(p.items);
    return { list: { container: selectorSetFor(p.container), item: p.item, fields }, count: p.items.length, sample: p.items.slice(0, 3).map((i) => extractRow(i, fields)) };
  });
}

const NEXT_TEXT = /^(next|next page|›|»|>|→|load more|show more|more|sonraki|daha fazla|weiter|suivant|siguiente|avanti|próximo)$/i;

/** The page's next-page / load-more control, if any. navigates = a real link to another URL. */
export function findNextButton(doc: Document): NextButton | null {
  const els = [...doc.querySelectorAll("a,button,[role=button]")].filter((e) => !e.closest('[disabled],[aria-disabled="true"],.disabled'));
  const hit =
    els.find((e) => e.getAttribute("rel") === "next") ??
    els.find((e) => /\bnext\b/i.test(e.getAttribute("aria-label") ?? "")) ??
    els.find((e) => NEXT_TEXT.test(norm(e.textContent)));
  if (!hit) return null;
  const href = hit.getAttribute("href") ?? "";
  return { selector: selectorSetFor(hit, { button: true }), navigates: hit.tagName === "A" && href !== "" && !href.startsWith("#") && !/^javascript:/i.test(href) };
}
```

In `extension/src/core/fields.ts`, change the first import to
```ts
import type { CssField, Field, FieldType } from "@scraper61/shared";
```
and append:
```ts
/** Fields given as plain CSS (MCP agents): relative to the list item, or to the document on detail pages. */
export function cssFields(specs: CssField[]): Field[] {
  return specs.map((s) => ({ name: s.name, selector: { candidates: [{ type: "css", value: s.css }] }, attr: s.attr ?? "text", type: "text" }));
}
```

- [ ] **Step 4: Run tests**

Run: `npm test && npm run typecheck`
Expected: all pass (new: 6 autodetect + 1 cssfields), typecheck 0.

- [ ] **Step 5: Commit**

```bash
git add extension/src/core/detect.ts extension/src/core/autodetect.ts extension/src/core/fields.ts extension/test/autodetect.test.ts extension/test/cssfields.test.ts
git commit -m "feat(core): click-free list detection, next-button detection, css fields" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Content-script commands for detection

**Files:**
- Modify: `extension/src/messages.ts`, `extension/src/content/index.ts`

- [ ] **Step 1: Messages**

In `extension/src/messages.ts`, replace
```ts
  | { cmd: "extractPage"; steps: DetailsStep[] };
```
with
```ts
  | { cmd: "extractPage"; steps: DetailsStep[] }
  | { cmd: "detectLists" }
  | { cmd: "findNext" };
```

- [ ] **Step 2: Handler**

In `extension/src/content/index.ts` add the import
```ts
import { detectLists, findNextButton } from "../core/autodetect";
```
and, inside `switch (m.cmd)` before `case "extractPage":`, add:
```ts
    case "detectLists":
      await waitForContent(document, 8000, 400, 2);
      return { lists: detectLists(document) };
    case "findNext":
      return { next: findNextButton(document) };
```

- [ ] **Step 3: Verify and commit**

Run: `npm run typecheck && npm test`
Expected: exit 0 / all pass.

```bash
git add extension/src/messages.ts extension/src/content/index.ts
git commit -m "feat(content): detectLists and findNext commands" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Service-worker bridge to the daemon

**Files:**
- Create: `extension/src/sw/remote.ts`, `extension/src/sw/bridge.ts`
- Modify: `extension/src/sw/index.ts`

No unit test (chrome.* and WebSocket orchestration); covered by the Task 14 end-to-end test.

- [ ] **Step 1: Remote job runner**

`extension/src/sw/remote.ts`:
```ts
import type { Candidate, DetailsStep, PaginationSpec, RemoteJob, SelectorSet, ToDaemon } from "@scraper61/shared";
import type { DetectedList, NextButton } from "../core/autodetect";
import type { ConcreteList } from "../core/extract";
import { cssFields } from "../core/fields";
import type { Emit } from "../jobs";
import { runDetails } from "./details";
import { runList } from "./list";
import { inject, send, waitLoaded } from "./tabs";

const cssSet = (css: string): SelectorSet => ({ candidates: [{ type: "css", value: css }] });

/** Opens url in a background tab, runs fn with the content script injected, always closes the tab. */
async function withTab<T>(url: string, timeoutMs: number, fn: (tabId: number) => Promise<T>): Promise<T> {
  const tab = await chrome.tabs.create({ url, active: false });
  try {
    await waitLoaded(tab.id!, timeoutMs);
    await inject(tab.id!);
    return await fn(tab.id!);
  } finally {
    await chrome.tabs.remove(tab.id!).catch(() => {});
  }
}

export function detectRemote(url: string): Promise<Candidate[]> {
  return withTab(url, 30000, async (tabId) => {
    const { lists } = await send<{ lists: DetectedList[] }>(tabId, { cmd: "detectLists" });
    return lists.map((l, index) => ({ index, count: l.count, fields: l.list.fields.map((f) => f.name), sample: l.sample }));
  });
}

/** Runs a daemon job with the Phase-1 runners; rows/progress are streamed in batches of ≤50. Throws on failure. */
export async function runRemote(runId: string, job: RemoteJob, out: (m: ToDaemon) => void, signal: AbortSignal): Promise<void> {
  const emit: Emit = {
    async rows(rows, startIdx) {
      for (let k = 0; k < rows.length; k += 50) out({ type: "rows", runId, startIdx: startIdx + k, rows: rows.slice(k, k + 50) });
    },
    progress(done, total, message) {
      out({ type: "progress", runId, done, total, message });
    },
  };
  if (job.mode === "details") {
    const steps: DetailsStep[] = [];
    if (job.fields?.length) steps.push({ kind: "elements", fields: cssFields(job.fields) });
    for (const action of job.actions) steps.push({ kind: "action", action });
    await runDetails({ kind: "details", title: "", url: job.urls[0], urls: job.urls, steps, options: job.options, clean: false }, emit, signal);
    return;
  }
  await withTab(job.url, job.options.timeoutMs, async (tabId) => {
    const { lists } = await send<{ lists: DetectedList[] }>(tabId, { cmd: "detectLists" });
    const found = lists[job.candidate];
    if (!found) throw new Error(`No list #${job.candidate} on ${job.url} (found ${lists.length}). Call detect_lists to see the candidates.`);
    const list: ConcreteList = job.fields?.length ? { ...found.list, fields: cssFields(job.fields) } : found.list;
    const p = job.pagination;
    let pagination: PaginationSpec;
    if (p.method === "auto") {
      const { next } = await send<{ next: NextButton | null }>(tabId, { cmd: "findNext" });
      // no next/load-more control: try infinite scroll (it stops by itself after two scrolls without new rows)
      pagination = next ? { method: next.navigates ? "navigate" : "click_button", next: next.selector, maxPages: p.maxPages } : { method: "scroll", maxPages: p.maxPages };
    } else pagination = { method: p.method, next: p.nextCss ? cssSet(p.nextCss) : undefined, maxPages: p.maxPages };
    await runList({ kind: "list", title: "", url: job.url, tabId, list, pagination, options: job.options, clean: false }, emit, signal);
  });
}
```

- [ ] **Step 2: WebSocket bridge**

`extension/src/sw/bridge.ts`:
```ts
import { DEFAULT_PORT, type ToDaemon, type ToExtension } from "@scraper61/shared";
import { detectRemote, runRemote } from "./remote";

export type BridgeStatus = "unpaired" | "connecting" | "connected" | "unauthorized";

let ws: WebSocket | null = null;
let status: BridgeStatus = "unpaired";
let backoff = 1000;
const runs = new Map<string, AbortController>();
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const bridgeStatus = (): BridgeStatus => status;

/** Connects to the local daemon if paired; safe to call repeatedly (alarm, startup, storage change). */
export async function connectBridge(): Promise<void> {
  if (ws) return;
  const { daemonToken, daemonPort, instance } = await chrome.storage.local.get(["daemonToken", "daemonPort", "instance"]);
  if (typeof daemonToken !== "string" || !daemonToken) {
    status = "unpaired";
    return;
  }
  if (ws) return; // a concurrent call connected while we awaited storage
  status = "connecting";
  const sock = new WebSocket(`ws://127.0.0.1:${Number(daemonPort) || DEFAULT_PORT}/ext`);
  ws = sock;
  const out = (m: ToDaemon) => {
    if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify(m));
  };
  let ping: ReturnType<typeof setInterval> | undefined;
  sock.onopen = () => {
    out({ type: "hello", token: daemonToken, instance: instance === "headless" ? "headless" : "chrome", version: chrome.runtime.getManifest().version });
    ping = setInterval(() => out({ type: "ping" }), 20000); // WebSocket traffic keeps the MV3 worker alive (Chrome 116+)
  };
  sock.onmessage = (e) => void handle(JSON.parse(String(e.data)) as ToExtension, out);
  sock.onclose = (e) => {
    clearInterval(ping);
    if (ws === sock) ws = null;
    for (const ac of runs.values()) ac.abort();
    runs.clear();
    if (e.code === 4401) {
      status = "unauthorized"; // wrong token: wait until a new one is saved
      return;
    }
    status = "connecting";
    setTimeout(() => void connectBridge(), backoff);
    backoff = Math.min(backoff * 2, 30000);
  };
}

/** Token or port changed: drop the socket and connect again (onclose schedules the reconnect). */
export function reconnectBridge(): void {
  backoff = 1000;
  if (ws) ws.close();
  else void connectBridge();
}

async function handle(m: ToExtension, out: (m: ToDaemon) => void): Promise<void> {
  if (m.type === "welcome") {
    status = "connected";
    backoff = 1000;
  } else if (m.type === "cancel") runs.get(m.runId)?.abort();
  else if (m.type === "detect") {
    try {
      out({ type: "reply", reqId: m.reqId, ok: true, result: await detectRemote(m.url) });
    } catch (e) {
      out({ type: "reply", reqId: m.reqId, ok: false, error: errorText(e) });
    }
  } else if (m.type === "run") {
    const ac = new AbortController();
    runs.set(m.runId, ac);
    try {
      await runRemote(m.runId, m.job, out, ac.signal);
      out({ type: "done", runId: m.runId, status: ac.signal.aborted ? "cancelled" : "completed" });
    } catch (e) {
      out({ type: "done", runId: m.runId, status: ac.signal.aborted ? "cancelled" : "failed", error: errorText(e) });
    } finally {
      runs.delete(m.runId);
    }
  }
}
```

- [ ] **Step 3: Wire it into the worker**

In `extension/src/sw/index.ts`:
- add the import `import { bridgeStatus, connectBridge, reconnectBridge } from "./bridge";`
- after the `chrome.sidePanel.setPanelBehavior(...)` line add:
```ts

// Daemon bridge: connect now, retry on an alarm (timers die with the worker), reconnect when the token changes.
void connectBridge();
chrome.alarms.create("scraper61-bridge", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "scraper61-bridge") void connectBridge();
});
chrome.storage.onChanged.addListener((c, area) => {
  if (area === "local" && (c.daemonToken || c.daemonPort)) reconnectBridge();
});
```
- in the `chrome.runtime.onMessage` listener, replace
```ts
  if (m?.type !== "cancelJob") return;
```
with
```ts
  if (m?.type === "bridgeStatus") return void reply({ status: bridgeStatus() });
  if (m?.type !== "cancelJob") return;
```

- [ ] **Step 4: Verify and commit**

Run: `npm run typecheck && npm test && npm run build`
Expected: exit 0 / all pass / build ok.

```bash
git add extension/src/sw/remote.ts extension/src/sw/bridge.ts extension/src/sw/index.ts
git commit -m "feat(sw): daemon bridge — detect and run remote jobs in background tabs" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: DAEMON tab in the side panel

**Files:**
- Create: `extension/src/ui/sidepanel/DaemonView.tsx`
- Modify: `extension/src/ui/sidepanel/App.tsx`

- [ ] **Step 1: View**

`extension/src/ui/sidepanel/DaemonView.tsx`:
```tsx
import { useEffect, useState } from "react";

const TEXT: Record<string, string> = {
  connected: "Connected to the local daemon",
  connecting: "Daemon not reachable — retrying",
  unauthorized: "Token rejected — paste the current token",
  unpaired: "Not paired",
};
const COLOR: Record<string, string> = { connected: "var(--accent)", unauthorized: "var(--danger)" };

export function DaemonView() {
  const [status, setStatus] = useState("unpaired");
  const [token, setToken] = useState("");
  const [port, setPort] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    const tick = () =>
      chrome.runtime
        .sendMessage({ type: "bridgeStatus" })
        .then((r: { status?: string } | undefined) => setStatus(r?.status ?? "unpaired"))
        .catch(() => {});
    tick();
    const i = setInterval(tick, 1500);
    void chrome.storage.local.get("daemonPort").then((s) => setPort(s.daemonPort ? String(s.daemonPort) : ""));
    return () => clearInterval(i);
  }, []);

  async function save() {
    const t = token.trim();
    if (!/^[a-f0-9]{64}$/.test(t)) return setErr("The token is 64 hex characters — run `npx scraper61 token`.");
    const p = port.trim() ? Number(port) : undefined;
    if (p !== undefined && !(Number.isInteger(p) && p > 0 && p < 65536)) return setErr("Port must be 1–65535.");
    setErr("");
    setToken("");
    await chrome.storage.local.set({ daemonToken: t, daemonPort: p, instance: "chrome" });
  }

  return (
    <div className="card">
      <h3>Daemon</h3>
      <div className="row">
        <span style={{ width: 8, height: 8, borderRadius: "50%", display: "inline-block", background: COLOR[status] ?? "var(--muted)" }} />
        {TEXT[status] ?? status}
      </div>
      <p className="muted">
        The daemon lets AI agents (MCP) drive scraper61 in this browser. 1 · Start it with <code>npx scraper61 daemon</code> (MCP clients start it
        automatically). 2 · Run <code>npx scraper61 token</code> and paste the token here.
      </p>
      <input type="password" placeholder="Pairing token" value={token} onChange={(e) => setToken(e.target.value)} />
      <input type="number" placeholder="Port (default 7878)" value={port} onChange={(e) => setPort(e.target.value)} />
      {err && <div className="error">{err}</div>}
      <button className="primary" onClick={() => void save()}>
        Pair
      </button>
      {status !== "unpaired" && <button onClick={() => void chrome.storage.local.remove(["daemonToken"])}>Unpair</button>}
    </div>
  );
}
```

- [ ] **Step 2: App wiring**

In `extension/src/ui/sidepanel/App.tsx`:
- add `import { DaemonView } from "./DaemonView";`
- change `type View = "menu" | "list" | "page" | "running" | "result";` to `type View = "menu" | "list" | "page" | "running" | "result" | "daemon";`
- after `<button onClick={() => openTable()}>DATA</button>` add `<button onClick={() => view !== "running" && setView("daemon")}>DAEMON</button>`
- after `{view === "page" && <PageTool onRun={run} />}` add `{view === "daemon" && <DaemonView />}`

- [ ] **Step 3: Verify and commit**

Run: `npm run typecheck && npm run build`
Expected: exit 0.

```bash
git add extension/src/ui/sidepanel/DaemonView.tsx extension/src/ui/sidepanel/App.tsx
git commit -m "feat(ui): DAEMON tab with pairing status and token entry" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Daemon package scaffold

**Files:**
- Create: `daemon/package.json`, `daemon/tsconfig.json`, `daemon/build.mjs`, `daemon/src/config.ts`, `daemon/src/cli.ts` (placeholder), `vitest.e2e.config.ts`
- Modify: `package.json`, `vitest.config.ts`
- Test: `daemon/test/config.test.ts`

- [ ] **Step 1: Package files**

`daemon/package.json`:
```json
{
  "name": "@scraper61/daemon",
  "version": "0.2.0",
  "private": true,
  "type": "module",
  "bin": { "scraper61": "dist/cli.mjs" },
  "engines": { "node": ">=22.13" },
  "scripts": { "build": "node build.mjs" },
  "dependencies": {
    "@modelcontextprotocol/sdk": "^1.12.0",
    "@scraper61/shared": "*",
    "playwright": "^1.49.1",
    "ws": "^8.18.0",
    "xlsx": "https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz",
    "zod": "^3.24.1"
  }
}
```

`daemon/tsconfig.json`:
```json
{ "extends": "../tsconfig.base.json", "compilerOptions": { "lib": ["ES2023"], "types": ["node"] }, "include": ["src", "test", "e2e"] }
```

`daemon/build.mjs`:
```js
import * as esbuild from "esbuild";

// One file; npm dependencies stay external, the TS workspace package @scraper61/shared is bundled in.
await esbuild.build({
  entryPoints: { cli: "src/cli.ts" },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  external: ["@modelcontextprotocol/sdk", "playwright", "playwright-core", "ws", "xlsx", "zod"],
  logLevel: "info",
});
```

`daemon/src/cli.ts` (placeholder, replaced in Task 12):
```ts
#!/usr/bin/env node
console.error("usage: scraper61 <daemon|mcp|token|stop>");
```

- [ ] **Step 2: Config with a failing test first**

`daemon/test/config.test.ts`:
```ts
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";

afterEach(() => {
  delete process.env.SCRAPER61_HOME;
  delete process.env.SCRAPER61_PORT;
});

describe("loadConfig", () => {
  it("creates a 64-hex token with mode 0600 and keeps it", () => {
    process.env.SCRAPER61_HOME = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    const a = loadConfig();
    expect(a.token).toMatch(/^[a-f0-9]{64}$/);
    expect(statSync(join(a.home, "token")).mode & 0o777).toBe(0o600);
    expect(loadConfig().token).toBe(a.token);
  });

  it("reads the port from SCRAPER61_PORT, default 7878", () => {
    process.env.SCRAPER61_HOME = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    expect(loadConfig().port).toBe(7878);
    process.env.SCRAPER61_PORT = "17999";
    expect(loadConfig().port).toBe(17999);
  });
});
```

`daemon/src/config.ts`:
```ts
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_PORT } from "@scraper61/shared";

export type Config = { home: string; port: number; token: string; extensionDir: string };

/** ~/.scraper61 (override: SCRAPER61_HOME), token file 0600, port (SCRAPER61_PORT), built extension (SCRAPER61_EXTENSION). */
export function loadConfig(): Config {
  const home = process.env.SCRAPER61_HOME ?? join(homedir(), ".scraper61");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const tokenFile = join(home, "token");
  let token = existsSync(tokenFile) ? readFileSync(tokenFile, "utf8").trim() : "";
  if (!/^[a-f0-9]{64}$/.test(token)) {
    token = randomBytes(32).toString("hex");
    writeFileSync(tokenFile, token, { mode: 0o600 });
  }
  const port = Number(process.env.SCRAPER61_PORT) || DEFAULT_PORT;
  // bundled at daemon/dist/cli.mjs → repo/extension/dist
  const extensionDir = process.env.SCRAPER61_EXTENSION ?? fileURLToPath(new URL("../../extension/dist", import.meta.url));
  return { home, port, token, extensionDir };
}
```

- [ ] **Step 3: Root workspace, scripts, test configs**

`package.json` (root): add `"daemon"` to `workspaces`, add `"@types/ws": "^8.5.13"` to devDependencies, and set scripts to:
```json
  "scripts": {
    "test": "vitest run --passWithNoTests",
    "test:e2e": "npm run build && vitest run -c vitest.e2e.config.ts",
    "typecheck": "tsc -p extension/tsconfig.json && tsc -p daemon/tsconfig.json",
    "build": "npm run build -w @scraper61/extension && npm run build -w @scraper61/daemon"
  },
```

`vitest.config.ts`:
```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    environmentOptions: { jsdom: { url: "https://shop.test/laptops" } },
    environmentMatchGlobs: [["daemon/**", "node"]],
    include: ["extension/test/**/*.test.ts", "daemon/test/**/*.test.ts"],
  },
});
```

`vitest.e2e.config.ts`:
```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { environment: "node", include: ["daemon/e2e/**/*.e2e.test.ts"], testTimeout: 180_000, hookTimeout: 120_000, fileParallelism: false },
});
```

- [ ] **Step 4: Install and download the headless browser**

Run: `npm install`
Expected: success; `node_modules/@scraper61/daemon` symlinked.

Run: `npx playwright install chromium`
Expected: downloads Chromium (about 150 MB) into the Playwright cache and prints the install path.

- [ ] **Step 5: Verify and commit**

Run: `npm test && npm run typecheck && npm run build`
Expected: config tests pass with everything else; `daemon/dist/cli.mjs` exists.

```bash
git add package.json package-lock.json vitest.config.ts vitest.e2e.config.ts daemon/package.json daemon/tsconfig.json daemon/build.mjs daemon/src/config.ts daemon/src/cli.ts daemon/test/config.test.ts
git commit -m "chore(daemon): scaffold package, config and test setup" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: SQLite store

**Files:**
- Create: `daemon/src/store.ts`
- Test: `daemon/test/store.test.ts`

- [ ] **Step 1: Write the failing test**

`daemon/test/store.test.ts`:
```ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openStore } from "../src/store";

const file = () => join(mkdtempSync(join(tmpdir(), "s61-store-")), "t.db");

describe("store", () => {
  it("stores rows out of order and pages them by index", () => {
    const s = openStore(file());
    s.createRun("r1", "headless", "{}");
    s.addRows("r1", 2, [{ a: "3" }]);
    s.addRows("r1", 0, [{ a: "1" }, { a: "2" }]);
    expect(s.rows("r1")).toEqual([{ a: "1" }, { a: "2" }, { a: "3" }]);
    expect(s.rows("r1", 1, 1)).toEqual([{ a: "2" }]);
    expect(s.countRows("r1")).toBe(3);
    expect(s.getRun("r1")).toMatchObject({ id: "r1", status: "running", browser: "headless", row_count: 0 });
  });

  it("finishRun records status and row count; replaceRows reindexes", () => {
    const s = openStore(file());
    s.createRun("r2", "chrome", "{}");
    s.addRows("r2", 0, [{ a: "1" }, { a: "2" }]);
    s.replaceRows("r2", [{ b: "x" }]);
    s.finishRun("r2", "completed", null);
    expect(s.rows("r2")).toEqual([{ b: "x" }]);
    expect(s.getRun("r2")).toMatchObject({ status: "completed", row_count: 1, error: null });
    expect(s.getRun("missing")).toBeUndefined();
  });

  it("marks runs left running by a dead daemon as partial or failed", () => {
    const f = file();
    const s = openStore(f);
    s.createRun("a", "headless", "{}");
    s.addRows("a", 0, [{ x: "1" }]);
    s.createRun("b", "headless", "{}");
    s.close();
    const s2 = openStore(f);
    expect(s2.getRun("a")).toMatchObject({ status: "partial", row_count: 1 });
    expect(s2.getRun("b")).toMatchObject({ status: "failed", row_count: 0 });
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `npm test -- daemon/test/store.test.ts`
Expected: FAIL, cannot resolve `../src/store`.

- [ ] **Step 3: Implement**

`daemon/src/store.ts`:
```ts
import { createRequire } from "node:module";
import type { Row } from "@scraper61/shared";

// loaded via require: Vite 5 (vitest 2) doesn't know node:sqlite and strips the "node:" prefix on a static import
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export type RunStatus = "running" | "completed" | "partial" | "failed" | "cancelled";
export type RunRecord = { id: string; status: RunStatus; browser: string; started_at: number; finished_at: number | null; row_count: number; error: string | null; spec: string };

export function openStore(file: string) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, status TEXT NOT NULL, browser TEXT NOT NULL, started_at INTEGER NOT NULL,
      finished_at INTEGER, row_count INTEGER NOT NULL DEFAULT 0, error TEXT, spec TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS rows (run_id TEXT NOT NULL, idx INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (run_id, idx));`);
  // a freshly started daemon owns no live run: anything still "running" was orphaned
  db.prepare(
    `UPDATE runs SET row_count = (SELECT count(*) FROM rows WHERE run_id = runs.id),
       status = CASE WHEN (SELECT count(*) FROM rows WHERE run_id = runs.id) > 0 THEN 'partial' ELSE 'failed' END,
       finished_at = ?, error = coalesce(error, 'daemon restarted during the run') WHERE status = 'running'`,
  ).run(Date.now());

  const insert = db.prepare("INSERT OR REPLACE INTO rows (run_id, idx, data) VALUES (?, ?, ?)");
  const tx = (fn: () => void) => {
    db.exec("BEGIN");
    try {
      fn();
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };
  const countRows = (runId: string) => Number((db.prepare("SELECT count(*) AS n FROM rows WHERE run_id = ?").get(runId) as { n: number }).n);
  const rows = (runId: string, offset = 0, limit = -1): Row[] =>
    (db.prepare("SELECT data FROM rows WHERE run_id = ? ORDER BY idx LIMIT ? OFFSET ?").all(runId, limit, offset) as { data: string }[]).map((r) => JSON.parse(r.data));

  return {
    createRun(id: string, browser: string, spec: string) {
      db.prepare("INSERT INTO runs (id, status, browser, started_at, spec) VALUES (?, 'running', ?, ?, ?)").run(id, browser, Date.now(), spec);
    },
    addRows(runId: string, startIdx: number, batch: Row[]) {
      tx(() => batch.forEach((r, k) => insert.run(runId, startIdx + k, JSON.stringify(r))));
    },
    replaceRows(runId: string, all: Row[]) {
      tx(() => {
        db.prepare("DELETE FROM rows WHERE run_id = ?").run(runId);
        all.forEach((r, k) => insert.run(runId, k, JSON.stringify(r)));
      });
    },
    rows,
    countRows,
    finishRun(id: string, status: RunStatus, error: string | null) {
      db.prepare("UPDATE runs SET status = ?, error = ?, finished_at = ?, row_count = ? WHERE id = ?").run(status, error, Date.now(), countRows(id), id);
    },
    getRun(id: string): RunRecord | undefined {
      return db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as unknown as RunRecord | undefined;
    },
    close: () => db.close(),
  };
}
export type Store = ReturnType<typeof openStore>;
```

- [ ] **Step 4: Run tests and commit**

Run: `npm test -- daemon/test/store.test.ts && npm run typecheck`
Expected: 3 pass; typecheck 0.

```bash
git add daemon/src/store.ts daemon/test/store.test.ts
git commit -m "feat(daemon): SQLite run/row store with orphan recovery" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: Hub — extension connections, requests, run events

**Files:**
- Create: `daemon/src/hub.ts`
- Test: `daemon/test/hub.test.ts`

- [ ] **Step 1: Write the failing test**

`daemon/test/hub.test.ts`:
```ts
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { createHub, type RunEvent } from "../src/hub";

class FakeSock extends EventEmitter {
  sent: { type: string; [k: string]: unknown }[] = [];
  send(d: string) {
    this.sent.push(JSON.parse(d));
  }
  close() {
    this.emit("close");
  }
  reply(m: unknown) {
    this.emit("message", Buffer.from(JSON.stringify(m)));
  }
}
const job = { mode: "list", url: "https://a.test", candidate: 0, pagination: { method: "none" }, options: { concurrency: 1, delayMs: 0, jitterPct: 0, timeoutMs: 1000 } } as const;

describe("hub", () => {
  it("welcomes a connection and answers pings", () => {
    const hub = createHub();
    const s = new FakeSock();
    const c = hub.attach(s, "headless");
    expect(s.sent[0]).toEqual({ type: "welcome", instanceId: c.id });
    s.reply({ type: "ping" });
    expect(s.sent[1]).toEqual({ type: "pong" });
    expect(hub.pick("headless")).toBe(c);
    expect(hub.pick("chrome")).toBeUndefined();
  });

  it("resolves detect from the matching reply and rejects on disconnect", async () => {
    const hub = createHub();
    const s = new FakeSock();
    const c = hub.attach(s, "chrome");
    const p = hub.detect(c, "https://a.test");
    const req = s.sent.find((m) => m.type === "detect")!;
    s.reply({ type: "reply", reqId: req.reqId, ok: true, result: [{ index: 0, count: 3, fields: ["a"], sample: [] }] });
    await expect(p).resolves.toEqual([{ index: 0, count: 3, fields: ["a"], sample: [] }]);
    const p2 = hub.detect(c, "https://b.test");
    s.close();
    await expect(p2).rejects.toThrow(/disconnected/);
  });

  it("routes run events only from the owning connection and fails runs on disconnect", () => {
    const hub = createHub();
    const owner = new FakeSock();
    const other = new FakeSock();
    const c = hub.attach(owner, "headless");
    hub.attach(other, "chrome");
    const got: RunEvent[] = [];
    hub.run(c, "r1", job, (e) => got.push(e));
    expect(owner.sent.at(-1)).toMatchObject({ type: "run", runId: "r1" });
    other.reply({ type: "rows", runId: "r1", startIdx: 0, rows: [{ x: "spoof" }] });
    owner.reply({ type: "rows", runId: "r1", startIdx: 0, rows: [{ x: "1" }] });
    owner.reply({ type: "progress", runId: "r1", done: 1 });
    expect(got).toEqual([{ type: "rows", startIdx: 0, rows: [{ x: "1" }] }, { type: "progress", done: 1 }]);
    expect(hub.busy("headless")).toBe(true);
    owner.close();
    expect(got.at(-1)).toEqual({ type: "done", status: "failed", error: "browser extension disconnected" });
    expect(hub.busy("headless")).toBe(false);
  });

  it("waitFor resolves when a browser attaches and times out otherwise", async () => {
    const hub = createHub();
    const p = hub.waitFor("headless", 1000);
    const c = hub.attach(new FakeSock(), "headless");
    await expect(p).resolves.toBe(c);
    await expect(hub.waitFor("chrome", 20)).rejects.toThrow(/no chrome browser/);
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `npm test -- daemon/test/hub.test.ts`
Expected: FAIL, cannot resolve `../src/hub`.

- [ ] **Step 3: Implement**

`daemon/src/hub.ts`:
```ts
import { randomUUID } from "node:crypto";
import type { Candidate, Instance, RemoteJob, RemoteStatus, Row, ToDaemon, ToExtension } from "@scraper61/shared";

/** The subset of a ws WebSocket the hub needs (lets tests use a fake). */
export type Sock = { send(data: string): void; close(code?: number, reason?: string): void; on(event: string, cb: (...args: any[]) => void): unknown };
export type RunEvent =
  | { type: "rows"; startIdx: number; rows: Row[] }
  | { type: "progress"; done: number; total?: number; message?: string }
  | { type: "done"; status: RemoteStatus; error?: string };
export type HubConn = { id: string; kind: Instance; sock: Sock; runs: Set<string> };

export function createHub() {
  const conns = new Map<string, HubConn>();
  const pending = new Map<string, { conn: string; resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  const listeners = new Map<string, (e: RunEvent) => void>();
  const waiters: { kind: Instance; resolve: (c: HubConn) => void }[] = [];
  const send = (c: HubConn, m: ToExtension) => c.sock.send(JSON.stringify(m));
  const pick = (kind: Instance) => [...conns.values()].find((c) => c.kind === kind);

  function onMessage(conn: HubConn, raw: unknown) {
    let m: ToDaemon;
    try {
      m = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (m.type === "ping") return send(conn, { type: "pong" });
    if (m.type === "reply") {
      const p = pending.get(m.reqId);
      if (!p) return;
      pending.delete(m.reqId);
      clearTimeout(p.timer);
      if (m.ok) p.resolve(m.result);
      else p.reject(new Error(m.error ?? "extension error"));
      return;
    }
    if (m.type === "rows" || m.type === "progress" || m.type === "done") {
      if (!conn.runs.has(m.runId)) return; // only the connection that owns the run may report on it
      const { runId, ...event } = m;
      listeners.get(runId)?.(event as RunEvent);
      if (m.type === "done") {
        conn.runs.delete(runId);
        listeners.delete(runId);
      }
    }
  }

  return {
    attach(sock: Sock, kind: Instance): HubConn {
      const conn: HubConn = { id: randomUUID(), kind, sock, runs: new Set() };
      conns.set(conn.id, conn);
      sock.on("message", (raw: unknown) => onMessage(conn, raw));
      sock.on("close", () => {
        conns.delete(conn.id);
        for (const [id, p] of pending)
          if (p.conn === conn.id) {
            clearTimeout(p.timer);
            pending.delete(id);
            p.reject(new Error("browser extension disconnected"));
          }
        for (const runId of conn.runs) {
          listeners.get(runId)?.({ type: "done", status: "failed", error: "browser extension disconnected" });
          listeners.delete(runId);
        }
        conn.runs.clear();
      });
      send(conn, { type: "welcome", instanceId: conn.id });
      for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i].kind === kind) waiters.splice(i, 1)[0].resolve(conn);
      return conn;
    },
    list: () => [...conns.values()].map((c) => ({ id: c.id, kind: c.kind, runs: c.runs.size })),
    pick,
    busy: (kind: Instance) => [...conns.values()].some((c) => c.kind === kind && c.runs.size > 0),
    waitFor(kind: Instance, timeoutMs: number): Promise<HubConn> {
      const now = pick(kind);
      if (now) return Promise.resolve(now);
      return new Promise((resolve, reject) => {
        const w = {
          kind,
          resolve: (c: HubConn) => {
            clearTimeout(t);
            resolve(c);
          },
        };
        const t = setTimeout(() => {
          waiters.splice(waiters.indexOf(w), 1);
          reject(new Error(`no ${kind} browser connected within ${timeoutMs} ms`));
        }, timeoutMs);
        waiters.push(w);
      });
    },
    detect(conn: HubConn, url: string, timeoutMs = 60000): Promise<Candidate[]> {
      const reqId = randomUUID();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(reqId);
          reject(new Error("detect timed out"));
        }, timeoutMs);
        pending.set(reqId, { conn: conn.id, resolve: resolve as (v: unknown) => void, reject, timer });
        send(conn, { type: "detect", reqId, url });
      });
    },
    run(conn: HubConn, runId: string, job: RemoteJob, on: (e: RunEvent) => void) {
      conn.runs.add(runId);
      listeners.set(runId, on);
      send(conn, { type: "run", runId, job });
    },
    cancel(runId: string) {
      for (const c of conns.values()) if (c.runs.has(runId)) send(c, { type: "cancel", runId });
    },
  };
}
export type Hub = ReturnType<typeof createHub>;
```

- [ ] **Step 4: Run tests and commit**

Run: `npm test -- daemon/test/hub.test.ts && npm run typecheck`
Expected: 4 pass; typecheck 0.

```bash
git add daemon/src/hub.ts daemon/test/hub.test.ts
git commit -m "feat(daemon): hub for extension connections, detect requests and run events" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 10: Export files

**Files:**
- Create: `daemon/src/exportfile.ts`
- Test: `daemon/test/exportfile.test.ts`

- [ ] **Step 1: Write the failing test**

`daemon/test/exportfile.test.ts`:
```ts
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { writeExport } from "../src/exportfile";

const rows = [{ name: "A", price: "=1+1" }, { name: "B", price: "2" }];
const dir = () => mkdtempSync(join(tmpdir(), "s61-exp-"));

describe("writeExport", () => {
  it("csv uses the guarded serialiser", () => {
    const f = writeExport(rows, "csv", join(dir(), "out.csv"));
    expect(readFileSync(f, "utf8")).toBe("﻿name,price\r\nA,'=1+1\r\nB,2");
  });
  it("jsonl and json", () => {
    const d = dir();
    expect(readFileSync(writeExport(rows, "jsonl", join(d, "a.jsonl")), "utf8")).toBe('{"name":"A","price":"=1+1"}\n{"name":"B","price":"2"}\n');
    expect(JSON.parse(readFileSync(writeExport(rows, "json", join(d, "a.json")), "utf8"))).toEqual(rows);
  });
  it("xlsx stores plain strings", () => {
    const wb = XLSX.read(readFileSync(writeExport(rows, "xlsx", join(dir(), "a.xlsx"))));
    expect(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]])).toEqual(rows);
  });
  it("refuses relative paths and creates parent folders", () => {
    expect(() => writeExport(rows, "csv", "out.csv")).toThrow(/absolute/);
    expect(writeExport(rows, "csv", join(dir(), "deep", "x", "o.csv"))).toMatch(/o\.csv$/);
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `npm test -- daemon/test/exportfile.test.ts`
Expected: FAIL, cannot resolve `../src/exportfile`.

- [ ] **Step 3: Implement**

`daemon/src/exportfile.ts`:
```ts
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import * as XLSX from "xlsx";
import { toCSV, toJSON, type Row } from "@scraper61/shared";

export type ExportFormat = "csv" | "json" | "jsonl" | "xlsx";

export function writeExport(rows: Row[], format: ExportFormat, file: string): string {
  if (!isAbsolute(file)) throw new Error("path must be absolute");
  mkdirSync(dirname(file), { recursive: true });
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  if (format === "csv") writeFileSync(file, toCSV(columns, rows));
  else if (format === "json") writeFileSync(file, toJSON(columns, rows));
  else if (format === "jsonl") writeFileSync(file, rows.map((r) => JSON.stringify(r) + "\n").join(""));
  else {
    const ws = XLSX.utils.json_to_sheet(rows.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? ""]))), { header: columns });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "data");
    writeFileSync(file, XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
  }
  return file;
}
```

- [ ] **Step 4: Run tests and commit**

Run: `npm test -- daemon/test/exportfile.test.ts && npm run typecheck`
Expected: 4 pass; typecheck 0.

```bash
git add daemon/src/exportfile.ts daemon/test/exportfile.test.ts
git commit -m "feat(daemon): csv/json/jsonl/xlsx export files" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 11: Tool schemas and API

**Files:**
- Create: `daemon/src/schemas.ts`, `daemon/src/api.ts`
- Test: `daemon/test/api.test.ts`

- [ ] **Step 1: Write the failing test**

`daemon/test/api.test.ts`:
```ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getRun, scrape, toRemoteJob, type Deps } from "../src/api";
import type { Hub, HubConn, RunEvent } from "../src/hub";
import { scrapeArgs } from "../src/schemas";
import { openStore } from "../src/store";

function deps(events: RunEvent[], delayMs = 0): Deps {
  const store = openStore(join(mkdtempSync(join(tmpdir(), "s61-api-")), "t.db"));
  const conn = { id: "c1", kind: "headless" } as HubConn;
  const hub = {
    run: (_c: HubConn, _id: string, _job: unknown, on: (e: RunEvent) => void) => void setTimeout(() => events.forEach(on), delayMs),
    detect: async () => [],
  } as unknown as Hub;
  return { cfg: { home: tmpdir(), port: 0, token: "t", extensionDir: "" }, store, hub, instance: async () => conn };
}

describe("toRemoteJob", () => {
  it("list defaults: candidate 0, no pagination", () => {
    expect(toRemoteJob(scrapeArgs.parse({ url: "https://a.test" }))).toMatchObject({ mode: "list", candidate: 0, pagination: { method: "none" } });
  });
  it("navigate/click_button need next_css", () => {
    expect(() => toRemoteJob(scrapeArgs.parse({ url: "https://a.test", pagination: { method: "navigate" } }))).toThrow(/next_css/);
  });
  it("details default to json_ld unless fields are given", () => {
    expect(toRemoteJob(scrapeArgs.parse({ mode: "details", urls: ["https://a.test/1"] }))).toMatchObject({ mode: "details", actions: ["json_ld"] });
    expect(toRemoteJob(scrapeArgs.parse({ mode: "details", urls: ["https://a.test/1"], fields: [{ name: "t", css: "h1" }] }))).toMatchObject({ actions: [] });
  });
  it("details need urls", () => {
    expect(() => toRemoteJob(scrapeArgs.parse({ mode: "details" }))).toThrow(/urls/);
  });
});

describe("scrape", () => {
  it("stores rows, cleans empty columns and completes", async () => {
    const d = deps([{ type: "rows", startIdx: 0, rows: [{ a: "1", e: "" }, { a: "2", e: "" }] }, { type: "done", status: "completed" }]);
    expect(await scrape(d, { url: "https://a.test" })).toMatchObject({ status: "completed", row_count: 2, columns: ["a"], rows: [{ a: "1" }, { a: "2" }] });
  });

  it("a failure after some rows is partial and keeps the error", async () => {
    const d = deps([{ type: "rows", startIdx: 0, rows: [{ a: "1" }] }, { type: "done", status: "failed", error: "boom" }]);
    expect(await scrape(d, { url: "https://a.test" })).toMatchObject({ status: "partial", row_count: 1, error: "boom" });
  });

  it("returns running after wait_seconds; get_run pages the finished run", async () => {
    const d = deps([{ type: "rows", startIdx: 0, rows: [{ a: "1" }, { a: "2" }, { a: "3" }] }, { type: "done", status: "completed" }], 300);
    const r = await scrape(d, { url: "https://a.test", wait_seconds: 0 });
    expect(r.status).toBe("running");
    await new Promise((res) => setTimeout(res, 400));
    expect(getRun(d, { run_id: r.run_id, offset: 1, limit: 1 })).toMatchObject({ status: "completed", row_count: 3, rows: [{ a: "2" }], next_offset: 2 });
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `npm test -- daemon/test/api.test.ts`
Expected: FAIL, cannot resolve `../src/api`.

- [ ] **Step 3: Schemas**

`daemon/src/schemas.ts`:
```ts
import { z } from "zod";

const browser = z.enum(["auto", "chrome", "headless"]).optional().describe('"chrome" = the user\'s Chrome (logged-in sessions), "headless" = background Chromium, "auto" (default) prefers chrome');
const field = z.object({ name: z.string().min(1), css: z.string().min(1), attr: z.string().min(1).optional().describe('"text" (default), "href", "src" or any attribute') });

export const detectShape = { url: z.string().url(), browser };
export const scrapeShape = {
  mode: z.enum(["list", "details"]).default("list"),
  url: z.string().url().optional().describe("list mode: the page with the list"),
  urls: z.array(z.string().url()).max(5000).optional().describe("details mode: pages to visit"),
  candidate: z.number().int().min(0).optional().describe("list index from detect_lists (default 0 = best)"),
  fields: z.array(field).optional().describe("override auto fields: CSS relative to each list item (list) or to the page (details)"),
  pagination: z
    .object({
      method: z.enum(["none", "auto", "scroll", "navigate", "click_button"]),
      next_css: z.string().optional().describe("CSS of the next/load-more control (navigate, click_button)"),
      max_pages: z.number().int().positive().optional(),
    })
    .optional(),
  actions: z.array(z.enum(["json_ld", "page_metadata", "phone"])).optional().describe("details mode extractors (default json_ld when no fields)"),
  max_items: z.number().int().positive().optional(),
  concurrency: z.number().int().min(1).max(10).optional().describe("details mode: parallel tabs (default 3)"),
  browser,
  clean: z.boolean().optional().describe("drop empty and duplicate columns (default true)"),
  wait_seconds: z.number().int().min(0).max(600).optional().describe("how long to wait before returning (default 120); the run continues"),
};
export const getRunShape = { run_id: z.string().uuid(), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(500).default(100) };
export const exportShape = {
  run_id: z.string().uuid(),
  format: z.enum(["csv", "json", "jsonl", "xlsx"]).default("csv"),
  path: z.string().optional().describe("absolute file path (default ~/.scraper61/exports/<run_id>.<format>)"),
};

export const detectArgs = z.object(detectShape);
export const scrapeArgs = z.object(scrapeShape);
export const getRunArgs = z.object(getRunShape);
export const exportArgs = z.object(exportShape);
export type ScrapeArgs = z.infer<typeof scrapeArgs>;
```

- [ ] **Step 4: API**

`daemon/src/api.ts`:
```ts
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { clean, DEFAULT_OPTIONS, type DetailsAction, type RemoteJob, type RemoteStatus } from "@scraper61/shared";
import type { Config } from "./config";
import { writeExport } from "./exportfile";
import type { Hub, HubConn } from "./hub";
import { detectArgs, exportArgs, getRunArgs, scrapeArgs, type ScrapeArgs } from "./schemas";
import type { Store } from "./store";

export type Deps = { cfg: Config; store: Store; hub: Hub; instance(browser: "auto" | "chrome" | "headless"): Promise<HubConn> };

const progress = new Map<string, { done: number; total?: number; message?: string }>();

export function toRemoteJob(a: ScrapeArgs): RemoteJob {
  const options = { ...DEFAULT_OPTIONS, ...(a.concurrency ? { concurrency: a.concurrency } : {}), ...(a.max_items ? { maxItems: a.max_items } : {}) };
  if (a.mode === "details") {
    const urls = a.urls ?? (a.url ? [a.url] : []);
    if (!urls.length) throw new Error("details mode needs urls (or url)");
    const actions: DetailsAction[] = a.actions ?? (a.fields?.length ? [] : ["json_ld"]);
    return { mode: "details", urls, fields: a.fields, actions, options };
  }
  if (!a.url) throw new Error("list mode needs url");
  const p = a.pagination ?? { method: "none" as const };
  if ((p.method === "navigate" || p.method === "click_button") && !p.next_css)
    throw new Error(`pagination.next_css is required for method "${p.method}" — or use method "auto" to detect the next/load-more control`);
  return { mode: "list", url: a.url, candidate: a.candidate ?? 0, fields: a.fields, pagination: { method: p.method, nextCss: p.next_css, maxPages: p.max_pages }, options };
}

function finish(d: Deps, runId: string, status: RemoteStatus, error: string | undefined, doClean: boolean) {
  const n = d.store.countRows(runId);
  if (doClean && n) d.store.replaceRows(runId, clean(d.store.rows(runId)).rows);
  d.store.finishRun(runId, status === "failed" && n > 0 ? "partial" : status, error ?? null);
}

function view(d: Deps, runId: string, offset: number, limit: number) {
  const r = d.store.getRun(runId);
  if (!r) throw new Error(`unknown run_id ${runId}`);
  const rowCount = r.status === "running" ? d.store.countRows(runId) : r.row_count;
  const rows = d.store.rows(runId, offset, limit);
  return {
    run_id: runId,
    status: r.status,
    browser: r.browser,
    row_count: rowCount,
    error: r.error ?? undefined,
    progress: progress.get(runId),
    columns: [...new Set(rows.flatMap((x) => Object.keys(x)))],
    rows,
    next_offset: offset + rows.length < rowCount ? offset + rows.length : null,
  };
}

export async function detectLists(d: Deps, raw: unknown) {
  const a = detectArgs.parse(raw);
  const conn = await d.instance(a.browser ?? "auto");
  return { url: a.url, browser: conn.kind, candidates: await d.hub.detect(conn, a.url) };
}

export async function scrape(d: Deps, raw: unknown) {
  const a = scrapeArgs.parse(raw);
  const job = toRemoteJob(a);
  const conn = await d.instance(a.browser ?? "auto");
  const runId = randomUUID();
  d.store.createRun(runId, conn.kind, JSON.stringify(a));
  const finished = new Promise<void>((resolve) =>
    d.hub.run(conn, runId, job, (e) => {
      if (e.type === "rows") d.store.addRows(runId, e.startIdx, e.rows);
      else if (e.type === "progress") progress.set(runId, e);
      else {
        finish(d, runId, e.status, e.error, a.clean ?? true);
        progress.delete(runId);
        resolve();
      }
    }),
  );
  await Promise.race([finished, new Promise((r) => setTimeout(r, (a.wait_seconds ?? 120) * 1000).unref())]);
  return view(d, runId, 0, 20);
}

export function getRun(d: Deps, raw: unknown) {
  const a = getRunArgs.parse(raw);
  return view(d, a.run_id, a.offset, a.limit);
}

export function exportRun(d: Deps, raw: unknown) {
  const a = exportArgs.parse(raw);
  if (!d.store.getRun(a.run_id)) throw new Error(`unknown run_id ${a.run_id}`);
  const rows = d.store.rows(a.run_id);
  const path = writeExport(rows, a.format, a.path ?? join(d.cfg.home, "exports", `${a.run_id}.${a.format}`));
  return { run_id: a.run_id, format: a.format, path, rows: rows.length };
}

export const TOOLS: Record<string, (d: Deps, raw: unknown) => unknown> = { detect_lists: detectLists, scrape, get_run: getRun, export_run: exportRun };
```

- [ ] **Step 5: Run tests and commit**

Run: `npm test -- daemon/test/api.test.ts && npm run typecheck`
Expected: 7 pass; typecheck 0.

```bash
git add daemon/src/schemas.ts daemon/src/api.ts daemon/test/api.test.ts
git commit -m "feat(daemon): tool schemas and API (detect, scrape, get_run, export)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 12: Headless browser, HTTP/WS server, daemon wiring, CLI

**Files:**
- Create: `daemon/src/headless.ts`, `daemon/src/server.ts`, `daemon/src/daemon.ts`
- Replace: `daemon/src/cli.ts`

These modules are wiring, so there are no unit tests. Task 14's end-to-end test covers them.

- [ ] **Step 1: Headless launcher**

`daemon/src/headless.ts`:
```ts
import { existsSync } from "node:fs";
import { join } from "node:path";
import { chromium, type BrowserContext } from "playwright";
import { EXTENSION_ID } from "@scraper61/shared";
import type { Config } from "./config";
import type { Hub, HubConn } from "./hub";

/** Chromium with the scraper61 extension, paired via pair.html; closes itself after an idle period. */
export function createHeadless(cfg: Config, hub: Hub) {
  let ctx: BrowserContext | null = null;
  let starting: Promise<HubConn> | null = null;
  let idle: NodeJS.Timeout | undefined;
  const idleMs = Number(process.env.SCRAPER61_HEADLESS_IDLE_MS) || 5 * 60_000;

  function arm() {
    clearTimeout(idle);
    idle = setTimeout(() => (hub.busy("headless") ? arm() : void close()), idleMs);
    idle.unref();
  }

  async function launch(): Promise<HubConn> {
    if (!existsSync(join(cfg.extensionDir, "manifest.json"))) throw new Error(`extension build not found at ${cfg.extensionDir} — run npm run build`);
    ctx = await chromium.launchPersistentContext(join(cfg.home, "headless-profile"), {
      channel: "chromium", // full Chromium in new headless mode: the headless shell cannot load extensions
      headless: true,
      args: [`--disable-extensions-except=${cfg.extensionDir}`, `--load-extension=${cfg.extensionDir}`],
    });
    ctx.on("close", () => (ctx = null));
    const page = await ctx.newPage();
    await page.goto(`chrome-extension://${EXTENSION_ID}/pair.html#token=${cfg.token}&port=${cfg.port}&instance=headless`);
    return hub.waitFor("headless", 30_000);
  }

  async function close() {
    clearTimeout(idle);
    const c = ctx;
    ctx = null;
    await c?.close().catch(() => {});
  }

  return {
    async ensure(): Promise<HubConn> {
      const ready = hub.pick("headless");
      if (!ready) starting ??= (ctx ? hub.waitFor("headless", 30_000) : launch()).finally(() => (starting = null));
      const conn = ready ?? (await starting!);
      arm();
      return conn;
    },
    close,
  };
}
```

- [ ] **Step 2: Server**

`daemon/src/server.ts`:
```ts
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { WebSocketServer } from "ws";
import { z } from "zod";
import { EXTENSION_ID, type ToDaemon } from "@scraper61/shared";
import { TOOLS, type Deps } from "./api";

const MAX_BODY = 10 * 1024 * 1024;

export const errorText = (e: unknown) =>
  e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") : e instanceof Error ? e.message : String(e);

function json(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("request body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** 127.0.0.1 only. HTTP: bearer token. WebSocket /ext: extension origin + token in the first (hello) message. */
export function startServer(d: Deps, onShutdown: () => void): Promise<{ close(): Promise<void> }> {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });

  const server = createServer((req, res) => {
    void (async () => {
      if (req.method === "GET" && req.url === "/health") return json(res, 200, { ok: true, instances: d.hub.list() });
      const m = /^\/api\/([a-z_]+)$/.exec(req.url ?? "");
      if (req.method !== "POST" || !m) return json(res, 404, { error: "not found" });
      if (req.headers.authorization !== `Bearer ${d.cfg.token}`) return json(res, 401, { error: "unauthorized" });
      if (m[1] === "shutdown") {
        json(res, 200, { ok: true });
        return void setImmediate(onShutdown);
      }
      const tool = TOOLS[m[1]];
      if (!tool) return json(res, 404, { error: `unknown tool ${m[1]}` });
      try {
        const raw = await readBody(req);
        json(res, 200, await tool(d, raw ? JSON.parse(raw) : {}));
      } catch (e) {
        json(res, 400, { error: errorText(e) });
      }
    })();
  });

  server.on("upgrade", (req, socket, head) => {
    if (req.url !== "/ext" || req.headers.origin !== `chrome-extension://${EXTENSION_ID}`) return void socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      const timer = setTimeout(() => ws.close(4401, "hello timeout"), 5000);
      ws.once("message", (raw) => {
        clearTimeout(timer);
        let m: ToDaemon | null = null;
        try {
          m = JSON.parse(String(raw));
        } catch {
          // fall through to unauthorized
        }
        if (m?.type !== "hello" || m.token !== d.cfg.token) return ws.close(4401, "unauthorized");
        d.hub.attach(ws, m.instance === "headless" ? "headless" : "chrome");
      });
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", (e: NodeJS.ErrnoException) =>
      reject(e.code === "EADDRINUSE" ? new Error(`port ${d.cfg.port} is in use — is another scraper61 daemon running? (npx scraper61 stop)`) : e),
    );
    server.listen(d.cfg.port, "127.0.0.1", () =>
      resolve({
        close: () =>
          new Promise<void>((done) => {
            for (const c of wss.clients) c.terminate();
            server.close(() => done());
            server.closeAllConnections();
          }),
      }),
    );
  });
}
```

- [ ] **Step 3: Daemon wiring**

`daemon/src/daemon.ts`:
```ts
import { join } from "node:path";
import type { Deps } from "./api";
import type { Config } from "./config";
import { createHeadless } from "./headless";
import { createHub } from "./hub";
import { startServer } from "./server";
import { openStore } from "./store";

const NO_CHROME =
  'No Chrome with the scraper61 extension is connected. Open Chrome → scraper61 side panel → DAEMON and paste the token from `npx scraper61 token`, or use browser: "headless".';

export async function startDaemon(cfg: Config): Promise<{ close(): Promise<void> }> {
  const store = openStore(join(cfg.home, "scraper61.db"));
  const hub = createHub();
  const headless = createHeadless(cfg, hub);
  const deps: Deps = {
    cfg,
    store,
    hub,
    async instance(browser) {
      if (browser !== "headless") {
        const c = hub.pick("chrome");
        if (c) return c;
        if (browser === "chrome") throw new Error(NO_CHROME);
      }
      return headless.ensure();
    },
  };
  let closing: Promise<void> | null = null;
  let server: Awaited<ReturnType<typeof startServer>>;
  const close = () =>
    (closing ??= (async () => {
      await headless.close();
      await server?.close();
      store.close();
    })());
  try {
    server = await startServer(deps, () => void close().then(() => process.exit(0)));
  } catch (e) {
    store.close();
    throw e;
  }
  return { close };
}
```

- [ ] **Step 4: CLI**

`daemon/src/cli.ts`:
```ts
#!/usr/bin/env node
import { loadConfig } from "./config";
import { startDaemon } from "./daemon";
import { runMcp } from "./mcp";

const cmd = process.argv[2];
const cfg = loadConfig();

if (cmd === "daemon") {
  const d = await startDaemon(cfg).catch((e: unknown) => {
    console.error(`scraper61: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
  console.error(`scraper61 daemon listening on http://127.0.0.1:${cfg.port}`);
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => void d.close().finally(() => process.exit(0)));
} else if (cmd === "mcp") {
  await runMcp(cfg);
} else if (cmd === "token") {
  console.log(cfg.token);
} else if (cmd === "stop") {
  const r = await fetch(`http://127.0.0.1:${cfg.port}/api/shutdown`, { method: "POST", headers: { authorization: `Bearer ${cfg.token}` } }).catch(() => null);
  console.error(r?.ok ? "scraper61 daemon stopped" : "scraper61 daemon is not running");
} else {
  console.error("usage: scraper61 <daemon|mcp|token|stop>");
  process.exit(cmd ? 1 : 0);
}
```

This imports `./mcp`, which Task 13 creates. Do Steps 5 and 6 after Task 13 Step 1 if you work strictly in order. Alternatively, create `daemon/src/mcp.ts` now with `export async function runMcp(_: unknown) {}` and replace it in Task 13.

- [ ] **Step 5: Verify**

Run: `npm run typecheck && npm run build && SCRAPER61_HOME=$(mktemp -d) SCRAPER61_PORT=17711 node daemon/dist/cli.mjs token`
Expected: typecheck 0, the build writes `daemon/dist/cli.mjs`, and the last command prints a 64-hex token.

- [ ] **Step 6: Commit**

```bash
git add daemon/src/headless.ts daemon/src/server.ts daemon/src/daemon.ts daemon/src/cli.ts daemon/src/mcp.ts
git commit -m "feat(daemon): headless Chromium, HTTP/WS server, daemon wiring and CLI" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 13: MCP stdio server

**Files:**
- Create/replace: `daemon/src/mcp.ts`

- [ ] **Step 1: Implement**

`daemon/src/mcp.ts`:
```ts
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Config } from "./config";
import { detectShape, exportShape, getRunShape, scrapeShape } from "./schemas";

const healthy = (cfg: Config) =>
  fetch(`http://127.0.0.1:${cfg.port}/health`, { signal: AbortSignal.timeout(1000) })
    .then((r) => r.ok)
    .catch(() => false);

/** Starts `scraper61 daemon` in the background when it is not running (it outlives this MCP session). */
async function ensureDaemon(cfg: Config) {
  if (await healthy(cfg)) return;
  spawn(process.execPath, [fileURLToPath(import.meta.url), "daemon"], { detached: true, stdio: "ignore", env: process.env }).unref();
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 200));
    if (await healthy(cfg)) return;
  }
  throw new Error(`scraper61 daemon did not start on port ${cfg.port}`);
}

export async function runMcp(cfg: Config) {
  const server = new McpServer({ name: "scraper61", version: "0.2.0" });
  const call = async (tool: string, args: unknown) => {
    try {
      await ensureDaemon(cfg);
      const r = await fetch(`http://127.0.0.1:${cfg.port}/api/${tool}`, {
        method: "POST",
        headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
        body: JSON.stringify(args),
      });
      const body = (await r.json()) as { error?: string };
      if (!r.ok) return { isError: true, content: [{ type: "text" as const, text: body.error ?? `HTTP ${r.status}` }] };
      return { content: [{ type: "text" as const, text: JSON.stringify(body, null, 2) }] };
    } catch (e) {
      return { isError: true, content: [{ type: "text" as const, text: e instanceof Error ? e.message : String(e) }] };
    }
  };

  server.tool(
    "detect_lists",
    "Open a page in the browser and find the repeating lists on it (products, search results, table rows…). Returns up to 5 candidates ranked best-first, each with the item count, auto-detected field names and 3 sample rows. Pass a candidate's index to scrape.",
    detectShape,
    (a) => call("detect_lists", a),
  );
  server.tool(
    "scrape",
    'Extract data. mode "list": the list on url (candidate from detect_lists, default 0 = best), optionally across pages — pagination.method "auto" finds a next/load-more control and falls back to infinite scroll. Fields are auto-detected unless you pass fields [{name, css, attr?}] (CSS relative to each item). mode "details": visit urls (e.g. a *_url column of a previous run from get_run) and extract schema.org/JSON-LD (actions ["json_ld"], default), "page_metadata", "phone", and/or fields with page-level CSS. Waits up to wait_seconds (default 120) and returns status, row_count and the first 20 rows; longer runs continue — page them with get_run.',
    scrapeShape,
    (a) => call("scrape", a),
  );
  server.tool("get_run", "Status, progress and a page of rows of a run (offset/limit, limit ≤ 500). next_offset is null on the last page.", getRunShape, (a) => call("get_run", a));
  server.tool(
    "export_run",
    "Write all rows of a run to a file: csv (UTF-8 BOM, formula-safe), json, jsonl or xlsx. Default path ~/.scraper61/exports/<run_id>.<format>; a custom path must be absolute.",
    exportShape,
    (a) => call("export_run", a),
  );

  await server.connect(new StdioServerTransport());
}
```

- [ ] **Step 2: Verify and commit**

Run: `npm run typecheck && npm run build`
Expected: exit 0.

Run (smoke test: the MCP handshake answers tools/list):
```bash
printf '%s\n%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}' '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | SCRAPER61_HOME=$(mktemp -d) node daemon/dist/cli.mjs mcp | head -c 400
```
Expected: JSON-RPC responses; the second one lists `detect_lists`, `scrape`, `get_run`, `export_run`.

```bash
git add daemon/src/mcp.ts
git commit -m "feat(daemon): MCP stdio server forwarding to the daemon API" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 14: End-to-end test (MCP client → daemon → headless Chromium → extension)

**Files:**
- Create: `daemon/e2e/fixtures.ts`, `daemon/e2e/mcp.e2e.test.ts`

- [ ] **Step 1: Offline fixture site**

`daemon/e2e/fixtures.ts`:
```ts
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const card = (i: number) =>
  `<div class="col card-item"><div class="thumb"><img src="/img/${i}.png" alt=""><h4 class="price">$${(100 + i).toFixed(2)}</h4>` +
  `<h4><a class="title" href="/product/${i}">Laptop ${i}</a></h4><p class="description">Model ${i}, 15.6"</p></div></div>`;
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, k) => a + k);
const js = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");
const page = (title: string, body: string, head = "") =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>.card-item{height:400px}</style>${head}</head><body>` +
  `<nav><ul><li><a href="/">Home</a></li><li><a href="/a">A</a></li><li><a href="/b">B</a></li></ul></nav>${body}</body></html>`;

function route(path: string, query: URLSearchParams): string | null {
  if (path === "/list") {
    const n = Math.min(3, Math.max(1, Number(query.get("page")) || 1));
    const next = n < 3 ? `<ul class="pager"><li><a rel="next" href="/list?page=${n + 1}">›</a></li></ul>` : "";
    return page(`List ${n}`, `<div class="grid">${range(4 * n - 3, 4 * n).map(card).join("")}</div>${next}`);
  }
  if (path === "/scroll")
    return page(
      "Scroll",
      `<div class="grid">${range(1, 4).map(card).join("")}</div><script>const more=${js(range(5, 12).map(card))};let busy=false;` +
        `addEventListener("scroll",()=>{if(busy||!more.length)return;if(scrollY+innerHeight<document.documentElement.scrollHeight-2)return;busy=true;` +
        `setTimeout(()=>{const g=document.querySelector(".grid");for(const h of more.splice(0,4))g.insertAdjacentHTML("beforeend",h);busy=false},100)})</script>`,
    );
  if (path === "/more")
    return page(
      "More",
      `<div class="grid">${range(1, 4).map(card).join("")}</div><button class="load">Load more</button><script>const more=${js(range(5, 12).map(card))};` +
        `document.querySelector(".load").addEventListener("click",e=>setTimeout(()=>{const g=document.querySelector(".grid");` +
        `for(const h of more.splice(0,4))g.insertAdjacentHTML("beforeend",h);if(!more.length)e.target.remove()},100))</script>`,
    );
  const m = /^\/product\/(\d+)$/.exec(path);
  if (m) {
    const ld = { "@context": "https://schema.org", "@type": "Product", name: `Laptop ${m[1]}`, offers: { "@type": "Offer", price: String(100 + Number(m[1])), priceCurrency: "USD" } };
    return page(`Laptop ${m[1]}`, `<h1>Laptop ${m[1]}</h1>`, `<script type="application/ld+json">${js(ld)}</script>`);
  }
  return null;
}

export async function fixtureServer(): Promise<{ base: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    const html = route(u.pathname, u.searchParams);
    res.writeHead(html ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
    res.end(html ?? "not found");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(() => r())) };
}
```

- [ ] **Step 2: The test**

`daemon/e2e/mcp.e2e.test.ts`:
```ts
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixtureServer } from "./fixtures";

const CLI = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const home = mkdtempSync(join(tmpdir(), "s61-e2e-"));
const port = 17000 + Math.floor(Math.random() * 2000);
let base = "";
let stopFixtures: () => Promise<void> = async () => {};
const client = new Client({ name: "e2e", version: "0" });

async function call(name: string, args: Record<string, unknown>) {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { text: string }[])[0].text;
  if (r.isError) throw new Error(text);
  return JSON.parse(text);
}

beforeAll(async () => {
  ({ base, close: stopFixtures } = await fixtureServer());
  const env = { ...process.env, SCRAPER61_HOME: home, SCRAPER61_PORT: String(port) } as Record<string, string>;
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, "mcp"], env }));
});

afterAll(async () => {
  const token = readFileSync(join(home, "token"), "utf8").trim();
  await fetch(`http://127.0.0.1:${port}/api/shutdown`, { method: "POST", headers: { authorization: `Bearer ${token}` } }).catch(() => {});
  await client.close();
  await stopFixtures();
});

describe("scraper61 over MCP (headless)", () => {
  let listRun = "";

  it("exposes the four tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["detect_lists", "export_run", "get_run", "scrape"]);
  });

  it("detects the product list", async () => {
    const r = await call("detect_lists", { url: `${base}/list?page=1`, browser: "headless" });
    expect(r.candidates[0]).toMatchObject({ index: 0, count: 4 });
    expect(r.candidates[0].fields).toEqual(expect.arrayContaining(["price", "title", "title_url"]));
  });

  it("follows next-page links with pagination auto", async () => {
    const r = await call("scrape", { url: `${base}/list?page=1`, pagination: { method: "auto" }, browser: "headless" });
    expect(r).toMatchObject({ status: "completed", row_count: 12 });
    listRun = r.run_id;
  });

  it("loads an infinite-scroll list", async () => {
    expect(await call("scrape", { url: `${base}/scroll`, pagination: { method: "scroll" }, browser: "headless" })).toMatchObject({ status: "completed", row_count: 12 });
  });

  it("clicks load more with pagination auto", async () => {
    expect(await call("scrape", { url: `${base}/more`, pagination: { method: "auto" }, browser: "headless" })).toMatchObject({ status: "completed", row_count: 12 });
  });

  it("pages a run with get_run", async () => {
    const r = await call("get_run", { run_id: listRun, offset: 10, limit: 5 });
    expect(r.rows).toHaveLength(2);
    expect(r.next_offset).toBeNull();
  });

  it("extracts detail pages from a previous run's URLs", async () => {
    const urls = (await call("get_run", { run_id: listRun, limit: 500 })).rows.map((r: Record<string, string>) => r.title_url);
    const r = await call("scrape", { mode: "details", urls, concurrency: 3, browser: "headless" });
    expect(r).toMatchObject({ status: "completed", row_count: 12 });
    expect(r.rows[0]).toMatchObject({ type: "Product", currency: "USD" });
  });

  it("exports csv", async () => {
    const r = await call("export_run", { run_id: listRun, format: "csv" });
    expect(readFileSync(r.path, "utf8").trim().split("\r\n")).toHaveLength(13);
  });

  it("explains invalid pagination", async () => {
    await expect(call("scrape", { url: `${base}/list?page=1`, pagination: { method: "navigate" }, browser: "headless" })).rejects.toThrow(/next_css/);
  });
});
```

- [ ] **Step 3: Run**

Run: `npm run test:e2e`
Expected: builds both packages, then 9 passing tests. The first headless call takes a few seconds to launch Chromium and pair.

If a test fails, debug the specific stage before changing anything:
- **Pairing:** `GET http://127.0.0.1:<port>/health` should list a `headless` instance.
- **Detection:** for a detection failure, run the extension unit tests.
- **Pagination:** compare with the Phase-1 parity results.

- [ ] **Step 4: Commit**

```bash
git add daemon/e2e/fixtures.ts daemon/e2e/mcp.e2e.test.ts
git commit -m "test(e2e): MCP client → daemon → headless Chromium with the extension" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 15: The user's Chrome + docs

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Real-Chrome check (manual)**

1. `npm run build`. In Chrome, reload scraper61 at `chrome://extensions` (Load unpacked → `extension/dist`) and confirm the ID is `mmighnkhdbjchimcjjmadacfbkdkehlo`.
2. `node daemon/dist/cli.mjs daemon` in one terminal; `node daemon/dist/cli.mjs token` in another.
3. Side panel → DAEMON → paste token → Pair. Expected: green "Connected to the local daemon"; `curl -s http://127.0.0.1:7878/health` lists a `chrome` instance.
4. Call the API as an agent would:
```bash
TOKEN=$(node daemon/dist/cli.mjs token)
curl -s -X POST http://127.0.0.1:7878/api/scrape -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"url":"https://webscraper.io/test-sites/e-commerce/static/computers/laptops","pagination":{"method":"auto"},"browser":"chrome"}' | head -c 600
```
Expected: `"status": "completed"`, `"row_count": 117`; a background tab opened and closed in Chrome.

- [ ] **Step 2: README — add an "Use from AI agents (MCP)" section after "Use"**

````markdown
## Use from AI agents (MCP)

```bash
npm run build
npx playwright install chromium        # once, for headless mode
claude mcp add scraper61 -- node /absolute/path/to/scraper61/daemon/dist/cli.mjs mcp
```

Tools: `detect_lists`, `scrape` (list + pagination or detail pages), `get_run`, `export_run`. The MCP server starts the daemon (`127.0.0.1:7878`) when needed.

- **headless:** works out of the box (Chromium with the extension, launched by the daemon).
- **your Chrome** (logged-in sites): side panel → DAEMON → paste the token from `node daemon/dist/cli.mjs token`. Then `browser: "chrome"` (or `"auto"`, which prefers it).

`node daemon/dist/cli.mjs stop` stops the daemon. Data lives in `~/.scraper61` (SQLite + exports).
````

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "docs: MCP/daemon usage" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Coverage vs spec §11 phase 2

| Spec item | Task |
|---|---|
| WS/HTTP, token, origin check | 12 (server), 5 (bridge), 2 (fixed ID) |
| SQLite runs/rows | 8 |
| `scraper61 mcp` shim, auto-start daemon | 13 |
| Playwright launcher + pairing | 2 (pair page), 12 (headless) |
| `detect_lists` / `scrape` / `get_run` / `export_run` (file sinks) | 3, 4, 5, 10, 11 |
| Partial runs, orphan recovery | 8, 9, 11 |
| Integration test via MCP client | 14 |
