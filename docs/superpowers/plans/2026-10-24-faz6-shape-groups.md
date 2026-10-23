# Faz 6 — `shape_groups` ayırıcı kolonla: uygulama planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Karışık şekilli bir api / json run'ında `shape_groups` grupları gerçekten ayırt etsin. 3. turda iki sorun vardı:
- AA'nın 616 kaydı 7 gruba bölündü (184 + 158 + 72 + 65 + 58 + 48 + 31). Bunların 5'i aynı metinle başlayan anahtarlar taşıyordu; asıl ayırıcı olan `benchmark_data.model_type` kullanılmadı ve skill'deki `model_type=llm` örneği gerçekleşmedi.
- catalog/models'te iki grubun anahtarı birebir aynıydı. Hint de anahtarları tekrarladığı için ~1,3K tutuyordu.

**Kaynak:** [Spec §4.7](../specs/2026-10-23-hasat-ucuncu-tur-design.md) (R7 / A8).

**Architecture:** Değişiklik `shared/src/shapes.ts` `shapeGroups` ve `daemon/src/api.ts`'teki hint satırıyla sınırlı.

1. **Tür kolonu (`by`):** Kümeler bugünkü gibi Jaccard benzerliğiyle kurulur. Sonra en az 2 satırlı kümelerin hepsinde ortak olan ve her kümede baskın tek değeri bulunan bir kolon aranır. Bu kolon 2 ile 10 arasında farklı değer taşımalı; birden çok aday varsa en çok değerli olan seçilir. AA'da bu kolon `model_type`: 5 llm kümesinin hepsi `llm`.
2. **Gruplama:** Tür kolonu bulunursa satırlar kümelere göre değil o kolonun **değerine** göre gruplanır. En az 2 satırı olan her değer bir grup olur (en fazla 10 değer olduğu için %5 eşiği burada uygulanmaz). Kalan satırlar `other`'a gider. AA'da sonuç: `llm 568`, `text-to-image 27`, `text-to-video 8`, `image-to-video 8`, `text-to-speech 5`.
3. **Tür kolonu yoksa:** Bugünkü küme mantığı ve `tell` arama aynen çalışır. Anahtar, grubun kendi kolonları arasından **yalnızca o grupta olanlarla** kurulur; böyle kolon yoksa bugünkü gibi grubun kendi kolonları kullanılır. Böylece catalog'daki iki grup ortak ilk üç kolonla aynı adı almaz.
4. **Hint:** Anahtarları tekrarlamaz: `rows have N shapes by model_type (shape_groups) — json.filter "…" keeps the largest (568 rows)`. Filter yoksa `rows have N shapes (shape_groups) — fields picks the columns of one`.
5. `shapeGroups` sonucuna `by?` eklenir (hint bunu kullanır). `ShapeGroup` tipi değişmez, bu yüzden Faz 4'ün meta küçültmesi aynen çalışır.

**İnceleme sonrası değişiklik:** Task 1'deki tür kolonu kuralı, gerçek AA run'ı salt-okunur yeniden oynatılınca çalışmadı (medya modelleri tek bir karışık kümede). Kural, karışık bir kümeye izin verecek şekilde değişti (commit 0cb6c34); 10 grup sınırı ölü kod olduğu için kaldırıldı (3ab99b2). Ayrıntı spec §4.7'de.

**Spec'ten bilinçli sapma:** Spec "yine çakışırsa `#2`, `#3` eklenir" diyor. Jaccard kümelemesi aynı kolonları dolduran satırları zaten tek kümede topladığı için, yalnızca o gruba ait kolonlarla kurulan anahtarların çakışması pratikte kurulamıyor; test bile yazılamadı. Numaralandırma eklenmedi (YAGNI).

**Tech Stack:** TypeScript, Vitest. Testler repo kökünden `rtk proxy npx vitest run <dosya>` ile koşulur (rtk, vitest çıktısını yutar). Typecheck `npm run typecheck`. e2e sahte HOME ile koşulur (Task 3).

---

## Dosya yapısı

| Dosya | Değişiklik |
| --- | --- |
| `shared/src/shapes.ts` | `MAX_KINDS`, tür kolonuna göre gruplama, yalnızca gruba ait kolonlarla anahtar, sonuçta `by` |
| `daemon/src/api.ts` | `shapeHint` metni (~`const shapeHint = …`) |
| `extension/test/shapes.test.ts` | yeni testler |
| `daemon/test/api.test.ts:857` | hint beklentisi |
| `skill/SKILL.md:48`, `README.md:137` | shape_groups cümleleri |

---

### Task 1: `shapeGroups` tür kolonuyla gruplar; anahtarlar ayırt eder

**Files:**
- Modify: `shared/src/shapes.ts`
- Test: `extension/test/shapes.test.ts`

- [ ] **Step 1: Failing testleri yaz**

`extension/test/shapes.test.ts`'in `describe("shapeGroups", …)` bloğunun sonuna ekle:

```ts
  it("shapes that share a value of one column are one group by that value: AA's LLM shapes are all model_type=llm", () => {
    // five LLM shapes (each with its own evaluations), then image, video and speech models, and one lone music model
    const llmShape = (s: number) => (i: number): Row => ({ slug: `l${s}-${i}`, model_type: "llm", intel: i, [`e${s}_1`]: 1, [`e${s}_2`]: 2, [`e${s}_3`]: 3, [`e${s}_4`]: 4 });
    const t2i = (i: number): Row => ({ slug: `i${i}`, model_type: "text-to-image", elo: 1000 + i, style: "photo" });
    const t2v = (i: number): Row => ({ slug: `v${i}`, model_type: "text-to-video", elo_video: 900 + i, max_seconds: 10 });
    const tts = (i: number): Row => ({ slug: `s${i}`, model_type: "text-to-speech", voices: i });
    const rows = [...[1, 2, 3, 4, 5].flatMap((s) => range(20).map(llmShape(s))), ...range(6).map(t2i), ...range(3).map(t2v), ...range(2).map(tts), { slug: "m1", model_type: "music", bpm: 120 }];
    const g = shapeGroups(rows)!;
    expect(g.by).toBe("model_type");
    expect(g.filter).toBe("$.model_type == 'llm'");
    expect(g.groups.map((x) => `${x.key} ${x.count}`)).toEqual([
      "model_type=llm 100",
      "model_type=text-to-image 6",
      "model_type=text-to-video 3",
      "model_type=text-to-speech 2",
      "other 1",
    ]);
    expect(g.groups[0].columns).toEqual(["intel"]); // each evaluation set is under half of the LLMs
  });

  it("a column of many values (an id, a name) is no kind; among kinds, the one with more values wins", () => {
    const a = range(10).map((i): Row => ({ id: `a${i}`, free: true, kind: "chat", x: i, y: i }));
    const b = range(10).map((i): Row => ({ id: `b${i}`, free: false, kind: "image", p: i, q: i, r: i }));
    const c = range(10).map((i): Row => ({ id: `c${i}`, free: true, kind: "audio", s: i, t: i, u: i, v: i }));
    const g = shapeGroups([...a, ...b, ...c])!;
    expect(g.by).toBe("kind"); // free also tells the shapes apart, but with 2 values against 3
    expect(g.groups.map((x) => x.key)).toEqual(["kind=chat", "kind=image", "kind=audio"]);
  });

  it("without a telling column each key names the columns only that group has, so two groups never read alike", () => {
    // catalog-like: both endpoint shapes start with the same three columns
    const base = (i: number) => ({ "endpoint.id": i, "endpoint.name": `e${i}`, "endpoint.context_length": 1000 });
    const a = range(10).map((i): Row => ({ ...base(i), "pricing.prompt": i, "pricing.completion": i, "pricing.image": i }));
    const b = range(10).map((i): Row => ({ ...base(i), "stats.p50": i, "stats.p90": i, "stats.uptime": i }));
    const common = range(10).map((i): Row => ({ "endpoint.id": i, x: i }));
    const g = shapeGroups([...a, ...b, ...common])!;
    expect(g.by).toBeUndefined();
    const keys = g.groups.map((x) => x.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain("with pricing.prompt, pricing.completion, pricing.image");
    expect(keys).toContain("with stats.p50, stats.p90, stats.uptime");
  });
```

- [ ] **Step 2: Testlerin düştüğünü gör**

Run: `rtk proxy npx vitest run extension/test/shapes.test.ts`
Expected: Yeni üç test FAIL. `by` yok; AA benzeri fixture'da llm 5 gruba bölünüyor ve küçük türler %5 eşiğinin altında kalıp `other`'a gidiyor; catalog benzeri fixture'da iki anahtar `with endpoint.name, endpoint.context_length, …` ile başlıyor. Mevcut üç test geçmeye devam eder.

- [ ] **Step 3: `shapeGroups`'u yeniden yaz**

`shared/src/shapes.ts`'te `const MAX_COLUMNS = 10; // per group in an answer` satırının altına ekle:

```ts
const MAX_KINDS = 10; // a column with more values than this is an id or a name, not a kind
```

`shapeGroups`'un doc yorumunu ve gövdesini şununla değiştir (dosyanın üst kısmı — import'lar, `ShapeGroup`, eşikler, `filled`, `jaccard` — aynı kalır):

```ts
type Cluster = { rows: Row[] };

/**
 * Rows of different shapes (an API's LLM, image and video models in one list): a group per shape — its count and the
 * columns only it fills (the first 10) — and a filter that keeps the largest. A column with one value per shape, the same
 * for several shapes of one kind (AA's five LLM shapes, all model_type=llm), groups the rows by its value instead (by):
 * every value of 2+ rows is a group. Without one, groups are the shapes, named by the columns only they fill. Rows of
 * groups too small to name are counted as "other". Undefined when the rows are one shape. Callers pass a sample (the
 * first 5000 rows).
 */
export function shapeGroups(rows: Row[]): { groups: ShapeGroup[]; filter?: string; by?: string } | undefined {
  const clusters: (Cluster & { rep: Set<string> })[] = [];
  for (const r of rows) {
    const sig = new Set(filled(r));
    const c = clusters.find((x) => jaccard(sig, x.rep) >= SAME);
    if (c) c.rows.push(r);
    else clusters.push({ rep: sig, rows: [r] });
  }
  // the columns a group fills in at least half its rows, in the order they appear
  const colsOf = (c: Cluster) => {
    const n = new Map<string, number>();
    for (const r of c.rows) for (const k of filled(r)) n.set(k, (n.get(k) ?? 0) + 1);
    return [...n].filter(([, v]) => v >= c.rows.length / 2).map(([k]) => k);
  };
  const commonOf = (cs: Cluster[]) => cs.map(colsOf).reduce((a, b) => a.filter((k) => b.includes(k)));
  // the value (nearly) every row of c holds in k
  const dominant = (c: Cluster, k: string) => {
    const n = new Map<string, number>();
    for (const r of c.rows) n.set(cellText(r[k]), (n.get(cellText(r[k])) ?? 0) + 1);
    const [v, count] = [...n].sort((a, b) => b[1] - a[1])[0];
    return count >= c.rows.length * DOMINANT ? v : undefined;
  };
  const bySize = (a: Cluster, b: Cluster) => b.rows.length - a.rows.length;
  // a kind: a column every shape of 2+ rows fills with one value of its own — 2 to MAX_KINDS values; the most values wins
  const shaped = clusters.filter((c) => c.rows.length >= 2);
  const kinds =
    shaped.length >= 2
      ? commonOf(shaped)
          .map((k) => ({ k, vs: new Set(shaped.map((c) => dominant(c, k))) }))
          .filter(({ vs }) => !vs.has(undefined) && vs.size >= 2 && vs.size <= MAX_KINDS)
      : [];
  const by = kinds.sort((a, b) => b.vs.size - a.vs.size)[0]?.k;
  let big: Cluster[];
  if (by) {
    const byValue = new Map<string, Row[]>();
    for (const r of rows) {
      const v = cellText(r[by]);
      if (!byValue.has(v)) byValue.set(v, []);
      byValue.get(v)!.push(r);
    }
    big = [...byValue].filter(([v, rs]) => v && rs.length >= 2).map(([, rs]) => ({ rows: rs })).sort(bySize);
  } else big = clusters.filter((c) => c.rows.length >= Math.max(2, rows.length * MIN_SHARE)).sort(bySize);
  if (big.length < 2) return undefined;
  const cols = big.map(colsOf);
  const common = cols.reduce((a, b) => a.filter((k) => b.includes(k)));
  // without a kind: a common column with one value in (nearly) every row of each group, different per group
  const tell =
    by ??
    common.find((k) => {
      const vs = big.map((c) => dominant(c, k));
      return vs.every((v) => v !== undefined) && new Set(vs).size === vs.length;
    });
  const owns = cols.map((c) => c.filter((k) => !common.includes(k)));
  const groups: ShapeGroup[] = big.map((c, i) => {
    const own = owns[i];
    // name a group by the columns only it has (two catalog shapes start with the same three), else by its own
    const only = own.filter((k) => !owns.some((o, j) => j !== i && o.includes(k)));
    const name = only.length ? only : own;
    const key = tell ? `${tell}=${dominant(c, tell)}` : name.length ? `with ${name.slice(0, 3).join(", ")}${name.length > 3 ? ", …" : ""}` : "common columns only";
    return { key, count: c.rows.length, columns: own.slice(0, MAX_COLUMNS), ...(own.length > MAX_COLUMNS ? { columns_more: own.length - MAX_COLUMNS } : {}) };
  });
  // the rows of groups too small to name: the counts add up to the rows
  const rest = rows.length - big.reduce((n, c) => n + c.rows.length, 0);
  if (rest) groups.push({ key: "other", count: rest, columns: [] });
  return tell ? { groups, filter: `$.${tell} == '${dominant(big[0], tell)!.replace(/'/g, "\\'")}'`, by: tell } : { groups };
}
```

Notlar:
- `by` ile gruplanan her grupta o kolonun değeri satırların %100'üdür, bu yüzden `dominant(c, tell)` her zaman tanımlıdır.
- `common` artık değer gruplarına göre hesaplanır. AA'da llm grubunun kendi kolonları `intel` olur; değerlendirme setlerinin her biri llm satırlarının yarısından azında bulunduğu için listeye girmez.
- Sonuçtaki `by`, tür kolonu ya da ondan bağımsız bulunan `tell` kolonudur; hint bunu kullanır.

- [ ] **Step 4: Testlerin geçtiğini gör**

Run: `rtk proxy npx vitest run extension/test/shapes.test.ts`
Expected: PASS (6 test). Mevcut "rows of several shapes…" testi değişmeden geçmeli: llm 12, image 12, video 6 artık `model_type` değerine göre gruplanıyor, sonuç aynı. Geçmezse gerçek çıktıyı raporla.

- [ ] **Step 5: Bütün testler ve typecheck**

Run: `rtk proxy npx vitest run extension/test daemon/test`
Expected: PASS, ama `daemon/test/api.test.ts:857`'deki hint beklentisi hariç. O satır Task 2'de değişiyor. Faz 4'ün 485 kolonluk fixture'ı (`model_type: type_0…6`) artık `model_type` ile gruplanır; meta küçültme testleri değişmeden geçmeli.

Run: `npm run typecheck`
Expected: hatasız.

- [ ] **Step 6: Commit**

```bash
git add shared/src/shapes.ts extension/test/shapes.test.ts
git commit -m "feat(shared): shape_groups group by a kind column's value (AA's LLM shapes are one model_type=llm group); keys name the columns only a group has

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Hint anahtarları tekrarlamaz; skill ve README

**Files:**
- Modify: `daemon/src/api.ts` (`const shapeHint = …`)
- Modify: `daemon/test/api.test.ts:857`
- Modify: `skill/SKILL.md:48`, `README.md:137`

- [ ] **Step 1: Failing testi güncelle**

`daemon/test/api.test.ts:857`'deki beklentiyi değiştir:

```ts
    expect(r.hint).toBe("rows have 2 shapes by model_type (shape_groups) — json.filter \"$.model_type == 'llm'\" keeps the largest (6 rows)");
```

Run: `rtk proxy npx vitest run daemon/test/api.test.ts -t "mixed shapes"`
Expected: FAIL (eski metin anahtarları listeliyor).

- [ ] **Step 2: `shapeHint`**

`daemon/src/api.ts`'teki `const shapeHint = …` ifadesini değiştir:

```ts
  const shapeHint = shapes
    ? `rows have ${shapes.groups.length} shapes${shapes.by ? ` by ${shapes.by}` : ""} (shape_groups)${shapes.filter ? ` — ${s.mode}.filter "${shapes.filter}" keeps the largest (${shapes.groups[0].count} rows)` : " — fields picks the columns of one"}`
    : undefined;
```

- [ ] **Step 3: SKILL.md ve README**

Düzenlemeleri python ile, tam alt-dize değiştirme ve bir kez geçtiğini kontrol eden bir `assert` ile yap.

`skill/SKILL.md:48`'deki `(`model_type=llm`, `=image`…, or named by their own columns, with the rest as `other`)` parçasını şununla değiştir:

```
(by a kind column's value — `model_type=llm`, `=image`…, several LLM shapes being one `llm` group — or, without one, named by the columns only that group has; rare ones count as `other`)
```

`README.md:137`'deki `named by their own columns when no column tells them apart; rows of rare shapes count as `other`) and a hint with the `filter` that keeps one.` parçasını şununla değiştir:

```
grouped by a kind column's value when one tells the shapes apart (several LLM shapes are one `model_type=llm` group), else named by the columns only that group has; rows of rare shapes count as `other`) and a hint with the `filter` that keeps the largest.
```

- [ ] **Step 4: Testler ve typecheck**

Run: `rtk proxy npx vitest run daemon/test extension/test`
Expected: PASS. Bilinen yük altı titrek testler: contacts "stops at 100 pages", tools.test.tsx "List", extension solver.test.ts "a solve slower than the wait". Bunlar düşerse tek başına yeniden koş.

Run: `npm run typecheck`
Expected: hatasız.

- [ ] **Step 5: Commit**

```bash
git add daemon/src/api.ts daemon/test/api.test.ts skill/SKILL.md README.md
git commit -m "feat(daemon): the shape hint names the kind column and the filter, not every key; skill and README follow

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Son doğrulama

- [ ] **Step 1: Tüm birim testleri ve typecheck**

Run: `rtk proxy npx vitest run`
Expected: PASS.

Run: `npm run typecheck`
Expected: hatasız.

- [ ] **Step 2: e2e (sahte HOME ile)**

```bash
S=/private/tmp/claude-501/-Users-batuhan-Desktop-Projeler-Web-Scraper--claude-worktrees-sharp-hopper-2cdc7c/0132131e-ac2c-408e-875e-31cc620790b1/scratchpad
mkdir -p $S/home $S/tmp
HOME=$S/home TMPDIR=$S/tmp PLAYWRIGHT_BROWSERS_PATH=/Users/batuhan/Library/Caches/ms-playwright rtk proxy npm run test:e2e
```

Expected: PASS (50 test). `mcp.e2e.test.ts:392` (`model_type=llm:12`, `=image:12`, `=video:6`) değişmeden geçmeli.

- [ ] **Step 3: Kabul kontrolü (spec §4.7)**

- AA benzeri fixture (5 llm şekli + türler) → türe göre gruplar, filter `model_type == 'llm'` ("shapes that share a value…")
- catalog benzeri fixture (aynı ilk üç kolon) → benzersiz anahtarlar ("without a telling column…")
- hint anahtarları tekrarlamıyor, filter'ı veriyor (api "mixed shapes")
- toplamlar `row_count`'a eşit (`other` dahil): mevcut "…small shapes add up as other" ve yeni AA testi

Canlıya alma bu fazın parçası değil; [[live-mcp-uses-repo-build]] adımları Faz 8'de bütün turla birlikte yapılır. `shared` hem daemon'a hem extension'a girdiği için canlıya alırken extension da yeniden yüklenmeli.
