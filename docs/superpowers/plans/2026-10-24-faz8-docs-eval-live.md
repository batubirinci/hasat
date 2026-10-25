# Faz 8 — Doküman gözden geçirme, 4. tur eval ve canlıya alma: uygulama planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Üçüncü tur düzeltmelerini (Faz 1–7) kapatmak:
1. Ajanın okuduğu metinleri (skill, tool açıklamaları, README) bütün olarak tutarlı hale getirmek.
2. Spec §6'nın kabul ölçülerini 4. tur eval'iyle ölçmek.
3. PR ve merge'den sonra kullanıcının canlı Hasat'ına almak.

**Kaynak:** [Spec §5 ve §6](../specs/2026-10-23-hasat-ucuncu-tur-design.md).

**Architecture:**
- Eval, bu oturumun subagent'larıyla koşulur ([[eval-via-subagents]]):
  1. `serve.ts` fixture sitesini ve yalıtılmış bir Hasat'ı açar.
  2. `subagents.ts prompts` görev başına bir prompt yazar.
  3. Görev başına bir sonnet subagent (`eval-<id>`) yalnızca `call.ts` ile Hasat çağırır.
  4. `subagents.ts report` transcript'lerden ölçer.
- Hiçbir adım kullanıcının `~/.hasat`'ına ya da 7878 portuna dokunmaz; e2e ve eval kendi HOME'larıyla koşar.
- **Çevrimdışı kabul:** 3. turun OpenRouter görevi fixture sitesinde birebir kurulur. Bunun için yeni bir AA benzeri liste eklenir: model başına 1–3 varyant, en yüksek zekâ "Max"ta. `round4-table` görevi bu listeyi, iki seri fan-out'u ve tek bir tabloyu ister. Ölçüler: çağrı ≤ 8, yerel birleştirme 0, bekleme için `list_runs`/`sleep` 0, doğru cevap. Bu, gerçek sitenin değişkenliğinden bağımsız kalan asıl kapı.
- **Canlı ölçüm (isteğe bağlı, kullanıcı onayıyla):** 3. turdaki gerçek görev openrouter.ai'da bir kez koşulur. Yaklaşık 770 istek gider (382 URL × 2 fan-out, eşzamanlılık 2). Kapsam sayıları (393 / 75 / 226 / 373 / 375) raporlanır ama kapı değildir.
- **Canlıya alma:** Push, PR ve merge kullanıcının onayıyla yapılır. Ardından [[live-mcp-uses-repo-build]]'deki dört adım uygulanır: ana checkout'ta build, daemon'u durdurma (önce çalışan run'lara bakılır), extension'ı yeniden yükleme (kullanıcı yapar) ve skill'i kopyalama (önce diff). Son olarak tek bir canlı çağrıyla yeni davranış doğrulanır.

**Tech Stack:** TypeScript, Vitest, Node `--experimental-strip-types`, Claude Code subagent'ları. Testler `rtk proxy npx vitest run …` ile koşulur (rtk, vitest çıktısını yutar). Eval cevabı subagent'ın `SubagentHandback` raporundan okunur ([[rtk-swallows-vitest]]).

---

## Dosya yapısı

| Dosya | Değişiklik |
| --- | --- |
| `skill/SKILL.md`, `README.md`, `daemon/src/mcp.ts`, `daemon/src/schemas.ts` | gözden geçirme düzeltmeleri |
| `daemon/e2e/fixtures.ts` | `AA` listesi ve `/api/aa/all` |
| `daemon/eval/tasks.ts` | `round4-table` (çevrimdışı), `live-openrouter-table` (canlı) |
| `daemon/eval/results/2026-10-24-round4.md` | eval raporu (`subagents.ts report` yazar, notlar elle) |
| `docs/superpowers/specs/2026-10-23-hasat-ucuncu-tur-design.md` | §6 tablosuna gerçekleşen değerler |

---

### Task 1: Ajan metinlerinin bütün olarak gözden geçirilmesi

**Files:**
- Modify (gerekirse): `skill/SKILL.md`, `README.md`, `daemon/src/mcp.ts`, `daemon/src/schemas.ts`

Faz 1–7'nin her biri kendi satırlarını güncelledi. Bu task, bütüne taze gözle bakar.

- [ ] **Step 1: Bağımsız okuma (subagent)**

Bir okuma subagent'ına (değişiklik yapmadan) şunları okut: `skill/SKILL.md` baştan sona, `daemon/src/mcp.ts`'teki bütün tool açıklamaları, `daemon/src/schemas.ts`'teki `.describe(...)` metinleri ve `README.md`'nin araç bölümü. Sorulacaklar:
- Birbirini tutmayan iki cümle var mı? (ör. "poll get_run", "first 100 columns", "the first row of a repeated key is used" gibi eski ifadeler; join'in "last completed run" anlatımı)
- Faz 1–7'nin yeni alanları her yerde aynı adla mı geçiyor: `pick`, `picked`, `mode: "join"`, `base`, `wait_seconds`, `limit: 0`, `column_types_cut`, `values_from`, `distinct`, `alternatives`, `fan_out_how`, `values_note`, `by`, `public_api_hints`?
- Skill'deki "One table from several sources" akışı en kısa yolu mu anlatıyor? Beklenen yol: model listesi bir kez; AA `pick` ile; iki fan-out `wait_seconds: 0` ile; tek `mode: "join"` çağrısı `wait_seconds: 240` ile; `export_run`. Bu yol ≤ 8 çağrı eder.
- Skill'in hata tablosundaki alıntılar hâlâ kodda var mı? (`daemon/test/skill.test.ts` bunu denetliyor.)

Bulguları dosya:satır ile listelettir.

- [ ] **Step 2: Düzelt**

Bulguları en küçük metin değişiklikleriyle düzelt. Kurallar:
- `mcp.ts`'teki scrape, capture_api ve save_recipe açıklamaları tek tırnaklı JS string'leridir; eklenen metinde kesme işareti kullanma.
- python ile tam alt-dize değiştir ve bir kez geçtiğini `assert` ile denetle.

- [ ] **Step 3: Testler ve typecheck**

Run: `rtk proxy npx vitest run daemon/test/skill.test.ts daemon/test/api.test.ts`
Expected: PASS.

Run: `npm run typecheck` → hatasız.

- [ ] **Step 4: Commit**

```bash
git add skill/SKILL.md README.md daemon/src/mcp.ts daemon/src/schemas.ts
git commit -m "docs: the skill, tool descriptions and README read as one after the third round

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

(Bulgu yoksa commit atlanır ve raporda "değişiklik yok" yazılır.)

---

### Task 2: Fixture'da AA benzeri liste ve `round4-table` görevi

**Files:**
- Modify: `daemon/e2e/fixtures.ts` (`LLMS`'in altına `AA`; `/stats/series`'in yanına `/api/aa/all`)
- Modify: `daemon/eval/tasks.ts` (join görevlerinin sonuna `round4-table`; canlı görevlerin sonuna `live-openrouter-table`)
- Test: `daemon/test/eval.test.ts` (mevcut; görev listesi ve beklenen değerler)

- [ ] **Step 1: Fixture**

`daemon/e2e/fixtures.ts`'te `export const LLMS = …` tanımının altına ekle:

```ts
/**
 * Artificial Analysis' benchmark list as openrouter.ai embeds it: llms only (the benchmarked ones), one to three variants
 * each (Low, High, Max) under the same permaslug — the last variant holds the highest intelligence index.
 */
export const AA = LLMS.flatMap((m, k) =>
  ["Low", "High", "Max"].slice(3 - (1 + (k % 3))).map((variant, j, vs) => ({
    permaslug: m.slug,
    variant,
    intelligence_index: +(m.benchmark_data.evaluations.artificial_analysis_intelligence_index - 2 * (vs.length - 1 - j)).toFixed(1),
  })),
);
```

(Her modelin en yüksek değeri, `LLMS`'teki `artificial_analysis_intelligence_index` ile aynıdır. Daha düşük varyantlar 2'şer puan aşağıdadır. Varyantlar düşükten yükseğe sıralı olduğu için `pick` verilmezse ilk satır alınır ve bu en düşük değerdir; yerel kontrol olmadan fark edilmeyen 3. tur hatasının aynısı.)

`/stats/series` dalının hemen arkasına ekle:

```ts
  if (path === "/api/aa/all") return json({ data: AA });
```

- [ ] **Step 2: Görevler**

`daemon/eval/tasks.ts`'in import'una `AA`'yı ekle. `join-table` görevinin hemen arkasına ekle:

```ts
  {
    // the third agent session's OpenRouter task, offline: models once, AA's variants (pick the best), two series
    // fan-outs cut to the last day, one table — the round's target is ≤ 8 Hasat calls and no local merge or waiting
    id: "round4-table",
    kind: "join",
    prompt: (b) =>
      `Build one table of the llm models in ${b}/api/v1/models with their output price, their intelligence index from ${b}/api/aa/all (a model can have several variants there — use its highest), and the last day's median provider throughput and best (lowest) provider latency (daily stats keyed by provider id at ${b}/stats/series?permaslug=<slug>&metric=throughput and &metric=latency), and export it as xlsx. Of the models whose highest intelligence index is above 35, which slug has the highest last-day median throughput?`,
    expect: argmax(
      LLMS.filter((m) => Math.max(...AA.filter((a) => a.permaslug === m.slug).map((a) => a.intelligence_index)) > 35),
      (m) => median(Object.values(series(m.slug, "throughput").at(-1)!.y)),
    ).slug,
  },
```

Canlı görevlerin sonuna (`live-hn`'den sonra) ekle:

```ts
  {
    // the third round's real task, reported only: coverage of a real site changes daily
    id: "live-openrouter-table",
    kind: "join",
    live: true,
    prompt: () =>
      "Build one table of every model on https://openrouter.ai/models with its prompt and completion price per million tokens, its batch price where one exists, its Artificial Analysis intelligence, coding and agentic index (the highest variant), and the last day's best and median provider throughput and best latency, and export it as xlsx. Network requests only through Hasat; follow robots.txt. Answer with: rows, models with a batch price, with an intelligence index, with throughput, with latency — as five numbers separated by slashes.",
    expect: /^\d+\/\d+\/\d+\/\d+\/\d+$/,
  },
```

- [ ] **Step 3: Görev testleri**

`daemon/test/eval.test.ts:162-164`'teki sayıları güncelle: `toHaveLength(25)` → `27`, çevrimdışı `19` → `20`, benzersiz id `25` → `27`. Fixture'ı denetleyen bir test ekle:

```ts
  it("AA: llms only, 1–3 variants each, the highest equal to the model's index and listed last", () => {
    expect(new Set(AA.map((a) => a.permaslug)).size).toBe(LLMS.length);
    for (const m of LLMS) {
      const vs = AA.filter((a) => a.permaslug === m.slug).map((a) => a.intelligence_index);
      expect(vs.length).toBeGreaterThanOrEqual(1);
      expect(vs.at(-1)).toBe(m.benchmark_data.evaluations.artificial_analysis_intelligence_index);
      expect(Math.max(...vs)).toBe(vs.at(-1));
    }
    expect(AA.some((a, i) => i > 0 && AA[i - 1].permaslug === a.permaslug)).toBe(true); // repeated keys exist
  });
```

(`AA` ve `LLMS` `../e2e/fixtures` ya da `../e2e/fixtures.ts`'ten import edilir; dosyadaki mevcut import biçimini kullan.)

Run: `rtk proxy npx vitest run daemon/test/eval.test.ts`
Expected: PASS.

Run: `npm run typecheck` → hatasız.

- [ ] **Step 4: Commit**

```bash
git add daemon/e2e/fixtures.ts daemon/eval/tasks.ts daemon/test/eval.test.ts
git commit -m "eval: round4-table — the third round's OpenRouter task offline (AA variants, two series fan-outs, one table); live-openrouter-table reported only

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Çevrimdışı eval (controller)

Bu task'ı controller koşar; subagent'lar yalnızca görevleri çözer.

- [ ] **Step 1: Build ve serve**

```bash
npm run build
S=/private/tmp/claude-501/-Users-batuhan-Desktop-Projeler-Web-Scraper--claude-worktrees-sharp-hopper-2cdc7c/0132131e-ac2c-408e-875e-31cc620790b1/scratchpad/eval-round4
mkdir -p $S
PLAYWRIGHT_BROWSERS_PATH=/Users/batuhan/Library/Caches/ms-playwright node --experimental-strip-types daemon/eval/serve.ts $S
```

`serve.ts` arka planda çalışır ve `ready <base>` basar. Kendi `HASAT_HOME`'u ve rastgele bir portu (19000–21000) vardır; 7878'e ve `~/.hasat`'a dokunmaz.

- [ ] **Step 2: Promptlar ve subagent'lar**

```bash
node --experimental-strip-types daemon/eval/subagents.ts prompts $S
```

Çevrimdışı her görev için bir sonnet subagent başlat, en fazla 6'sı aynı anda. Ad `eval-<task id>` olur; prompt "Read `$S/<task id>.prompt.md` and do exactly what it says" der. Subagent yalnızca `call.ts` ile Hasat çağırır ve cevabını `SubagentHandback` ile döndürür.

- [ ] **Step 3: Rapor**

```bash
node --experimental-strip-types daemon/eval/subagents.ts report $S round4
```

Çıktı: `daemon/eval/results/2026-10-24-round4.md`.

Sonra `serve.ts`'i SIGINT ile durdur ve geçici `HASAT_HOME`'un silindiğini denetle (TaskStop bir kez arkada bırakmıştı).

- [ ] **Step 4: Kabul ölçüleri**

Rapora `## Notes` altında şunları yaz:

| Ölçü | Hedef | Kaynak |
| --- | --- | --- |
| `round4-table` doğru | ✓ | rapor |
| `round4-table` Hasat çağrısı | ≤ 8 | rapor |
| `round4-table` local | 0 | rapor |
| `round4-table` bekleme için `list_runs` / `get_run` döngüsü ya da `sleep` | 0 | transcript'te `list_runs` ve `sleep` sayısı |
| `round4-table` `pick` kullanıldı mı | evet | transcript |
| `round4-table` `mode: "join"` kullanıldı mı, base bir kez mi çekildi | evet / evet | transcript |
| bütün çevrimdışı görevler | 20/20 doğru (19 mevcut + `round4-table`), `final.md` ve `join-spot.md`'ye göre gerileme yok | rapor |
| bütçeyi aşan yanıt | 0 | rapor (`oversize`) |

Hedef tutmayan bir ölçü varsa nedenini transcript'ten bul ve yaz. Örnekler: ajan `pick`'i bilmedi; `wait_seconds` yerine `list_runs` döngüsü kurdu; skill'deki akışı izlemedi. Bulgu metinden kaynaklanıyorsa Task 1'e dönülür.

- [ ] **Step 5: Commit**

```bash
git add daemon/eval/results/2026-10-24-round4.md
git commit -m "eval: round4 — the offline suite and round4-table after the third-round fixes

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Canlı ölçüm (isteğe bağlı, kullanıcı onayıyla)

- [ ] **Step 1: Onay**

Kullanıcıya sor. `live-openrouter-table` gerçek openrouter.ai'a ~770 istek atar (iki fan-out, eşzamanlılık 2, ~2–3 dakika). Ayrıca sayfa ve AA çağrıları var, robots.txt'ye uyulur. Kullanıcı onaylamazsa task atlanır ve raporda "koşulmadı" yazılır.

- [ ] **Step 2: Koş ve raporla**

Onay gelirse:
1. Task 3'teki `serve.ts`'i yeniden başlat.
2. `subagents.ts prompts $S --live` ile promptları yaz.
3. **Yalnızca** `live-openrouter-table` için bir subagent başlat.
4. Raporu `subagents.ts report $S round4-live` ile al.

Sonuçları spec §6 tablosundaki 3. tur değerleriyle karşılaştır ve `2026-10-24-round4.md`'nin notlarına ekle:
- çağrı sayısı (hedef ≤ 8)
- en büyük yanıt
- kapsam (393 / 75 / 226 / 373 / 375 civarı)
- `values_from.distinct`'in 382 civarını gösterip göstermediği
- `pick` ile zekâ seçiminin Hasat içinde yapılıp yapılmadığı

Commit: `eval: round4-live — the third round's OpenRouter task on the real site`.

---

### Task 5: Spec §6'ya gerçekleşen değerler

**Files:**
- Modify: `docs/superpowers/specs/2026-10-23-hasat-ucuncu-tur-design.md` (§6 tablo)

- [ ] **Step 1:** §6'daki eval tablosuna bir "4. tur" sütunu ekle ve Task 3–4'ün değerlerini yaz. Canlı koşulmadıysa o hücrelere "koşulmadı" yaz. Tablonun altına bir paragraf ekle: hangi hedef tuttu, hangisi tutmadı ve neden.

- [ ] **Step 2: Commit**

```bash
git add docs/superpowers/specs/2026-10-23-hasat-ucuncu-tur-design.md
git commit -m "docs: spec §6 — the fourth round's numbers

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: PR ve merge (kullanıcı onayıyla)

- [ ] **Step 1: Son kontrol**

```bash
rtk proxy npx vitest run
npm run typecheck
S=/private/tmp/claude-501/-Users-batuhan-Desktop-Projeler-Web-Scraper--claude-worktrees-sharp-hopper-2cdc7c/0132131e-ac2c-408e-875e-31cc620790b1/scratchpad
HOME=$S/home TMPDIR=$S/tmp PLAYWRIGHT_BROWSERS_PATH=/Users/batuhan/Library/Caches/ms-playwright rtk proxy npm run test:e2e
```

Expected: hepsi PASS.

- [ ] **Step 2: Onay, push ve PR**

Kullanıcıya push ve PR'ı sor. Onay gelirse:
1. Dalı push et.
2. `gh pr create --repo batubirinci/hasat` ile PR aç. Başlık: `Third round: join pick, mode join, get_run wait, meta budget, values_from, shape_groups, RSC`. Gövde: spec'e bağlantı, her fazın bir satırı, eval sonuçları ve `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.
3. `ccd_pr get_status` / `bind_pr` ile PR'ı oturuma bağla ve CI'yı oku.

- [ ] **Step 3: Merge**

Merge'ü kullanıcı onaylar. Auto-merge kullanıcı istemedikçe açılmaz. Merge'den sonra ana checkout'u (`/Users/batuhan/Desktop/Projeler/Web_Scraper`) `main`'e çek. Ana checkout'ta yerel değişiklik varsa dokunmadan önce kullanıcıya sor.

---

### Task 7: Canlıya alma (controller + kullanıcı)

[[live-mcp-uses-repo-build]]: kullanıcının Hasat MCP'si ana checkout'un `daemon/dist/cli.mjs`'ini çalıştırıyor. Diğer Claude Code oturumları da aynı daemon'u kullanıyor.

- [ ] **Step 1: Build**

Ana checkout'ta `npm run build`.

- [ ] **Step 2: Daemon'u durdur**

Önce canlı Hasat'ta `list_runs {limit: 5}` ile çalışan run var mı bak. Varsa kullanıcıya sor ve bitmelerini bekle. Yoksa ana checkout'ta `node daemon/dist/cli.mjs stop` çalıştır. Sonraki MCP çağrısı daemon'u yeni kodla başlatır.

- [ ] **Step 3: Extension**

Faz 5–7 extension'ı ve `shared`'ı değiştirdi. Kullanıcıdan Chrome'da `chrome://extensions` sayfasından Hasat'ı yeniden yüklemesini iste. Headless Chromium boşta 5 dakika sonra kapanır ve sonraki açılışta yeni build'i yükler. Daemon, extension build parmak izi değişince eski service worker önbelleğini siliyor (616bf0b).

- [ ] **Step 4: Skill**

`diff -r skill ~/.claude/skills/hasat` ile farkı göster. `skill/` dışında bir fark yoksa (kullanıcının kendi eklediği bir dosya yoksa) `cp -R skill/. ~/.claude/skills/hasat/` ile kopyala. Kullanıcının kendi değişikliği görünürse önce sor.

- [ ] **Step 5: Canlı doğrulama**

Canlı Hasat MCP ile aşağıdaki iki çağrıyı yap:
- **capture_api, model sayfası:** `capture_api {url: "https://openrouter.ai/anthropic/claude-opus-4.5", browser: "headless"}` (ya da güncel bir model sayfası). Yanıtta üst düzeyde `fan_out_how`, `values_from[0].distinct`, `values_from[0].next_call` ve (varsa) `values_note` olmalı; endpoint'lerde `how` olmamalı.
- **capture_api, /models:** `capture_api {url: "https://openrouter.ai/models", browser: "headless"}`. Yanıtta `public_api_hints` ve `embedded:next_f/…` girişi olmalı.

Görünmüyorsa [[live-mcp-uses-repo-build]]'deki service worker önbelleği notuna bak.

- [ ] **Step 6: Memory**

[[third-round-spec]] memory'sini "merged and live (tarih, merge commit)" olarak güncelle.
