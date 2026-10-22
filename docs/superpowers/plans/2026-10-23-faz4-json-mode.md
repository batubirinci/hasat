# Faz 4 — `mode: "json"`, URL şablonu ve `urls_from`: uygulama planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Doğrudan bir JSON URL'si ve bir önceki run'ın kolonlarından üretilen URL listesi Hasat içinde çekilsin: eşzamanlılık, gecikme ve retry hazır gelsin, recipe olarak zamanlanabilsin. Rapordaki oturum (modeller + model başına istatistik) 3–5 Hasat çağrısında bitsin.

**Sıra notu:** Faz 4, Faz 2–3'ten önce yapılıyor (kullanıcı kararı, 2026-10-23). json satırları şimdilik api modu gibi string ve bir seviye düzleştirilmiş gelir (`flatten`, `extension/src/core/netapi.ts:46`). Tipler (Faz 2) ve `fields` / `filter` (Faz 3), api ve json modlarına birlikte eklenecek.

**Architecture:**
- **Daemon:**
  - `urls_from: {run_id | recipe_id, column?}` bir run'ın satırlarını okur.
  - `daemon/src/urls.ts` bu satırlardan URL listesi (`column`) ya da şablonla istek listesi (`url_template` + `{kolon}` yer tutucuları) üretir.
  - Sonuç işi `{mode: "json", requests: [{url, vars}], json: {itemsPath?, retries}}` olarak extension'a gider.
- **Extension:**
  - `extension/src/sw/json.ts` istekleri service worker'dan atar (`fetch`, `credentials: "include"`; tarayıcının ağ yığını, yani proxy ve çerezler).
  - Eşzamanlılık `core/pool.ts`, gecikme `jitter` ile sağlanır. 429, 5xx ve ağ hatası `Retry-After`'a uyarak tekrar denenir.
  - Satırlar URL sırasıyla akar. Her öğe satırında şablon değişkenleri (birleştirme anahtarı) ve `_source_url` bulunur.
  - Başarısız bir URL tek bir satır olur: `_status`, `_error`, `_http_status`. HTTP hatasında gövdenin başı da yazılır, böylece eksik parametre görünür.
- **JSON uyarısı:** text, details ya da list modu bir JSON belgesiyle karşılaşınca "use scrape mode json" der. `PageInfo.contentType`, `assessRow`'a girer.

**Tech Stack:** TypeScript, zod, Vitest (node ortamı: `AbortSignal.any`), e2e Playwright + MCP.

---

### Task 1: `urls.ts` — şablon ve kaynak satırlar (daemon)

**Files:** Create `daemon/src/urls.ts`, Test `daemon/test/urls.test.ts`

```ts
import type { Row } from "@hasat/shared";

const SLOT = /\{(\+?)([A-Za-z0-9_.:-]+)\}/g;
/** The columns a URL template uses: {col} (URL-encoded) or {+col} (as is, RFC 6570 reserved expansion). */
export const templateColumns = (t: string) => [...new Set([...t.matchAll(SLOT)].map((m) => m[2]))];

/** One request per source row with every column the template needs; rows missing one are skipped, the same URL is fetched once. */
export function templateRequests(template: string, rows: Row[]): { url: string; vars: Record<string, string> }[] {
  const cols = templateColumns(template);
  if (!cols.length) throw new Error(`url_template has no {column} slot: ${template}`);
  const have = new Set(rows.flatMap((r) => Object.keys(r)));
  const missing = cols.filter((c) => !have.has(c));
  if (missing.length) throw new Error(`the source run has no column ${missing.join(", ")}; columns: ${[...have].join(", ")}`);
  const seen = new Set<string>();
  const out: { url: string; vars: Record<string, string> }[] = [];
  for (const r of rows) {
    if (cols.some((c) => !r[c])) continue;
    const url = template.replace(SLOT, (_, raw: string, c: string) => (raw ? r[c] : encodeURIComponent(r[c])));
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({ url, vars: Object.fromEntries(cols.map((c) => [c, r[c]])) });
  }
  return out;
}

/** A column's distinct non-empty values (urls_from without a template). */
export function columnValues(rows: Row[], column: string): string[] {
  if (rows.length && !rows.some((r) => column in r)) throw new Error(`the source run has no column ${column}; columns: ${[...new Set(rows.flatMap((r) => Object.keys(r)))].join(", ")}`);
  return [...new Set(rows.map((r) => r[column]).filter(Boolean))];
}
```

Test vakaları:
- `{slug}` encode edilir (`a/b` → `a%2Fb`), `{+slug}` ham kalır.
- İki kolonlu şablon çalışır.
- Eksik kolonda hata mesajı mevcut kolonları listeler.
- Boş değerli satır atlanır; tekrar eden URL bir kez çekilir.
- `columnValues` tekilleştirir.

Commit: `feat(daemon): URL templates over a run's columns`

### Task 2: Protokol, recipe tipi, şema, iş kurma (daemon + shared)

**Files:** `shared/src/protocol.ts`, `shared/src/recipe.ts`, `daemon/src/schemas.ts`, `daemon/src/api.ts`, `daemon/src/recipe.ts`, Test `daemon/test/api.test.ts`

- `RemoteJob` yeni mod alır:

```ts
  /** direct JSON GETs (no tab): the items at json.itemsPath (else the largest array of objects) of each response, one row each; vars = the URL template's values */
  | { mode: "json"; requests: { url: string; vars?: Record<string, string> }[]; json: { itemsPath?: string; retries: number }; options: RunOptions }
```

- `RecipeMode`'a `"json"` eklenir. `Recipe`'e `json?: { itemsPath?: string; urlTemplate?: string; retries?: number }` ve `urlsFrom?: { recipeId: string; column?: string }` eklenir.
- `scrapeShape` alanları:
  - `mode` enum'una `"json"`.
  - `json: z.object({ items_path?, url_template?, retries: 0–5 default 2 })`.
  - `urls_from: z.object({ run_id?: uuid, recipe_id?, column? })`; tam olarak biri verilmeli.
  - `delay_ms: 0–10000`.
- `toRemoteJob(a, source?: Row[])` (saf kalır; kaynak satırları çağıran okur):
  - **json:**
    - `url_template` varsa `templateRequests(template, source)`; kaynak yoksa hata: "url_template needs urls_from".
    - Yoksa istekler `url`, `urls` ya da `columnValues(source, column)` listesinden kurulur.
    - Eşzamanlılık varsayılanı 4, `delay_ms` varsayılanı 250.
  - **details, text, contacts, images:** `urls ?? url ?? columnValues(source, column)`.
  - `urls_from.column` yoksa ve şablon da yoksa `"url"` kullanılır (discover_urls run'ları).
- `scrape`: `a.urls_from` varsa `sourceRows(d, a.urls_from)` okunur:
  - `run_id` → o run'ın satırları.
  - `recipe_id` → son tamamlanmış run'ın satırları; yoksa açık bir hata.
- `defaultCleaning`: json için api gibi `removeEchoColumns: false`.
- `finish`: json da hepsi-başarısız kuralına girer (`FAILABLE`).
- `view`: json run'ında `_status` taşıyan satırlar yalnızca başarısız URL'lerdir. Bu yüzden ipucu şöyle olur: "N of M URLs failed — their rows have _status / _error (an HTTP error keeps the start of the response body)".
- `HINTS.json`: "No rows — the responses had no array of objects at items_path; the _warning rows name the top-level keys".
- Recipe:
  - `recipeObject` alanları: `mode` + json, `json`, `urlsFrom`.
  - superRefine kuralları:
    - json recipe'si `start.urls` ya da `json.urlTemplate` + `urlsFrom` ister.
    - `urlTemplate` `urlsFrom` ister.
    - Zamanlanmış recipe `start.urls` ya da `urlsFrom` ister.
  - `recipeToJob(r, urls?, source?)` json ve `urlsFrom` için `urls.ts` yardımcılarını kullanır.
  - `launchRecipe`, `urlsFrom.recipeId`'nin son tamamlanmış run'ını okur.

Test vakaları:
- `toRemoteJob`: json'da tek URL, şablon ile `run_id` kaynağı, `urls_from` ile details.
- Eksik `urls_from` hatası.
- `recipe_id` ile son tamamlanmış run kullanılır.
- `save_recipe` json + `urlsFrom`, sonra `run_recipe` → beklenen iş.
- Her başarısız URL'nin hata satırı olduğu bir json run'ı `failed` biter.

Commit: `feat(daemon): scrape / recipes mode json — urls, a URL template over urls_from, retries`

### Task 3: Extension json runner

**Files:** Create `extension/src/sw/json.ts`, modify `extension/src/sw/remote.ts` (dispatch), Test `extension/test/json.test.ts` (`@vitest-environment node`)

```ts
import { DEFAULT_OPTIONS, type RemoteJob, type Row } from "@hasat/shared";
import { findItemsPath, flatten, getPath } from "../core/netapi";
import { jitter, pool, sleep } from "../core/pool";
import type { Emit } from "../jobs";
import { assertHttp } from "./tabs";

const MAX_WAIT = 30_000;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** A response to rows: the objects at itemsPath (else the largest array of objects; else the object itself), or one failed row. */
export function jsonRows(body: unknown, itemsPath: string | undefined, base: Row): Row[] {
  const path = itemsPath ?? findItemsPath(body);
  const items = path ? getPath(body, path) : undefined;
  if (Array.isArray(items)) return items.filter(isObj).map((x) => ({ ...base, ...flatten(x) }));
  if (!itemsPath && isObj(body)) return [{ ...base, ...flatten(body) }];
  const keys = isObj(body) ? Object.keys(body).join(", ") : Array.isArray(body) ? "(an array)" : typeof body;
  return [{ ...base, _status: "empty", _warning: `no array of objects at ${itemsPath} — top-level keys: ${keys}` }];
}

/** GET url as JSON, retrying 429 / 5xx / network errors (Retry-After, else delayMs × 2^attempt, ≤ 30 s). */
async function getJson(url: string, retries: number, o: RemoteJob["options"], signal: AbortSignal) {
  for (let attempt = 0; ; attempt++) {
    const wait = (r?: Response) => Math.min(MAX_WAIT, Number(r?.headers.get("retry-after")) * 1000 || Math.max(o.delayMs, 250) * 2 ** attempt);
    let r: Response;
    try {
      r = await fetch(url, { credentials: "include", headers: { accept: "application/json" }, signal: AbortSignal.any([signal, AbortSignal.timeout(o.timeoutMs)]) });
    } catch (e) {
      if (signal.aborted) throw e;
      if (attempt < retries) { await sleep(wait()); continue; }
      return { error: `network: ${e instanceof Error ? e.message : String(e)}` };
    }
    if ((r.status === 429 || r.status >= 500) && attempt < retries) { await sleep(wait(r)); continue; }
    const text = await r.text();
    if (!r.ok) return { status: r.status, error: `HTTP ${r.status}: ${text.slice(0, 200)}` };
    try { return { status: r.status, body: JSON.parse(text) as unknown }; }
    catch { return { status: r.status, unsupported: r.headers.get("content-type") || "not JSON" }; }
  }
}

/** mode "json": every request's items as rows, in request order, with the template's values and _source_url; a failed URL is one row. */
export async function runJson(job: Extract<RemoteJob, { mode: "json" }>, emit: Emit, signal: AbortSignal): Promise<void> {
  job.requests.forEach((q) => assertHttp(q.url));
  const o = job.options;
  const ready = new Map<number, Row[]>(); // finished out of order, emitted in order
  let next = 0, count = 0, done = 0, first = true;
  const flush = async () => {
    while (ready.has(next)) {
      const rows = ready.get(next)!;
      ready.delete(next++);
      if (rows.length) await emit.rows(rows, count);
      count += rows.length;
    }
  };
  await pool(job.requests, o.concurrency, async (q, i) => {
    if (!first) await sleep(jitter(Math.min(o.delayMs, 10_000), o.jitterPct));
    first = false;
    if (signal.aborted || (o.maxItems && count >= o.maxItems)) return;
    const base: Row = { ...q.vars, _source_url: q.url };
    const r = await getJson(q.url, job.json.retries, o, signal);
    const rows: Row[] =
      "body" in r ? jsonRows(r.body, job.json.itemsPath, base)
      : "unsupported" in r ? [{ ...base, _status: "unsupported_format", _error: `not JSON (${r.unsupported}) — use mode text or details`, _http_status: String(r.status) }]
      : [{ ...base, _status: r.status ? "http_error" : "error", _error: r.error, ...(r.status ? { _http_status: String(r.status) } : {}) }];
    ready.set(i, rows);
    await flush();
    emit.progress(++done, job.requests.length);
  }, signal);
}
```

Test vakaları (`fetch` taklidiyle):
- Öğeler `$.data`'dan gelir; değişkenler ve `_source_url` satırdadır.
- 429 (Retry-After: 0) sonra 200 → satırlar gelir, iki istek atılmıştır.
- 400 → `http_error` satırı; `_error` gövdedeki "permaslug is required" metnini içerir.
- JSON olmayan yanıt → `unsupported_format`.
- `items_path` bulunamazsa → `empty` + `_warning` üst anahtarları sayar.
- Sıra korunur (ilk istek geç cevap verse de).
- `retries: 0` ile 503 → `http_error`.

Commit: `feat(ext): mode json — direct JSON GETs with concurrency, polite delay and retries; rows in request order`

### Task 4: JSON belgesi uyarısı

**Files:** `shared/src/status.ts`, `extension/src/content/index.ts` (`pageInfo` → `contentType: document.contentType`), `extension/src/sw/remote.ts` (`listFor`), tests.

- `PageInfo` alanı: `contentType?: string`.
- `assessRow`, sayfa JSON ise `{ _status: "unsupported_format", _error: "this URL returns JSON (application/json) — use scrape mode json" }` döner. İçerik kaybolmaz; satırda kalır.
- `listFor`: hiç liste bulunamazsa sayfanın `contentType`'ına bakılır. JSON ise hata "this URL returns JSON — use scrape mode json with url …" olur.
- Test: `assessRow` JSON vakası (`shared` testleri).

Commit: `feat: a JSON URL in text / details / list mode says to use mode json`

### Task 5: MCP açıklaması, e2e, README, eval

- `mcp.ts` scrape açıklamasına şu eklenir: 'mode "json": GET JSON URLs directly (url / urls, or json.url_template with {column} slots filled from urls_from {run_id | recipe_id} — e.g. a stats API per slug of an earlier run); items at json.items_path (default: the largest array of objects), one row each with the template values and _source_url; concurrency (default 4), delay_ms, json.retries (429 / 5xx, honours Retry-After). A failed URL is a row with _status / _error (the start of the response body). urls_from also feeds details / text / contacts / images (column, default "url").'
- e2e (fixture'lar Faz 0'dan):
  1. `scrape {mode: "json", url: /api/v1/models, json: {items_path: "$.data"}}` → 30 satır, `model_type` kolonu var.
  2. `scrape {mode: "json", json: {url_template: "<base>/stats/throughput?permaslug={slug}", items_path: "$.data.providers"}, urls_from: {run_id: <1>}}` → 30 × 3 = 90 satır, `slug` kolonu var, `quality` yok. Throttled slug'lar retry ile geçer.
  3. Aynı şablon `?slug={slug}` ile → 30 hata satırı, `_error` "permaslug" içerir, run `failed` biter.
  4. `save_recipe` json (models) + ikinci recipe `urlsFrom: {recipeId}`; `run_recipe` sırayla çalışır.
  5. text modunda `/api/v1/models` → `_status: unsupported_format`, `_error` "mode json" der.
- README özellikler + Upgrading ("text/details on a JSON URL is unsupported_format now").
- Eval spot kontrolü: `json-count-llm`, `json-avg-intel`, `fanout-best`, `fanout-count`, `join-session`, `shapes-counts`. Kabul: bu görevlerde Hasat dışı web erişimi 0'a yaklaşır, `oversize` 0 kalır.

---

## Kapsam dışı

- `fields` / `filter` / tipler: Faz 2–3, api ve json için birlikte.
- POST/GraphQL, özel header'lar (API anahtarı).
- JSON yanıtında sayfalama (next cursor): şablon + `urls_from` ya da birden çok URL ile yapılır. Gerçek bir görev isterse eklenir.
- robots: Faz 7; json modu da kapsamına girecek.

## Riskler

- `credentials: "include"` kullanıcının Chrome'unda çerez gönderir; açık bir sayfanın kendi isteğiyle aynı davranıştır. Headless'ta çerez yoktur, ancak `use_session` ile gelir.
- Bir sitenin tamamını hızla taramak: eşzamanlılık tavanı 10, varsayılan gecikme 250 ms ±%50, 429'da geri çekilme.
- Bir run'ın 5000'den fazla değeri `urls_from` ile beslenirse sınır `scrape`'teki `urls` sınırıyla aynıdır (5000); fazlası hata verir.
