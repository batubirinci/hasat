# Run'lar arası `join` ve harita hücreleri için `aggregate`: uygulama planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** İkinci ajan oturumunun OpenRouter görevi (modeller + fiyatlar, AA zekâ endeksi, throughput, latency → tek tablo) yerel birleştirme script'i olmadan 4–5 Hasat çağrısında bitsin. Birleştirme ve "son gün / en iyi / medyan" hesabı Hasat'ın içinde yapılsın.

**Kaynak:** İkinci ajan oturumunun raporu, PR batubirinci/hasat#1'den sonra kalan engeller: dört kaynak dört ayrı run, her biri ayrı export istiyor; son birleştirme ve son gün / en iyi / medyan hesabı yerel bir script'te yapılıyor.

**Architecture:** İki özellik de yalnızca daemon'da çalışır; tarayıcı ve extension değişmez. Bir run'ın satırları SQLite'a yazılıp temizlendikten sonra `finish()` iki adım daha uygular:
1. **`aggregate`:** Satırları `by` kolonuna göre gruplar ve her grup için tek satır üretir. Her kolon için `fn` (min, max, median, count), `of` hücresindeki sayılara uygulanır. `of` bir sayı kolonu, bir JSON harita/dizi hücresi (`{"<uuid>": 81.5, …}`) ya da `of.<anahtar>` kolonlarına açılmış bir harita olabilir. `last` verilirse yalnızca grubun en büyük `last` değerine sahip satırları sayılır (bir serinin son günü).
2. **`join`:** Başka run'ların kolonlarını `on` anahtarıyla bu run'a ekler (left join: her satır yerinde kalır). Diğer run, `run_id` ile ya da `recipe_id`'nin son tamamlanmış run'ı olarak verilir.

Sonuçta run'ın kendisi birleşik tablo olur. Bu yüzden `get_run`, `export_run`, sink'ler ve `diff_runs` değişmeden çalışır. Saf mantık yeni `daemon/src/combine.ts` dosyasındadır; `api.ts` yalnızca kaynakları çözer ve sonuçları kaydeder.

**Tech Stack:** TypeScript, zod, Vitest (`npx vitest run …` repo kökünden), e2e Playwright + MCP (`npm run test:e2e`), node:sqlite.

---

## Hedef akış: OpenRouter tablosu 5 çağrıda

| # | Çağrı | Çıkan run |
|---|---|---|
| 1 | `scrape {mode: "json", url: <models>, json: {items_path, filter: "$.model_type == 'llm'", fields: [permaslug, name, price_in, price_out (, intel)]}}` | M: model başına bir satır |
| 2 | `scrape` AA kaynağı (json ya da api), `fields` içinde M ile eşleşen bir anahtar kolonu ve `intel` | AA. Zekâ endeksi modeller listesinde varsa bu çağrı düşer ve akış 4 çağrıya iner. |
| 3 | `scrape {mode: "json", json: {url_template: ".../throughput?permaslug={permaslug}", items_path: "$.data"}, urls_from: {run_id: M}, aggregate: {by: "permaslug", last: "x", columns: [{name: "tps_median", of: "y", fn: "median"}, {name: "tps_best", of: "y", fn: "max"}]}}` | T: model başına bir satır |
| 4 | Aynı yapıda latency fan-out (`fn: "min"` en iyi gecikme) + `join: [{run_id: M, on: {permaslug: "permaslug"}}, {run_id: AA, on: {permaslug: "<AA kolonu>"}, columns: ["intel"]}, {run_id: T, on: {permaslug: "permaslug"}, columns: ["tps_median", "tps_best"]}]` | L: tablonun kendisi. Yanıtta 10 satır ve `join` sayıları görünür. |
| 5 | `export_run {run_id: L, format: "csv"}` | dosya |

Tablonun tabanı son fan-out'tur. Bunun sakıncası yok, çünkü `aggregate` sonrasında fan-out'ta URL başına bir satır kalır. Başarısız ya da boş bir URL'nin satırı (`_status`) da şablon değişkenini (`permaslug`) taşıdığı için birleştirmeye girer. Sonuçta M'deki her model (`permaslug`'ı olan) L'de tam bir kez yer alır.

## Kararlar

- **Yer:** `join` ve `aggregate`, `scrape`'in ve recipe'nin alanlarıdır. Ayrı bir `join_runs` aracı açılmaz:
  - Ayrı araç akışı 6 çağrıya çıkarır (4 run + join + export).
  - Zamanlanmış zincir için ayrıca bir "join recipe" modu gerektirir.
  - Alan olarak eklenince son fan-out tabloyu kendisi döndürür, recipe'de de aynı alan zincire girer.
  - Bedeli şu: ajan zaten bitmiş dört run'ı sonradan birleştirmek isterse sonuncusunu `join` ile yeniden çalıştırır. Bu, ajana skill ve MCP açıklamasıyla önceden söylenir.
- **Zamanlanmış zincir:** recipe `join: [{recipeId, on, columns?, prefix?}]` alır.
  - `urlsFrom` gibi her çalışmada o recipe'nin son tamamlanmış run'ı kullanılır.
  - Kaynak run id'leri run başlarken çözülür. Kaynak yoksa run hiç başlamaz: zamanlanmış run'da `notStarted` kaydı düşer, `run_recipe` ve `scrape` hata döndürür.
  - Satırlar run biterken okunur.
- **Eşleşmeyen satır:** Satır kalır, eklenen kolonları `null` olur. Bu, json ve api'nin `missingAsNull` kuralıyla aynıdır.
- **Tekrarlayan anahtar** (diğer run'da): ilk satır alınır ve `duplicate_keys` artar. Satır çoğaltılmaz, çünkü tablo model başına bir satır kalmalı.
- **Sayılar:** Her yanıt (`scrape`, `get_run`, `run_recipe`) `join: [{run_id, matched, unmatched, duplicate_keys, skipped_columns?}]` taşır. Bu alan `runs.join_stats` kolonunda saklanır (`sink_errors` gibi).
- **Kolon çakışması:** Tabanda zaten olan bir kolon ezilmez. Atlanan kolon `skipped_columns`'ta listelenir; `prefix` eklenen kolonların adının önüne konur.
- **Hata:** Yanlış yazılmış bir `by`, `on` ya da `columns` adı, yazılabilir kolonları sayan bir hata üretir. Run'ın satırları birleştirilmemiş hâliyle kalır, run `partial` olur ve `error` hatayı adlandırır.
- **`json.explode` yapılmıyor:** Görev sağlayıcı başına satır istemiyor; uuid anahtarlı satırlar insan için okunur da değil. `aggregate`, haritayı hücrede bırakıp doğrudan sonucu üretiyor. Sağlayıcı başına satır isteyen gerçek bir görev çıkarsa eklenir.
- **Bütçe:** Yeni bir yanıt yolu yok, `view()` olduğu gibi kullanılıyor:
  - 24k karakter ve 100 kolon kuralları birleşik run'a da uygulanır (`columns_more`, `fit`).
  - `join` dizisi en çok 10 öğedir ve `fit`'in ölçtüğü nesnenin içindedir.
  - Sınırlar: `join` en çok 10, `columns` en çok 100, `aggregate.columns` en çok 20.
- **`shape_groups`:** `aggregate` verilen run'da gösterilmez; satırları agregasyon şekillendirdi, `fields` gibi davranır (`picked`).

## Dosya haritası

| Dosya | Değişiklik |
|---|---|
| `shared/src/recipe.ts` | `Aggregate`, `JoinSpec` tipleri; `Recipe.aggregate`, `Recipe.join` |
| `daemon/src/combine.ts` (yeni) | saf `aggregate(rows, a)`, `joinRows(base, other, j)` |
| `daemon/test/combine.test.ts` (yeni) | birim testleri |
| `daemon/src/store.ts` | `join_stats` kolonu + `setJoinStats` |
| `daemon/test/store.test.ts` | bir test |
| `daemon/src/schemas.ts` | `aggregateSpec`, `joinOptions`; `scrapeShape.aggregate`, `scrapeShape.join` |
| `daemon/src/recipe.ts` | `recipeObject.aggregate`, `recipeObject.join` |
| `daemon/src/api.ts` | `sourceRun`, `combineOf`, `combineRows`; `finish(…, o)`; `scrape`, `launchRecipe`; `view().join`; `picked` |
| `daemon/test/api.test.ts` | `describe("aggregate and join")` |
| `daemon/e2e/fixtures.ts`, `daemon/e2e/mcp.e2e.test.ts` | `/stats/series` (OpenRouter biçiminde uuid anahtarlı günlük seri), 5 çağrılık akış, recipe zinciri |
| `daemon/src/mcp.ts`, `skill/SKILL.md`, `README.md` | açıklamalar |
| `daemon/eval/tasks.ts` | `join-table` görevi; spot ölçüm |

---

### Task 1: Tipler ve `aggregate` (saf)

**Files:**
- Modify: `shared/src/recipe.ts`
- Create: `daemon/src/combine.ts`
- Test: `daemon/test/combine.test.ts`

- [ ] **Step 1: Tipleri ekle** (`shared/src/recipe.ts`, `Recipe`'in üstüne; `index.ts` zaten `export * from "./recipe"` yapıyor)

```ts
/**
 * One row per value of `by`: per column, fn over the numbers of `of` (a number column, a JSON map / array cell such as an
 * id-keyed map, or a map opened into of.<key> columns) in the group's rows at its greatest `last` (else all its rows).
 */
export type Aggregate = { by: string; last?: string; columns: { name: string; of: string; fn: "min" | "max" | "median" | "count" }[] };
/** Adds another run's columns to the rows whose `on` columns (this run's column → the other run's) hold the same values. */
export type JoinSpec = { on: Record<string, string>; columns?: string[]; prefix?: string };
```

`Recipe` tipine, `urlsFrom`'un altına:

```ts
  /** after the run: one row per value of aggregate.by */
  aggregate?: Aggregate;
  /** after the run (and aggregate): the columns of these recipes' last completed runs, by key */
  join?: (JoinSpec & { recipeId: string })[];
```

- [ ] **Step 2: Başarısız testleri yaz** (`daemon/test/combine.test.ts`)

```ts
import { describe, expect, it } from "vitest";
import { aggregate } from "../src/combine";

const U1 = "11111111-1111-1111-1111-111111111111";
const U2 = "22222222-2222-2222-2222-222222222222";
const U3 = "33333333-3333-3333-3333-333333333333";
const day = (slug: string, x: string, y: Record<string, number>) => ({ permaslug: slug, _source_url: `https://a.test/s?permaslug=${slug}`, x, y: JSON.stringify(y) });

describe("aggregate", () => {
  it("the last day of an id-keyed map series: median, best and count of its values; constant columns kept, the map dropped", () => {
    const rows = [day("a", "2026-10-21", { [U1]: 10, [U2]: 90 }), day("a", "2026-10-22", { [U1]: 30, [U2]: 50, [U3]: 70 }), day("b", "2026-10-22", { [U1]: 5 })];
    const a = { by: "permaslug", last: "x", columns: [{ name: "med", of: "y", fn: "median" as const }, { name: "best", of: "y", fn: "max" as const }, { name: "n", of: "y", fn: "count" as const }] };
    expect(aggregate(rows, a)).toEqual([
      { permaslug: "a", _source_url: "https://a.test/s?permaslug=a", x: "2026-10-22", med: 50, best: 70, n: 3 },
      { permaslug: "b", _source_url: "https://a.test/s?permaslug=b", x: "2026-10-22", med: 5, best: 5, n: 1 },
    ]);
  });

  it("without last every row of the group counts: a number column (numbers as text too) over one row per provider", () => {
    const rows = [{ slug: "a", provider: "p0", tps: 40 }, { slug: "a", provider: "p1", tps: "120" }, { slug: "b", provider: "p0", tps: 7 }];
    const a = { by: "slug", columns: [{ name: "best", of: "tps", fn: "max" as const }, { name: "low", of: "tps", fn: "min" as const }, { name: "med", of: "tps", fn: "median" as const }] };
    // b has one row: its provider is one value across the group, so it stays
    expect(aggregate(rows, a)).toEqual([{ slug: "a", best: 120, low: 40, med: 80 }, { slug: "b", provider: "p0", best: 7, low: 7, med: 7 }]);
  });

  it("a map whose keys are names, opened into of.<key> columns, counts too", () => {
    expect(aggregate([{ m: "a", "y.openai": 3, "y.azure": 9 }], { by: "m", columns: [{ name: "best", of: "y", fn: "max" }] })).toEqual([{ m: "a", best: 9 }]);
  });

  it("a failed / empty URL's row and a row without the by value pass through; no numbers → null, count 0", () => {
    const failed = { permaslug: "c", _status: "http_error", _error: "HTTP 404" };
    const a = { by: "permaslug", columns: [{ name: "best", of: "y", fn: "max" as const }, { name: "n", of: "y", fn: "count" as const }] };
    expect(aggregate([failed, { permaslug: "d", y: "{}" }, { other: 1 }], a)).toEqual([failed, { permaslug: "d", best: null, n: 0 }, { other: 1 }]);
  });

  it("last compares numbers as numbers", () => {
    expect(aggregate([{ k: "a", t: 9, v: 1 }, { k: "a", t: 10, v: 2 }], { by: "k", last: "t", columns: [{ name: "v", of: "v", fn: "max" }] })).toEqual([{ k: "a", t: 10, v: 2 }]);
  });

  it("a by column no row has is an error naming the columns", () => {
    expect(() => aggregate([{ slug: "a" }], { by: "permaslug", columns: [{ name: "n", of: "y", fn: "count" }] })).toThrow(/aggregate.by: no column permaslug; columns: slug/);
  });
});
```

- [ ] **Step 3: Çalıştır, başarısız olduğunu gör**

Run: `npx vitest run daemon/test/combine.test.ts`
Expected: FAIL — `Failed to resolve import "../src/combine"`

- [ ] **Step 4: `daemon/src/combine.ts`**

```ts
import { cellText, type Aggregate, type Cell, type Row } from "@hasat/shared";

const columnsOf = (rows: Row[]) => [...new Set(rows.flatMap((r) => Object.keys(r)))];
/** A failed or empty URL's row (json), a failed page (page modes): no data to group. */
const failed = (r: Row) => r._status != null && r._status !== "ok";

/** The numbers in a cell: a number, a number as text, or the number values of a JSON object / array cell (an id-keyed map). */
function numbers(v: Cell | undefined): number[] {
  if (typeof v === "number") return [v];
  if (typeof v !== "string" || !v.trim()) return [];
  if (/^\s*[[{]/.test(v)) {
    try {
      return Object.values(JSON.parse(v) as object).filter((x): x is number => typeof x === "number");
    } catch {
      return [];
    }
  }
  return Number.isNaN(Number(v)) ? [] : [Number(v)];
}
/** Whether column k is read by `of`: the cell itself, or a map whose keys are names, opened into of.<key> columns. */
const reads = (k: string, of: string) => k === of || k.startsWith(`${of}.`);
const valuesOf = (r: Row, of: string) => Object.keys(r).filter((k) => reads(k, of)).flatMap((k) => numbers(r[k]));

const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b);
const FN: Record<Aggregate["columns"][number]["fn"], (xs: number[]) => Cell> = {
  min: (xs) => (xs.length ? sorted(xs)[0] : null),
  max: (xs) => (xs.length ? sorted(xs)[xs.length - 1] : null),
  median: (xs) => {
    if (!xs.length) return null;
    const s = sorted(xs);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  },
  count: (xs) => xs.length,
};
/** a after b: numbers as numbers, anything else as text (ISO dates sort as text). */
const after = (a: Cell | undefined, b: Cell | undefined) => (typeof a === "number" && typeof b === "number" ? a > b : cellText(a) > cellText(b));

function groupRow(g: Row[], a: Aggregate): Row {
  const last = a.last;
  const top = last ? g.reduce<Cell | undefined>((x, r) => (after(r[last], x) ? r[last] : x), g[0][last]) : undefined;
  const counted = last ? g.filter((r) => cellText(r[last]) === cellText(top)) : g;
  const row: Row = {};
  for (const k of Object.keys(g[0]))
    if (!a.columns.some((c) => reads(k, c.of)) && g.every((r) => cellText(r[k]) === cellText(g[0][k]))) row[k] = g[0][k];
  if (last) row[last] = top ?? null;
  for (const c of a.columns) row[c.name] = FN[c.fn](counted.flatMap((r) => valuesOf(r, c.of)));
  return row;
}

/**
 * One row per value of a.by, in order of first appearance: the columns that hold one value across the group, the group's
 * greatest a.last, and per column fn over the numbers of `of` — in the rows at that greatest a.last only (the last day of a
 * series), else in every row of the group. A failed or empty URL's row (_status) and a row without a.by pass through as they are.
 */
export function aggregate(rows: Row[], a: Aggregate): Row[] {
  if (rows.length && !rows.some((r) => a.by in r)) throw new Error(`aggregate.by: no column ${a.by}; columns: ${columnsOf(rows).join(", ")}`);
  const order: (Row | string)[] = [];
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const k = cellText(r[a.by]);
    if (failed(r) || !k) {
      order.push(r);
      continue;
    }
    if (!groups.has(k)) {
      groups.set(k, []);
      order.push(k);
    }
    groups.get(k)!.push(r);
  }
  return order.map((x) => (typeof x === "string" ? groupRow(groups.get(x)!, a) : x));
}
```

Not: `clean` (`missingAsNull`) sonrasında tamam satırlarında `_status: null` bulunur. `failed` bu durumu `!= null` ile ayırt eder. Bu `_status: null` kolonu sabit kolon olarak çıktıya geçer; zararı yoktur.

- [ ] **Step 5: Testleri çalıştır**

Run: `npx vitest run daemon/test/combine.test.ts`
Expected: PASS (6)

- [ ] **Step 6: Commit**

```bash
git add shared/src/recipe.ts daemon/src/combine.ts daemon/test/combine.test.ts
git commit -m "feat(daemon): aggregate — one row per key, min / max / median / count over a column or an id-keyed map cell, at the last x"
```

### Task 2: `joinRows` (saf)

**Files:**
- Modify: `daemon/src/combine.ts`
- Test: `daemon/test/combine.test.ts`

- [ ] **Step 1: Başarısız testleri yaz** (`combine.test.ts`'in importu `import { aggregate, joinRows } from "../src/combine";` olur, sona eklenir)

```ts
describe("joinRows", () => {
  const models = [{ permaslug: "a", name: "A", price: 1 }, { permaslug: "b", name: "B", price: 2 }, { permaslug: "c", name: "C", price: 3 }];

  it("a left join: every base row in order with the other run's columns, null where no row matches", () => {
    const intel = [{ slug: "b", intel: 60 }, { slug: "a", intel: 50 }];
    expect(joinRows(models, intel, { on: { permaslug: "slug" } })).toEqual({
      rows: [{ ...models[0], intel: 50 }, { ...models[1], intel: 60 }, { ...models[2], intel: null }],
      stat: { matched: 2, unmatched: 1, duplicate_keys: 0 },
    });
  });

  it("a repeated key takes the first row and is counted; a column the base has is skipped, unless prefix renames it", () => {
    const other = [{ permaslug: "a", name: "first", tps: 10 }, { permaslug: "a", name: "second", tps: 20 }];
    expect(joinRows(models.slice(0, 1), other, { on: { permaslug: "permaslug" } })).toEqual({
      rows: [{ ...models[0], tps: 10 }],
      stat: { matched: 1, unmatched: 0, duplicate_keys: 1, skipped_columns: ["name"] },
    });
    expect(joinRows(models.slice(0, 1), other, { on: { permaslug: "permaslug" }, columns: ["name"], prefix: "t_" }).rows).toEqual([{ ...models[0], t_name: "first" }]);
  });

  it("keys compare as text, an empty key matches nothing, _ columns are not added by default", () => {
    expect(joinRows([{ id: 1 }, { id: null }], [{ id: "1", v: "x", _source_url: "u" }, { id: "", v: "y" }], { on: { id: "id" } })).toEqual({
      rows: [{ id: 1, v: "x" }, { id: null, v: null }],
      stat: { matched: 1, unmatched: 1, duplicate_keys: 0 },
    });
  });

  it("two key columns", () => {
    expect(joinRows([{ m: "a", d: "1" }], [{ m: "a", d: "2", v: 1 }, { m: "a", d: "1", v: 2 }], { on: { m: "m", d: "d" } }).rows).toEqual([{ m: "a", d: "1", v: 2 }]);
  });

  it("a key or column the runs lack is an error naming their columns", () => {
    expect(() => joinRows(models, [{ slug: "a" }], { on: { permaslug: "permaslug" } })).toThrow(/the other run has no column permaslug; columns: slug/);
    expect(() => joinRows(models, [{ slug: "a" }], { on: { id: "slug" } })).toThrow(/this run has no column id/);
    expect(() => joinRows(models, [{ slug: "a", v: 1 }], { on: { permaslug: "slug" }, columns: ["w"] })).toThrow(/the other run has no column w; columns: slug, v/);
  });
});
```

- [ ] **Step 2: Çalıştır, başarısız olduğunu gör**

Run: `npx vitest run daemon/test/combine.test.ts -t joinRows`
Expected: FAIL — `joinRows is not a function` (ya da export yok)

- [ ] **Step 3: `combine.ts`'e ekle** (import satırına `type JoinSpec` eklenir)

```ts
/** What a join did, on the run for every answer. */
export type JoinCounts = { matched: number; unmatched: number; duplicate_keys: number; skipped_columns?: string[] };

function need(rows: Row[], cols: string[], which: string) {
  const have = columnsOf(rows);
  const missing = rows.length ? cols.filter((c) => !have.includes(c)) : [];
  if (missing.length) throw new Error(`${which} has no column ${missing.join(", ")}; columns: ${have.join(", ")}`);
}

/**
 * A left join of `other` onto `base` by the on columns (base column → other's column; values compared as text): every base row
 * in order, plus `columns` (default: other's columns but its key and _ columns) of the first other row with the same key — null
 * when none has it or the key is empty. A repeated key in other is counted (duplicate_keys), never multiplies base rows; a column
 * base already has is never overwritten (skipped_columns; prefix renames the added ones).
 */
export function joinRows(base: Row[], other: Row[], j: JoinSpec): { rows: Row[]; stat: JoinCounts } {
  const left = Object.keys(j.on);
  const right = Object.values(j.on);
  need(base, left, "this run");
  need(other, right, "the other run");
  if (j.columns) need(other, j.columns, "the other run");
  const keyOf = (r: Row, cols: string[]) => {
    const v = cols.map((c) => cellText(r[c]));
    return v.some((x) => !x) ? undefined : JSON.stringify(v);
  };
  const index = new Map<string, Row>();
  let duplicates = 0;
  for (const r of other) {
    const k = keyOf(r, right);
    if (k === undefined) continue;
    if (index.has(k)) duplicates++;
    else index.set(k, r);
  }
  const have = new Set(columnsOf(base));
  const named = (j.columns ?? columnsOf(other).filter((c) => !c.startsWith("_") && !right.includes(c))).map((c) => [c, `${j.prefix ?? ""}${c}`] as const);
  const add = named.filter(([, n]) => !have.has(n));
  const skipped = named.filter(([, n]) => have.has(n)).map(([c]) => c);
  let matched = 0;
  const rows = base.map((r) => {
    const k = keyOf(r, left);
    const m = k === undefined ? undefined : index.get(k);
    if (m) matched++;
    return { ...r, ...Object.fromEntries(add.map(([c, n]) => [n, m?.[c] ?? null])) };
  });
  return { rows, stat: { matched, unmatched: base.length - matched, duplicate_keys: duplicates, ...(skipped.length ? { skipped_columns: skipped } : {}) } };
}
```

- [ ] **Step 4: Testleri çalıştır**

Run: `npx vitest run daemon/test/combine.test.ts`
Expected: PASS (11)

- [ ] **Step 5: Commit**

```bash
git add daemon/src/combine.ts daemon/test/combine.test.ts
git commit -m "feat(daemon): joinRows — a left join of another run's columns by key; repeated keys counted, base columns never overwritten"
```

### Task 3: Store — `join_stats`

**Files:**
- Modify: `daemon/src/store.ts`
- Test: `daemon/test/store.test.ts`

- [ ] **Step 1: Başarısız test** (`describe("store")` içine)

```ts
  it("keeps a run's join counts (databases from before get the column)", () => {
    const s = openStore(file());
    s.createRun("rj", "headless", "{}");
    expect(s.getRun("rj")!.join_stats).toBeNull();
    s.setJoinStats("rj", [{ run_id: "x", matched: 2, unmatched: 1, duplicate_keys: 0 }]);
    expect(JSON.parse(s.getRun("rj")!.join_stats!)).toEqual([{ run_id: "x", matched: 2, unmatched: 1, duplicate_keys: 0 }]);
  });
```

- [ ] **Step 2: Çalıştır** — `npx vitest run daemon/test/store.test.ts -t "join counts"` → FAIL (`setJoinStats is not a function`)

- [ ] **Step 3: Uygula**
  - `RunRecord`'a `sink_errors`'ın altına ekle:

    ```ts
      /** JSON: per join, the other run_id and its matched / unmatched / duplicate_keys counts */
      join_stats: string | null;
    ```

  - Migration satırının altına ekle:

    ```ts
      if (!cols.includes("join_stats")) db.exec("ALTER TABLE runs ADD COLUMN join_stats TEXT");
    ```

  - `setSinkErrors`'ın altına ekle:

    ```ts
        setJoinStats(id: string, stats: object[]) {
          db.prepare("UPDATE runs SET join_stats = ? WHERE id = ?").run(JSON.stringify(stats), id);
        },
    ```

- [ ] **Step 4: Çalıştır** — `npx vitest run daemon/test/store.test.ts` → PASS

- [ ] **Step 5: Commit** — `git add daemon/src/store.ts daemon/test/store.test.ts && git commit -m "feat(daemon): runs keep their join counts"`

### Task 4: `scrape` — şema, kaynak çözme, `finish`, görünüm

**Files:**
- Modify: `daemon/src/schemas.ts`, `daemon/src/api.ts`
- Test: `daemon/test/api.test.ts`

- [ ] **Step 1: Başarısız testler** (`api.test.ts`; importlara `import { randomUUID } from "node:crypto";` ve `../src/api`'den `getRecipe` zaten var, sona yeni describe)

```ts
/** A finished run with these rows, as if scraped earlier (recipeId: a recipe's run). */
function seeded(d: Deps, rows: Row[], recipeId: string | null = null) {
  const id = randomUUID();
  d.store.createRun(id, "headless", JSON.stringify({ mode: "json" }), recipeId);
  d.store.addRows(id, 0, rows);
  d.store.finishRun(id, "completed", null);
  return id;
}

describe("aggregate and join", () => {
  const U1 = "11111111-1111-1111-1111-111111111111";
  const U2 = "22222222-2222-2222-2222-222222222222";
  const series: Row[] = [
    { permaslug: "a", x: "2026-10-21", y: JSON.stringify({ [U1]: 10, [U2]: 30 }) },
    { permaslug: "a", x: "2026-10-22", y: JSON.stringify({ [U1]: 20, [U2]: 60 }) },
    { permaslug: "b", _status: "http_error", _error: "HTTP 404" },
  ];
  const fanOut = () => deps([{ type: "rows", startIdx: 0, rows: series }, { type: "done", status: "completed" }]);
  const agg = { by: "permaslug", last: "x", columns: [{ name: "tps_median", of: "y", fn: "median" }, { name: "tps_best", of: "y", fn: "max" }] };

  it("aggregate: one row per model, of its last day; a failed URL's row stays; no shape_groups", async () => {
    const v = await scrape(fanOut(), { mode: "json", urls: ["https://a.test/s"], aggregate: agg });
    expect(v).toMatchObject({ status: "completed", row_count: 2, shape_groups: undefined, join: undefined });
    expect(v.rows[0]).toMatchObject({ permaslug: "a", x: "2026-10-22", tps_median: 40, tps_best: 60 });
    expect(v.rows[0]).not.toHaveProperty("y");
    expect(v.rows[1]).toMatchObject({ permaslug: "b", _status: "http_error" });
  });

  it("join: the other runs' columns by key after aggregate; the answer counts matches and repeated keys", async () => {
    const d = fanOut();
    const models = seeded(d, [{ permaslug: "a", name: "A" }, { permaslug: "b", name: "B" }]);
    const intel = seeded(d, [{ slug: "a", intel: 50 }, { slug: "a", intel: 51 }]);
    const v = await scrape(d, {
      mode: "json",
      urls: ["https://a.test/s"],
      aggregate: agg,
      join: [{ run_id: models, on: { permaslug: "permaslug" }, columns: ["name"] }, { run_id: intel, on: { permaslug: "slug" } }],
    });
    expect(v.rows.map((r) => [r.permaslug, r.name, r.intel])).toEqual([["a", "A", 50], ["b", "B", null]]);
    expect(v.join).toEqual([
      { run_id: models, matched: 2, unmatched: 0, duplicate_keys: 0 },
      { run_id: intel, matched: 1, unmatched: 1, duplicate_keys: 1 },
    ]);
    expect(getRun(d, { run_id: v.run_id }).join).toEqual(v.join);
  });

  it("a wrong join column leaves the rows unjoined and the run partial, naming the columns", async () => {
    const d = fanOut();
    const other = seeded(d, [{ slug: "a" }]);
    expect(await scrape(d, { mode: "json", urls: ["https://a.test/s"], join: [{ run_id: other, on: { permaslug: "permaslug" } }] })).toMatchObject({
      status: "partial",
      row_count: 3,
      error: expect.stringContaining("the other run has no column permaslug; columns: slug"),
    });
  });

  it("join sources are checked before the run starts", async () => {
    const d = fanOut();
    const n = jobs.length;
    await expect(scrape(d, { mode: "json", urls: ["https://a.test/s"], join: [{ recipe_id: "rcp_none", on: { a: "a" } }] })).rejects.toThrow(/recipe rcp_none has no completed run/);
    await expect(scrape(d, { mode: "json", urls: ["https://a.test/s"], join: [{ run_id: randomUUID(), on: { a: "a" } }] })).rejects.toThrow(/unknown run_id/);
    expect(jobs.length).toBe(n);
  });

  it("schemas: fn is min | max | median | count; a join takes run_id or recipe_id and 1–3 key columns", () => {
    const url = "https://a.test/s";
    expect(() => scrapeArgs.parse({ mode: "json", url, aggregate: { by: "a", columns: [{ name: "n", of: "y", fn: "avg" }] } })).toThrow();
    expect(() => scrapeArgs.parse({ mode: "json", url, join: [{ on: { a: "a" } }] })).toThrow(/run_id or recipe_id/);
    expect(() => scrapeArgs.parse({ mode: "json", url, join: [{ run_id: randomUUID(), on: {} }] })).toThrow(/1–3/);
  });
});
```

- [ ] **Step 2: Çalıştır** — `npx vitest run daemon/test/api.test.ts -t "aggregate and join"` → FAIL (zod `aggregate` / `join` anahtarlarını atıyor, `row_count: 3` gelir)

- [ ] **Step 3: Şemalar** (`daemon/src/schemas.ts`, `itemFilter`'ın altına)

```ts
const column = z.string().min(1).max(200);
export const aggregateSpec = z
  .object({
    by: column.describe("the column whose value makes a group, e.g. a fan-out's template column (permaslug)"),
    last: column.optional().describe("count only the group's rows with the greatest value here: the last day of a series (x, date; ISO dates and numbers)"),
    columns: z
      .array(
        z
          .object({
            name: column,
            of: column.describe('a number column, or a JSON map / array cell ({"<id>": 81.5, …}: its number values); a map opened into of.<key> columns counts too'),
            fn: z.enum(["min", "max", "median", "count"]),
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict()
  .describe(
    "after the run: one row per value of by — the columns with one value across the group, the greatest last, and each fn over the numbers of of (e.g. the last day's median and best throughput per model); a failed URL's row stays as it is",
  );
const joinOn = z
  .record(column, column)
  .refine((o) => Object.keys(o).length >= 1 && Object.keys(o).length <= 3, 'on maps 1–3 columns of this run to the other run\'s, e.g. {permaslug: "permaslug"}')
  .describe("this run's column → the other run's column; values compared as text");
/** The join options of scrape and recipes alike (they name the other run differently). */
export const joinOptions = {
  on: joinOn,
  columns: z.array(column).min(1).max(100).optional().describe("the other run's columns to add (default: all but its key and _ columns)"),
  prefix: z.string().min(1).max(50).optional().describe("put before the added columns' names; a column this run already has is never overwritten (join lists it in skipped_columns)"),
};
```

`scrapeShape`'e, `urls_from`'un altına:

```ts
  aggregate: aggregateSpec.optional(),
  join: z
    .array(
      z
        .object({ run_id: z.string().uuid().optional(), recipe_id: recipeId.optional(), ...joinOptions })
        .strict()
        .refine((j) => !!j.run_id !== !!j.recipe_id, "give run_id or recipe_id"),
    )
    .min(1)
    .max(10)
    .optional()
    .describe(
      "after the run (and aggregate): a left join — each row keeps its place and gets the columns of the first row of another run (run_id, or recipe_id's last completed run) with the same on values, null when none; the answer's join counts matched, unmatched and duplicate_keys. The last fan-out with join is the whole table: export_run writes it",
    ),
```

- [ ] **Step 4: api.ts**
  - Importlar:

    ```ts
    import { aggregate, joinRows, type JoinCounts } from "./combine";
    ```

    `@hasat/shared` importuna `type Aggregate, type JoinSpec` eklenir.

  - `sourceRows`'u ikiye böl. Hata metni artık yalnızca "urls" demiyor; mevcut test `/no completed run/` ile eşleşmeye devam eder.

```ts
/** The run urls_from or a join points at: run_id, or a recipe's last completed run. */
function sourceRun(d: Deps, u: { run_id?: string; recipe_id?: string }): string {
  const runId = u.run_id ?? d.store.recipeRuns(u.recipe_id ?? "", 1, "completed")[0]?.id;
  if (!runId) throw new Error(`recipe ${u.recipe_id} has no completed run — run it first (run_recipe)`);
  if (!d.store.getRun(runId)) throw new Error(`unknown run_id ${runId}`);
  return runId;
}
const sourceRows = (d: Deps, u: { run_id?: string; recipe_id?: string }): Row[] => d.store.rows(sourceRun(d, u));

/** What a run does to its rows once they are in. */
type Combine = { aggregate?: Aggregate; join?: (JoinSpec & { runId: string })[] };
/** The joins' runs are resolved now: a missing source fails before the run starts. */
function combineOf(d: Deps, agg?: Aggregate, join?: (JoinSpec & { run_id?: string; recipe_id?: string })[]): Combine | undefined {
  if (!agg && !join?.length) return undefined;
  return { aggregate: agg, join: join?.map(({ run_id, recipe_id, ...j }) => ({ ...j, runId: sourceRun(d, { run_id, recipe_id }) })) };
}

/** aggregate, then each join, over the run's cleaned rows; the join counts go on the run. An error leaves the rows as they were and is returned. */
function combineRows(d: Deps, runId: string, c: Combine): string | undefined {
  try {
    let rows = d.store.rows(runId);
    if (c.aggregate) rows = aggregate(rows, c.aggregate);
    const stats = (c.join ?? []).map((j, i) => {
      try {
        const r = joinRows(rows, d.store.rows(j.runId), j);
        rows = r.rows;
        return { run_id: j.runId, ...r.stat };
      } catch (e) {
        throw new Error(`join[${i}] (run ${j.runId}): ${errorText(e)}`);
      }
    });
    d.store.replaceRows(runId, rows);
    if (stats.length) d.store.setJoinStats(runId, stats);
    return undefined;
  } catch (e) {
    return errorText(e);
  }
}
```

  - `RunOpts`'a `combine?: Combine` ekle. `finish`, `cleaning` yerine `o: RunOpts` alır. `startRun` bunu `finish(d, runId, (spec as RunSpec).mode ?? "list", e.status, e.error, o)` olarak çağırır:

```ts
function finish(d: Deps, runId: string, mode: string, status: RemoteStatus, error: string | undefined, o: RunOpts) {
  const n = d.store.countRows(runId);
  const allFailed = status !== "cancelled" && FAILABLE.has(mode) ? d.store.allFailed(runId) : undefined; // every page has _error: nothing was extracted
  if (o.cleaning !== false && n) d.store.replaceRows(runId, clean(d.store.rows(runId), { ...clean.defaults, ...o.cleaning }).rows);
  const combineError = n > 0 && allFailed === undefined && o.combine ? combineRows(d, runId, o.combine) : undefined;
  if (allFailed !== undefined) d.store.finishRun(runId, "failed", allFailed);
  else d.store.finishRun(runId, (status === "failed" && n > 0) || combineError ? "partial" : status, [error, combineError].filter(Boolean).join("; ") || null);
}
```

  - `RunOpts` tipi `startRun`'dan önce tanımlıdır; `finish` ondan önce geldiği için tip tanımını `finish`'in üstüne taşı.
  - `RunSpec`'e `aggregate?: unknown` ekle, `picked`'i güncelle:

```ts
const picked = (spec: RunSpec) => !!(spec.picked || spec.aggregate || spec.api?.fields?.length || spec.json?.fields?.length);
```

  - `view()` nesnesinde `robots`'un altına:

```ts
    join: r.join_stats ? (JSON.parse(r.join_stats) as (JoinCounts & { run_id: string })[]) : undefined,
```

  - `scrape`:

```ts
export async function scrape(d: Deps, raw: unknown) {
  const a = scrapeArgs.parse(raw);
  const job = toRemoteJob(a, a.urls_from ? sourceRows(d, a.urls_from) : undefined);
  const combine = combineOf(d, a.aggregate, a.join);
  const conn = await d.instance(a.browser ?? "auto");
  const cleanup = a.use_session && conn.kind === "headless" ? await useSession(d, jobUrl(job)) : undefined;
  const cleaning = defaultCleaning(a.mode, a.clean === undefined ? undefined : a.clean ? {} : false);
  return waitView(d, await startWithSession(d, conn, job, a, { cleaning, combine }, cleanup), a.wait_seconds, a.preview_rows, budgetOf(a));
}
```

- [ ] **Step 5: Çalıştır** — `npx vitest run daemon/test` → PASS (tamamı; `/no completed run/` testi dahil)

- [ ] **Step 6: Commit**

```bash
git add daemon/src/schemas.ts daemon/src/api.ts daemon/test/api.test.ts
git commit -m "feat(daemon): scrape aggregate and join — the run itself becomes the merged table; join counts in every answer"
```

### Task 5: Recipe'ler — `aggregate`, `join: [{recipeId}]`, zincir

**Files:**
- Modify: `daemon/src/recipe.ts`, `daemon/src/api.ts` (`launchRecipe`)
- Test: `daemon/test/api.test.ts` (aynı describe)

- [ ] **Step 1: Başarısız test** (`describe("aggregate and join")` içine)

```ts
  it("recipes: aggregate and join by recipeId — the other recipe's last completed run at every run; none yet → not started", async () => {
    const d = fanOut();
    const { recipe: m } = saveRecipe(d, { name: "models", mode: "json", start: { urls: ["https://a.test/m"] } });
    const { recipe: s } = saveRecipe(d, {
      name: "series",
      mode: "json",
      start: { urls: ["https://a.test/s"] },
      aggregate: agg,
      join: [{ recipeId: m.id, on: { permaslug: "permaslug" } }],
      schedule: { cron: "0 8 * * *", enabled: true },
    });
    expect(getRecipe(d, { id: s.id }).recipe).toMatchObject({ aggregate: agg, join: [{ recipeId: m.id, on: { permaslug: "permaslug" } }] });
    await runScheduled(d, s.id);
    expect(d.store.recipeRuns(s.id, 1)[0]).toMatchObject({ status: "failed", browser: "none", error: expect.stringContaining("no completed run") });
    const mRun = seeded(d, [{ permaslug: "a", name: "A" }], m.id);
    const v = await runRecipe(d, { id: s.id });
    expect(v.rows[0]).toMatchObject({ permaslug: "a", tps_best: 60, name: "A" });
    expect(v.join).toEqual([{ run_id: mRun, matched: 1, unmatched: 1, duplicate_keys: 0 }]);
  });
```

- [ ] **Step 2: Çalıştır** — `npx vitest run daemon/test/api.test.ts -t "recipes: aggregate"` → FAIL (`aggregate` recipe'de düşüyor)

- [ ] **Step 3: `recipeObject`** (`daemon/src/recipe.ts`)
  - Import satırına `aggregateSpec, joinOptions` eklenir.
  - `urlsFrom`'un altına:

```ts
  aggregate: aggregateSpec.optional(),
  join: z
    .array(z.object({ recipeId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/), ...joinOptions }).strict())
    .min(1)
    .max(10)
    .optional()
    .describe("like scrape's join, from these recipes' last completed runs at every run (schedule them earlier)"),
```

- [ ] **Step 4: `launchRecipe`** (`api.ts`)
  - `job` satırının altına:

```ts
  const combine = combineOf(d, r.aggregate, r.join?.map(({ recipeId, ...j }) => ({ ...j, recipe_id: recipeId })));
```

  - `spec`'teki `picked` koşulu `r.api?.fields?.length || r.json?.fields?.length || r.aggregate` olur.
  - `startWithSession` seçenekleri `{ cleaning: defaultCleaning(r.mode, r.cleaning), combine, recipeId: r.id, after: … }` olur.

- [ ] **Step 5: Çalıştır** — `npx vitest run daemon/test` → PASS. `npx vitest run daemon/test/skill.test.ts` örnek recipe'lerin hâlâ geçerli olduğunu doğrular.

- [ ] **Step 6: Commit**

```bash
git add daemon/src/recipe.ts daemon/src/api.ts daemon/test/api.test.ts
git commit -m "feat(daemon): recipes aggregate and join other recipes' last completed runs — a scheduled chain ends in one table"
```

### Task 6: e2e — OpenRouter biçiminde seri ve 5 çağrılık akış

**Files:**
- Modify: `daemon/e2e/fixtures.ts`, `daemon/e2e/mcp.e2e.test.ts`

- [ ] **Step 1: Fixture** (`fixtures.ts`, `throughput`'un altına ve `data()` içinde `/stats/throughput`'un altına)

```ts
const PROVIDER_IDS = ["0b6d3a4e-1c2f-4a5b-8c7d-9e0f1a2b3c4d", "5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f7a8b9", "c0d1e2f3-a4b5-4c6d-8e7f-0a1b2c3d4e5f"];
/** A model's daily stats keyed by provider UUID, as openrouter.ai answers them ({x: day, y: {<uuid>: value}}); some last days have 2 providers. */
export function series(slug: string, metric: "throughput" | "latency") {
  const h = slugHash(slug) + (metric === "latency" ? 101 : 0);
  return ["2026-10-20", "2026-10-21", "2026-10-22"].map((x, d) => ({
    x,
    y: Object.fromEntries(
      PROVIDER_IDS.slice(0, d === 2 && h % 2 ? 2 : 3).map((id, p) => [id, metric === "latency" ? 200 + ((h * (p + d + 7)) % 800) : 40 + ((h * (p + d + 3)) % 160)]),
    ),
  }));
}
```

```ts
  if (path === "/stats/series") {
    const slug = query.get("permaslug");
    const metric = query.get("metric");
    if (!slug || (metric !== "throughput" && metric !== "latency")) return json({ error: "permaslug and metric (throughput | latency) are required" }, 400);
    if (!MODELS.some((m) => m.slug === slug)) return json({ error: "unknown model" }, 404);
    return json({ data: series(slug, metric) });
  }
```

- [ ] **Step 2: e2e testleri** (`mcp.e2e.test.ts`, json describe'ının sonuna; importa `series` eklenir)

```ts
  it("one table in five calls: models, two series fan-outs cut to their last day, joined, exported", async () => {
    const models = await call("scrape", {
      mode: "json",
      url: `${base}/api/v1/models`,
      json: { items_path: "$.data", filter: "$.model_type == 'llm'", fields: [{ name: "permaslug", path: "$.slug" }, { name: "price_out", path: "$.pricing.output" }, { name: "intel", path: "$.benchmark_data.evaluations.artificial_analysis_intelligence_index" }] },
      browser: "headless",
    });
    const last = (metric: string) => ({
      by: "permaslug",
      last: "x",
      columns: [{ name: `${metric}_median`, of: "y", fn: "median" }, { name: `${metric}_best`, of: "y", fn: metric === "latency" ? "min" : "max" }],
    });
    const fan = (metric: string) => ({
      mode: "json",
      json: { url_template: `${base}/stats/series?permaslug={permaslug}&metric=${metric}`, items_path: "$.data" },
      urls_from: { run_id: models.run_id },
      aggregate: last(metric),
      browser: "headless",
      wait_seconds: 120,
    });
    const tps = await call("scrape", fan("throughput"));
    expect(tps).toMatchObject({ status: "completed", row_count: 12 });
    const table = await call("scrape", {
      ...fan("latency"),
      join: [{ run_id: models.run_id, on: { permaslug: "permaslug" }, columns: ["price_out", "intel"] }, { run_id: tps.run_id, on: { permaslug: "permaslug" }, columns: ["throughput_median", "throughput_best"] }],
    });
    expect(table).toMatchObject({ status: "completed", row_count: 12, join: [{ matched: 12, unmatched: 0, duplicate_keys: 0 }, { matched: 12, unmatched: 0, duplicate_keys: 0 }] });
    expect(JSON.stringify(table).length).toBeLessThanOrEqual(24_000);
    const m = LLMS[0];
    const lastTps = Object.values(series(m.slug, "throughput").at(-1)!.y);
    const lastLat = Object.values(series(m.slug, "latency").at(-1)!.y);
    expect(table.rows.find((r: { permaslug: string }) => r.permaslug === m.slug)).toMatchObject({
      x: "2026-10-22",
      price_out: m.pricing.output,
      intel: 21.5,
      throughput_best: Math.max(...lastTps),
      latency_best: Math.min(...lastLat),
    });
    const e = await call("export_run", { run_id: table.run_id, format: "csv" });
    expect(readFileSync(e.path, "utf8").split("\n")[0]).toContain("throughput_median");
  });

  it("recipes chain the table: models → series (urlsFrom) with aggregate and join (recipeId)", async () => {
    const { recipe: m } = await call("save_recipe", {
      name: "llms",
      mode: "json",
      start: { urls: [`${base}/api/v1/models`] },
      json: { itemsPath: "$.data", filter: "$.model_type == 'llm'", fields: [{ name: "permaslug", path: "$.slug" }, { name: "price_out", path: "$.pricing.output" }] },
    });
    await call("run_recipe", { id: m.id, browser: "headless" });
    const { recipe: t } = await call("save_recipe", {
      name: "throughput table",
      mode: "json",
      json: { urlTemplate: `${base}/stats/series?permaslug={permaslug}&metric=throughput`, itemsPath: "$.data" },
      urlsFrom: { recipeId: m.id },
      aggregate: { by: "permaslug", last: "x", columns: [{ name: "best", of: "y", fn: "max" }] },
      join: [{ recipeId: m.id, on: { permaslug: "permaslug" } }],
      key: "permaslug",
    });
    const r = await call("run_recipe", { id: t.id, browser: "headless", wait_seconds: 120 });
    expect(r).toMatchObject({ status: "completed", row_count: 12, join: [{ matched: 12, unmatched: 0 }] });
    expect(r.columns).toEqual(expect.arrayContaining(["permaslug", "best", "price_out"]));
  });
```

`LLMS[0]` = `lab1/model-1`: intel 21.5 (zaten var olan e2e testinde de bu değer kullanılıyor), `pricing.output` 0.3.

- [ ] **Step 3: Çalıştır** (bellek kuralı: sahte HOME, scratchpad TMPDIR, gerçek Playwright tarayıcıları)

```bash
HOME=$SCRATCH TMPDIR=$SCRATCH PLAYWRIGHT_BROWSERS_PATH=~/Library/Caches/ms-playwright npm run test:e2e -- -t "one table|recipes chain the table"
```

Expected: PASS (2). Ardından tüm e2e (`npm run test:e2e`) çalıştırılır.

- [ ] **Step 4: Commit**

```bash
git add daemon/e2e/fixtures.ts daemon/e2e/mcp.e2e.test.ts
git commit -m "test(e2e): an OpenRouter-like series keyed by provider UUID; models + two fan-outs + join in five calls, and as a recipe chain"
```

### Task 7: MCP açıklamaları, skill, README

**Files:** `daemon/src/mcp.ts`, `skill/SKILL.md`, `README.md`

- [ ] **Step 1: `mcp.ts`**
  - `scrape` açıklamasında "mixed item shapes show in shape_groups." cümlesinden sonra şu eklenir:
    > `aggregate {by, last?, columns [{name, of, fn: min | max | median | count}]}: after the run, one row per by value — fn over a number column or an id-keyed map cell's values, at the greatest last only (e.g. the last day's median and best throughput per model). join [{run_id | recipe_id, on: {this_col: other_col}, columns?, prefix?}]: after aggregate, a left join of other runs' columns by key (the first row of a repeated key; null when none matches; the answer's join counts matched, unmatched and duplicate_keys) — so the last fan-out returns the whole table for export_run.`
  - `save_recipe` açıklamasında urlsFrom cümlesinden sonra şu eklenir:
    > `aggregate as in scrape; join [{recipeId, on, columns?, prefix?}] adds those recipes' last completed runs' columns at every run (schedule them earlier).`
  - `get_run` açıklamasının sonuna şu eklenir:
    > `join (runs with join): per other run, matched / unmatched / duplicate_keys.`
- [ ] **Step 2: `SKILL.md`**
  - "Pick the first tool" tablosuna, fan-out satırının altına:

    ```md
    | One table from several sources (models + prices + stats per model) | run the sources, then put `join: [{run_id, on: {permaslug: "permaslug"}, columns}]` on the **last** scrape (usually the last fan-out) — it returns the merged table; `export_run` it. Never merge exports yourself |
    ```

  - "Answers, types and shapes" bölümündeki id-keyed map maddesinden sonra:

    ```md
    - A fan-out of a daily series (`{x: day, y: {"<uuid>": value}}`): `aggregate: {by: "permaslug", last: "x", columns: [{name: "tps_median", of: "y", fn: "median"}, {name: "tps_best", of: "y", fn: "max"}]}` gives one row per model of its last day (`min` for the best latency, `count` for providers); without `last` every row counts (one row per provider: `of: "throughput_tps"`).
    ```

  - Recipe eşleme tablosuna:

    ```md
    | `join: [{recipe_id, on, columns}]` | `join: [{recipeId, on, columns}]` (those recipes' last completed runs) |
    ```

  - "Same name in both" listesine `aggregate` eklenir.
- [ ] **Step 3: `README.md`** — "API capture and URL discovery" bölümünün sonuna bir paragraf eklenir:
  - `aggregate`, bir fan-out'u anahtar başına bir satıra indirir; id anahtarlı haritaların değerleri üzerinden min, max, median ve count hesaplar.
  - `join`, başka run'ların kolonlarını anahtarla ekler.
  - Recipe'lerde aynı alanlar `recipeId` ile kullanılır.
  - "Upgrading" bölümüne bir şey eklenmez: eski run ve recipe'lerin davranışı değişmez. Tek fark, `urls_from` hata metninin "to take urls from" kısmını kaybetmesidir; bunu README'de geçen bir metin yok.
- [ ] **Step 4: Çalıştır** — `npx vitest run daemon/test/skill.test.ts daemon/test/mcp.test.ts` → PASS. `npm run build` hatasız biter.
- [ ] **Step 5: Commit** — `git commit -am "docs: aggregate and join in the tool descriptions, skill and README"`

### Task 8: Eval — `join-table` görevi ve spot ölçüm

**Files:** `daemon/eval/tasks.ts`, `daemon/eval/results/<tarih>-join-spot.md`

- [ ] **Step 1: Görev** (`tasks.ts`)
  - Importa `series` eklenir.
  - Yardımcı:

```ts
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
```

  - `join` görevlerinin sonuna eklenecek görev:

```ts
  {
    id: "join-table",
    kind: "join",
    prompt: (b) =>
      `Build one table of the llm models in ${b}/api/v1/models with their output price, intelligence index, and the last day's median provider throughput and latency (daily stats keyed by provider id at ${b}/stats/series?permaslug=<slug>&metric=throughput and &metric=latency), and export it as CSV. Which slug has the highest last-day median throughput per unit of output price?`,
    expect: argmax(LLMS, (m) => median(Object.values(series(m.slug, "throughput").at(-1)!.y)) / m.pricing.output).slug,
  },
```

- [ ] **Step 2: Spot ölçüm** (bellekteki "eval via subagents" yöntemi; CLI girişi ya da API anahtarı istenmez)
  1. `serve.ts <scratch>` arka planda başlatılır.
  2. `node --experimental-strip-types daemon/eval/subagents.ts prompts <scratch>` çalıştırılır.
  3. `join-session`, `join-ssr-latency`, `join-table`, `fanout-best` ve `fanout-count` için birer sonnet alt ajanı (`eval-<id>`) başlatılır.
  4. `subagents.ts report <scratch> join-spot` çalıştırılır.
  5. serve durdurulur ve geçici `HASAT_HOME`'un silindiği kontrol edilir.
- [ ] **Step 3: Kabul**
  - `join-table` doğru cevaplanır, `hasat_calls ≤ 5`, `off_hasat = 0`.
  - Yerel birleştirme için Bash ya da Write çağrısı yapılmaz.
  - `oversize = 0`.
  - Diğer dört görev `2026-10-23-final.md`'deki değerlerinden kötüleşmez.
  - Sonuç tablosu commit'lenir: `git add daemon/eval && git commit -m "eval: join-table — one table in five Hasat calls, no local merge"`.

---

## Canlıya alma (merge sonrası, bellekteki dört adımın daemon kısmı)

Değişiklik yalnızca daemon ve skill'de olduğu için extension'ı yeniden yüklemek gerekmez. Adımlar:
1. Ana checkout'ta `npm run build`.
2. `list_runs` ile çalışan run olmadığını kontrol et, ardından `node daemon/dist/cli.mjs stop`.
3. `skill/` klasörünü diff'leyip `~/.claude/skills/hasat/`'a kopyala.
4. Açık Claude Code oturumları yeni `scrape` ve `save_recipe` şemalarını `/mcp` yeniden bağlanana kadar görmez.

## Kapsam dışı

- `json.explode` (harita → `{key, value}` satırları): yukarıdaki karar.
- Bitmiş run'ları yeniden çalıştırmadan birleştiren ayrı bir araç: skill, `join`'i son çağrıya koymayı öğretiyor. Bir ajan bunu sık sık atlarsa eklenir.
- Grup satırları üzerinden `avg` / `sum` ve iç içe değerli haritalar (`{"<uuid>": {"p50": …}}`): gerçek bir görev isterse eklenir.
- Farklı kaynakların anahtarlarını eşleştirmek (OpenRouter `permaslug` ↔ AA slug). `join` yalnızca birebir metin eşitliği uygular. Anahtar farklı yazılıyorsa ajan, ortak bir kolonu `fields` ile seçer.
- Masa'da `join` sayılarının gösterilmesi: masa, `get_run`'dan bu alanı alır ama göstermez.

## Riskler

- **Taban ezilmesi:** Join, run'ın kendi satırlarını değiştirir (`replaceRows`). Ham fan-out satırları saklanmaz. Ham veri gerekiyorsa aynı fan-out `aggregate` olmadan bir run daha alır. Bu, recipe'nin satırlarının sink'lere birleşik tablo olarak gitmesi için bilinçli bir seçim.
- **Kaynak run'ın yaşı:** `recipeId` kaynakları başlangıçta çözülür. Aynı anda çalışan bir kaynak recipe'nin yeni run'ı bu run'a giremez; önceki tamamlanmış run kullanılır. Cron'lar kaynakları önce bitirecek şekilde aralanmalıdır (skill bunu söylüyor).
- **Bellek:** `combineRows` tabanı ve her diğer run'ı belleğe okur. Bugün en büyük run'lar on binlerce satırdır ve `clean` zaten tüm satırları belleğe okuyor, yani yeni bir tavan getirmiyor.
