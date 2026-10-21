# Trust layer M0 + M1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every page row of `details` / `text` / `contacts` says what came out of the page (`_status`, `_error` / `_warning`, `_http_status`, `_final_url`, `_fetched_at`); runs report `quality`, fail when every page failed, and `diff_runs` ignores fetch-time noise. M0 first answers the three PDF questions M3 depends on.

**Architecture:** Status rules are pure functions in `shared/src/status.ts` (`assessRow`, `pageRow`, `pageKind`). The content script reports the page's HTTP status and URL (`pageInfo` command) and the page's own word count next to the main text. The service-worker runners (`details.ts`, `contacts.ts`) stamp rows with `pageRow`. The daemon only aggregates: `store.quality` / `store.allFailed`, read by `finish()` and `view()`.

**Tech Stack:** TypeScript, Chrome MV3 extension, Node daemon with `node:sqlite`, Vitest + jsdom, Playwright (spike, e2e).

**Spec:** [docs/superpowers/specs/2026-10-21-hasat-trust-layer-design.md](../specs/2026-10-21-hasat-trust-layer-design.md) §3, §5 (M0 spikes), §8 (run level, diff), §9.

**Later milestones** (M2 robots, M3 PDF, M4 capture_api, M5 dedup, M6) each get their own plan, written against the code this plan leaves behind.

---

## File map

| File | Change |
|---|---|
| `docs/superpowers/spikes/pdf-spike.mjs` | create — M0 probe script |
| `docs/superpowers/spikes/2026-10-21-pdf-spike.md` | create — M0 findings |
| `shared/src/status.ts` | create — `RowStatus`, `PageInfo`, `PageKind`, `pageKind`, `assessRow`, `pageRow`, `THIN_WORDS` |
| `shared/src/index.ts` | export `./status` |
| `extension/src/core/text.ts` | `mainTextPage` (row + page word count); `mainText` wraps it |
| `extension/src/messages.ts` | `pageInfo` command |
| `extension/src/content/index.ts` | `pageInfo` handler; `extractPage` returns `pageWords` |
| `extension/src/sw/tabs.ts` | `pageInfo(tabId)`, `assertOk(page)` |
| `extension/src/sw/details.ts` | stamp rows with `pageRow` (not for Maps) |
| `extension/src/sw/contacts.ts` | stamp start-page rows with `pageRow` |
| `daemon/src/store.ts` | `quality(runId)`, `allFailed(runId)` |
| `daemon/src/api.ts` | `finish()` fails all-failed runs; `view()` adds `quality` and its hint |
| `daemon/src/diff.ts` | skip `_fetched_at`, `_warning`, `_duplicate_of` |
| `daemon/src/mcp.ts` | `scrape` / `get_run` descriptions mention `_status` and `quality` |
| `skill/SKILL.md`, `README.md` | document `_status` / `quality` |
| tests | `extension/test/status.test.ts` (new), `extension/test/text.test.ts`, `daemon/test/store.test.ts`, `daemon/test/api.test.ts`, `daemon/test/diff.test.ts`, `daemon/e2e/mcp.e2e.test.ts` |

Commands: unit tests `npm test`, one file `npx vitest run <path>`, types `npm run typecheck`, e2e `npm run test:e2e` (builds first; needs `npx playwright install chromium` once).

---

## M0 — PDF spikes

### Task 1: Probe PDF tabs, HTTP status and extension-origin cookies

Answers spec §5's three questions and checks M1's own assumption that `performance` gives a background tab's HTTP status inside a content script (isolated world).

**Files:**
- Create: `docs/superpowers/spikes/pdf-spike.mjs`
- Create: `docs/superpowers/spikes/2026-10-21-pdf-spike.md`

- [ ] **Step 1: Build the extension**

Run: `npm run build`
Expected: exits 0; `extension/dist/manifest.json` exists.

- [ ] **Step 2: Write the probe script**

```js
// Spike for the trust layer (M0): what a PDF tab looks like to Hasat, whether a content script sees a 404's status,
// and whether an extension-origin fetch sends the site's cookies. Run: node docs/superpowers/spikes/pdf-spike.mjs [headed]
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

/** A one-page PDF with a real text layer (Helvetica, one line). */
function pdf(text) {
  const stream = `BT /F1 18 Tf 20 100 Td (${text}) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets = objs.map((o, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const server = createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/doc.pdf") return void res.writeHead(200, { "content-type": "application/pdf" }).end(pdf("Hello PDF"));
  if (u.pathname === "/report") return void res.writeHead(200, { "content-type": "application/pdf" }).end(pdf("No pdf suffix"));
  if (u.pathname === "/set-cookie") return void res.writeHead(200, { "content-type": "text/html", "set-cookie": ["lax=1; Path=/; SameSite=Lax", "strict=1; Path=/; SameSite=Strict"] }).end("<p>cookies set</p>");
  if (u.pathname === "/echo-cookie") return void res.writeHead(200, { "content-type": "text/plain" }).end(req.headers.cookie ?? "(none)");
  if (u.pathname === "/page") return void res.writeHead(200, { "content-type": "text/html" }).end("<p>ok page</p>");
  res.writeHead(404, { "content-type": "text/html" }).end("<p>not found</p>");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const ext = fileURLToPath(new URL("../../../extension/dist", import.meta.url));
const headed = process.argv[2] === "headed";
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "hasat-spike-")), {
  channel: "chromium",
  headless: !headed,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));

/** Opens url in a background tab like Hasat does, waits, then injects a probe the way Hasat's content script runs (isolated world). */
const probe = (url) =>
  sw.evaluate(async (url) => {
    const t = await chrome.tabs.create({ url, active: false });
    await new Promise((r) => setTimeout(r, 4000));
    const tab = await chrome.tabs.get(t.id).catch((e) => ({ status: `gone: ${e.message}` }));
    let inside;
    try {
      const [r] = await chrome.scripting.executeScript({
        target: { tabId: t.id },
        func: () => ({ contentType: document.contentType, href: location.href, responseStatus: performance.getEntriesByType("navigation")[0]?.responseStatus, bodyText: document.body?.innerText.slice(0, 80) }),
      });
      inside = r.result;
    } catch (e) {
      inside = `inject error: ${e.message}`;
    }
    await chrome.tabs.remove(t.id).catch(() => {});
    return { tabStatus: tab.status, tabUrl: tab.url, inside };
  }, url);

const results = {
  mode: headed ? "headed" : "headless",
  "404 page": await probe(`${base}/missing`),
  "200 page": await probe(`${base}/page`),
  "pdf with .pdf": await probe(`${base}/doc.pdf`),
  "pdf without suffix": await probe(`${base}/report`),
};
const page = await ctx.newPage();
await page.goto(`${base}/set-cookie`);
results["extension fetch cookies"] = await sw.evaluate((u) => fetch(u, { credentials: "include" }).then((r) => r.text()), `${base}/echo-cookie`);
results["extension fetch pdf head"] = await sw.evaluate(async (u) => {
  const r = await fetch(u);
  const b = new Uint8Array(await r.arrayBuffer());
  return { contentType: r.headers.get("content-type"), magic: String.fromCharCode(...b.slice(0, 5)) };
}, `${base}/report`);
console.log(JSON.stringify(results, null, 2));
await ctx.close();
server.close();
```

- [ ] **Step 3: Run it headless and headed**

Run: `node docs/superpowers/spikes/pdf-spike.mjs` then `node docs/superpowers/spikes/pdf-spike.mjs headed`
Expected: two JSON reports. Note for each case `tabStatus`, `inside` (an object or `inject error: …`), and the cookie line.

- [ ] **Step 4: Write the findings**

Create `docs/superpowers/spikes/2026-10-21-pdf-spike.md` with the two JSON outputs verbatim and these answers, each one line:

```markdown
# PDF spike (trust layer M0), 2026-10-21

## Answers
1. Content script in a PDF tab (headed = Chrome's viewer): <inject works? document.contentType value?>
2. PDF in headless Chromium: <tab status / url / inject error text>
3. Extension-origin fetch sends cookies: <which of lax / strict arrived>
4. (M1 check) responseStatus in an isolated-world script: <404 page value, 200 page value>

## Consequences for M3 detection
<one line per answer: which signal M3 uses — the `.pdf` suffix, `document.contentType`, the inject/load error, or only the SW fetch sniff>

## Raw output
<headless JSON>
<headed JSON>
```

If answer 4 is not `404` / `200`: stop and report — M1's `_http_status` needs another source (Task 4 `pageInfo`) before going on.

- [ ] **Step 5: Commit**

```bash
git add docs/superpowers/spikes
git commit -m "docs: PDF / HTTP-status / cookie spike for the trust layer (M0)"
```

---

## M1 — Row status

### Task 2: Status rules in shared

**Files:**
- Create: `shared/src/status.ts`
- Modify: `shared/src/index.ts` (export list at the end)
- Test: `extension/test/status.test.ts` (shared code is tested from `extension/test`, like `clean.test.ts`)

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { assessRow, pageKind, pageRow } from "@hasat/shared";

describe("assessRow", () => {
  it("failures keep _error and get a status from it", () => {
    expect(assessRow({ _url: "u", _error: "blocked:recaptcha_v2" }, "text")).toEqual({ _status: "blocked" });
    expect(assessRow({ _url: "u", _error: "HTTP 404" }, "details")).toEqual({ _status: "http_error" });
    expect(assessRow({ _url: "u", _error: "page load timeout" }, "contacts")).toEqual({ _status: "error" });
  });

  it("text: 0 words is empty", () => {
    expect(assessRow({ _url: "u", text: "", word_count: "0" }, "text")).toEqual({ _status: "empty", _warning: "no main text" });
  });

  it("text: thin main text on a page with much more text is partial and says so", () => {
    expect(assessRow({ _url: "u", word_count: "27" }, "text", { pageWords: 1850 })).toEqual({
      _status: "partial",
      _warning: "main text is 27 words but the page shows 1850 — try text.removeNavigation: false, or mode details with CSS fields",
    });
  });

  it("text: thin main text on a thin page is partial with the other warning", () => {
    expect(assessRow({ _url: "u", word_count: "27" }, "text", { pageWords: 40 })).toEqual({
      _status: "partial",
      _warning: "the page shows little text (paywall, consent wall or content loaded later?)",
    });
  });

  it("text: 100 words or more is ok", () => {
    expect(assessRow({ _url: "u", word_count: "100" }, "text", { pageWords: 5000 })).toEqual({ _status: "ok" });
  });

  it("details: no non-_ field filled is empty; any value is ok", () => {
    expect(assessRow({ _url: "u", name: " ", price: "" }, "details")).toMatchObject({ _status: "empty", _warning: expect.stringMatching(/page_metadata/) });
    expect(assessRow({ _url: "u", name: "Laptop" }, "details")).toEqual({ _status: "ok" });
  });

  it("contacts: no emails is a valid result", () => {
    expect(assessRow({ _url: "u", emails: "" }, "contacts")).toEqual({ _status: "ok" });
  });
});

describe("pageRow", () => {
  it("adds status, http status, final url and fetch time after the data", () => {
    const r = pageRow({ _url: "http://a/x", word_count: "120" }, "text", { httpStatus: 200, finalUrl: "https://a/x", pageWords: 130 }, "2026-10-21T10:00:00.000Z");
    expect(r).toEqual({ _url: "http://a/x", word_count: "120", _status: "ok", _http_status: "200", _final_url: "https://a/x", _fetched_at: "2026-10-21T10:00:00.000Z" });
  });

  it("leaves out what is unknown", () => {
    expect(pageRow({ _url: "u", _error: "boom" }, "details", {}, "t")).toEqual({ _url: "u", _error: "boom", _status: "error", _fetched_at: "t" });
  });
});

describe("pageKind", () => {
  it("text step → text, Maps → none, anything else → details", () => {
    expect(pageKind([{ kind: "text", options: { cleanText: true, removeAds: true, removeNavigation: true, includeMetadata: true } }])).toBe("text");
    expect(pageKind([{ kind: "action", action: "google_maps" }])).toBeNull();
    expect(pageKind([{ kind: "action", action: "json_ld" }])).toBe("details");
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run extension/test/status.test.ts`
Expected: FAIL — `assessRow` is not exported from `@hasat/shared`.

- [ ] **Step 3: Write `shared/src/status.ts`**

```ts
import type { DetailsStep, Row } from "./index";

/** What came out of one visited page (modes details, text, contacts). */
export type RowStatus = "ok" | "partial" | "empty" | "http_error" | "blocked" | "robots_disallowed" | "unsupported_format" | "error";
/** What the content script saw of the page besides its row. */
export type PageInfo = { httpStatus?: number; finalUrl?: string; pageWords?: number };
export type PageKind = "text" | "details" | "contacts";

// ponytail: heuristic thresholds from one research session (a 27-word article); tune them on real pages
export const THIN_WORDS = 100;
const muchMore = (main: number, page: number) => page >= 3 * main + 200;

/** Maps place rows keep their fixed columns (null); a text step makes a text row; anything else is a details row. */
export function pageKind(steps: DetailsStep[]): PageKind | null {
  if (steps.some((s) => s.kind === "action" && s.action === "google_maps")) return null;
  return steps.some((s) => s.kind === "text") ? "text" : "details";
}

/** _status of a page row, with _warning when content came but is suspect. A failed row keeps its _error. */
export function assessRow(row: Row, kind: PageKind, page: PageInfo = {}): Row {
  const err = row._error;
  if (err) return { _status: err.startsWith("blocked:") ? "blocked" : /^HTTP \d{3}$/.test(err) ? "http_error" : "error" };
  if (kind === "text") {
    const words = Number(row.word_count) || 0;
    if (!words) return { _status: "empty", _warning: "no main text" };
    if (words >= THIN_WORDS) return { _status: "ok" };
    const shown = page.pageWords ?? words;
    return {
      _status: "partial",
      _warning: muchMore(words, shown)
        ? `main text is ${words} words but the page shows ${shown} — try text.removeNavigation: false, or mode details with CSS fields`
        : "the page shows little text (paywall, consent wall or content loaded later?)",
    };
  }
  if (kind === "details" && !Object.entries(row).some(([k, v]) => !k.startsWith("_") && v.trim()))
    return { _status: "empty", _warning: "nothing found on the page — try actions json_ld, page_metadata, phone, or CSS fields" };
  return { _status: "ok" };
}

/** The row stamped for the run: its data, then _status (+ _warning), _http_status and _final_url when known, _fetched_at. */
export function pageRow(row: Row, kind: PageKind, page: PageInfo, fetchedAt: string): Row {
  const out: Row = { ...row, ...assessRow(row, kind, page) };
  if (page.httpStatus) out._http_status = String(page.httpStatus);
  if (page.finalUrl) out._final_url = page.finalUrl;
  out._fetched_at = fetchedAt;
  return out;
}
```

- [ ] **Step 4: Export it**

In `shared/src/index.ts`, after `export * from "./recipe";` add:

```ts
export * from "./status";
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx vitest run extension/test/status.test.ts`
Expected: PASS, 10 tests.

- [ ] **Step 6: Commit**

```bash
git add shared/src/status.ts shared/src/index.ts extension/test/status.test.ts
git commit -m "feat(shared): page row status rules (assessRow, pageRow, pageKind)"
```

### Task 3: The page's own word count next to the main text

`assessRow` needs the page's visible word count to tell "the extractor picked a small block" from "the page itself is thin".

**Files:**
- Modify: `extension/src/core/text.ts:33-66` (`mainText`)
- Test: `extension/test/text.test.ts`

- [ ] **Step 1: Write the failing test** (append inside `describe("mainText", …)`)

```ts
  it("mainTextPage also counts the words the whole page shows (after scripts, navigation and ads are removed)", () => {
    const para = "<p>A paragraph of the article that is long enough to count as real content here.</p>";
    // links are not paragraphs, so the story stays the main block while the page shows 320 more words
    const links = '<a href="/x">another story link here</a> '.repeat(80);
    const doc = parse(`<body><nav>Home Blog</nav><div class="story">${para}</div><div class="more">${links}</div><script>var x</script></body>`);
    const { row, pageWords } = mainTextPage(doc, DEFAULT_TEXT);
    expect(row.word_count).toBe("15");
    expect(pageWords).toBeGreaterThan(300);
    expect(mainText(doc, DEFAULT_TEXT)).toEqual(row);
  });
```

and change the import line to:

```ts
import { mainText, mainTextPage } from "../src/core/text";
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run extension/test/text.test.ts`
Expected: FAIL — `mainTextPage` is not exported.

- [ ] **Step 3: Implement**

In `extension/src/core/text.ts`, replace the doc comment + signature + body of `mainText` (lines 27–66) with:

```ts
const countWords = (s: string) => s.split(/\s+/).filter(Boolean).length;

/**
 * mode "text": the page's main content as text (readability-style: the densest paragraph container of the page with
 * scripts, navigation and ad-like blocks removed), its word count and (includeMetadata) the page metadata; pageWords =
 * the words of the whole cleaned page, so a thin main text can be told from a thin page.
 * ponytail: a scoring heuristic, not Mozilla Readability; set removeNavigation false when a page keeps its text in <header>/<aside>.
 */
export function mainTextPage(doc: Document, o: TextOptions): { row: Row; pageWords: number } {
```

keep every line of the old body up to and including `const main = mainElement(body);`, then insert right after it:

```ts
  const pageWords = countWords(visibleText(body));
```

and replace the last two lines of the body (`const words = …` and `return { … }`) with:

```ts
  const row = { ...(o.includeMetadata ? pageMetadata(doc) : { title: doc.title.trim() }), text, word_count: String(countWords(text)) };
  return { row, pageWords };
}

export const mainText = (doc: Document, o: TextOptions): Row => mainTextPage(doc, o).row;
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run extension/test/text.test.ts`
Expected: PASS (all old tests too — `mainText` returns the same row).

- [ ] **Step 5: Commit**

```bash
git add extension/src/core/text.ts extension/test/text.test.ts
git commit -m "feat(ext): mainTextPage counts the words of the whole page too"
```

### Task 4: `pageInfo` command and `extractPage` page words

**Files:**
- Modify: `extension/src/messages.ts:6-22` (`ContentMsg`)
- Modify: `extension/src/content/index.ts:13` (import), `:60-72` (`extractPage`), `handle()` switch
- Modify: `extension/src/sw/tabs.ts` (append two helpers)

No unit test: `performance` navigation entries do not exist in jsdom; Task 1 checked the browser behaviour and Task 9's e2e covers it.

- [ ] **Step 1: Add the command type**

In `extension/src/messages.ts`, add a member to the `ContentMsg` union after `| { cmd: "extractPage"; steps: DetailsStep[] }`:

```ts
  | { cmd: "pageInfo" }
```

- [ ] **Step 2: Content script**

In `extension/src/content/index.ts`:

replace `import { mainText } from "../core/text";` with

```ts
import { mainTextPage } from "../core/text";
```

add `PageInfo` to the `@hasat/shared` type import on line 1:

```ts
import type { DetailsStep, PageInfo, Row } from "@hasat/shared";
```

replace the whole `extractPage` function with:

```ts
async function extractPage(steps: DetailsStep[]): Promise<{ row: Row; pageWords?: number }> {
  for (const s of steps) if (s.kind === "elements") checkCss(s.fields); // fail fast, before waiting for the page
  await waitForContent(document, 8000, 400, 2);
  const row: Row = {};
  let pageWords: number | undefined;
  for (const s of steps) {
    if (s.kind === "elements") Object.assign(row, extractRow(document, s.fields));
    else if (s.kind === "text") {
      const t = mainTextPage(document, s.options);
      Object.assign(row, t.row);
      pageWords = t.pageWords;
    } else if (s.action === "json_ld") Object.assign(row, automaticExtract(document));
    else if (s.action === "page_metadata") Object.assign(row, pageMetadata(document));
    else if (s.action === "google_maps") Object.assign(row, mapsPlace(document));
    else Object.assign(row, phones(document));
  }
  return { row, pageWords };
}

/** The document's HTTP status (Chrome ≥ 109; absent for pages served from cache without one) and URL after redirects. */
function pageInfo(): PageInfo {
  const nav = performance.getEntriesByType("navigation")[0] as (PerformanceNavigationTiming & { responseStatus?: number }) | undefined;
  return { httpStatus: nav?.responseStatus || undefined, finalUrl: location.href };
}
```

in `handle()`, replace

```ts
    case "extractPage":
      return { row: await extractPage(m.steps) };
```

with

```ts
    case "extractPage":
      return extractPage(m.steps);
    case "pageInfo":
      return pageInfo();
```

- [ ] **Step 3: Service-worker helpers**

Append to `extension/src/sw/tabs.ts` (and add `import type { PageInfo } from "@hasat/shared";` at the top):

```ts
/** The loaded page's HTTP status and URL after redirects, from its content script. */
export const pageInfo = (tabId: number) => send<PageInfo>(tabId, { cmd: "pageInfo" });

/** An HTTP error status fails the page: its body is an error page, not content. */
export function assertOk(page: PageInfo): void {
  if ((page.httpStatus ?? 0) >= 400) throw new Error(`HTTP ${page.httpStatus}`);
}
```

- [ ] **Step 4: Typecheck**

Run: `npm run typecheck`
Expected: clean. (`details.ts` still reads `.row` of the `extractPage` answer, which is still there; Task 5 starts using `pageWords`.)

- [ ] **Step 5: Commit**

```bash
git add extension/src/messages.ts extension/src/content/index.ts extension/src/sw/tabs.ts
git commit -m "feat(ext): pageInfo command (HTTP status, final URL); extractPage returns the page's word count"
```

### Task 5: Stamp details / text rows

**Files:**
- Modify: `extension/src/sw/details.ts` (whole file)

- [ ] **Step 1: Replace `extension/src/sw/details.ts`**

```ts
import { pageKind, pageRow, type PageInfo, type Row } from "@hasat/shared";
import { jitter, pool, sleep } from "../core/pool";
import type { DetailsJob, Emit } from "../jobs";
import { assertHttp, assertOk, inject, laneTabs, pageInfo, send } from "./tabs";
import { clearBlockers, unblockerPolicy } from "./unblock";

/**
 * One background tab per worker; a failed URL becomes a row with _error instead of failing the run. Rows of details and
 * text runs are stamped with _status, _http_status, _final_url and _fetched_at (Maps place rows are not).
 */
export async function runDetails(job: DetailsJob, emit: Emit, signal: AbortSignal): Promise<void> {
  const o = job.options;
  const kind = pageKind(job.steps);
  const tabs = laneTabs(o.timeoutMs);
  const policy = await unblockerPolicy(job.unblocker);
  let done = 0;
  try {
    await pool(
      job.urls,
      o.concurrency,
      async (url, i, w) => {
        let row: Row;
        let page: PageInfo = {};
        let pageWords: number | undefined;
        try {
          assertHttp(url); // whoever built the list, never chrome:, file:, javascript:… in the user's Chrome
          const tabId = await tabs.load(w, url);
          await inject(tabId);
          await clearBlockers(tabId, policy, signal); // first: a Cloudflare challenge answers 403 until it passes
          page = await pageInfo(tabId);
          assertOk(page);
          const r = await send<{ row: Row; pageWords?: number }>(tabId, { cmd: "extractPage", steps: job.steps });
          row = { _url: url, ...r.row };
          pageWords = r.pageWords;
        } catch (e) {
          await tabs.reset(w); // whatever the error was, a closed tab must be recreated for the next URL in this lane
          row = { _url: url, _error: e instanceof Error ? e.message : String(e) };
        }
        await emit.rows([kind ? pageRow(row, kind, { ...page, pageWords }, new Date().toISOString()) : row], i);
        emit.progress(++done, job.urls.length, url);
        if (!signal.aborted) await sleep(jitter(Math.min(o.delayMs, 10000), o.jitterPct));
      },
      signal,
    );
  } finally {
    await tabs.close();
  }
}
```

- [ ] **Step 2: Typecheck and unit tests**

Run: `npm run typecheck && npm test`
Expected: typecheck clean; all unit tests pass (`remote.test.ts` mocks `runDetails`).

- [ ] **Step 3: Commit**

```bash
git add extension/src/sw/details.ts
git commit -m "feat(ext): details and text rows carry _status, _http_status, _final_url, _fetched_at"
```

### Task 6: Stamp contacts start-page rows

**Files:**
- Modify: `extension/src/sw/contacts.ts:1-7` (imports), `:31-62` (lane body)

- [ ] **Step 1: Imports**

Replace the first import line and the `./tabs` import with:

```ts
import { pageRow, type PageInfo, type RemoteJob, type Row } from "@hasat/shared";
```

```ts
import { assertHttp, assertOk, inject, laneTabs, pageInfo, send } from "./tabs";
```

- [ ] **Step 2: Lane body**

Replace the `visit` function and the `let row: Row; try { … } catch { … }` block (from `const visit = async` to the end of the `catch`) with:

```ts
        let page: PageInfo = {};
        const visit = async (url: string, start = false): Promise<string[]> => {
          const tabId = await tabs.load(w, url);
          await inject(tabId);
          await clearBlockers(tabId, policy, signal);
          if (start) {
            page = await pageInfo(tabId);
            assertOk(page); // a sub-page's status is not checked: it only adds emails and links
          }
          const { emails, social, links } = await send<PageContacts>(tabId, { cmd: "contacts", options: c });
          pages.push({ emails, social });
          return links;
        };
        let row: Row;
        try {
          const seen = new Set([new URL(start).href.replace(/#.*$/, "")]);
          let frontier = subPages(await visit(start, true), start, c, seen, skip);
          for (let depth = 1; depth <= c.maxDepth && frontier.length && !signal.aborted; depth++) {
            const next: string[] = [];
            for (const url of frontier) {
              if (signal.aborted || pages.length >= MAX_PAGES) break;
              await pause();
              const links = await visit(url).catch(async () => (await tabs.reset(w), []));
              if (depth < c.maxDepth) next.push(...subPages(links, start, c, seen, skip));
            }
            frontier = next;
          }
          row = contactsRow(start, pages, c);
        } catch (e) {
          await tabs.reset(w);
          row = { _url: start, _error: e instanceof Error ? e.message : String(e) };
        }
        row = pageRow(row, "contacts", page, new Date().toISOString());
```

(the lines after it — `await emit.rows([row], i);` … — stay.)

- [ ] **Step 3: Typecheck and unit tests**

Run: `npm run typecheck && npx vitest run extension/test/contacts.test.ts`
Expected: clean; PASS (that file tests `core/contacts`, not the runner).

- [ ] **Step 4: Commit**

```bash
git add extension/src/sw/contacts.ts
git commit -m "feat(ext): contacts rows carry _status and the start page's HTTP status and final URL"
```

### Task 7: Daemon — quality, all-failed runs, hint

**Files:**
- Modify: `daemon/src/store.ts` (two methods in the returned object, after `countRows,`)
- Modify: `daemon/src/api.ts:85-89` (`finish`), `view()`
- Test: `daemon/test/store.test.ts`, `daemon/test/api.test.ts`

- [ ] **Step 1: Write the failing store test** (append inside `describe("store", …)`)

```ts
  it("quality counts rows per _status; allFailed returns the first error only when every row failed", () => {
    const s = openStore(file());
    s.createRun("q", "headless", "{}");
    s.addRows("q", 0, [{ _url: "a", _status: "ok" }, { _url: "b", _status: "partial", _warning: "w" }, { _url: "c", _status: "ok" }]);
    expect(s.quality("q")).toEqual({ ok: 2, partial: 1 });
    expect(s.allFailed("q")).toBeUndefined();
    s.createRun("f", "headless", "{}");
    s.addRows("f", 0, [{ _url: "a", _error: "HTTP 404", _status: "http_error" }, { _url: "b", _error: "boom", _status: "error" }]);
    expect(s.allFailed("f")).toBe("HTTP 404");
    s.createRun("l", "headless", "{}");
    s.addRows("l", 0, [{ title: "x" }]);
    expect(s.quality("l")).toEqual({});
    s.createRun("e", "headless", "{}");
    expect(s.allFailed("e")).toBeUndefined();
  });
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run daemon/test/store.test.ts`
Expected: FAIL — `s.quality is not a function`.

- [ ] **Step 3: Implement in `daemon/src/store.ts`** (after `countRows,` in the returned object)

```ts
    /** Rows per _status (page-visiting modes); {} when the run's rows have none (list, api, shopify, maps, older runs). */
    quality(runId: string): Record<string, number> {
      const rs = db
        .prepare("SELECT json_extract(data, '$._status') AS s, count(*) AS n FROM rows WHERE run_id = ? GROUP BY s HAVING s IS NOT NULL")
        .all(runId) as { s: string; n: number }[];
      return Object.fromEntries(rs.map((r) => [r.s, Number(r.n)]));
    },
    /** The first row's _error when the run has rows and every one of them failed, else undefined. */
    allFailed(runId: string): string | undefined {
      const ok = Number((db.prepare("SELECT count(*) AS n FROM rows WHERE run_id = ? AND json_extract(data, '$._error') IS NULL").get(runId) as { n: number }).n);
      if (ok || !countRows(runId)) return undefined;
      return (db.prepare("SELECT json_extract(data, '$._error') AS e FROM rows WHERE run_id = ? ORDER BY idx LIMIT 1").get(runId) as { e: string }).e;
    },
```

- [ ] **Step 4: Run the store test to verify it passes**

Run: `npx vitest run daemon/test/store.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing api tests** (append inside the `describe` that holds "a list run that finishes empty hints at detect_lists" in `daemon/test/api.test.ts`)

```ts
  it("a run whose every page failed is failed, with the first page's error", async () => {
    const rows = [{ _url: "a", _error: "HTTP 404", _status: "http_error" }, { _url: "b", _error: "boom", _status: "error" }];
    const r = await scrape(deps([{ type: "rows", startIdx: 0, rows }, { type: "done", status: "completed" }]), { mode: "text", urls: ["https://a.test/a", "https://a.test/b"] });
    expect(r).toMatchObject({ status: "failed", error: "HTTP 404", quality: { http_error: 1, error: 1 } });
  });

  it("quality counts statuses and the hint points at the pages that are not ok", async () => {
    const rows = [{ _url: "a", _status: "ok" }, { _url: "b", _status: "partial", _warning: "w" }, { _url: "c", _error: "HTTP 500", _status: "http_error" }];
    const r = await scrape(deps([{ type: "rows", startIdx: 0, rows }, { type: "done", status: "completed" }]), { mode: "text", urls: ["https://a.test/a"] });
    expect(r).toMatchObject({ status: "completed", quality: { ok: 1, partial: 1, http_error: 1 }, hint: expect.stringMatching(/^2 of 3 pages/) });
  });

  it("runs without _status have no quality and no quality hint", async () => {
    const r = await scrape(deps([{ type: "rows", startIdx: 0, rows: [{ a: "1" }] }, { type: "done", status: "completed" }]), { url: "https://a.test" });
    expect(r.quality).toBeUndefined();
    expect(r.hint).toBeUndefined();
  });
```

- [ ] **Step 6: Run them to verify they fail**

Run: `npx vitest run daemon/test/api.test.ts`
Expected: the first two new tests FAIL (`status: "completed"`, no `quality`); the third passes.

- [ ] **Step 7: Implement in `daemon/src/api.ts`**

Replace `finish`:

```ts
function finish(d: Deps, runId: string, status: RemoteStatus, error: string | undefined, cleaning: Partial<CleanOptions> | false | undefined) {
  const n = d.store.countRows(runId);
  const allFailed = status === "completed" ? d.store.allFailed(runId) : undefined; // every page has _error: nothing was extracted
  if (cleaning !== false && n) d.store.replaceRows(runId, clean(d.store.rows(runId), { ...clean.defaults, ...cleaning }).rows);
  if (allFailed !== undefined) d.store.finishRun(runId, "failed", allFailed);
  else d.store.finishRun(runId, status === "failed" && n > 0 ? "partial" : status, error ?? null);
}
```

In `view()`, after `const empty = …;` add:

```ts
  const quality = d.store.quality(runId);
  const pages = Object.values(quality).reduce((a, b) => a + b, 0);
  const notOk = pages - (quality.ok ?? 0);
```

and in its returned object replace `hint: empty ? HINTS[s.mode] : undefined,` with:

```ts
    quality: pages ? quality : undefined,
    hint: empty
      ? HINTS[s.mode]
      : notOk
        ? `${notOk} of ${pages} pages did not come out fully (partial, empty or failed) — see quality and the _warning / _error columns`
        : undefined,
```

- [ ] **Step 8: Run the daemon tests**

Run: `npx vitest run daemon/test`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add daemon/src/store.ts daemon/src/api.ts daemon/test/store.test.ts daemon/test/api.test.ts
git commit -m "feat(daemon): run quality by _status; a run whose every page failed is failed"
```

### Task 8: diff_runs ignores fetch-time columns

**Files:**
- Modify: `daemon/src/diff.ts:15` (`colsOf`)
- Test: `daemon/test/diff.test.ts`

- [ ] **Step 1: Write the failing test** (append inside `describe("diffRows", …)`)

```ts
  it("fetch time, warnings and duplicate marks are not changes; _status is", () => {
    const a: Row[] = [{ _url: "1", text: "t", _status: "ok", _fetched_at: "2026-10-20T00:00:00Z" }, { _url: "2", text: "x", _status: "partial", _warning: "27 words" }];
    const b: Row[] = [{ _url: "1", text: "t", _status: "ok", _fetched_at: "2026-10-21T00:00:00Z" }, { _url: "2", text: "", _status: "empty", _warning: "no main text", _duplicate_of: "1" }];
    expect(diffRows(a, b, "_url")).toEqual({
      added: [],
      removed: [],
      changed: [{ key: "2", changes: { text: { from: "x", to: "" }, _status: { from: "partial", to: "empty" } } }],
      unkeyed: 0,
      columns: { added: [], removed: [] },
    });
  });
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run daemon/test/diff.test.ts`
Expected: FAIL — `_fetched_at` and `_warning` show up as changes, `_duplicate_of` as an added column.

- [ ] **Step 3: Implement**

In `daemon/src/diff.ts`, above `export function diffRows` add:

```ts
/** Columns that differ on every fetch without the page changing. */
const VOLATILE = new Set(["_fetched_at", "_warning", "_duplicate_of"]);
```

and replace the `colsOf` line with:

```ts
  const colsOf = (rows: Row[]) => new Set(rows.flatMap((r) => Object.keys(r)).filter((c) => !VOLATILE.has(c)));
```

(changes are only compared for columns in both sets, so this covers both the changes and the column report.) Add to the function's doc comment: `Fetch-time columns (_fetched_at, _warning, _duplicate_of) are never compared.`

- [ ] **Step 4: Run it to verify it passes**

Run: `npx vitest run daemon/test/diff.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add daemon/src/diff.ts daemon/test/diff.test.ts
git commit -m "feat(daemon): diff_runs ignores fetch time, warnings and duplicate marks"
```

### Task 9: End to end over MCP

**Files:**
- Modify: `daemon/e2e/mcp.e2e.test.ts` (text test ~line 378, details test ~line 162, captcha test ~line 418)

The fixture server answers unknown paths with `404` + `not found` (`daemon/e2e/fixtures.ts:217-221`), so no fixture change is needed.

- [ ] **Step 1: Update and add tests**

In the details test ("extracts detail pages from a previous run's URLs"), replace the row assertion with:

```ts
    expect(r.rows[0]).toMatchObject({ type: "Product", currency: "USD", _status: "ok", _http_status: "200" });
    expect(r.quality).toEqual({ ok: 12 });
```

Replace the text test ("text: the article without navigation…") with:

```ts
  it("text: the article without navigation and share blocks, with word count, metadata and a status", async () => {
    const r = await call("scrape", { mode: "text", urls: [`${base}/article`], browser: "headless" });
    expect(r.rows[0]).toMatchObject({ _url: `${base}/article`, title: "An article", description: "An article about text", word_count: "17" });
    expect(r.rows[0].text).toBe("Readable text\nThe first paragraph has exactly ten words in it, see.\nThe second paragraph is short.");
    // 17 words on a page that shows little more: partial, with the thin-page warning
    expect(r.rows[0]).toMatchObject({ _status: "partial", _warning: expect.stringMatching(/little text/), _http_status: "200", _final_url: `${base}/article` });
    expect(Number.isNaN(Date.parse(r.rows[0]._fetched_at))).toBe(false);
  });

  it("text: a 404 is http_error, not content; a run of only failed pages is failed", async () => {
    const r = await call("scrape", { mode: "text", urls: [`${base}/missing`], browser: "headless" });
    expect(r).toMatchObject({ status: "failed", error: "HTTP 404", quality: { http_error: 1 } });
    expect(r.rows[0]).toMatchObject({ _status: "http_error", _error: "HTTP 404", _http_status: "404" });
    expect(r.rows[0].text).toBeUndefined();
  });

  it("text: a mixed run is completed, with quality and a hint", async () => {
    const r = await call("scrape", { mode: "text", urls: [`${base}/article`, `${base}/missing`], browser: "headless" });
    expect(r).toMatchObject({ status: "completed", quality: { partial: 1, http_error: 1 }, hint: expect.stringMatching(/^2 of 2 pages/) });
  });
```

Replace the captcha assertion ("a captcha page without the solver is blocked:recaptcha_v2") with:

```ts
    expect(r).toMatchObject({ status: "failed", error: "blocked:recaptcha_v2" });
    expect(r.rows[0]).toMatchObject({ _url: `${base}/blocked/captcha`, _error: "blocked:recaptcha_v2", _status: "blocked" });
```

- [ ] **Step 2: Run e2e**

Run: `npm run test:e2e`
Expected: PASS. If a test outside these four fails on an exact row match because of the new `_` columns, change that assertion to `toMatchObject` with the same fields — the new columns are expected there.

- [ ] **Step 3: Commit**

```bash
git add daemon/e2e/mcp.e2e.test.ts
git commit -m "test(e2e): page status, 404 as http_error, failed and mixed runs over MCP"
```

### Task 10: Tool descriptions, skill, README

**Files:**
- Modify: `daemon/src/mcp.ts:59` (`scrape` description), the `get_run` description in the same file
- Modify: `skill/SKILL.md` ("Long runs and large results" section)
- Modify: `README.md` ("Use" → Page extractor and Text bullets; "Use from AI agents (MCP)")

- [ ] **Step 1: `scrape` description**

In `daemon/src/mcp.ts`, in the `scrape` description string, after `a page that stays blocked becomes a row with _error "blocked:<category>". ` insert:

```
Rows of details, text and contacts carry _status (ok, partial, empty, http_error, blocked, error), _warning (partial / empty: what and what to try) or _error, _http_status, _final_url and _fetched_at; the run's quality counts them. 
```

- [ ] **Step 2: `get_run` description**

Append to the `get_run` description string:

```
 quality counts the rows of details, text and contacts runs by _status; a run whose every page failed is failed.
```

- [ ] **Step 3: SKILL.md**

In `skill/SKILL.md`, replace the bullet that starts with `` - `status: "partial"` means`` with:

```markdown
- `status` is how the run went; `quality` is what came out of the pages (details, text, contacts). `status: "partial"` means some rows came in before an error; `failed` with rows means every page failed. After every run, read `quality`: anything but `ok` needs a look before you use the rows.
  - `_status: "partial"` / `"empty"`: content came but is suspect — `_warning` says what and what to try (e.g. a 27-word article: `text.removeNavigation: false`, or CSS `fields`). Tell the user instead of presenting it as the page's content.
  - `http_error` (`_error: "HTTP 404"`), `blocked` (`_error: "blocked:<category>"` — a blocker the policy did not clear), `error`: the page gave nothing.
  - `_final_url` is where the page ended up after redirects; `_fetched_at` when it was read.
```

- [ ] **Step 4: README**

In `README.md`:

- Page extractor bullet: replace `a URL that fails becomes a row with `_error` instead of stopping the run.` with `a URL that fails becomes a row with `_error` instead of stopping the run. Each row says how its page came out: `_status` (`ok`, `partial`, `empty`, `http_error`, `blocked`, `error`), `_warning` or `_error`, `_http_status`, `_final_url`, `_fetched_at`; a 404 page is `http_error`, not content.`
- Text bullet: append ` A thin main text (under 100 words) is `partial`, no text is `empty`, each with a `_warning` that says what to try.`
- Under "Use from AI agents (MCP)", after the `scrape` returns within `wait_seconds` bullet, add: ``- `get_run` / `scrape` report `quality` (rows per `_status`) for details, text and contacts runs; a run whose every page failed ends `failed`. `diff_runs` ignores `_fetched_at`, `_warning` and `_duplicate_of`.``

- [ ] **Step 5: Run all unit tests and typecheck**

Run: `npm run typecheck && npm test`
Expected: PASS (`daemon/test/skill.test.ts` and `mcp.test.ts` still pass).

- [ ] **Step 6: Commit**

```bash
git add daemon/src/mcp.ts skill/SKILL.md README.md
git commit -m "docs: page status and run quality in tool descriptions, skill and README"
```

### Task 11: Verify M1 in a real run

- [ ] **Step 1: Full suite**

Run: `npm run typecheck && npm test && npm run test:e2e`
Expected: all PASS.

- [ ] **Step 2: Codex's case by hand** (fake HOME and port, never the user's live daemon on 7878)

```bash
export HASAT_HOME=$(mktemp -d) HASAT_PORT=17999
node daemon/dist/cli.mjs mcp
```

From an MCP client on that server (or a short script with `@modelcontextprotocol/sdk` like `daemon/e2e/mcp.e2e.test.ts` uses), run `scrape {mode: "text", urls: ["https://example.com", "https://example.com/does-not-exist"], browser: "headless"}`.
Expected: `example.com` → `_status: "partial"` with the thin-page warning (it has ~20 words); the second → `http_error`, `_error: "HTTP 404"`; run `completed`, `quality: {partial: 1, http_error: 1}`, a hint. Then `node daemon/dist/cli.mjs stop` with the same env.

- [ ] **Step 3: Report**

Report to the user what was run and its output. Do not install the build as the live MCP (that is a separate step the user decides on).
