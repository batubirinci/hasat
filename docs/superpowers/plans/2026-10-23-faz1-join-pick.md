# Faz 1 — `join[].pick`: uygulama planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tekrar eden anahtarlı bir kaynaktan join yapılırken ajan hangi satırın alınacağını seçebilsin (`pick: {max | min: kolon}`). Seçmediğinde Hasat ilk satırı aldığını açıkça söylesin. Böylece 3. turdaki 59 modellik sessiz zekâ hatası Hasat içinde kapanır.

**Kaynak:** [Spec §4.1](../specs/2026-10-23-hasat-ucuncu-tur-design.md) (R1).

**Architecture:** Değişiklik yalnızca daemon tarafında (`combine.ts` `joinRows`) ve paylaşılan tipte (`JoinSpec`). `joinOptions` şeması scrape ile recipe arasında ortak olduğu için `pick` iki tarafa da aynı yerden girer. Recipe'in `join[].recipeId`'si `api.ts:503`'te `...j` ile `JoinSpec`'e aktarılıyor, yani ek bir kablolama gerekmiyor. Join sayıları (`JoinCounts`) zaten run'a yazılıp her yanıtta dönüyor; `picked` bu sayılara eklenir ve hint `view()` içinde bu sayılardan üretilir.

**Tech Stack:** TypeScript, zod, Vitest. Testler repo kökünden `rtk proxy npx vitest run <dosya>` ile koşulur (rtk, vitest çıktısını yutar). Typecheck `npm run typecheck`.

**Spec'ten küçük bir netleştirme:** `picked` yalnızca `duplicate_keys > 0` olduğunda yazılır. Tekrar yoksa seçim de yoktur; böylece mevcut yanıtlar ve testler değişmez, yanıt da kısa kalır.

**Doküman:** Tool açıklaması, skill ve README bu fazda güncellenir (Task 4). Spec §5 dokümantasyonu Faz 8'e koyuyor, ama canlı build'in açıklaması özellikten geri kalmasın diye her faz kendi satırlarını kendisi günceller. Faz 8 yalnızca bütünü gözden geçirir.

---

## Dosya yapısı

| Dosya | Değişiklik |
| --- | --- |
| `shared/src/recipe.ts` | `JoinSpec`'e `pick?: {max: string} \| {min: string}` |
| `daemon/src/schemas.ts` | `joinOptions`'a `pick` şeması; scrape `join` açıklaması |
| `daemon/src/combine.ts` | `joinRows`: seçim, `pick` kolonu denetimi, `JoinCounts.picked` |
| `daemon/src/api.ts` | `view()`: `picked: "first"` olan join'ler için hint |
| `daemon/src/mcp.ts` | scrape açıklamasında join cümlesi |
| `skill/SKILL.md`, `README.md` | join'in tekrar eden anahtar davranışı |
| `daemon/test/combine.test.ts` | `pick` birim testleri; mevcut tekrar testi `picked: "first"` ile |
| `daemon/test/api.test.ts` | scrape + recipe uçtan uca; hint; şema |

---

### Task 1: `JoinSpec.pick` tipi ve `joinRows` seçimi

**Files:**
- Modify: `shared/src/recipe.ts:20`
- Modify: `daemon/src/combine.ts` (`JoinCounts` ve `joinRows`)
- Test: `daemon/test/combine.test.ts` (`describe("joinRows")`)

- [ ] **Step 1: Failing testleri yaz**

`daemon/test/combine.test.ts`'te `describe("joinRows", …)` içine, mevcut `"a repeated key takes the first row…"` testinin hemen altına ekle:

```ts
  it("pick max / min takes the row with the greatest / least number of a repeated key; none → the first", () => {
    const aa = [
      { slug: "a", variant: "High", intel: 53.6 },
      { slug: "a", variant: "Max", intel: 57.6 },
      { slug: "a", variant: "Low", intel: null },
      { slug: "b", variant: "only", intel: "41.5" },
    ];
    const base = [{ permaslug: "a" }, { permaslug: "b" }];
    const on = { permaslug: "slug" };
    expect(joinRows(base, aa, { on, pick: { max: "intel" } })).toEqual({
      rows: [{ permaslug: "a", variant: "Max", intel: 57.6 }, { permaslug: "b", variant: "only", intel: "41.5" }],
      stat: { matched: 2, unmatched: 0, duplicate_keys: 2, picked: "max:intel" },
    });
    expect(joinRows(base, aa, { on, pick: { min: "intel" } }).rows[0]).toMatchObject({ variant: "High", intel: 53.6 });
    expect(joinRows(base, aa, { on }).rows[0]).toMatchObject({ variant: "High" });
    expect(joinRows(base, aa, { on }).stat.picked).toBe("first");
  });

  it("pick: a number written as text compares as a number, a tie keeps the first, a row with no number never wins", () => {
    const other = [
      { k: "a", n: "9", tag: "nine" },
      { k: "a", n: "10", tag: "ten" },
      { k: "a", n: 10, tag: "ten again" },
      { k: "a", n: "n/a", tag: "text" },
    ];
    expect(joinRows([{ k: "a" }], other, { on: { k: "k" }, pick: { max: "n" } }).rows[0]).toMatchObject({ tag: "ten" });
    expect(joinRows([{ k: "a" }], [{ k: "a", n: null, tag: "x" }, { k: "a", n: 1, tag: "y" }], { on: { k: "k" }, pick: { min: "n" } }).rows[0]).toMatchObject({ tag: "y" });
  });

  it("pick names a column the other run must have", () => {
    expect(() => joinRows([{ k: "a" }], [{ k: "a", v: 1 }], { on: { k: "k" }, pick: { max: "intel" } })).toThrow("the other run has no column intel; columns: k, v");
  });

  it("no repeated key → no picked in the counts", () => {
    expect(joinRows([{ k: "a" }], [{ k: "a", v: 1 }], { on: { k: "k" }, pick: { max: "v" } }).stat).toEqual({ matched: 1, unmatched: 0, duplicate_keys: 0 });
  });
```

Mevcut `"a repeated key takes the first row and is counted; …"` testindeki beklenen `stat`'i güncelle:

```ts
      stat: { matched: 1, unmatched: 0, duplicate_keys: 1, picked: "first", skipped_columns: ["name"] },
```

- [ ] **Step 2: Testlerin düştüğünü gör**

Run: `rtk proxy npx vitest run daemon/test/combine.test.ts`
Expected: FAIL. Typecheck dışı koşuda `pick` yok sayılır; `variant: "Max"` yerine `"High"` gelir, `picked` alanı bulunmaz, `"pick names a column…"` hata atmaz.

- [ ] **Step 3: Tipi ekle**

`shared/src/recipe.ts:19-20`'yi şununla değiştir:

```ts
/**
 * Adds another run's columns to the rows whose `on` columns (this run's column → the other run's) hold the same values. A
 * repeated key gives the first row, or with pick the row whose pick column has the greatest (max) / least (min) number.
 */
export type JoinSpec = { on: Record<string, string>; columns?: string[]; prefix?: string; pick?: { max: string } | { min: string } };
```

- [ ] **Step 4: `joinRows`'u değiştir**

`daemon/src/combine.ts`'te `JoinCounts` tipini değiştir:

```ts
/**
 * What a join did, on the run for every answer. duplicate_keys counts the extra rows of repeated keys, picked says which of
 * them was used (only when there were any); skipped_columns are the other run's column names.
 */
export type JoinCounts = { matched: number; unmatched: number; duplicate_keys: number; picked?: string; skipped_columns?: string[] };
```

`need(...)` fonksiyonunun hemen altına ekle:

```ts
/** A cell as a number (numbers written as text too), else undefined: such a row never wins a pick. */
const num = (v: Cell | undefined) => {
  const t = cellText(v).trim();
  return t && NUMERIC.test(t) ? Number(t) : undefined;
};
```

`joinRows`'un doc yorumundaki cümleyi güncelle (`…of the first other row with the same key…` kısmı):

```ts
/**
 * A left join of `other` onto `base` by the on columns (base column → other's column; values compared as text): every base row
 * in order, plus `columns` (default: other's columns but its key and _ columns) of the other row with the same key — null
 * when none has it or the key is empty. A repeated key in other is counted (duplicate_keys) and never multiplies base rows:
 * the first row is used, or with pick the one whose pick column holds the greatest (max) / least (min) number (a tie keeps
 * the first; a row without a number never wins); picked says which. A column base already has is never overwritten
 * (skipped_columns lists the other run's column names; prefix renames the added ones). A failed / empty row of the other run
 * (_status) never matches.
 */
```

`joinRows`'un gövdesinde `need` çağrılarını ve index döngüsünü değiştir:

```ts
  const left = Object.keys(j.on);
  const right = Object.values(j.on);
  const [sign, by]: [number, string] = !j.pick ? [0, ""] : "max" in j.pick ? [1, j.pick.max] : [-1, j.pick.min];
  need(base, left, "this run");
  need(other, right, "the other run");
  if (j.columns) need(other, j.columns, "the other run");
  if (by) need(other, [by], "the other run");
  const keyOf = (r: Row, cols: string[]) => {
    const v = cols.map((c) => cellText(r[c]));
    return v.some((x) => !x) ? undefined : JSON.stringify(v);
  };
  /** r beats the row kept so far: its pick number is greater (max) / less (min), or the kept one has none. */
  const beats = (r: Row, kept: Row) => {
    const x = num(r[by]);
    const y = num(kept[by]);
    return x !== undefined && (y === undefined || sign * (x - y) > 0);
  };
  const index = new Map<string, Row>();
  let duplicates = 0;
  for (const r of other) {
    const k = keyOf(r, right);
    if (k === undefined || failed(r)) continue;
    const kept = index.get(k);
    if (!kept) index.set(k, r);
    else {
      duplicates++;
      if (sign && beats(r, kept)) index.set(k, r);
    }
  }
```

`return` satırındaki `stat`'i değiştir:

```ts
  const picked = duplicates ? { picked: by ? `${sign > 0 ? "max" : "min"}:${by}` : "first" } : {};
  return { rows, stat: { matched, unmatched: base.length - matched, duplicate_keys: duplicates, ...picked, ...(skipped.length ? { skipped_columns: skipped } : {}) } };
```

- [ ] **Step 5: Testlerin geçtiğini gör**

Run: `rtk proxy npx vitest run daemon/test/combine.test.ts`
Expected: PASS (yeni 4 test + güncellenen test dahil hepsi).

- [ ] **Step 6: Typecheck**

Run: `npm run typecheck`
Expected: hatasız biter.

- [ ] **Step 7: Commit**

```bash
git add shared/src/recipe.ts daemon/src/combine.ts daemon/test/combine.test.ts
git commit -m "feat(daemon): joinRows pick {max | min} — a repeated key's row by the greatest / least number; picked in the counts

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: `pick` şeması (scrape ve recipe)

**Files:**
- Modify: `daemon/src/schemas.ts:92-96` (`joinOptions`) ve `:205-207` (scrape `join` açıklaması)
- Test: `daemon/test/api.test.ts` (`describe("aggregate and join")` içindeki `"schemas: …"` testi)

- [ ] **Step 1: Failing testi yaz**

`daemon/test/api.test.ts`'te `it("schemas: fn is min | max | median | count; …")` testinin sonuna (kapanan `});`'dan önce) ekle:

```ts
    const run_id = randomUUID();
    expect(scrapeArgs.parse({ mode: "json", url, join: [{ run_id, on: { a: "a" }, pick: { max: "intel" } }] }).join?.[0].pick).toEqual({ max: "intel" });
    expect(() => scrapeArgs.parse({ mode: "json", url, join: [{ run_id, on: { a: "a" }, pick: { avg: "intel" } }] })).toThrow();
    expect(() => scrapeArgs.parse({ mode: "json", url, join: [{ run_id, on: { a: "a" }, pick: { max: "a", min: "b" } }] })).toThrow();
```

Recipe tarafı aynı `joinOptions`'ı kullanıyor; recipe'in `pick`'i kaydedip geçirdiğini Task 3'teki `saveRecipe` + `runRecipe` testi gösteriyor.

- [ ] **Step 2: Testin düştüğünü gör**

Run: `rtk proxy npx vitest run daemon/test/api.test.ts -t "schemas: fn is"`
Expected: FAIL. `.strict()` join nesnesi bilinmeyen `pick` anahtarını reddeder ("Unrecognized key(s) in object: 'pick'").

- [ ] **Step 3: Şemayı ekle**

`daemon/src/schemas.ts`'te `joinOptions`'ı değiştir:

```ts
/** The join options of scrape and recipes alike (they name the other run differently). */
export const joinOptions = {
  on: joinOn,
  columns: z.array(column).min(1).max(100).optional().describe("the other run's columns to add (default: all but its key and _ columns)"),
  prefix: z.string().min(1).max(50).optional().describe("put before the added columns' names; a column this run already has is never overwritten (join lists it in skipped_columns)"),
  pick: z
    .union([z.object({ max: column }).strict(), z.object({ min: column }).strict()])
    .optional()
    .describe('a repeated key in the other run: use the row whose column holds the greatest (max) or least (min) number, e.g. {max: "intelligence_index"} (default: the first row; a tie keeps the first; a row without a number never wins)'),
};
```

Scrape `join`'in `.describe(...)` metnini değiştir:

```ts
    .describe(
      "after the run (and aggregate): a left join — each row keeps its place and gets the columns of the row of another run (run_id, or recipe_id's last completed run) with the same on values, null when none; a repeated key gives its first row, or pick's greatest / least; the answer's join counts matched, unmatched, duplicate_keys and picked. The last fan-out with join is the whole table: export_run writes it",
    ),
```

- [ ] **Step 4: Testin geçtiğini gör**

Run: `rtk proxy npx vitest run daemon/test/api.test.ts -t "schemas: fn is"`
Expected: PASS.

- [ ] **Step 5: Typecheck**

Run: `npm run typecheck`
Expected: hatasız. (`JoinSpec.pick` tipi ile zod'un çıkardığı `{max: string} | {min: string}` birebir uyuşur; `api.ts:135` `combineOf` değişmeden derlenir.)

- [ ] **Step 6: Commit**

```bash
git add daemon/src/schemas.ts daemon/test/api.test.ts
git commit -m "feat(daemon): join pick in the scrape and recipe schemas

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Uçtan uca `pick` ve "ilk satır alındı" hint'i

**Files:**
- Modify: `daemon/src/api.ts` (`view()`, `hint:` hesaplaması)
- Test: `daemon/test/api.test.ts` (`describe("aggregate and join")`)

- [ ] **Step 1: Failing testleri yaz**

`daemon/test/api.test.ts`'te mevcut `"join: the other runs' columns by key after aggregate; …"` testindeki beklentiyi güncelle (intel run'ında `a` iki kez geçiyor):

```ts
    expect(v.join).toEqual([
      { run_id: models, matched: 2, unmatched: 0, duplicate_keys: 0 },
      { run_id: intel, matched: 1, unmatched: 1, duplicate_keys: 1, picked: "first" },
    ]);
```

Aynı testin sonuna ekle:

```ts
    expect(v.hint).toBe('join[1]: 1 repeated keys — the first row of each was taken; pick {max: "<column>"} or {min: "<column>"} chooses one');
```

Bu testin hemen altına yeni testi ekle:

```ts
  it("join pick: the row with the greatest number of a repeated key, no first-row hint; a recipe passes pick on", async () => {
    const d = fanOut();
    const intel = seeded(d, [{ slug: "a", intel: 50 }, { slug: "a", intel: 51 }, { slug: "b", intel: 7 }]);
    const v = await scrape(d, { mode: "json", urls: ["https://a.test/s"], aggregate: agg, join: [{ run_id: intel, on: { permaslug: "slug" }, pick: { max: "intel" } }] });
    expect(v.rows.map((r) => [r.permaslug, r.intel])).toEqual([["a", 51], ["b", 7]]);
    expect(v.join).toEqual([{ run_id: intel, matched: 2, unmatched: 0, duplicate_keys: 1, picked: "max:intel" }]);
    expect(v.hint ?? "").not.toMatch(/first row of each/);

    const { recipe: m } = saveRecipe(d, { name: "intel", mode: "json", start: { urls: ["https://a.test/m"] } });
    seeded(d, [{ slug: "a", intel: 50 }, { slug: "a", intel: 51 }], m.id);
    const { recipe: s } = saveRecipe(d, { name: "series-picked", mode: "json", start: { urls: ["https://a.test/s"] }, aggregate: agg, join: [{ recipeId: m.id, on: { permaslug: "slug" }, pick: { min: "intel" } }] });
    const w = await runRecipe(d, { id: s.id });
    expect(w.rows[0]).toMatchObject({ permaslug: "a", intel: 50 });
    expect(w.join?.[0]).toMatchObject({ duplicate_keys: 1, picked: "min:intel" });
  });
```

- [ ] **Step 2: Testlerin düştüğünü gör**

Run: `rtk proxy npx vitest run daemon/test/api.test.ts -t "join"`
Expected: Yeni `pick` testi Task 1 sayesinde satır ve `picked` bakımından geçer. Güncellenen test `v.hint` satırında FAIL verir (hint `undefined` ya da başka bir metin).

- [ ] **Step 3: Hint'i ekle**

`daemon/src/api.ts`'te `view()` içinde `const v = { … }` nesnesinden hemen önce (`const columnsMore = …` satırının altına) ekle:

```ts
  const joins = r.join_stats ? (JSON.parse(r.join_stats) as (JoinCounts & { run_id: string })[]) : undefined;
  // the first row of a repeated key is a silent choice (an AA model's High score instead of its Max): say so, and how to choose
  const firstTaken = joins
    ?.map((j, i) => (j.picked === "first" ? `join[${i}]: ${j.duplicate_keys} repeated keys — the first row of each was taken; pick {max: "<column>"} or {min: "<column>"} chooses one` : ""))
    .filter(Boolean)
    .join("; ");
```

`v` nesnesinde `join:` satırını değiştir:

```ts
    join: joins,
```

`hint:` zincirinin başını değiştir (boş run'dan sonra, başarısız URL'lerden önce gelir):

```ts
    hint: empty
      ? HINTS[s.mode]
      : firstTaken
        ? firstTaken
        : failedUrls
          ? failedUrls
```

Zincirin geri kalanı (`notOk`, `columnsMore`, `shapeHint`) aynı kalır; yalnızca girintisi bir kademe artar.

- [ ] **Step 4: Testlerin geçtiğini gör**

Run: `rtk proxy npx vitest run daemon/test/api.test.ts -t "join"`
Expected: PASS.

- [ ] **Step 5: Bütün daemon testleri**

Run: `rtk proxy npx vitest run daemon/test`
Expected: PASS. Bilinen yük altı titrek testler: contacts "stops at 100 pages", tools.test.tsx "List". Bunlar düşerse tek başına yeniden koş.

- [ ] **Step 6: Typecheck ve commit**

Run: `npm run typecheck`
Expected: hatasız.

```bash
git add daemon/src/api.ts daemon/test/api.test.ts
git commit -m "feat(daemon): a join that took the first row of repeated keys says so in the hint, with pick to choose

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Tool açıklaması, skill ve README

**Files:**
- Modify: `daemon/src/mcp.ts:59` (scrape açıklaması)
- Modify: `skill/SKILL.md:20` ve `:47`
- Modify: `README.md:142`
- Test: `daemon/test/skill.test.ts` (mevcut; değişmez)

- [ ] **Step 1: scrape açıklaması**

`daemon/src/mcp.ts:59`'da şu parçayı:

```
join [{run_id | recipe_id, on: {this_col: other_col}, columns?, prefix?}]: after aggregate, a left join of other runs\' columns by key (the first row of a repeated key; a failed or empty URL\'s row never matches; null when none matches; columns this run already has are kept, skipped_columns lists them, prefix renames; the answer\'s join counts matched, unmatched and duplicate_keys)
```

şununla değiştir:

```
join [{run_id | recipe_id, on: {this_col: other_col}, columns?, prefix?, pick?}]: after aggregate, a left join of other runs\' columns by key (a repeated key gives its first row — pick {max: col} / {min: col} takes the row with the greatest / least number instead, e.g. an AA model\'s best intelligence_index of its variants; a failed or empty URL\'s row never matches; null when none matches; columns this run already has are kept, skipped_columns lists them, prefix renames; the answer\'s join counts matched, unmatched, duplicate_keys and picked)
```

- [ ] **Step 2: SKILL.md**

`skill/SKILL.md:20`'deki tablo satırında `` `join: [{run_id, on: {permaslug: "permaslug"}, columns}]` `` ifadesinden sonra şu cümleyi ekle (satırın geri kalanı aynı):

```
 (a source with several rows per key — AA's variants of a model — needs `pick: {max: "intelligence_index"}`, else the first row is used)
```

`skill/SKILL.md:47`'deki `` `join`: the first row of a repeated key is used (`duplicate_keys` counts the rest) `` parçasını şununla değiştir:

```
`join`: a repeated key gives its first row (`duplicate_keys` counts the rest, `picked: "first"`, and the hint says so) — `pick: {max: "<col>"}` or `{min: "<col>"}` takes the row with the greatest / least number instead (a tie keeps the first, a row without a number never wins)
```

- [ ] **Step 3: README**

`README.md:142`'deki `(a left join: the first row of a repeated key, `null` when none matches; the answer counts `matched`, `unmatched` and `duplicate_keys`)` parçasını şununla değiştir:

```
(a left join: a repeated key gives its first row, or with `pick: {max | min: column}` the row with the greatest / least number; `null` when none matches; the answer counts `matched`, `unmatched`, `duplicate_keys` and `picked`)
```

- [ ] **Step 4: Testler ve typecheck**

Run: `rtk proxy npx vitest run daemon/test/skill.test.ts daemon/test/api.test.ts`
Expected: PASS.

Run: `npm run typecheck`
Expected: hatasız (bir kez tool açıklamasındaki kaçmamış bir tırnak syntax hatası olarak gitti; bu adım o yüzden var).

- [ ] **Step 5: Commit**

```bash
git add daemon/src/mcp.ts skill/SKILL.md README.md
git commit -m "docs: join pick in the scrape description, skill and README

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Son doğrulama

- [ ] **Step 1: Tüm birim testleri**

Run: `rtk proxy npx vitest run`
Expected: PASS (titrek iki test için Task 3 Step 5'teki not geçerli).

- [ ] **Step 2: e2e**

Run: `rtk proxy npm run test:e2e`
Expected: PASS. `daemon/e2e/mcp.e2e.test.ts:484`'teki OpenRouter benzeri tablo testi `duplicate_keys: 0` ile `toMatchObject` kullanıyor; `picked` yalnızca tekrar olduğunda yazıldığı için değişmeden geçer.

- [ ] **Step 3: Kabul kontrolü (spec §4.1)**

Şunların her birini bir testle eşleştir; eşleşmeyen varsa test ekle:
- aynı anahtarlı 3 satır (53,6 / 57,6 / null) → `max` 57,6; `min` 53,6; `pick` yokken 53,6 + hint (combine "pick max / min…" + api "join: the other runs'…")
- sayı yazılmış metin (combine "pick: a number written as text…")
- olmayan `pick` kolonu → hata (combine "pick names a column…")
- recipe `pick`'i geçiriyor (api "join pick: …")

Canlıya alma bu fazın parçası değil; [[live-mcp-uses-repo-build]] adımları Faz 8'de bütün turla birlikte yapılır.
