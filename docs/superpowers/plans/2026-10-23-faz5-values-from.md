# Faz 5 — `values_from` tekil değere göre ve capture_api tekrarı: uygulama planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bu fazın iki amacı var.
1. `fan_out`'un değerleri hangi listeden alınacağı sessizce dar bir kaynağa gitmesin. 3. turda AA listesi 616 satırla seçildi, ama yalnızca 355 farklı `permaslug` taşıyordu. İzlenseydi hız kapsamı 373 modelden 223'e düşerdi.
2. Model sayfasındaki capture_api yanıtı sınırda kalmasın. Bugün ~23–24K, `endpoints_more: 1`; 18 endpoint'te aynı `how` ve `values_from` metni tekrarlanıyor.

**Kaynak:** [Spec §4.5 ve §4.6](../specs/2026-10-23-hasat-ucuncu-tur-design.md) (R2 / B6, R6).

**Architecture:**
- **Extension (`netapi.ts` `valuesFrom`):** Bir sorgu değerini tutan aday listeler artık satır sayısına göre değil, o alanın **farklı değer sayısına** (`distinct`) göre sıralanır. En geniş olan `values_from` olur; sonraki ikisi `alternatives` olarak yazılır. Ağ isteği atılmaz, yalnızca yakalanmış yanıtlar kullanılır.
- **Daemon (`api.ts` capture_api):** `fanOut` artık endpoint başına `how` yazmaz. Yeni `fanOutGuide`, bütün fan-out'lar için üst düzeye bir kez şunları yazar:
  - `fan_out_how`: her değer kaynağı için bir metin, artı sayfa parametreli fan-out'lar varsa bir genel metin.
  - `values_from`: `[{param, source, distinct, alternatives}]`.
  - `values_note`: 1 MB'ı aşıp tutulmayan bir yanıt varsa yazılır.
- Tek bir değer kaynağı varsa endpoint'lerin `fan_out`'u kaynağı tekrar yazmaz; birden çok kaynak varsa her endpoint kendi kaynağını adıyla taşır.
- `next_call` kısaltılmaz; "olduğu gibi çalıştır" özelliği korunuyor.
- `distinct` tipte isteğe bağlıdır, çünkü bu faz daemon'la birlikte gelse de kullanıcının extension'ı yeniden yüklenene kadar eski kalabilir.

**Tech Stack:** TypeScript, Vitest. Testler repo kökünden `rtk proxy npx vitest run <dosya>` ile koşulur (rtk, vitest çıktısını yutar). Typecheck `npm run typecheck`. e2e sahte HOME ile koşulur (Task 4).

---

## Dosya yapısı

| Dosya | Değişiklik |
| --- | --- |
| `shared/src/protocol.ts` | `Endpoint.values_from`: `distinct?`, `alternatives?` |
| `extension/src/core/netapi.ts` | `valuesFrom`: distinct'e göre sırala, alternatives |
| `daemon/src/api.ts` | `sourceOf`; `fanOut(e, shared)` (`how` yok); `fanOutGuide`; `endpointSummary` ve `captureApi` |
| `daemon/src/mcp.ts` | capture_api açıklaması |
| `skill/SKILL.md:19`, `README.md:135` | fan-out satırları |
| `extension/test/netapi.test.ts` | valuesFrom testleri |
| `daemon/test/api.test.ts` | capture_api fan-out testleri |

---

### Task 1: `valuesFrom` farklı değer sayısına göre

**Files:**
- Modify: `shared/src/protocol.ts:67-68` (`values_from` alanı ve yorumu)
- Modify: `extension/src/core/netapi.ts:133-149` (`valuesFrom` ve doc yorumu)
- Test: `extension/test/netapi.test.ts`

- [ ] **Step 1: Failing testleri yaz**

`extension/test/netapi.test.ts`'teki `"summarize: values_from names the endpoint whose items hold a query value…"` testinin ilk `expect` satırını değiştir (author-models'te 5, featured'da 2 farklı değer var):

```ts
    expect(eps.find((e) => e.url_pattern === "https://s.test/stats")?.values_from).toEqual({
      param: "permaslug",
      url_pattern: "https://s.test/author-models",
      items_path: "$.data.models",
      path: "$.permaslug",
      distinct: 5,
      alternatives: [{ url_pattern: "https://s.test/featured", items_path: "$.data", path: "$.permaslug", distinct: 2 }],
    });
```

Bu testin hemen altına yeni bir test ekle:

```ts
  it("summarize: values_from takes the list with the most distinct values, not the most rows; the next ones are alternatives", () => {
    // AA's benchmarks: 616 rows but 355 models; the catalog: fewer rows, 382 models — a fan-out over AA would miss 27
    const aa = Array.from({ length: 616 }, (_, k) => ({ permaslug: `lab/m${k % 355}-2026`, score: k }));
    const catalog = Array.from({ length: 400 }, (_, k) => ({ permaslug: `lab/m${k % 382}-2026`, provider: k }));
    const eps = summarize(
      [
        rec("https://s.test/stats?permaslug=lab%2Fm1-2026&range=1w", { data: [{ x: "d1", y: 1 }] }),
        rec("https://s.test/aa/all", { data: aa }),
        rec("https://s.test/catalog", { data: catalog }),
      ],
      { url: "https://s.test/lab/m1", text: "M1" },
    );
    expect(eps.find((e) => e.url_pattern === "https://s.test/stats")?.values_from).toEqual({
      param: "permaslug",
      url_pattern: "https://s.test/catalog",
      items_path: "$.data",
      path: "$.permaslug",
      distinct: 382,
      alternatives: [{ url_pattern: "https://s.test/aa/all", items_path: "$.data", path: "$.permaslug", distinct: 355 }],
    });
  });
```

- [ ] **Step 2: Testlerin düştüğünü gör**

Run: `rtk proxy npx vitest run extension/test/netapi.test.ts -t "values_from"`
Expected: FAIL. `distinct` ve `alternatives` yok; yeni testte satırı çok olan `aa/all` seçiliyor.

- [ ] **Step 3: Tip**

`shared/src/protocol.ts`'teki `values_from` satırını ve yorumunu değiştir:

```ts
  /**
   * a query param whose value other responses' items hold (permaslug from the model list): where its values come from — the
   * field with the most distinct values first (a list of some models only would cover only those), the next two as
   * alternatives. distinct is missing from an extension built before it.
   */
  values_from?: { param: string; url_pattern: string; items_path: string; path: string; distinct?: number; alternatives?: { url_pattern: string; items_path: string; path: string; distinct: number }[] };
```

- [ ] **Step 4: `valuesFrom`**

`extension/src/core/netapi.ts`'teki `valuesFrom` fonksiyonunu ve doc yorumunu değiştir:

```ts
/**
 * For a query value the page URL does not hold (permaslug=lab/model-20260921 on /lab/model): the fields of other endpoints'
 * items that hold it, the one with the most distinct values first — where a fan-out over that param gets its values. A list
 * of only some models (benchmarked ones) has many rows but fewer values; alternatives names the next two.
 */
function valuesFrom(e: Endpoint, lists: List[]): Endpoint["values_from"] {
  for (const [k, v] of Object.entries(e.query_params ?? {})) {
    if (v.length < 3 || v === MASK || e.page_params?.includes(k)) continue;
    const found = lists
      .filter((l) => l.e !== e && l.e.items_path)
      .flatMap((l) => {
        const f = l.rows.map((r) => Object.keys(r).find((c) => cellText(r[c]) === v)).find(Boolean);
        return f ? [{ url_pattern: l.e.url_pattern, items_path: l.e.items_path!, path: `$.${f}`, distinct: new Set(l.rows.map((r) => cellText(r[f])).filter(Boolean)).size }] : [];
      })
      .sort((a, b) => b.distinct - a.distinct);
    if (found.length) return { param: k, ...found[0], ...(found.length > 1 ? { alternatives: found.slice(1, 3) } : {}) };
  }
  return undefined;
}
```

(`sort` kararlıdır: eşit sayıda farklı değeri olan iki listede yanıt sırası korunur.)

- [ ] **Step 5: Testler ve typecheck**

Run: `rtk proxy npx vitest run extension/test/netapi.test.ts`
Expected: PASS.

Run: `npm run typecheck`
Expected: hatasız. Daemon `values_from`'u yalnızca okuyor; yeni alanlar isteğe bağlı ya da ek olduğu için orada değişiklik gerekmez.

- [ ] **Step 6: Commit**

```bash
git add shared/src/protocol.ts extension/src/core/netapi.ts extension/test/netapi.test.ts
git commit -m "feat(extension): values_from takes the list with the most distinct values, not the most rows; alternatives name the next two

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: capture_api: fan-out rehberi üst düzeyde bir kez, `values_note`

**Files:**
- Modify: `daemon/src/api.ts` (`fanOut` ~684-702, `endpointSummary` ~705-723, `captureApi` ~733-765)
- Test: `daemon/test/api.test.ts` (`describe("capture_api / api mode")`)

- [ ] **Step 1: Failing testleri yaz**

`daemon/test/api.test.ts`'in başındaki `@hasat/shared` import'una `type Endpoint`'i ekle:

```ts
import { DEFAULT_CONTACTS, DEFAULT_OPTIONS, DEFAULT_TEXT, type Endpoint, type RemoteJob, type Row } from "@hasat/shared";
```

Mevcut `it("capture_api: a query value another endpoint's items hold gets a fan_out that names where the values come from", …)` testinin son `expect`'ini değiştir:

```ts
    const r = await captureApi(deps([], 0, { request: async () => [stats] }), { url: "https://s.test/lab/m1" });
    expect(r.endpoints[0].fan_out).toEqual({ url_template: "https://s.test/stats?permaslug={permaslug}&range=1w", items_path: "$.data", values_from: undefined });
    expect(r).toMatchObject({
      values_from: [{ param: "permaslug", source: "https://s.test/author-models $.data.models[*].permaslug" }],
      fan_out_how: [expect.stringContaining('fields [{name: "permaslug", path: "$.permaslug"}]')],
      values_note: undefined,
    });
```

Bu testin hemen altına iki test ekle:

```ts
  const statsEp = (name: string, from: Endpoint["values_from"]): Endpoint => ({
    url_pattern: `https://s.test/api/stats/${name}`,
    method: "GET",
    count: 1,
    status: 200,
    items_path: "$.data",
    item_count: 8,
    item_shape: {},
    sample: [],
    query_params: { permaslug: "lab/m1-2026", timeRange: "1w" },
    example_url: `https://s.test/api/stats/${name}?permaslug=lab%2Fm1-2026&timeRange=1w`,
    values_from: from,
  });
  const aaFrom = {
    param: "permaslug",
    url_pattern: "https://s.test/api/aa/all",
    items_path: "$.data",
    path: "$.permaslug",
    distinct: 355,
    alternatives: [{ url_pattern: "https://s.test/api/author-models", items_path: "$.data.models", path: "$.permaslug", distinct: 4 }],
  };

  it("capture_api: 18 fan-outs from one source say how once, name the source once with its distinct count, and a skipped response gets a values_note", async () => {
    const endpoints = Array.from({ length: 18 }, (_, i) => statsEp(`metric-${i}`, aaFrom));
    const reply = { endpoints, page_words: 50, skipped: { too_large: 2, not_json: 0, largest: "https://s.test/api/catalog/models" } };
    const r = await captureApi(deps([], 0, { request: async () => reply }), { url: "https://s.test/lab/m1" });
    const text = JSON.stringify(r);
    expect(text.split("then scrape mode json").length - 1).toBe(1);
    expect(text.split("https://s.test/api/aa/all $.data[*].permaslug").length - 1).toBe(3); // values_from, fan_out_how and values_note — not once per endpoint
    expect(r.endpoints.every((e) => e.fan_out && e.fan_out.values_from === undefined && e.fan_out.url_template.includes("{permaslug}"))).toBe(true);
    expect(r.values_from).toEqual([
      { param: "permaslug", source: "https://s.test/api/aa/all $.data[*].permaslug", distinct: 355, alternatives: [{ source: "https://s.test/api/author-models $.data.models[*].permaslug", distinct: 4 }] },
    ]);
    expect(r.values_note).toContain("(355 distinct)");
    expect(r.values_note).toContain("https://s.test/api/catalog/models");
    expect(r.endpoints_more).toBeUndefined();
  });

  it("capture_api: fan-outs from two sources each name their own; no skipped response, no values_note", async () => {
    const other = { param: "permaslug", url_pattern: "https://s.test/api/models", items_path: "$.data", path: "$.slug", distinct: 382 };
    const r = await captureApi(deps([], 0, { request: async () => [statsEp("throughput", aaFrom), statsEp("latency", other)] }), { url: "https://s.test/lab/m1" });
    expect(r.endpoints.map((e) => e.fan_out?.values_from)).toEqual(["https://s.test/api/aa/all $.data[*].permaslug", "https://s.test/api/models $.data[*].slug"]);
    expect(r.values_from).toHaveLength(2);
    expect(r.fan_out_how).toHaveLength(2);
    expect(r.values_note).toBeUndefined();
  });
```

- [ ] **Step 2: Testlerin düştüğünü gör**

Run: `rtk proxy npx vitest run daemon/test/api.test.ts -t "capture_api"`
Expected: FAIL. Üst düzeyde `values_from`, `fan_out_how` ve `values_note` yok; her endpoint'te `how` var. ("then scrape mode json" sayımı captureVerdict'in suggestion metninde de geçerse 1'den fazla çıkar; öyleyse testte daha ayırt edici bir parça seç ve raporla.)

- [ ] **Step 3: `sourceOf` ve `fanOut`**

`daemon/src/api.ts`'te `fanOut`'u ve doc yorumunu değiştir; hemen üstüne `sourceOf`'u ekle:

```ts
/** Where a fan-out's values come from: "<url_pattern> <items_path>[*].<field>". */
const sourceOf = (f: { url_pattern: string; items_path: string; path: string }) => `${f.url_pattern} ${f.items_path}[*].${f.path.replace(/^\$\./, "")}`;

/**
 * For an endpoint whose query follows the page (one model's stats per model page), or whose query value another
 * endpoint's items hold (values_from: the model list's permaslug): a json URL template over a run's column. How to run it
 * is said once for all endpoints (fanOutGuide); shared: every fan-out takes its values from one source, said there too.
 */
function fanOut(e: Endpoint, shared = false) {
  const q = e.query_params;
  const from = e.page_params?.length ? undefined : e.values_from;
  const slots = e.page_params?.length ? e.page_params : from ? [from.param] : [];
  if (e.method !== "GET" || !slots.length || !q || !e.example_url) return undefined;
  const slot = new Set(slots);
  const query = Object.entries(q)
    .map(([k, v]) => `${encodeURIComponent(k)}=${slot.has(k) ? `{${k}}` : encodeURIComponent(v)}`)
    .join("&");
  return {
    url_template: `${e.example_url.split("?")[0]}?${query}`,
    items_path: e.items_path ?? undefined,
    values_from: from && !shared ? sourceOf(from) : undefined,
  };
}
```

- [ ] **Step 4: `fanOutGuide`**

`fanOut`'un hemen altına ekle:

```ts
/**
 * What capture_api says once for all its fan-outs: how to run one (fan_out_how), where the values come from and how many
 * distinct values that list holds (values_from — compare it with the list you will fan out over) and, when a response over
 * 1 MB was not kept, that it may hold more (values_note). shared: one source, so the endpoints need not name it.
 */
function fanOutGuide(eps: Endpoint[], skipped: CaptureResult["skipped"]) {
  const fans = eps.filter((e) => fanOut(e));
  const froms = [...new Map(fans.flatMap((e) => (e.values_from && !e.page_params?.length ? [[`${e.values_from.param} ${sourceOf(e.values_from)}`, e.values_from] as const] : []))).values()];
  const how = [
    ...froms.map((f) => `fan_out with values_from ${sourceOf(f)}: first a run with a ${f.param} column — that endpoint's next_call with fields [{name: "${f.param}", path: "${f.path}"}] — then scrape mode json with the fan_out's url_template and urls_from {run_id}`),
    ...(fans.some((e) => e.page_params?.length) ? ['fan_out without values_from: scrape mode json with its url_template and urls_from {run_id} of a run with a column named after each {slot} — e.g. fields [{name: "<slot>", path: "$.slug"}] on the list run'] : []),
  ];
  const note = skipped.too_large && skipped.largest
    ? froms
        .map((f) => `${f.param} values come from ${sourceOf(f)}${f.distinct ? ` (${f.distinct} distinct)` : ""}; a larger response was not kept (${skipped.largest}) — scrape skipped.next_call with fields [{name: "${f.param}", path: …}] may hold more`)
        .join("; ")
    : "";
  return {
    shared: froms.length === 1,
    fan_out_how: how.length ? how : undefined,
    values_from: froms.length ? froms.map((f) => ({ param: f.param, source: sourceOf(f), distinct: f.distinct, alternatives: f.alternatives?.map((x) => ({ source: sourceOf(x), distinct: x.distinct })) })) : undefined,
    values_note: note || undefined,
  };
}
```

- [ ] **Step 5: `endpointSummary` ve `captureApi`**

`endpointSummary`'nin imzasını ve `fan_out` satırını değiştir:

```ts
function endpointSummary(e: Endpoint, page: string, shared = false) {
```

```ts
    fan_out: fanOut(e, shared),
```

`captureApi`'de `const view = …` satırını ve `res`'i değiştir. Gösterilen endpoint listesi bir kez hesaplanır; rehber hem gösterilen ağ endpoint'lerinden hem gömülü girişlerden kurulur:

```ts
  const shown = pick(a.include_noise || a.endpoint ? network : site);
  const guide = fanOutGuide([...shown, ...pick(embedded)], got.skipped);
  const view = (e: Endpoint) =>
    detail ? { ...e, sample: e.sample.map((r) => cutRow(r, BUDGET.cellChars)), next_call: nextCall(e, a.url), fan_out: fanOut(e, guide.shared) } : endpointSummary(e, a.url, guide.shared);
  const found = pick(all).length;
  const res = {
    url: a.url,
    browser: conn.kind,
    ...(a.endpoint ? {} : captureVerdict({ endpoints: site, embedded, page_words: got.page_words, skipped: got.skipped })),
    endpoints: shown.map(view),
    embedded: pick(embedded).map(view),
    endpoints_more: undefined as number | undefined,
    hidden_noise: a.endpoint || network.length === site.length ? undefined : network.length - site.length,
    skipped: got.skipped.too_large || got.skipped.not_json ? { ...got.skipped, next_call: skippedCall(got.skipped.largest) } : undefined,
    fan_out_how: guide.fan_out_how,
    values_from: guide.values_from,
    values_note: guide.values_note,
    page_words: got.page_words || undefined,
    robots: a.respect_robots === false ? "not checked (respect_robots: false)" : "allowed", // a disallowed page is an error
    hint: a.endpoint && !found ? `no endpoint ${a.endpoint} on this load; it called: ${all.map((e) => e.url_pattern).join(", ") || "nothing"}` : undefined,
  };
```

(`CaptureResult` `api.ts`'in `@hasat/shared` import'unda zaten var. Yoksa ekle.)

- [ ] **Step 6: Testler ve typecheck**

Run: `rtk proxy npx vitest run daemon/test/api.test.ts`
Expected: PASS.

Run: `rtk proxy npx vitest run daemon/test`
Expected: PASS. Bilinen yük altı titrek testler: contacts "stops at 100 pages", tools.test.tsx "List", extension solver.test.ts "a solve slower than the wait". Bunlar düşerse tek başına yeniden koş.

Run: `npm run typecheck`
Expected: hatasız.

- [ ] **Step 7: Commit**

```bash
git add daemon/src/api.ts daemon/test/api.test.ts
git commit -m "feat(daemon): capture_api says how to fan out once, names the value source once with its distinct count, and warns when a skipped response may hold more

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: capture_api açıklaması, skill ve README

**Files:**
- Modify: `daemon/src/mcp.ts:114` (capture_api açıklaması)
- Modify: `skill/SKILL.md:19`, `README.md:135`
- Test: mevcut `daemon/test/skill.test.ts`

Düzenlemeleri python ile, tam alt-dize değiştirme ve bir kez geçtiğini kontrol eden bir `assert` ile yap. capture_api açıklaması **tek tırnaklı** bir JS string'i ve `\'` kaçışları içeriyor; eklenen metinde kesme işareti kullanma.

- [ ] **Step 1: capture_api açıklaması**

`daemon/src/mcp.ts:114`'teki şu parçayı:

```
— fan_out: a json.url_template for every value of a run\'s column.
```

şununla değiştir:

```
— fan_out: a json.url_template for every value of a run\'s column. Said once for all endpoints: fan_out_how (how to run one), values_from (the list whose items hold the values, its distinct count, alternatives and a next_call that makes the run of values — fan out over the widest, or a list you know covers every item) and values_note (a response over 1 MB was not kept and may hold more values: read it with skipped.next_call).
```

- [ ] **Step 2: SKILL.md**

`skill/SKILL.md:19`'daki `(its `values_from` names the endpoint whose items hold the parameter's values)` parçasını şununla değiştir:

```
(capture_api's top-level `values_from` names the endpoint whose items hold the values, with `distinct`, `alternatives` and a ready `next_call` for the run of values — compare `distinct` with the list you fan out over, and a `values_note` means a bigger response was skipped and may cover more; `fan_out_how` says how)
```

- [ ] **Step 3: README**

`README.md:135`'teki `— a `fan_out` URL template.` parçasını şununla değiştir:

```
— a `fan_out` URL template; how to run one (`fan_out_how`) and where the values come from (`values_from`, with `distinct` and `alternatives`, and `values_note` when a bigger response was skipped) are said once at the top.
```

- [ ] **Step 4: Testler ve typecheck**

Run: `rtk proxy npx vitest run daemon/test/skill.test.ts daemon/test/api.test.ts`
Expected: PASS.

Run: `npm run typecheck`
Expected: hatasız. Bir kez tool açıklamasındaki kaçmamış bir tırnak syntax hatası olarak gitti; bu kontrol o yüzden var.

- [ ] **Step 5: Commit**

```bash
git add daemon/src/mcp.ts skill/SKILL.md README.md
git commit -m "docs: capture_api fan_out_how, values_from distinct and values_note in the tool description, skill and README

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

Expected: PASS (50 test). `capture_api on a model page…` e2e testi `fan_out.url_template` ve `items_path`'i kullanıyor; ikisi de yerinde.

- [ ] **Step 3: Kabul kontrolü (spec §4.5, §4.6)**

- 616 satır / 355 farklı ile 400 satır / 382 farklı → 382'li seçilir, diğeri `alternatives`'te (netapi "…most distinct values…")
- `skipped.too_large > 0` → `values_note` ("18 fan-outs from one source…")
- 18 fan-out'lu fixture'da `how` metni bir kez geçer, kaynak tek yerde adlanır ("18 fan-outs from one source…")
- birden çok kaynakta her endpoint kendi kaynağını taşır ("…from two sources…")

Model sayfasının gerçek boyutu (~24K'dan ≤ ~18K'ya) Faz 8'deki eval'de ölçülür.

Canlıya alma bu fazın parçası değil; [[live-mcp-uses-repo-build]] adımları Faz 8'de bütün turla birlikte yapılır. Bu faz extension'ı da değiştiriyor, bu yüzden canlıya alırken extension'ın yeniden yüklenmesi gerekecek.
