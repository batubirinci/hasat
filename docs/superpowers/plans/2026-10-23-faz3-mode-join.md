# Faz 3 — `scrape {mode: "join"}` ve bekleme: uygulama planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Birleşik tablo ağa çıkmadan, var olan run'lardan tek çağrıda kurulsun. Tablonun tabanı (model listesi) ikinci kez çekilmesin; çalışan fan-out'lar beklenip ardından birleştirilsin. Hedef akış: `fan-out (wait 0)` ×2 → `scrape {mode: "join", base, join, wait_seconds: 240}` → `export_run`.

**Kaynak:** [Spec §4.2](../specs/2026-10-23-hasat-ucuncu-tur-design.md) (R3).

**Architecture:**
- `startRun` bugün işi her zaman `d.hub.run(conn, …)` ile tarayıcıya gönderiyor. Bu faz ona bir **çalıştırıcı** (`exec: (runId, on) => void`) ve run'ın `browser` değeri (`kind`) parametresi verir. Tarayıcı işleri `viaHub(d, conn, job)` ile aynen devam eder.
- `startJoin`, aynı `startRun`'a yerel bir çalıştırıcı verir. Bu çalıştırıcı önce çalışan kaynakları Faz 2'deki `ending` haritası üzerinden bekler (en fazla 30 dakika). Sonra tabanın satırlarını `rows` olayıyla yazar ve `done` gönderir. `finish` her zamanki gibi `combine`'ı (`aggregate` → `join`) uygular. Böylece run kaydı, `get_run`, `export_run`, sink'ler, `diff_runs` ve `get_run wait_seconds` değişmeden çalışır.
- Kaynaklar run başlamadan çözülür (`sourceRun`). Yalnızca join modunda `running` bir kaynak reddedilmez, beklenir; diğer modlarda 17f76c7 kuralı aynen kalır.
- Recipe tarafında `mode: "join"` + `base.recipeId`. `launchRecipe` bu modda `startJoin`'e gider. Bir kaynak recipe'in çalışan run'ı varsa o beklenir, yoksa son tamamlanmış run kullanılır (kalite incelemesinden sonra kullanıcı kararı; ilk sürümde recipe kaynakları hiç beklemiyordu).
- Yerel bir join run'ı tarayıcıda olmadığı için `cancel_run` onu `stops` haritasından durdurur. Spec bunu yazmıyor, ama 30 dakika bekleyebilen bir run'ın iptal edilebilmesi gerekiyor.

**Tech Stack:** TypeScript, zod, Vitest. Testler repo kökünden `rtk proxy npx vitest run <dosya>` ile koşulur (rtk, vitest çıktısını yutar). Typecheck `npm run typecheck`. e2e sahte HOME ile koşulur (Task 6).

**Kararlar (spec §4.2'den, burada kesinleşti):**
- Join run'ının `browser` değeri `"none"`. Bu değer daemon'da zaten başlayamayan zamanlanmış run'lar için kullanılıyor.
- Cleaning kapalı; satırlar zaten temizlenmiş run'lardan geliyor.
- `partial` biten kaynak kabul edilir. `failed` ya da `cancelled` biten kaynak join run'ını `failed` yapar ve hata kaynağın adını verir. 30 dakika sonra hâlâ çalışan kaynak da `failed` olur.
- Join modunda `url`, `urls`, `urls_from`, `browser` ve `use_session` hata verir. `base` başka bir modda hata verir.
- `robots` alanı join run'ında yazılmaz (sayfa açılmadı). Join modu için ayrı bir "No rows" hint'i yok: 0 satırlı bir join run'ı ya boş bir tabandan gelir ya da başarısız bir kaynaktan, ve ikinci durumda `error` zaten nedeni söylüyor; ortak bir hint ikinci durumda yanıltırdı.

---

## Dosya yapısı

| Dosya | Değişiklik |
| --- | --- |
| `daemon/src/api.ts` | `startRun(d, kind, exec, …)` + `viaHub`; `stops`, `JOIN_WAIT_S`, `startJoin`, `joinPlan`; `sourceRun` / `combineOf` `waiting` parametresi; `scrape` join dalı ve `base` denetimi; `launchRecipe` join dalı; `cancelRun` yerel durdurma; `robotsOf` join |
| `daemon/src/schemas.ts` | scrape `mode` enum'una `"join"`, `base` alanı |
| `daemon/src/recipe.ts` | recipe `mode` enum'una `"join"`, `base`, `recipeSchema` kuralları |
| `shared/src/recipe.ts` | `RecipeMode`'a `"join"`, `Recipe.base` |
| `daemon/src/mcp.ts` | scrape ve save_recipe açıklamaları |
| `skill/SKILL.md`, `README.md` | tek tablo akışı |
| `daemon/test/api.test.ts` | `describe("aggregate and join")` içinde join modu testleri |
| `daemon/e2e/mcp.e2e.test.ts` | OpenRouter benzeri tablo: iki fan-out bekletilmeden, tek join çağrısı |

---

### Task 1: `startRun` bir çalıştırıcı alır (davranış değişmez)

**Files:**
- Modify: `daemon/src/api.ts` (`import type { Hub, HubConn } from "./hub"` satırı; `startRun` ~181; `startWithSession` ~209-225; `discoverUrls` ~693)
- Test: mevcut testlerin hepsi (yeni test yok; bu adım saf bir yeniden düzenleme)

- [ ] **Step 1: Önce mevcut durumun yeşil olduğunu gör**

Run: `rtk proxy npx vitest run daemon/test`
Expected: PASS (262 test).

- [ ] **Step 2: İmport ve `viaHub`**

`daemon/src/api.ts`'teki `import type { Hub, HubConn } from "./hub";` satırını değiştir:

```ts
import type { Hub, HubConn, RunEvent } from "./hub";
```

`type Started = …` satırının hemen altına ekle:

```ts
/** What starts a run and reports its rows, progress and end to on: a browser job through the hub, or mode join's own work. */
type Exec = (runId: string, on: (e: RunEvent) => void) => void;
const viaHub =
  (d: Deps, conn: HubConn, job: RemoteJob): Exec =>
  (runId, on) =>
    d.hub.run(conn, runId, job, on);
```

- [ ] **Step 3: `startRun` imzası**

`startRun`'ın doc yorumunu ve ilk dört satırını değiştir (gövdenin geri kalanı, yani `rows` / `progress` / `try … finally` bloğu, `ending` ve `return`, aynı kalır):

```ts
/**
 * Creates the run (browser = kind) and streams its rows into SQLite; exec starts the work. done resolves once the run has
 * ended and `after` (sinks, cleanup) has run.
 */
function startRun(d: Deps, kind: string, exec: Exec, spec: object, o: RunOpts = {}): Started {
  const runId = randomUUID();
  d.store.createRun(runId, kind, JSON.stringify(spec), o.recipeId ?? null);
  const ended = new Promise<void>((resolve) =>
    exec(runId, (e) => {
```

(Eski satır `d.hub.run(conn, runId, job, (e) => {` idi.)

- [ ] **Step 4: Çağıranlar**

`startWithSession` içindeki iki `startRun(d, conn, job, spec, …)` çağrısını değiştir:

```ts
  if (!cleanup) return startRun(d, conn.kind, viaHub(d, conn, job), spec, o);
```

```ts
    return startRun(d, conn.kind, viaHub(d, conn, job), spec, {
```

`discoverUrls`'teki çağrıyı değiştir:

```ts
  const v = await waitView(d, startRun(d, conn.kind, viaHub(d, conn, job), { mode: "crawl", url: a.url }, { cleaning: false }), a.wait_seconds);
```

Kontrol: `rtk proxy grep -n "startRun(" daemon/src/api.ts` — her çağrının ikinci argümanı bir `kind`, üçüncüsü bir `Exec` olmalı.

- [ ] **Step 5: Testler ve typecheck**

Run: `rtk proxy npx vitest run daemon/test`
Expected: PASS (262 test, değişmeden).

Run: `npm run typecheck`
Expected: hatasız.

- [ ] **Step 6: Commit**

```bash
git add daemon/src/api.ts
git commit -m "refactor(daemon): startRun takes what starts the run (the hub for browser jobs) and the run's browser

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Şemalar ve tip (scrape, recipe, `Recipe`)

**Files:**
- Modify: `daemon/src/schemas.ts:155` (scrape `mode`) ve `urls_from`'un hemen arkası (`base`)
- Modify: `daemon/src/recipe.ts` (`recipeObject.mode`, `urlsFrom`'un arkasına `base`, `recipeSchema` kuralları)
- Modify: `shared/src/recipe.ts` (`RecipeMode`, `Recipe.base`)
- Test: `daemon/test/api.test.ts` (`describe("aggregate and join")` içinde yeni bir şema testi)

- [ ] **Step 1: Failing testi yaz**

`daemon/test/api.test.ts`'te `describe("aggregate and join", …)` bloğunun içine, `it("schemas: fn is min | max | median | count; …")` testinin hemen altına ekle:

```ts
  it("schemas: mode join takes base (run_id or recipe_id); a join recipe takes base.recipeId and join, no start urls", () => {
    const run_id = randomUUID();
    expect(scrapeArgs.parse({ mode: "join", base: { run_id }, join: [{ run_id, on: { a: "a" } }] }).base).toEqual({ run_id });
    expect(() => scrapeArgs.parse({ mode: "join", base: {}, join: [{ run_id, on: { a: "a" } }] })).toThrow(/run_id or recipe_id/);
    const d = fanOut();
    const join = [{ recipeId: "rcp_s", on: { permaslug: "permaslug" } }];
    expect(saveRecipe(d, { name: "t", mode: "join", base: { recipeId: "rcp_m" }, join, schedule: { cron: "0 9 * * *", enabled: true } }).recipe).toMatchObject({ mode: "join", base: { recipeId: "rcp_m" } });
    expect(() => saveRecipe(d, { name: "t", mode: "join", join })).toThrow(/join recipes need base/);
    expect(() => saveRecipe(d, { name: "t", mode: "join", base: { recipeId: "rcp_m" } })).toThrow(/join recipes need join/);
    expect(() => saveRecipe(d, { name: "t", mode: "join", base: { recipeId: "rcp_m" }, join, start: { urls: ["https://a.test"] } })).toThrow(/take no start.urls or urlsFrom/);
    expect(() => saveRecipe(d, { name: "t", mode: "json", start: { urls: ["https://a.test"] }, base: { recipeId: "rcp_m" } })).toThrow(/base is for join recipes/);
  });
```

- [ ] **Step 2: Testin düştüğünü gör**

Run: `rtk proxy npx vitest run daemon/test/api.test.ts -t "schemas: mode join"`
Expected: FAIL ("Invalid enum value … 'join'").

- [ ] **Step 3: scrape şeması**

`daemon/src/schemas.ts:155`'i değiştir:

```ts
  mode: z.enum(["list", "details", "api", "json", "contacts", "images", "text", "shopify", "maps", "join"]).default("list"),
```

`scrapeShape`'te `urls_from: …` alanının (`.describe("take the urls … last completed run")` ile biten) hemen arkasına ekle:

```ts
  base: z
    .object({ run_id: z.string().uuid().optional(), recipe_id: recipeId.optional() })
    .strict()
    .refine((u) => !!u.run_id !== !!u.recipe_id, "give run_id or recipe_id")
    .optional()
    .describe("mode join: the run whose rows the table starts from (run_id, or recipe_id for that recipe's last completed run); join adds the other runs by key"),
```

- [ ] **Step 4: recipe şeması**

`daemon/src/recipe.ts`'te `recipeObject.mode`'u değiştir:

```ts
  mode: z.enum(["list", "details", "api", "json", "contacts", "images", "text", "shopify", "maps", "join"]),
```

`urlsFrom: …` alanının (`.describe("json, details, text, contacts, images: …")` ile biten) hemen arkasına ekle:

```ts
  base: z
    .object({ recipeId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/) })
    .strict()
    .optional()
    .describe("join mode: the recipe whose last completed run the table starts from (join adds the others); no pages are opened"),
```

`recipeSchema`'nın `superRefine` gövdesinde, `if (r.urlsFrom && single) …` satırının hemen altına ekle:

```ts
  if (r.mode === "join" && !r.base) bad("join recipes need base {recipeId}: the recipe whose last completed run the table starts from");
  if (r.mode === "join" && !r.join?.length) bad("join recipes need join [{recipeId, on}]: the recipes to add by key");
  if (r.mode === "join" && (r.start.urls?.length || r.urlsFrom)) bad("join recipes take no start.urls or urlsFrom — they read runs only");
  if (r.base && r.mode !== "join") bad('base is for join recipes (mode "join")');
```

Aynı gövdenin son kuralını (zamanlanmış recipe'in start.urls istemesi) join modunu dışarıda bırakacak şekilde değiştir:

```ts
  if (r.schedule?.enabled && r.mode !== "join" && !r.start.urls?.length && !r.urlsFrom) bad("a scheduled recipe needs start.urls (urls given to run_recipe apply to that run only)");
```

- [ ] **Step 5: Paylaşılan tip**

`shared/src/recipe.ts:9`'u değiştir:

```ts
export type RecipeMode = "list" | "details" | "api" | "json" | "contacts" | "images" | "shopify" | "maps" | "text" | "join";
```

`Recipe` tipinde `urlsFrom?: …` satırının hemen altına ekle:

```ts
  /** join mode: the table starts from this recipe's last completed run (no pages) */
  base?: { recipeId: string };
```

- [ ] **Step 6: Testler ve typecheck**

Run: `rtk proxy npx vitest run daemon/test/api.test.ts -t "schemas"`
Expected: PASS.

Run: `npm run typecheck`
Expected: hatasız. Extension'da `RecipeMode` için eksiksiz bir `switch` ya da `Record` çıkarsa typecheck bunu gösterir. Masa'nın `modeName` fonksiyonu tanımadığı modu adıyla gösterdiği için değişiklik istemiyor; başka bir yer çıkarsa en küçük düzeltmeyi yap ve raporda yaz.

- [ ] **Step 7: Commit**

```bash
git add daemon/src/schemas.ts daemon/src/recipe.ts shared/src/recipe.ts daemon/test/api.test.ts
git commit -m "feat(daemon): mode join and base in the scrape and recipe schemas

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: `scrape {mode: "join"}`: çalışan kaynağı bekleyen yerel run

**Files:**
- Modify: `daemon/src/api.ts` (`sourceRun`; `combineOf`; `startRun`'ın altına `stops`, `JOIN_WAIT_S`, `startJoin`; `scrape`'in üstüne `joinPlan`; `scrape`; `cancelRun`; `robotsOf`)
- Test: `daemon/test/api.test.ts` (`describe("aggregate and join")`)

- [ ] **Step 1: Failing testleri yaz**

`describe("aggregate and join", …)` bloğunun içine, Task 2'deki şema testinin altına ekle (`fanOut`, `series`, `agg`, `seeded` bu blokta zaten tanımlı; `cancelRun`, `getRun`, `scrape` import edilmiş):

```ts
  const seriesAfter = (ms: number) => deps([{ type: "rows", startIdx: 0, rows: series }, { type: "done", status: "completed" }], ms);

  it("mode join: the base run's rows with the other runs joined, no page opened; robots not said", async () => {
    const d = fanOut();
    const models = seeded(d, [{ permaslug: "a", name: "A" }, { permaslug: "b", name: "B" }]);
    const intel = seeded(d, [{ slug: "a", intel: 50 }, { slug: "a", intel: 51 }, { slug: "b", intel: 7 }]);
    const n = jobs.length;
    const v = await scrape(d, { mode: "join", base: { run_id: models }, join: [{ run_id: intel, on: { permaslug: "slug" }, pick: { max: "intel" } }] });
    expect(v).toMatchObject({ status: "completed", mode: "join", browser: "none", row_count: 2, robots: undefined });
    expect(v.rows.map((r) => [r.permaslug, r.name, r.intel])).toEqual([["a", "A", 51], ["b", "B", 7]]);
    expect(v.join).toEqual([{ run_id: intel, matched: 2, unmatched: 0, duplicate_keys: 1, picked: "max:intel" }]);
    expect(jobs.length).toBe(n);
  });

  it("mode join waits for a source still running, then joins it; meanwhile it says so in progress", async () => {
    const d = seriesAfter(300);
    const models = seeded(d, [{ permaslug: "a", name: "A" }, { permaslug: "b", name: "B" }]);
    const fan = await scrape(d, { mode: "json", urls: ["https://a.test/s"], aggregate: agg, wait_seconds: 0 });
    expect(fan.status).toBe("running");
    const j = await scrape(d, { mode: "join", base: { run_id: models }, join: [{ run_id: fan.run_id, on: { permaslug: "permaslug" }, columns: ["tps_best"] }], wait_seconds: 0 });
    expect(j).toMatchObject({ status: "running", progress: { message: expect.stringContaining(`waiting for 1 run: ${fan.run_id}`) } });
    const v = await getRun(d, { run_id: j.run_id, wait_seconds: 10 });
    expect(v).toMatchObject({ status: "completed", row_count: 2 });
    expect(v.rows.map((r) => [r.permaslug, r.tps_best])).toEqual([["a", 60], ["b", null]]);
  });

  it("mode join fails, naming the run, when a source it waited for failed", async () => {
    const d = deps([{ type: "done", status: "failed", error: "boom" }], 200);
    const models = seeded(d, [{ permaslug: "a" }]);
    const fan = await scrape(d, { mode: "json", urls: ["https://a.test/s"], wait_seconds: 0 });
    const v = await scrape(d, { mode: "join", base: { run_id: models }, join: [{ run_id: fan.run_id, on: { permaslug: "permaslug" } }], wait_seconds: 10 });
    expect(v).toMatchObject({ status: "failed", row_count: 0, error: `run ${fan.run_id} ended failed — nothing to join` });
  });

  it("cancel_run stops a join run that is waiting, without asking a browser", async () => {
    const d = seriesAfter(3000);
    const models = seeded(d, [{ permaslug: "a" }]);
    const fan = await scrape(d, { mode: "json", urls: ["https://a.test/s"], wait_seconds: 0 });
    const j = await scrape(d, { mode: "join", base: { run_id: models }, join: [{ run_id: fan.run_id, on: { permaslug: "permaslug" } }], wait_seconds: 0 });
    cancelRun(d, { run_id: j.run_id });
    expect(await getRun(d, { run_id: j.run_id, wait_seconds: 5 })).toMatchObject({ status: "cancelled" });
    expect(cancelled).not.toContain(j.run_id);
  });

  it("mode join: base and join are required, page options are refused, base belongs to mode join only", async () => {
    const d = fanOut();
    const models = seeded(d, [{ permaslug: "a" }]);
    const join = [{ run_id: models, on: { permaslug: "permaslug" } }];
    await expect(scrape(d, { mode: "join", join })).rejects.toThrow(/mode "join" needs base/);
    await expect(scrape(d, { mode: "join", base: { run_id: models } })).rejects.toThrow(/mode "join" needs join/);
    await expect(scrape(d, { mode: "join", base: { run_id: models }, join, url: "https://a.test" })).rejects.toThrow(/reads runs only — drop url/);
    await expect(scrape(d, { mode: "join", base: { run_id: randomUUID() }, join })).rejects.toThrow(/unknown run_id/);
    await expect(scrape(d, { mode: "json", url: "https://a.test/s", base: { run_id: models } })).rejects.toThrow(/base is for mode "join"/);
  });
```

- [ ] **Step 2: Testlerin düştüğünü gör**

Run: `rtk proxy npx vitest run daemon/test/api.test.ts -t "mode join"`
Expected: FAIL. Join modu bugün `jobOf`'un sonuna düşer ("join mode needs url" ya da benzeri). `base is for mode "join"` testi hata atmadığı için düşer.

- [ ] **Step 3: `sourceRun`, `combineOf`**

`sourceRun`'ı değiştir (yalnızca imza, doc ve `running` satırı değişir):

```ts
/** The run urls_from, a join or a base points at: run_id, or a recipe's last completed run. A running one is refused unless waiting (mode join). */
function sourceRun(d: Deps, u: { run_id?: string; recipe_id?: string }, waiting = false): string {
  const runId = u.run_id ?? d.store.recipeRuns(u.recipe_id ?? "", 1, "completed")[0]?.id;
  if (!runId) throw new Error(`recipe ${u.recipe_id} has no completed run — run it first (run_recipe)`);
  const run = d.store.getRun(runId);
  if (!run) throw new Error(`unknown run_id ${runId}`);
  if (run.status === "running" && !waiting) throw new Error(`run ${runId} is still running — wait for it (get_run {run_id: "${runId}", wait_seconds: 240, limit: 0}), then call again`);
  return runId;
}
```

`combineOf`'u değiştir:

```ts
/** The joins' runs are resolved now: a missing source fails before the run starts (a running one too, unless waiting). */
function combineOf(d: Deps, agg?: Aggregate, join?: (JoinSpec & { run_id?: string; recipe_id?: string })[], waiting = false): Combine | undefined {
  if (!agg && !join?.length) return undefined;
  return { aggregate: agg, join: join?.map(({ run_id, recipe_id, ...j }) => ({ ...j, runId: sourceRun(d, { run_id, recipe_id }, waiting) })) };
}
```

- [ ] **Step 4: `stops`, `JOIN_WAIT_S`, `startJoin`**

`startRun` fonksiyonunun hemen altına ekle:

```ts
/** cancel_run for the runs that open no page (mode join): ends their wait. */
const stops = new Map<string, () => void>();
const JOIN_WAIT_S = 30 * 60; // ponytail: a fixed cap; a fan-out that runs longer is joined by a later call

/**
 * mode join: a run that opens no page — the base run's rows, then aggregate and join (finish). A source still running is
 * waited for (≤ 30 min); one that failed or was cancelled, or is still running then, fails this run, naming it.
 */
function startJoin(d: Deps, p: { base: string; combine: Combine }, spec: object, o: RunOpts = {}): Started {
  const ids = [...new Set([p.base, ...(p.combine.join ?? []).map((j) => j.runId)])];
  return startRun(
    d,
    "none",
    (runId, on) => {
      const work = async () => {
        const running = ids.filter((id) => d.store.getRun(id)?.status === "running");
        if (running.length) on({ type: "progress", done: 0, total: running.length, message: `waiting for ${running.length} run${running.length > 1 ? "s" : ""}: ${running.join(", ")}` });
        const stopped = new Promise<true>((r) => stops.set(runId, () => r(true)));
        if ((await Promise.race([within(Promise.all(running.map((id) => ending.get(id))), JOIN_WAIT_S), stopped])) === true) return on({ type: "done", status: "cancelled" });
        for (const id of ids) {
          const s = d.store.getRun(id)?.status;
          if (s === "running") return on({ type: "done", status: "failed", error: `run ${id} did not end within ${JOIN_WAIT_S / 60} minutes — join it with a later call` });
          if (s === "failed" || s === "cancelled") return on({ type: "done", status: "failed", error: `run ${id} ended ${s} — nothing to join` });
        }
        on({ type: "rows", startIdx: 0, rows: d.store.rows(p.base) });
        on({ type: "done", status: "completed" });
      };
      void work()
        .catch((e) => on({ type: "done", status: "failed", error: errorText(e) }))
        .finally(() => stops.delete(runId));
    },
    spec,
    { ...o, cleaning: false, combine: p.combine },
  );
}
```

- [ ] **Step 5: `joinPlan` ve `scrape`**

`export async function scrape(` satırının hemen üstüne ekle:

```ts
/** mode join's sources, resolved before the run starts (running ones allowed: the run waits for them). */
function joinPlan(d: Deps, a: ScrapeArgs) {
  if (!a.base) throw new Error('mode "join" needs base {run_id | recipe_id}: the run whose rows the table starts from');
  if (!a.join?.length) throw new Error('mode "join" needs join [{run_id | recipe_id, on}]: the runs to add by key');
  const extra = (["url", "urls", "urls_from", "browser", "use_session"] as const).filter((k) => a[k] !== undefined);
  if (extra.length) throw new Error(`mode "join" reads runs only — drop ${extra.join(", ")}`);
  return { base: sourceRun(d, a.base, true), combine: combineOf(d, a.aggregate, a.join, true)! };
}
```

`scrape`'in ilk satırının (`const a = scrapeArgs.parse(raw);`) hemen altına ekle:

```ts
  if (a.mode === "join") return waitView(d, startJoin(d, joinPlan(d, a), a), a.wait_seconds, a.preview_rows, budgetOf(a));
  if (a.base) throw new Error('base is for mode "join" (a table from runs, no pages)');
```

- [ ] **Step 6: `cancelRun` ve `robotsOf`**

`cancelRun`'daki `if (v.status === "running") d.hub.cancel(a.run_id);` satırını değiştir:

```ts
  if (v.status === "running") (stops.get(a.run_id) ?? (() => d.hub.cancel(a.run_id)))();
```

ve doc yorumunu şöyle yap: `/** Asks the browser running it to stop (a mode join run: ends its wait); the run ends as cancelled (rows so far are kept). */`

`robotsOf`'un dönüş tipini `string | undefined` yap ve gövdesinin başına ekle:

```ts
  if (spec.mode === "join") return undefined; // no page was opened
```

- [ ] **Step 7: Testlerin geçtiğini gör**

Run: `rtk proxy npx vitest run daemon/test/api.test.ts -t "mode join"`
Expected: PASS (5 test).

Run: `rtk proxy npx vitest run daemon/test/api.test.ts -t "still running is refused"`
Expected: PASS. json modunda çalışan kaynak hâlâ reddediliyor.

- [ ] **Step 8: Bütün daemon testleri ve typecheck**

Run: `rtk proxy npx vitest run daemon/test`
Expected: PASS. Bilinen yük altı titrek testler: contacts "stops at 100 pages", tools.test.tsx "List", extension solver.test.ts "a solve slower than the wait". Bunlar düşerse tek başına yeniden koş.

Run: `npm run typecheck`
Expected: hatasız.

- [ ] **Step 9: Commit**

```bash
git add daemon/src/api.ts daemon/test/api.test.ts
git commit -m "feat(daemon): scrape mode join — a table from runs without a fetch, waiting for sources still running (≤ 30 min); cancel_run ends the wait

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Recipe `mode: "join"`

**Files:**
- Modify: `daemon/src/api.ts` (`launchRecipe` ~519)
- Test: `daemon/test/api.test.ts` (`describe("aggregate and join")`)

- [ ] **Step 1: Failing testi yaz**

Task 3'ün testlerinin altına ekle (`readdirSync` ve `join` dosyanın başında import edilmiş):

```ts
  it("a join recipe: the base recipe's last completed run with the others joined, no page; sinks get the table; the scheduler runs it", async () => {
    const d = fanOut();
    const { recipe: m } = saveRecipe(d, { name: "models", mode: "json", start: { urls: ["https://a.test/m"] } });
    seeded(d, [{ permaslug: "a", name: "A" }, { permaslug: "b", name: "B" }], m.id);
    const { recipe: s } = saveRecipe(d, { name: "series", mode: "json", start: { urls: ["https://a.test/s"] }, aggregate: agg });
    expect(await runRecipe(d, { id: s.id })).toMatchObject({ status: "completed" });
    const { recipe: t } = saveRecipe(d, { name: "table", mode: "join", base: { recipeId: m.id }, join: [{ recipeId: s.id, on: { permaslug: "permaslug" }, columns: ["tps_best"] }], sinks: [{ type: "json" }] });
    const n = jobs.length;
    const v = await runRecipe(d, { id: t.id });
    expect(v).toMatchObject({ status: "completed", mode: "join", browser: "none", row_count: 2, recipe_name: "table" });
    expect(v.rows.map((r) => [r.permaslug, r.name, r.tps_best])).toEqual([["a", "A", 60], ["b", "B", null]]);
    expect(jobs.length).toBe(n);
    expect(readdirSync(join(d.cfg.home, "exports")).some((f) => /^table-.*\.json$/.test(f))).toBe(true);
    await runScheduled(d, t.id);
    expect(d.store.recipeRuns(t.id, 1)[0]).toMatchObject({ status: "completed", browser: "none" });
    await expect(runRecipe(d, { id: t.id, urls: ["https://a.test"] })).rejects.toThrow(/takes no urls/);
  });
```

- [ ] **Step 2: Testin düştüğünü gör**

Run: `rtk proxy npx vitest run daemon/test/api.test.ts -t "a join recipe"`
Expected: FAIL. `launchRecipe`, `recipeToJob`'u çağırıyor ve join modu için bir tarayıcı işi kuruyor (`jobs.length` artar ya da "has no start urls" hatası gelir).

- [ ] **Step 3: `launchRecipe` join dalı**

`launchRecipe`'in gövdesinin başına (`const job = recipeToJob(…)` satırının üstüne) ekle:

```ts
  if (r.mode === "join") {
    if (o.urls) throw new Error("a join recipe opens no page — run_recipe takes no urls for it");
    const plan = { base: sourceRun(d, { recipe_id: r.base!.recipeId }), combine: combineOf(d, r.aggregate, r.join?.map(({ recipeId, ...j }) => ({ ...j, recipe_id: recipeId })))! };
    return startJoin(d, plan, { mode: "join", recipe: r.name, ...(o.scheduled ? { scheduled: true } : {}) }, { recipeId: r.id, after: (runId) => deliverSinks(d, runId, r) });
  }
```

`recipeSchema` `base` ve `join` olmadan bir join recipe'ine izin vermediği için `r.base!` ve `combineOf(…)!` güvenli. İnceleme sonrası: kaynak recipe'in çalışan run'ı varsa o beklenir (geç kalan bir fan-out'un önceki run'ı sessizce birleştirilmez).

- [ ] **Step 4: Testin geçtiğini gör**

Run: `rtk proxy npx vitest run daemon/test/api.test.ts -t "a join recipe"`
Expected: PASS.

- [ ] **Step 5: Bütün daemon testleri ve typecheck**

Run: `rtk proxy npx vitest run daemon/test`
Expected: PASS.

Run: `npm run typecheck`
Expected: hatasız.

- [ ] **Step 6: Commit**

```bash
git add daemon/src/api.ts daemon/test/api.test.ts
git commit -m "feat(daemon): join recipes — base.recipeId's last completed run with the others joined, no page, on a schedule too

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Tool açıklamaları, skill ve README

**Files:**
- Modify: `daemon/src/mcp.ts` (scrape ~59, save_recipe)
- Modify: `skill/SKILL.md:20`, `README.md:142`
- Test: mevcut `daemon/test/skill.test.ts`

Düzenlemeleri python ile ya da dikkatli bir editörle yap; macOS'taki BSD sed tırnaklı ve ters eğik çizgili metinleri bozuyor. mcp.ts'teki iki açıklama da **tek tırnaklı** JS string'leri: eklenen metinde kesme işareti (') kullanma.

- [ ] **Step 1: scrape açıklaması**

`daemon/src/mcp.ts`'te scrape açıklamasındaki `maps: the places of a Google Maps search URL.` cümlesinin hemen arkasına ekle:

```
 join: no page — the rows of base {run_id | recipe_id}, then aggregate and join; a join or base run_id still running is waited for (up to 30 min) and one that failed fails this run, so start the fan-outs with wait_seconds 0 and make one join call with wait_seconds 240: it returns the whole table (url, urls, urls_from and browser are refused).
```

Aynı açıklamadaki `— so the last fan-out returns the whole table for export_run.` parçasını şununla değiştir:

```
— on the last fan-out, or in mode join (above) when the table starts from another run such as the model list.
```

- [ ] **Step 2: save_recipe açıklaması**

`daemon/src/mcp.ts`'teki save_recipe açıklamasında `"shopify" and "maps" take one start url.` cümlesinin hemen arkasına ekle:

```
 "join" takes base {recipeId} and join, no start urls: at every run the table from the last completed runs of those recipes, no page opened (schedule it after them; a source recipe still running then is waited for, up to 30 min, never replaced by its previous run).
```

- [ ] **Step 3: SKILL.md**

`skill/SKILL.md:20`'deki tablo satırının ikinci hücresini (`run the sources, then put …` ile başlayıp `Never merge exports yourself` ile biten) şununla değiştir (satır tek satır kalmalı, hücrede `|` olmamalı):

```
run the sources (fan-outs with `wait_seconds: 0`), then **one** `scrape {mode: "join", base: {run_id: <models run>}, join: [{run_id, on: {permaslug: "permaslug"}, columns}], wait_seconds: 240}` — it waits for runs still going, opens no page and returns the merged table; `export_run` it. A source with several rows per key — AA's variants of a model — needs `pick: {max: "intelligence_index"}`, else the first row is used. Never fetch the base list twice, never merge exports yourself
```

- [ ] **Step 4: README**

`README.md:142`'deki `, so the last fan-out returns the whole table for `export_run`.` parçasını şununla değiştir:

```
, so the last fan-out returns the whole table for `export_run` — or `mode: "join"` with `base {run_id | recipe_id}` builds it from runs alone (no page; a source still running is waited for, up to 30 minutes).
```

Aynı satırdaki `A recipe takes the same fields, with `recipeId` (the other recipes' last completed runs).` cümlesinin arkasına ekle:

```
 A join recipe (`mode: "join"`, `base: {recipeId}`) builds the table on a schedule; a source recipe still running at that time is waited for, not replaced by its previous run.
```

- [ ] **Step 5: Testler ve typecheck**

Run: `rtk proxy npx vitest run daemon/test/skill.test.ts daemon/test/api.test.ts`
Expected: PASS.

Run: `npm run typecheck`
Expected: hatasız. Bir kez tool açıklamasındaki kaçmamış bir tırnak syntax hatası olarak gitti; bu kontrol o yüzden var.

- [ ] **Step 6: Commit**

```bash
git add daemon/src/mcp.ts skill/SKILL.md README.md
git commit -m "docs: mode join in the scrape and save_recipe descriptions, skill and README

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: e2e: iki fan-out bekletilmeden, tek join çağrısı

**Files:**
- Modify: `daemon/e2e/mcp.e2e.test.ts` (`it("one table in five calls: …")` testinin hemen altı)

- [ ] **Step 1: e2e testini yaz**

Ekle:

```ts
  it("one table with mode join: models once, two fan-outs started without waiting, one join call that waits for them", async () => {
    const models = await call("scrape", {
      mode: "json",
      url: `${base}/api/v1/models`,
      json: { items_path: "$.data", filter: "$.model_type == 'llm'", fields: [{ name: "permaslug", path: "$.slug" }, { name: "price_out", path: "$.pricing.output" }] },
      browser: "headless",
    });
    const fan = (metric: string) =>
      call("scrape", {
        mode: "json",
        json: { url_template: `${base}/stats/series?permaslug={permaslug}&metric=${metric}`, items_path: "$.data" },
        urls_from: { run_id: models.run_id },
        aggregate: { by: "permaslug", last: "x", columns: [{ name: `${metric}_best`, of: "y", fn: metric === "latency" ? "min" : "max" }] },
        browser: "headless",
        wait_seconds: 0,
      });
    const tps = await fan("throughput");
    const lat = await fan("latency");
    const table = await call("scrape", {
      mode: "join",
      base: { run_id: models.run_id },
      join: [
        { run_id: tps.run_id, on: { permaslug: "permaslug" }, columns: ["throughput_best"] },
        { run_id: lat.run_id, on: { permaslug: "permaslug" }, columns: ["latency_best"] },
      ],
      wait_seconds: 120,
    });
    expect(table).toMatchObject({ status: "completed", mode: "join", browser: "none", row_count: models.row_count, join: [{ matched: 12, unmatched: 0 }, { matched: 12, unmatched: 0 }] });
    const m = LLMS[0];
    expect(table.rows.find((r: { permaslug: string }) => r.permaslug === m.slug)).toMatchObject({
      price_out: m.pricing.output,
      throughput_best: Math.max(...Object.values(series(m.slug, "throughput").at(-1)!.y)),
      latency_best: Math.min(...Object.values(series(m.slug, "latency").at(-1)!.y)),
    });
  });
```

Not: iki fan-out aynı headless tarayıcıda sırayla ya da paralel koşabilir; join çağrısı ikisini de bekler. `models.row_count` filtreden sonra 12 llm satırıdır (`LLMS`).

- [ ] **Step 2: e2e'yi sahte HOME ile koş**

Kullanıcının canlı Hasat MCP'si ana checkout'un build'ini kullanıyor; e2e gerçek `~/.hasat`'a dokunmamalı.

```bash
S=/private/tmp/claude-501/-Users-batuhan-Desktop-Projeler-Web-Scraper--claude-worktrees-sharp-hopper-2cdc7c/0132131e-ac2c-408e-875e-31cc620790b1/scratchpad
mkdir -p $S/home $S/tmp
HOME=$S/home TMPDIR=$S/tmp PLAYWRIGHT_BROWSERS_PATH=/Users/batuhan/Library/Caches/ms-playwright rtk proxy npm run test:e2e
```

Expected: PASS (yeni testle 50 test).

- [ ] **Step 3: Commit**

```bash
git add daemon/e2e/mcp.e2e.test.ts
git commit -m "test(e2e): one table with mode join — models once, two fan-outs not waited for, one join call

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Son doğrulama

- [ ] **Step 1: Tüm birim testleri ve typecheck**

Run: `rtk proxy npx vitest run`
Expected: PASS (titrek testler için Task 3 Step 8'deki not geçerli).

Run: `npm run typecheck`
Expected: hatasız.

- [ ] **Step 2: Kabul kontrolü (spec §4.2)**

Şunların her birini bir testle eşleştir:
- tamamlanmış kaynaklarla birleştirme, sayfa açılmadan ("mode join: the base run's rows…")
- çalışan bir fan-out'u bekleyip sonra birleştirme ("mode join waits for a source still running…", e2e "one table with mode join")
- kaynak `failed` → join `failed` + kaynak adı ("mode join fails, naming the run…")
- recipe `mode: "join"`, zamanlanmış çalıştırma ("a join recipe…")
- başka modda çalışan kaynağın hâlâ reddedilmesi ("a join or urls_from source that is still running is refused…")
- iptal ("cancel_run stops a join run…")

30 dakikalık sınırın kendisi test edilmiyor; mesajı ve dalı kod okunarak doğrulanır.

Canlıya alma bu fazın parçası değil; [[live-mcp-uses-repo-build]] adımları Faz 8'de bütün turla birlikte yapılır.
