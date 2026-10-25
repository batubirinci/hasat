# Faz 4 — Bütçe önce meta'ya: uygulama planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ajan bütçeyi küçülttüğünde yanıt o bütçede kalsın. 3. turda `get_run limit:1 max_response_chars:4000` yaklaşık 12K döndü: satır kesildi (`row_cut`), ama `columns` (100 ad, ~3,9K), `column_types` (~2K) ve `shape_groups` (~1,1K) hiç kısılmadı.

**Kaynak:** [Spec §4.4](../specs/2026-10-23-hasat-ucuncu-tur-design.md) (R4 / B1).

**Architecture:**
- `view()` bugün önce kolonları (ilk 100) ve satırları kuruyor, `fit` ise yalnızca satırları kısıyor; meta alanlar sabit kalıyor. Bu faz `view()`'i yeniden sıralar: satırlardan önce **satırsız yanıt** bir `meta(n, slim)` fonksiyonuyla kurulur.
- `b.responseChars` açıkken satırsız yanıt bütçenin yarısını aşıyorsa önce `slim` açılır (inceleme sonrası: "yarısı" yerine "meta + en sert kesilmiş tek satır + 300 bütçeye sığmıyorsa"): `shape_groups` yalnızca `{key, count}` olur, `column_types` tip başına sayıya iner (`{number: 5, boolean: 31}`) ve `column_types_cut: true` yazılır.
- Hâlâ aşıyorsa gösterilen kolon sayısı `n` 100'den yarıya inerek en az 10'a kadar azalır. Satırlar ancak bundan sonra, yalnızca gösterilen kolonlarla kurulur; ardından bugünkü satır kesimi ve `row_cut` aynen çalışır.
- `max_response_chars` 0 (sınırsız) ya da ≥ 2000 olur; 1–1999 şemada reddedilir.
- Bütçe kapalıyken (masa: `max_response_chars: 0`) hiçbir şey değişmez.

**Söz ve sınırı:** `max_response_chars ≥ 2000` ile yanıt, kolonları, tipleri, şekil gruplarını ve satırları taşıyan normal run'larda (testteki 485 kolonluk, 7 şekilli fixture dahil) bütçede kalır. Uzun bir `error`, `url` ya da `sink_errors` metni kısılmaz; bunlar tek başına bütçeyi aşarsa yanıt da aşar. Kodda bir `ponytail:` notu bu sınırı yazar.

**Tech Stack:** TypeScript, zod, Vitest. Testler repo kökünden `rtk proxy npx vitest run <dosya>` ile koşulur (rtk, vitest çıktısını yutar). Typecheck `npm run typecheck`. e2e sahte HOME ile koşulur (Task 4).

---

## Dosya yapısı

| Dosya | Değişiklik |
| --- | --- |
| `daemon/src/schemas.ts` | `maxResponseChars`: 0 ya da ≥ 2000; açıklama |
| `daemon/src/api.ts` | `MIN_COLUMNS`, `columnTypes(types, shown)`, `typeCounts`; `view()` meta önce |
| `daemon/src/mcp.ts` | get_run açıklaması |
| `README.md` | bütçe paragrafı |
| `daemon/test/api.test.ts` | `describe("the whole answer fits the budget")` içinde yeni testler |

---

### Task 1: `max_response_chars` 0 ya da ≥ 2000

**Files:**
- Modify: `daemon/src/schemas.ts:20-25` (`maxResponseChars`)
- Test: `daemon/test/api.test.ts` (`describe("the whole answer fits the budget")`)

- [ ] **Step 1: Failing testi yaz**

`describe("the whole answer fits the budget", …)` bloğunun sonuna ekle:

```ts
  it("max_response_chars is 0 (no cap) or at least 2000", async () => {
    const d = deps([{ type: "rows", startIdx: 0, rows: [{ a: "1" }] }, { type: "done", status: "completed" }]);
    const r = await scrape(d, { url: "https://a.test" });
    await expect(getRun(d, { run_id: r.run_id, max_response_chars: 1999 })).rejects.toThrow(/0 \(no cap\) or at least 2000/);
    expect(await getRun(d, { run_id: r.run_id, max_response_chars: 2000 })).toMatchObject({ row_count: 1 });
    expect(await getRun(d, { run_id: r.run_id, max_response_chars: 0 })).toMatchObject({ row_count: 1 });
  });
```

- [ ] **Step 2: Testin düştüğünü gör**

Run: `rtk proxy npx vitest run daemon/test/api.test.ts -t "max_response_chars is 0"`
Expected: FAIL (1999 kabul ediliyor).

- [ ] **Step 3: Şemayı değiştir**

`daemon/src/schemas.ts`'te `maxResponseChars`'ı değiştir:

```ts
const maxResponseChars = z
  .number()
  .int()
  .min(0)
  .refine((n) => n === 0 || n >= 2000, "max_response_chars is 0 (no cap) or at least 2000")
  .default(24_000)
  .describe(
    "cap of this answer in characters (~8k tokens; ≥ 2000): past half of it the meta shrinks first (shape_groups to key + count, column_types to a count per type, fewer columns shown), then rows move to next_offset; 0 = no cap but the 1 MB page",
  );
```

- [ ] **Step 4: Testin geçtiğini gör, typecheck**

Run: `rtk proxy npx vitest run daemon/test/api.test.ts`
Expected: PASS. Mevcut testlerde 1–1999 arası bir `max_response_chars` kullanılmıyor (`rtk proxy grep -rn "max_response_chars: [1-9]" daemon/test daemon/e2e` ile kontrol et; çıkarsa raporla).

Run: `npm run typecheck`
Expected: hatasız.

- [ ] **Step 5: Commit**

```bash
git add daemon/src/schemas.ts daemon/test/api.test.ts
git commit -m "feat(daemon): max_response_chars is 0 or at least 2000

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: `view()`: bütçe önce meta'ya

**Files:**
- Modify: `daemon/src/api.ts` (`MAX_COLUMNS`'ın yanı ~37; `columnTypes` ~320-324; `view()` ~331-420)
- Test: `daemon/test/api.test.ts` (`describe("the whole answer fits the budget")`)

- [ ] **Step 1: Failing testi yaz**

Aynı `describe` bloğuna ekle:

```ts
  it("a small max_response_chars holds: past half of it the meta shrinks first — shape groups to key + count, column types to counts, fewer columns", async () => {
    // 485 columns in 7 shapes, like OpenRouter's catalog: each shape fills 60 columns of its own beside 64 shared ones
    const row = (i: number) => {
      const g = i % 7;
      const shared = Object.fromEntries(Array.from({ length: 64 }, (_, c) => [`shared_field_${c}`, c % 3 ? i * 100 + c : `v${c}`]));
      const own = Object.fromEntries(Array.from({ length: 60 }, (_, c) => [`group_${g}_field_${c}`, c % 2 ? true : `${g}-${c}`]));
      return { model_type: `type_${g}`, ...shared, ...own };
    };
    const d = deps([{ type: "rows", startIdx: 0, rows: Array.from({ length: 70 }, (_, i) => row(i)) }, { type: "done", status: "completed" }]);
    const r = await scrape(d, { mode: "json", url: "https://a.test/catalog", preview_rows: 0 });
    for (const max of [2000, 4000, 24_000]) {
      const v = await getRun(d, { run_id: r.run_id, limit: 3, max_response_chars: max });
      expect(JSON.stringify(v).length, `max ${max}`).toBeLessThanOrEqual(max);
      expect(v.rows.length, `max ${max}`).toBeGreaterThanOrEqual(1);
    }
    const small = await getRun(d, { run_id: r.run_id, limit: 1, max_response_chars: 4000 });
    expect(small).toMatchObject({ column_types_cut: true, column_types: { number: expect.any(Number), boolean: expect.any(Number) } });
    expect(small.shape_groups?.every((g) => Object.keys(g).join() === "key,count")).toBe(true);
    expect(small.columns.length).toBeLessThan(100);
    expect(small.columns.length).toBeGreaterThanOrEqual(10);
    expect(small.columns_more).toBe(485 - small.columns.length);
    expect(small.hint).toMatch(new RegExp(`more columns not shown \\(rows show the first ${small.columns.length}\\)`));
    expect(Object.keys(small.rows[0]).every((k) => small.columns.includes(k))).toBe(true);
    const full = await getRun(d, { run_id: r.run_id, limit: 1 });
    expect(full).toMatchObject({ columns_more: 385, column_types_cut: undefined });
    expect(full.columns).toHaveLength(100);
    expect(full.shape_groups?.[0].columns?.length).toBeGreaterThan(0);
  });

  it("with the budget off nothing shrinks: every column, every type name, whole shape groups", async () => {
    const row = (i: number) => ({ kind: i % 2 ? "a" : "b", ...Object.fromEntries(Array.from({ length: 150 }, (_, c) => [`f${c}`, c % 2 ? c : `${c}`])) });
    const d = deps([{ type: "rows", startIdx: 0, rows: [row(1), row(2)] }, { type: "done", status: "completed" }]);
    const r = await scrape(d, { mode: "json", url: "https://a.test/all", preview_rows: 0 });
    const v = await getRun(d, { run_id: r.run_id, limit: 2, max_response_chars: 0, max_cell_chars: 0 });
    expect(v.columns).toHaveLength(151);
    expect(v.columns_more).toBeUndefined();
    expect(v.column_types_cut).toBeUndefined();
    expect(Object.keys(v.column_types!)).toHaveLength(75);
  });
```

- [ ] **Step 2: Testlerin düştüğünü gör**

Run: `rtk proxy npx vitest run daemon/test/api.test.ts -t "the whole answer fits the budget"`
Expected: İlk yeni test FAIL. `max 2000` ve `max 4000` için yanıt bütçeyi aşar ve `column_types_cut` yoktur. İkinci test bugün de geçebilir; bütçe kapalıyken davranışı koruyan bir regresyon testidir.

- [ ] **Step 3: Yardımcılar**

`daemon/src/api.ts`'te `const MAX_COLUMNS = 100; …` satırının altına ekle:

```ts
const MIN_COLUMNS = 10; // a small max_response_chars still shows this many
```

`columnTypes`'ı değiştir ve altına `typeCounts`'u ekle:

```ts
/** The columns of `shown` that are not text (number, boolean, null, mixed); undefined when every one is text, as in DOM modes. */
function columnTypes(types: Record<string, string>, shown: Set<string>) {
  const t = Object.entries(types).filter(([k]) => shown.has(k));
  return t.length ? Object.fromEntries(t) : undefined;
}
/** Column types as a count per type ({number: 5, boolean: 31}), when the budget has no room for their names. */
const typeCounts = (t: Record<string, string>) => Object.values(t).reduce<Record<string, number>>((m, x) => ({ ...m, [x]: (m[x] ?? 0) + 1 }), {});
```

(`columnTypes`'ın başka çağıranı yok: `rtk proxy grep -n "columnTypes(" daemon/src` yalnızca `view()`'i ve `store.ts`'teki store metodunu göstermeli.)

- [ ] **Step 4: `view()`'i yeniden sırala**

`view()`'in doc yorumunu ve `const s = summary(d, r);` satırından `// the next call, ready: …` yorumuna kadar olan bölümü şununla değiştir. `// the next call, ready` yorumundan fonksiyonun sonuna kadar olan bölüm (`const hint = v.hint;`, `noteCuts`, `fit`, `row_cut` döngüsü, `return v`) aynen kalır.

```ts
/**
 * A run and a page of its rows. b: the budget goes to the meta first — past half of it shape groups shrink to key + count,
 * column types to a count per type (column_types_cut) and the columns shown halve down to 10 — then rows are dropped from the
 * end to fit (next_offset then points at the first row left out) and a lone row over it is cut harder (row_cut); with b off
 * only the 1 MB page cap applies.
 */
function view(d: Deps, runId: string, offset: number, limit: number, b: Budget = BUDGET) {
  // ponytail: error, url and sink_errors are never cut — a run whose error alone is over the budget answers over it
  const r = d.store.getRun(runId);
  if (!r) throw new Error(`unknown run_id ${runId}`);
  const s = summary(d, r);
  const all = d.store.columns(runId);
  const types = d.store.columnTypes(runId);
  const empty = s.row_count === 0 && r.status !== "running" && r.status !== "cancelled";
  const quality = FAILABLE.has(s.mode) ? d.store.quality(runId) : {};
  const pages = Object.values(quality).reduce((a, b) => a + b, 0);
  const notOk = pages - (quality.ok ?? 0);
  // ponytail: the first 5000 rows of an api / json run, for agents only (the masa reads with the budget off)
  const spec = JSON.parse(r.spec) as RunSpec;
  const shapes = (s.mode === "api" || s.mode === "json") && limit && b.responseChars && !picked(spec) ? shapeGroups(d.store.rows(runId, 0, 5000)) : undefined;
  const shapeHint = shapes
    ? `rows have ${shapes.groups.length} shapes (${shapes.groups.map((g) => `${g.key} ${g.count}`).join(", ")})${shapes.filter ? ` — ${s.mode}.filter "${shapes.filter}" keeps the first` : " — fields picks the columns of one"}`
    : undefined;
  const emptyUrls = quality.empty ?? 0;
  const failedUrls =
    s.mode === "json" && pages
      ? [
          pages > emptyUrls ? `${pages - emptyUrls} URLs failed — their rows have _status and _error (an HTTP error keeps the start of the response body)` : "",
          emptyUrls ? `${emptyUrls} URLs answered no items — their rows have _status empty and a _warning saying why` : "",
        ]
          .filter(Boolean)
          .join("; ")
      : undefined;
  const joins = r.join_stats ? (JSON.parse(r.join_stats) as (JoinCounts & { run_id: string })[]) : undefined;
  // the first row of a repeated key is a silent choice (an AA model's High score instead of its Max): say so, and how to choose
  const firstTaken = joins
    ?.map((j, i) => (j.picked === "first" ? `join[${i}]: ${j.duplicate_keys} extra rows of repeated keys — the first row of each key was taken; pick {max: "<column>"} or {min: "<column>"} chooses one` : ""))
    .filter(Boolean)
    .join("; ");
  /** The answer without its rows, showing the first n columns; slim: shape groups as key + count, column types as counts. */
  const meta = (n: number, slim: boolean) => {
    const columns = b.responseChars ? all.slice(0, n) : all;
    const columnsMore = all.length - columns.length || undefined;
    const ct = columnTypes(types, new Set(columns));
    const rest = failedUrls
      ? failedUrls
      : notOk
        ? `${notOk} of ${pages} pages did not come out fully (partial, empty or failed) — see quality and the _warning / _error columns`
        : columnsMore
          ? `${columnsMore} more columns not shown (rows show the first ${columns.length}) — ${s.mode === "api" || s.mode === "json" ? `${s.mode}.fields picks the ones you need; ` : ""}export_run writes all`
          : shapeHint;
    return {
      ...s,
      browser: r.browser,
      error: r.error ?? undefined,
      sink_errors: r.sink_errors ? (JSON.parse(r.sink_errors) as string[]) : undefined,
      columns,
      columns_more: columnsMore,
      column_types: slim && ct ? typeCounts(ct) : ct,
      column_types_cut: slim && ct ? (true as const) : undefined,
      rows: [] as Row[],
      next_offset: null as number | null,
      truncated: undefined as true | undefined,
      row_cut: undefined as true | undefined,
      cells_cut: undefined as number | undefined,
      quality: pages ? quality : undefined,
      robots: robotsOf(spec, r.error, quality, pages),
      join: joins,
      shape_groups: slim ? shapes?.groups.map(({ key, count }) => ({ key, count })) : shapes?.groups,
      hint: empty ? HINTS[s.mode] : [firstTaken, rest].filter(Boolean).join("; ") || undefined,
    };
  };
  let n = MAX_COLUMNS;
  let slim = false;
  const over = () => !!b.responseChars && JSON.stringify(meta(n, slim)).length > b.responseChars / 2;
  if (over()) slim = true;
  while (n > MIN_COLUMNS && over()) n = Math.max(MIN_COLUMNS, n >> 1);
  const v = meta(n, slim);
  const shown = new Set(v.columns);
  const only = (row: Row): Row => (v.columns.length < all.length ? Object.fromEntries(Object.entries(row).filter(([k]) => shown.has(k))) : row);
  const rows = v.rows;
  const raws: Row[] = [];
  const cuts: number[] = []; // cells cut per row
  let bytes = 0;
  for (const raw of d.store.rows(runId, offset, limit)) {
    const cut = { n: 0 };
    const row = cutRow(only(raw), b.cellChars, cut);
    bytes += Buffer.byteLength(JSON.stringify(row));
    if (rows.length && bytes > MAX_RESPONSE_BYTES) {
      v.truncated = true;
      break;
    }
    raws.push(raw);
    rows.push(row);
    cuts.push(cut.n);
  }
  v.next_offset = offset + rows.length < s.row_count ? offset + rows.length : null;
```

Notlar:
- JSON'daki alan sırası bugünküyle aynı kalır; `rows`, `next_offset` ve `truncated` meta nesnesinde yerlerini tutar.
- `fit(v, ["rows"], …)` ve `row_cut` döngüsü `v.rows` ile aynı dizi olan `rows` üzerinde çalışmaya devam eder.
- `over()` her çağrıda meta'yı yeniden kurar (en fazla ~5 kez, satırsız). Pahalı kısım olan `shapeGroups` taraması bir kez yapılır.

- [ ] **Step 5: Testlerin geçtiğini gör**

Run: `rtk proxy npx vitest run daemon/test/api.test.ts`
Expected: PASS. Mevcut "a run of 300 columns…" testi (24000'de 100 kolon, 50 tip adı) değişmeden geçmeli. Geçmezse meta küçültmenin varsayılan bütçede de açıldığını gösterir; raporla.

- [ ] **Step 6: Bütün daemon testleri ve typecheck**

Run: `rtk proxy npx vitest run daemon/test`
Expected: PASS. Bilinen yük altı titrek testler: contacts "stops at 100 pages", tools.test.tsx "List", extension solver.test.ts "a solve slower than the wait". Bunlar düşerse tek başına yeniden koş.

Run: `npm run typecheck`
Expected: hatasız. `v.shape_groups`'un tipi `ShapeGroup[] | {key, count}[] | undefined` birleşimidir; testteki `full.shape_groups?.[0].columns?.length` bu yüzden `?.` kullanıyor.

- [ ] **Step 7: Commit**

```bash
git add daemon/src/api.ts daemon/test/api.test.ts
git commit -m "feat(daemon): the answer budget goes to the meta first — shape groups to key + count, column types to counts, fewer columns, then rows

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: get_run açıklaması ve README

**Files:**
- Modify: `daemon/src/mcp.ts` (get_run açıklaması ~65)
- Modify: `README.md:34`
- Test: mevcut `daemon/test/skill.test.ts`

Düzenlemeleri python ile, tam alt-dize değiştirme ve bir kez geçtiğini kontrol eden bir `assert` ile yap (BSD sed bu metinleri bozuyor).

- [ ] **Step 1: get_run açıklaması**

`daemon/src/mcp.ts`'teki get_run açıklamasında `and a lone row over the budget is cut shorter (row_cut).` parçasını şununla değiştir:

```
and a lone row over the budget is cut shorter (row_cut). A small max_response_chars (≥ 2000) holds too: past half of it the meta shrinks first — shape_groups to key + count, column_types to a count per type (column_types_cut: true), the columns shown halve down to 10 (columns_more counts the rest) — then rows.
```

(get_run açıklaması çift tırnaklı bir string; eklenen metinde çift tırnak yok.)

- [ ] **Step 2: README**

`README.md:34`'te `Pass `max_cell_chars: 0` and `max_response_chars: 0` for whole data,` parçasının hemen önüne ekle:

```
A smaller `max_response_chars` (at least 2000) holds as well: the meta shrinks first (`shape_groups` to key and count, `column_types` to a count per type, fewer columns), then rows. 
```

- [ ] **Step 3: Testler ve typecheck**

Run: `rtk proxy npx vitest run daemon/test/skill.test.ts daemon/test/api.test.ts`
Expected: PASS.

Run: `npm run typecheck`
Expected: hatasız.

- [ ] **Step 4: Commit**

```bash
git add daemon/src/mcp.ts README.md
git commit -m "docs: a small max_response_chars shrinks the meta first, in get_run and the README

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Son doğrulama

- [ ] **Step 1: Tüm birim testleri ve typecheck**

Run: `rtk proxy npx vitest run`
Expected: PASS (titrek testler için Task 2 Step 6'daki not geçerli).

Run: `npm run typecheck`
Expected: hatasız.

- [ ] **Step 2: e2e (sahte HOME ile)**

```bash
S=/private/tmp/claude-501/-Users-batuhan-Desktop-Projeler-Web-Scraper--claude-worktrees-sharp-hopper-2cdc7c/0132131e-ac2c-408e-875e-31cc620790b1/scratchpad
mkdir -p $S/home $S/tmp
HOME=$S/home TMPDIR=$S/tmp PLAYWRIGHT_BROWSERS_PATH=/Users/batuhan/Library/Caches/ms-playwright rtk proxy npm run test:e2e
```

Expected: PASS (50 test). e2e'deki `JSON.stringify(table).length ≤ 24_000` kontrolleri varsayılan bütçede değişmeden geçmeli.

- [ ] **Step 3: Kabul kontrolü (spec §4.4)**

- 485 kolonluk, 7 şekilli fixture'da 2000 / 4000 / 24000 için yanıt ≤ bütçe ("a small max_response_chars holds…")
- 24000'de bugünkü içerik: 100 kolon, tip adları, tam şekil grupları ("a run of 300 columns…", "…holds" içindeki `full`)
- 1–1999 reddediliyor ("max_response_chars is 0 (no cap) or at least 2000")
- bütçe kapalıyken hiçbir şey küçülmüyor ("with the budget off nothing shrinks…")

Canlıya alma bu fazın parçası değil; [[live-mcp-uses-repo-build]] adımları Faz 8'de bütün turla birlikte yapılır.
