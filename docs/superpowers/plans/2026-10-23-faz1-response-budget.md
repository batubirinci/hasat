# Faz 1 — Yanıt bütçesi: uygulama planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Hiçbir MCP yanıtı varsayılan olarak ~8k token'ı (24.000 karakter) geçmesin. Uzun hücreler `…(+N)` ile kesilsin. Ayrıntı (`detail`, `endpoint`, `offset`, `max_cell_chars: 0`) yalnızca istenince gelsin. Export, sink ve side panelin masası tam veriyi görmeye devam etsin.

**Architecture:**
- Tek yardımcı dosya `daemon/src/budget.ts`, üç fonksiyon:
  - `cutCell` ve `cutRow`: hücre kesme.
  - `fit`: listeleri sondan kısaltarak bir nesneyi karakter bütçesine sığdırır.
- Bütçe, daemon'un yanıt ürettiği yerlerde uygulanır: `view()` (scrape, get_run, run_recipe, cancel_run), `captureApi`, `discoverUrls`, `diffRuns`.
- Varsayılanlar zod şemasındadır, ajan onları araç şemasında görür. Masa, aynı HTTP API'yi `max_cell_chars: 0` ve `max_response_chars: 0` ile çağırarak tam veriyi almaya devam eder.
- Sitemap keşfi de bir run olur. Böylece 1000 URL yanıta gömülmez, `get_run` ile sayfalanır; Faz 4'ün `urls_from`'u da bunu kullanacak.

**Tech Stack:** TypeScript, zod, Vitest; e2e Playwright + MCP SDK.

**Ölçüt:** Faz 0 tabanında 11 yanıt 24k'yı aşıyordu, en büyüğü 87.779 karakterdi. Faz sonunda e2e'deki her araç yanıtı ≤ 24.000 karakter olmalı ve eval spot kontrolünde `oversize = 0` çıkmalı.

---

### Task 1: `budget.ts`

**Files:** Create `daemon/src/budget.ts`, Test `daemon/test/budget.test.ts`

- [ ] **Step 1: Failing test**

```ts
import { describe, expect, it } from "vitest";
import { BUDGET, cutCell, cutRow, fit } from "../src/budget";

describe("budget", () => {
  it("cutCell: n characters and how many were left out; 0 keeps it whole", () => {
    expect(cutCell("abcdef", 4)).toBe("abcd…(+2)");
    expect(cutCell("abc", 4)).toBe("abc");
    expect(cutCell("abcdef", 0)).toBe("abcdef");
  });
  it("cutRow cuts every long cell and counts them", () => {
    const cut = { n: 0 };
    expect(cutRow({ a: "x".repeat(300), b: "short", _url: "u" }, BUDGET.cellChars, cut)).toEqual({ a: `${"x".repeat(200)}…(+100)`, b: "short", _url: "u" });
    expect(cut.n).toBe(1);
  });
  it("fit drops from the end of the longest list until the JSON fits, keeping `keep` per list", () => {
    const o = { a: ["1".repeat(50), "2".repeat(50), "3".repeat(50)], b: ["4"], tag: "x" };
    expect(fit(o, ["a", "b"], 100)).toEqual({ a: 2, b: 0 });
    expect(JSON.stringify(o).length).toBeLessThanOrEqual(100);
    expect(o.a).toEqual(["1".repeat(50)]);
    const one = { rows: ["y".repeat(500)] };
    expect(fit(one, ["rows"], 100, 1)).toEqual({ rows: 0 }); // a page always advances
    const exact = { l: ["aaaa", "bbbb"] };
    fit(exact, ["l"], JSON.stringify({ l: ["aaaa"] }).length);
    expect(exact.l).toEqual(["aaaa"]);
    expect(fit({ l: ["z".repeat(100)] }, ["l"], 0)).toEqual({ l: 0 }); // 0 = no budget
  });
});
```

- [ ] **Step 2:** `npx vitest run daemon/test/budget.test.ts` → FAIL (modül yok).

- [ ] **Step 3: Uygula**

```ts
import type { Row } from "@hasat/shared";

/** An answer to an agent: ~8k tokens, string cells cut at 200 characters. 0 turns either off (the masa reads whole runs). */
export const BUDGET = { responseChars: 24_000, cellChars: 200 };
export type Budget = typeof BUDGET;

/** s cut to n characters, "…(+k)" saying how many were left out; n = 0 keeps it whole. */
export const cutCell = (s: string, n: number) => (n && s.length > n ? `${s.slice(0, n)}…(+${s.length - n})` : s);

/** The row with its string cells cut to n characters; cut.n counts the cells that were. */
export function cutRow(row: Row, n: number, cut = { n: 0 }): Row {
  if (!n) return row;
  return Object.fromEntries(
    Object.entries(row).map(([k, v]) => {
      const c = cutCell(v, n);
      if (c !== v) cut.n++;
      return [k, c];
    }),
  );
}

/**
 * Drops items from the end of obj's lists, the one with the most characters first, until JSON.stringify(obj) is at most
 * max characters (0 = no limit). Each list keeps at least `keep` items (a page of rows always advances). Mutates obj;
 * returns how many items each list lost.
 */
export function fit<T extends object>(obj: T, keys: (keyof T & string)[], max: number, keep = 0): Record<string, number> {
  const dropped: Record<string, number> = Object.fromEntries(keys.map((k) => [k, 0]));
  if (!max) return dropped;
  const lists = keys.map((k) => obj[k] as unknown[]);
  const sizes = lists.map((l) => l.map((x) => JSON.stringify(x).length));
  const totals = sizes.map((s) => s.reduce((a, b) => a + b, 0));
  let total = JSON.stringify(obj).length;
  while (total > max) {
    let i = -1;
    for (let j = 0; j < lists.length; j++) if (lists[j].length > keep && (i < 0 || totals[j] > totals[i])) i = j;
    if (i < 0) break;
    const size = sizes[i].pop() ?? 0;
    lists[i].pop();
    total -= size + (lists[i].length ? 1 : 0); // and its comma, unless it was the only item
    totals[i] -= size;
    dropped[keys[i]]++;
  }
  return dropped;
}
```

- [ ] **Step 4:** `npx vitest run daemon/test/budget.test.ts` → PASS.
- [ ] **Step 5: Commit** `feat(daemon): response budget helpers — cut cells, fit lists into a character budget`

### Task 2: Şema parametreleri

**Files:** Modify `daemon/src/schemas.ts`

- [ ] **Step 1:** Ortak alanlar (dosyanın üstüne, `waitSeconds`'ın yanına):

```ts
const maxCellChars = z.number().int().min(0).default(200).describe("cut string cells longer than this to …(+N), N = the characters left out; 0 = whole cells (export_run and sinks always have them whole)");
const maxResponseChars = z.number().int().min(0).default(24_000).describe("cap of this answer in characters (~8k tokens): rows past it move to next_offset; 0 = no cap but the 1 MB page");
const previewRows = z.number().int().min(0).max(100).default(10).describe("rows shown in this answer; the run has all of them (get_run pages them, export_run writes them)");
```

- [ ] **Step 2:**
  - `scrapeShape` ve `runRecipeShape` alır: `preview_rows: previewRows, max_cell_chars: maxCellChars, max_response_chars: maxResponseChars`.
  - `getRunShape` alır: `max_cell_chars`, `max_response_chars`.
  - `diffShape` alır: `max_cell_chars`, `max_response_chars`.
  - `captureShape` alır:

```ts
  detail: z.boolean().default(false).describe("also each endpoint's item_shape and 2 sample items (cells cut at 200 characters)"),
  endpoint: z.string().min(1).optional().describe("only this url_pattern, in detail"),
```

- [ ] **Step 3:** `npm run typecheck` → temiz.

### Task 3: `view()`, scrape, get_run, run_recipe

**Files:** Modify `daemon/src/api.ts` (`view`, `waitView`, `scrape`, `getRun`, `runRecipe`, `cancelRun`), Test `daemon/test/api.test.ts`

- [ ] **Step 1: Failing test** (`api.test.ts`, mevcut "caps a response at ~1 MB" testi):
  - 1 MB davranışı açıkça bütçesiz hale getirilir: `scrape(d, { url, max_cell_chars: 0, max_response_chars: 0 })` ve `getRun(d, { run_id, offset: 2, max_cell_chars: 0, max_response_chars: 0 })`.
  - Yeni test eklenir:

```ts
  it("an agent's answer: cells cut at 200, rows up to ~24k characters, next_offset for the rest; whole when asked", async () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({ i: String(i), text: "t".repeat(5000) }));
    const d = deps([{ type: "rows", startIdx: 0, rows }, { type: "done", status: "completed" }]);
    const r = await scrape(d, { url: "https://a.test" });
    expect(r.rows).toHaveLength(10); // preview_rows
    expect(r.rows[0].text).toBe(`${"t".repeat(200)}…(+4800)`);
    expect(r).toMatchObject({ cells_cut: 10, next_offset: 10 });
    expect(JSON.stringify(r).length).toBeLessThanOrEqual(24_000);
    const page = getRun(d, { run_id: r.run_id, limit: 500 });
    expect(JSON.stringify(page).length).toBeLessThanOrEqual(24_000);
    expect(page).toMatchObject({ truncated: true, next_offset: page.rows.length });
    expect(page.rows.length).toBeGreaterThan(10);
    const whole = getRun(d, { run_id: r.run_id, limit: 2, max_cell_chars: 0 });
    expect(whole.rows[0].text).toHaveLength(5000);
    expect(whole.cells_cut).toBeUndefined();
  });
```

- [ ] **Step 2:** `npx vitest run daemon/test/api.test.ts` → yeni test FAIL.

- [ ] **Step 3: Uygula** (`api.ts`):

```ts
import { BUDGET, cutRow, fit, type Budget } from "./budget";
const budgetOf = (a: { max_cell_chars: number; max_response_chars: number }): Budget => ({ cellChars: a.max_cell_chars, responseChars: a.max_response_chars });
```

`waitView(d, s, waitSeconds = 25, rows = 10, b: Budget = BUDGET)` → `view(d, s.runId, 0, rows, b)`.

`view(d, runId, offset, limit, b: Budget = BUDGET)`:
- Satırları okurken her birine `cutRow(row, b.cellChars, cut)` uygulanır, kesilen hücre sayısı satır başına tutulur.
- 1 MB sınırı, kesilmiş satırların JSON boyutu üzerinden aynen korunur.
- Görünüm nesnesi kurulduktan sonra şu kod çalışır:

```ts
  const dropped = fit(v, ["rows"], b.responseChars, 1).rows;
  if (dropped) Object.assign(v, { truncated: true, next_offset: offset + v.rows.length, columns: [...new Set(v.rows.flatMap((x) => Object.keys(x)))] });
  const n = cuts.slice(0, v.rows.length).reduce((a, x) => a + x, 0);
  if (n) v.cells_cut = n;
```

`cells_cut` alanı nesnede `undefined` olarak durur, böylece sıra sabit kalır.

Çağıranlar:
- `scrape`: `waitView(d, started, a.wait_seconds, a.preview_rows, budgetOf(a))`
- `runRecipe`: aynısı
- `getRun`: `view(d, a.run_id, a.offset, a.limit, budgetOf(a))`
- `cancelRun`: `view(d, a.run_id, 0, 10)`

- [ ] **Step 4:** `npx vitest run daemon/test/api.test.ts` → PASS.
- [ ] **Step 5: Commit** `feat(daemon): scrape / get_run / run_recipe answers fit ~8k tokens — cells cut to …(+N), preview_rows, max_response_chars, next_offset`

### Task 4: capture_api özeti

**Files:** Modify `daemon/src/api.ts` (`captureApi`), Test `daemon/test/api.test.ts`

- [ ] **Step 1: Failing test** (mevcut capture testinin yerine):

```ts
  it("capture_api: a summary per endpoint by default; detail or one endpoint brings item_shape and cut samples", async () => {
    const ep = (u: string, n: number) => ({ url_pattern: u, method: "GET", count: 1, status: 200, items_path: "$.data", item_count: n, item_shape: Object.fromEntries(Array.from({ length: 35 }, (_, i) => [`f${i}`, "string"])), sample: [{ f0: "s".repeat(1000) }] });
    const asked: unknown[] = [];
    const d = deps([], 0, { request: async (_c: HubConn, m: unknown) => (asked.push(m), [ep("https://a.test/api/a", 9), ep("https://a.test/api/b", 2)]) });
    const s = await captureApi(d, { url: "https://a.test/spa", actions: [{ type: "scroll" }] });
    expect(asked).toEqual([{ type: "capture", url: "https://a.test/spa", actions: [{ type: "scroll" }] }]);
    expect(s.endpoints[0]).toEqual({ url_pattern: "https://a.test/api/a", method: "GET", count: 1, status: 200, items_path: "$.data", item_count: 9, fields: Array.from({ length: 30 }, (_, i) => `f${i}`), fields_more: 5 });
    const one = await captureApi(d, { url: "https://a.test/spa", endpoint: "https://a.test/api/b" });
    expect(one.endpoints).toHaveLength(1);
    expect(one.endpoints[0]).toMatchObject({ url_pattern: "https://a.test/api/b", item_shape: { f0: "string" }, sample: [{ f0: `${"s".repeat(200)}…(+800)` }] });
    const none = await captureApi(d, { url: "https://a.test/spa", endpoint: "https://a.test/api/zzz" });
    expect(none).toMatchObject({ endpoints: [], hint: expect.stringContaining("https://a.test/api/a") });
    await expect(captureApi(d, { url: "file:///x" })).rejects.toThrow(/http/);
  });
```

- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Uygula**

```ts
const MAX_FIELDS = 30;
/** capture_api's default view of an endpoint: what to call scrape with, and its field names. */
function endpointSummary(e: Endpoint) {
  const fields = Object.keys(e.item_shape);
  return { url_pattern: e.url_pattern, method: e.method, count: e.count, status: e.status, items_path: e.items_path, item_count: e.item_count, fields: fields.slice(0, MAX_FIELDS), fields_more: fields.length > MAX_FIELDS ? fields.length - MAX_FIELDS : undefined };
}

export async function captureApi(d: Deps, raw: unknown) {
  const a = captureArgs.parse(raw);
  const conn = await d.instance(a.browser ?? "auto");
  const all = await d.hub.request<Endpoint[]>(conn, { type: "capture", url: a.url, actions: a.actions }, 120_000);
  const shown = a.endpoint ? all.filter((e) => e.url_pattern === a.endpoint) : all;
  const detail = a.detail || !!a.endpoint;
  const res = {
    url: a.url,
    browser: conn.kind,
    endpoints: shown.map((e) => (detail ? { ...e, sample: e.sample.map((r) => cutRow(r, BUDGET.cellChars)) } : endpointSummary(e))),
    endpoints_more: undefined as number | undefined,
    hint: a.endpoint && !shown.length ? `no endpoint ${a.endpoint} on this load; it called: ${all.map((e) => e.url_pattern).join(", ") || "none"}` : undefined,
  };
  const more = fit(res, ["endpoints"], BUDGET.responseChars).endpoints;
  if (more) res.endpoints_more = more;
  return res;
}
```

- [ ] **Step 4:** PASS. **Step 5: Commit** `feat(daemon): capture_api answers a summary per endpoint; detail / endpoint for item_shape and cut samples`

### Task 5: discover_urls run ve bütçe

**Files:** Modify `daemon/src/api.ts` (`discoverUrls`), Test `daemon/test/api.test.ts`

- [ ] **Step 1: Failing test** (crawl testine eklenir):

```ts
  it("a long URL list: the first that fit ~24k characters, the rest from get_run", async () => {
    const urls = Array.from({ length: 600 }, (_, i) => ({ url: `https://a.test/product/a-rather-long-product-slug-${i}`, depth: "1" }));
    const d = deps([{ type: "rows", startIdx: 0, rows: urls }, { type: "done", status: "completed" }]);
    const r = await discoverUrls(d, { url: "https://a.test/", source: "crawl", max: 500 });
    expect(r.count).toBe(600);
    expect(JSON.stringify(r).length).toBeLessThanOrEqual(24_000);
    expect(r.next_offset).toBe(r.urls.length);
    expect(getRun(d, { run_id: r.run_id, offset: r.next_offset!, limit: 1 }).rows[0].url).toBe(urls[r.next_offset!].url);
  });
```

Sitemap için: `sitemapUrls`'ın sonucu bir run'a yazılır. Unit testte ağ olmadığından bu yol e2e'de (Task 7) doğrulanır.

- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Uygula**

```ts
/** discover_urls' answer: the urls that fit the budget; next_offset = where get_run on run_id continues. */
function urlsAnswer<T extends { urls: string[] }>(res: T) {
  const more = fit(res, ["urls"], BUDGET.responseChars).urls;
  return { ...res, next_offset: more ? res.urls.length : undefined };
}
```

- Sitemap: `const runId = randomUUID(); d.store.createRun(runId, "daemon", JSON.stringify({ mode: "sitemap", url: a.url })); d.store.addRows(runId, 0, r.urls.map((url) => ({ url }))); d.store.finishRun(runId, "completed", null);` ardından `return urlsAnswer({ url, source, run_id: runId, count, tree, sitemaps, warnings, urls })`. `urls` en sonda durur, böylece kesilse bile sayılar önde görünür.
- Crawl: `return urlsAnswer({ url, source, run_id, status, count, tree, urls })`.

- [ ] **Step 4:** PASS. **Step 5: Commit** `feat(daemon): discover_urls — a sitemap result is a run too; urls past ~24k characters come from get_run`

### Task 6: diff_runs

**Files:** Modify `daemon/src/api.ts` (`diffRuns`), Test `daemon/test/api.test.ts`

- [ ] **Step 1: Failing test:**
  - İki run kurulur; `changed` değeri 1000 karakterlik bir hücre olur.
  - Varsayılan çağrıda `from`/`to` `…(+800)` ile biter.
  - `max_cell_chars: 0` ile tam gelir.
  - Toplam yanıt ≤ 24.000 karakterdir.
  - Liste kısaldıysa `truncated: true` olur.

  Run'lar, mevcut diff testlerinin kurduğu yolla (`d.store.createRun` + `addRows` + `finishRun`) kurulur.

- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Uygula**

```ts
  const b = budgetOf(a);
  const cut = (s: string) => cutCell(s, b.cellChars);
  const res = {
    ...,
    added: r.added.slice(0, a.limit).map((x) => cutRow(x, b.cellChars)),
    removed: r.removed.slice(0, a.limit).map((x) => cutRow(x, b.cellChars)),
    changed: r.changed.slice(0, a.limit).map((c) => ({ key: c.key, changes: Object.fromEntries(Object.entries(c.changes).map(([k, v]) => [k, { from: cut(v.from), to: cut(v.to) }])) })),
    truncated: lists.some((l) => l.length > a.limit) || undefined,
  };
  if (Object.values(fit(res, ["added", "removed", "changed"], b.responseChars)).some(Boolean)) res.truncated = true;
  return res;
```

- [ ] **Step 4:** PASS. **Step 5: Commit** `feat(daemon): diff_runs answers within the budget, long values cut`

### Task 7: MCP çıktısı, masa, e2e, belgeler

**Files:**
- `daemon/src/mcp.ts:45`: `JSON.stringify(body)`, girintisiz.
- Araç açıklamaları:
  - scrape: "returns … the first preview_rows (default 10) rows, string cells cut at 200 characters to …(+N): max_cell_chars 0 for whole cells; answers stay under ~24k characters (max_response_chars), the rest via get_run offset".
  - get_run: aynı bütçe cümlesi.
  - capture_api: "a summary per endpoint (url_pattern, method, count, items_path, item_count, field names); detail: true or endpoint: <url_pattern> adds item_shape and 2 sample items".
  - discover_urls: "a run: urls holds the first that fit ~24k characters, next_offset → get_run on run_id for the rest".
- `extension/src/ui/masa/RunView.tsx:158`: `{ run_id: id, offset, limit: 500, max_cell_chars: 0, max_response_chars: 0 }`.
- `extension/src/ui/masa/DiffSummary.tsx:36`: `{ run_a, run_b, limit, max_cell_chars: 0, max_response_chars: 0 }`.
- `daemon/e2e/mcp.e2e.test.ts`:
  - `call()` her yanıtın uzunluğunu kontrol eder: argüman `max_response_chars: 0` değilse `expect(text.length).toBeLessThanOrEqual(24_000)`.
  - Mevcut capture testi `endpoint` ile detaya geçer (`item_shape` kontrolleri için).
  - Yeni test: `/api/v1/models`'u text modunda scrape et. `text` hücresi `…(+` ile biter; `get_run` + `max_cell_chars: 0` tam metni verir; `export_run` json'da tam metin vardır.
  - Sitemap testi `run_id` alır; `get_run` URL'leri verir.
- README Upgrading:

```markdown
- **Answers to agents are budgeted.** `scrape`, `get_run`, `run_recipe`, `capture_api`, `discover_urls` and `diff_runs` stay under ~24,000 characters by default: string cells are cut to 200 characters with `…(+N)`, `scrape` shows 10 rows, `capture_api` lists endpoint summaries (`detail` / `endpoint` for samples), long URL lists continue via `get_run`. Pass `max_cell_chars: 0` and `max_response_chars: 0` for whole data (the masa does); exports and sinks are never cut. MCP answers are compact JSON.
```

- [ ] `npm run typecheck && npm test` → yeşil.
- [ ] `HOME=<scratch> TMPDIR=<scratch> PLAYWRIGHT_BROWSERS_PATH=… npm run test:e2e` → yeşil.
- [ ] **Commit** `feat: compact MCP answers, masa reads whole runs, e2e checks every answer's size; docs`

### Task 8: Eval spot kontrolü (alt ajanlarla)

- [ ] `serve.ts` → `subagents.ts prompts`. Taban ölçümde `oversize > 0` olan 6 görev alt ajanla çalıştırılır: `ssr-next-top`, `json-count-llm`, `json-avg-intel`, `fanout-best`, `shapes-counts`, `shapes-top-image`. Sonra `report <dir> faz1`.
- [ ] Kabul: bu 6 görevde `oversize = 0`, `max resp ≤ 24.000`, doğru cevap sayısı gerilemiyor. Sonuç dosyası commit'lenir.

---

## Kapsam dışı

- `next_call` (Faz 5) ve gömülü veri (Faz 6). capture_api yalnızca kısalır, yeni bilgi kazanmaz.
- Tipli hücreler (Faz 2). `cutCell` şimdilik yalnızca string hücreleri keser (bugün hepsi string).
- `detect_lists` örnekleri: 5 aday × 3 satır; taban ölçümde hiçbiri bütçeyi aşmadı. Yalnızca e2e'nin boyut kontrolü kapsar.
- Bütçeyi MCP katmanında kör kesmek. JSON'u ortadan kesmek ajanı bozar; bütçe her yanıtın kendi listelerinde uygulanır.

## Riskler

- Masa ve diğer HTTP API kullanıcıları varsayılan bütçeyi alır. Masa açıkça kapatır; diğerleri için README Upgrading notu yazılır.
- `fit` yalnızca listeleri kısaltır. Liste dışı bir alan (ör. çok büyük bir `tree`) bütçeyi tek başına aşabilir; e2e'nin boyut kontrolü bunu yakalar.
- Ajanlar `…(+N)` kesilmiş hücreyi tam değer sanabilir. Araç açıklamaları ve `cells_cut` alanı bunu söyler.
