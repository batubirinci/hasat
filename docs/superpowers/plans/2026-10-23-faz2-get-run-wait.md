# Faz 2 — `get_run {wait_seconds}`: uygulama planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Uzun bir run'ı beklemek tek bir `get_run` çağrısı olsun. 3. turda ~2 dakikalık fan-out için 4 `list_runs` ve bir yerel `sleep 75` gerekti; bu faz o bekleme çağrılarını kaldırır. Aynı bekleme haritası Faz 3'te `mode: "join"` tarafından da kullanılacak.

**Kaynak:** [Spec §4.3](../specs/2026-10-23-hasat-ucuncu-tur-design.md) (R5).

**Architecture:** `startRun` her run'ın `done` promise'ini modül düzeyindeki bir `ending: Map<runId, Promise<void>>` haritasına koyar ve run bitince siler. `getRun` async olur: `wait_seconds` verilmişse ve run haritadaysa, run bitene ya da süre dolana kadar bekler (`within`, `waitView` ile ortak), sonra her zamanki `view()`'ı döner. Haritada olmayan run beklenmez: ya bitmiştir ya da daemon yeniden başladığı için öksüz kalmıştır (açılışta `recoverOrphans` bunları zaten kapatıyor). `limit: 0`'a da izin verilir: satırsız, yalnızca durum dönen hafif bir yanıt.

**Tech Stack:** TypeScript, zod, Vitest. Testler repo kökünden `rtk proxy npx vitest run <dosya>` ile koşulur (rtk, vitest çıktısını yutar). Typecheck `npm run typecheck`. e2e sahte HOME ile koşulur (Task 3).

**Kararlar:**
- Bekleme `done` üzerinden yapılır, yani `after` (sink'ler, session temizliği) bittikten sonra döner. `waitView` de aynı promise'i bekliyor; böylece `sink_errors` yanıtta görünür.
- `wait_seconds` 0–240 (scrape ile aynı sınır), varsayılan 0: bugünkü gibi hemen döner.
- `getRun` async olduğu için testlerdeki senkron çağrılar `await` alır; HTTP sunucusu (`server.ts`) zaten `await tool(...)` yapıyor, masa da HTTP üzerinden çağırıyor.

---

## Dosya yapısı

| Dosya | Değişiklik |
| --- | --- |
| `daemon/src/api.ts` | `ending` haritası, `within` yardımcısı, `startRun` kaydı, `waitView` `within` ile, `getRun` async + bekleme; "still running" hata metni |
| `daemon/src/schemas.ts` | `getRunShape`: `limit` en az 0, `wait_seconds`; ortak `waitSeconds` açıklaması |
| `daemon/src/mcp.ts` | scrape, get_run, cancel_run, run_recipe açıklamalarında "poll get_run" yerine `wait_seconds` |
| `skill/SKILL.md`, `README.md` | bekleme cümleleri |
| `daemon/test/api.test.ts` | `describe("get_run wait_seconds")`; senkron `getRun` çağrılarına `await` |

---

### Task 1: `ending` haritası ve `get_run` beklemesi

**Files:**
- Modify: `daemon/src/api.ts` (satır ~31 `progress`'in yanı; `startRun` ~177-193; `waitView` ~216-220; `getRun` ~385-388)
- Modify: `daemon/src/schemas.ts:229-235` (`getRunShape`)
- Test: `daemon/test/api.test.ts`

- [ ] **Step 1: Failing testleri yaz**

`daemon/test/api.test.ts`'te `it("returns running after wait_seconds; get_run pages the finished run", …)` testini içeren `describe` bloğu bittikten hemen sonra, en üst düzeye yeni bir blok ekle (dosyanın başında `RunEvent` tipi `../src/hub`'dan, `randomUUID` `node:crypto`'dan zaten import ediliyor):

```ts
describe("get_run wait_seconds", () => {
  const events: RunEvent[] = [{ type: "rows", startIdx: 0, rows: [{ a: "1" }] }, { type: "done", status: "completed" }];

  it("waits for a running run to end, then answers with its final status; limit 0 is the status only", async () => {
    const d = deps(events, 300);
    const r = await scrape(d, { url: "https://a.test", wait_seconds: 0 });
    expect(r.status).toBe("running");
    const t = Date.now();
    const v = await getRun(d, { run_id: r.run_id, wait_seconds: 10, limit: 0 });
    expect(v).toMatchObject({ status: "completed", row_count: 1, rows: [], next_offset: 0 });
    expect(Date.now() - t).toBeLessThan(2000);
  });

  it("answers running once wait_seconds is up; without wait_seconds it answers at once", async () => {
    const d = deps(events, 3000);
    const r = await scrape(d, { url: "https://a.test", wait_seconds: 0 });
    let t = Date.now();
    expect(await getRun(d, { run_id: r.run_id })).toMatchObject({ status: "running" });
    expect(Date.now() - t).toBeLessThan(200);
    t = Date.now();
    expect(await getRun(d, { run_id: r.run_id, wait_seconds: 1 })).toMatchObject({ status: "running" });
    expect(Date.now() - t).toBeGreaterThanOrEqual(900);
  });

  it("a run this daemon is not running answers at once (finished, or orphaned by a restart)", async () => {
    const d = deps(events);
    const id = randomUUID();
    d.store.createRun(id, "headless", "{}");
    const t = Date.now();
    expect(await getRun(d, { run_id: id, wait_seconds: 10 })).toMatchObject({ status: "running" });
    expect(Date.now() - t).toBeLessThan(200);
  });

  it("wait_seconds is 0–240", async () => {
    await expect(getRun(deps(events), { run_id: randomUUID(), wait_seconds: 241 })).rejects.toThrow();
  });
});
```

Aynı dosyada `getRun`'ı senkron kullanan 7 yeri `await` ile güncelle (satır numaraları bugünkü dosyaya göre yaklaşık):

```ts
// ~99
    expect(await getRun(d, { run_id: r.run_id, offset: 1, limit: 1 })).toMatchObject({ status: "completed", row_count: 3, rows: [{ a: "2" }], next_offset: 2 });
// ~148
    expect(await getRun(d, { run_id: r.run_id, offset: 2, ...whole })).toMatchObject({ next_offset: null, truncated: undefined });
// ~162
    const page = await getRun(d, { run_id: r.run_id, limit: 500 });
// ~166
    const whole = await getRun(d, { run_id: r.run_id, limit: 2, max_cell_chars: 0 });
// ~206
    expect(await getRun(d, { run_id: asked.run_id })).toMatchObject({ ...runs[1], browser: "headless", rows: [] }); // get_run: the same summary, plus rows
// ~779
    expect((await getRun(d, { run_id: r.run_id!, offset: r.next_offset!, limit: 1 })).rows[0].url).toBe(urls[r.next_offset!].url);
// ~960
    expect((await getRun(d, { run_id: v.run_id })).join).toEqual(v.join);
```

Bu satırların bulunduğu `it(...)` callback'leri `async` değilse `async` yap. Kontrol için: `rtk proxy grep -n "getRun(d" daemon/test/api.test.ts`; her satırda `await` olmalı.

- [ ] **Step 2: Testlerin düştüğünü gör**

Run: `rtk proxy npx vitest run daemon/test/api.test.ts -t "get_run wait_seconds"`
Expected: FAIL. `getRunArgs` `wait_seconds`'ı tanımaz (zod nesnesi strict değil; alan sessizce düşer ve bekleme olmaz), `limit: 0` şemada reddedilir ("Number must be greater than or equal to 1"), ilk testte `status: "running"` gelir.

- [ ] **Step 3: Şemayı değiştir**

`daemon/src/schemas.ts`'te `getRunShape`'i değiştir:

```ts
export const getRunShape = {
  run_id: z.string().uuid(),
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(0).max(500).default(100).describe("rows in this page (0: the status only)"),
  max_cell_chars: maxCellChars,
  max_response_chars: maxResponseChars,
  wait_seconds: waitSeconds.describe(
    "first wait up to this many seconds (max 240) for a running run to end — one call instead of polling; it answers as soon as the run ends (default 0: at once)",
  ),
};
```

- [ ] **Step 4: `ending`, `within`, `startRun`, `waitView`, `getRun`**

`daemon/src/api.ts`'te `const progress = new Map…` satırının altına ekle:

```ts
/** The runs this daemon is running: each one's done (after its sinks), for get_run wait_seconds. Gone once it ends. */
const ending = new Map<string, Promise<void>>();
/** p, or s seconds, whichever comes first. */
const within = (p: Promise<unknown>, s: number) => Promise.race([p, new Promise((r) => setTimeout(r, s * 1000).unref())]);
```

`startRun`'ın son iki satırını (`const after = o.after;` ve `return …`) değiştir:

```ts
  const after = o.after;
  const done = after ? ended.then(() => after(runId)).catch((e) => console.error(`hasat: after run ${runId}: ${errorText(e)}`)) : ended;
  ending.set(runId, done);
  void done.then(() => ending.delete(runId));
  return { runId, done };
```

`waitView`'in gövdesindeki `Promise.race` satırını değiştir:

```ts
  await within(s.done, waitSeconds);
```

`getRun`'ı değiştir:

```ts
/** A page of a run; wait_seconds first waits for a run this daemon is running to end (one call instead of polling). */
export async function getRun(d: Deps, raw: unknown) {
  const a = getRunArgs.parse(raw);
  const running = ending.get(a.run_id);
  if (running && a.wait_seconds) await within(running, a.wait_seconds);
  return view(d, a.run_id, a.offset, a.limit, budgetOf(a));
}
```

- [ ] **Step 5: Testlerin geçtiğini gör**

Run: `rtk proxy npx vitest run daemon/test/api.test.ts`
Expected: PASS (yeni 4 test ve `await` alan eski testler dahil).

- [ ] **Step 6: Bütün daemon testleri ve typecheck**

Run: `rtk proxy npx vitest run daemon/test`
Expected: PASS. Bilinen yük altı titrek testler: contacts "stops at 100 pages", tools.test.tsx "List". Bunlar düşerse tek başına yeniden koş.

Run: `npm run typecheck`
Expected: hatasız. `TOOLS`'un tipi `(d, raw) => unknown` olduğu için async `getRun` değişiklik istemez.

- [ ] **Step 7: Commit**

```bash
git add daemon/src/api.ts daemon/src/schemas.ts daemon/test/api.test.ts
git commit -m "feat(daemon): get_run wait_seconds — one call waits for a running run to end; limit 0 is the status only

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: "poll get_run" yerine `wait_seconds` (açıklamalar, hata metni, skill, README)

**Files:**
- Modify: `daemon/src/schemas.ts:13` (`waitSeconds`)
- Modify: `daemon/src/api.ts:127` (`sourceRun` hata metni)
- Modify: `daemon/src/mcp.ts` (scrape ~59, get_run ~65, cancel_run ~75, run_recipe ~100)
- Modify: `skill/SKILL.md:54`, `README.md:88`
- Test: mevcut `daemon/test/skill.test.ts`, `daemon/test/api.test.ts` (değişmez)

- [ ] **Step 1: Ortak `waitSeconds` açıklaması**

`daemon/src/schemas.ts:13`'ü değiştir:

```ts
const waitSeconds = z.number().int().min(0).max(240).optional().describe("how long to wait before returning (default 25, max 240); the run continues — get_run with its run_id and wait_seconds waits for the end");
```

- [ ] **Step 2: "still running" hata metni**

`daemon/src/api.ts:127`'deki hatayı değiştir (`/still running/` ile eşleşen testler değişmez):

```ts
  if (run.status === "running") throw new Error(`run ${runId} is still running — wait for it (get_run {run_id: "${runId}", wait_seconds: 240, limit: 0}), then call again`);
```

- [ ] **Step 3: Tool açıklamaları**

`daemon/src/mcp.ts`'te dört parçayı değiştir.

scrape (~59): `— poll get_run while it runs.` →

```
— then get_run {run_id, wait_seconds: 240, limit: 0} waits for it in one call (no polling).
```

get_run (~65): açıklamanın başındaki `"Status, progress and a page of rows of a run (offset/limit, limit ≤ 500; a page cut short says truncated: true).` cümlesinin hemen arkasına ekle:

```
 wait_seconds (≤ 240) first waits for a running run to end and answers as soon as it does — one call instead of polling (several runs: wait on each in turn); limit 0 answers the status only.
```

cancel_run (~75): `poll get_run for the final status.` →

```
get_run with wait_seconds gives the final status.
```

run_recipe (~100): `then poll get_run.` →

```
then get_run with wait_seconds waits for the end.
```

- [ ] **Step 4: SKILL.md ve README**

`skill/SKILL.md:54`'teki `The run keeps going: poll `get_run` every few seconds until `status` is not `running`.` cümlesini şununla değiştir:

```
The run keeps going: `get_run {run_id, wait_seconds: 240, limit: 0}` waits for it to end in one call and answers as soon as it does (still `running` after 240 s: call it again). Several runs at once (two fan-outs): wait on each in turn — no `list_runs` polling, no local `sleep`.
```

`README.md:88`'deki `longer runs keep going — poll `get_run`, or find the id again with `list_runs`.` parçasını şununla değiştir:

```
longer runs keep going — `get_run` with `wait_seconds` (max 240) waits for the end in one call, or find the id again with `list_runs`.
```

Sonra `rtk proxy grep -rn "poll" daemon/src skill README.md` ile başka "poll get_run" kalıp kalmadığına bak. Kalan varsa aynı biçimde düzelt ve raporda yaz.

- [ ] **Step 5: Testler ve typecheck**

Run: `rtk proxy npx vitest run daemon/test/skill.test.ts daemon/test/api.test.ts`
Expected: PASS.

Run: `npm run typecheck`
Expected: hatasız. Bir kez tool açıklamasındaki kaçmamış bir tırnak syntax hatası olarak gitti; bu kontrol o yüzden var. mcp.ts'in scrape açıklaması tek tırnaklı bir string ve içindeki `{run_id, …}` tırnak içermiyor.

- [ ] **Step 6: Commit**

```bash
git add daemon/src/schemas.ts daemon/src/api.ts daemon/src/mcp.ts skill/SKILL.md README.md
git commit -m "docs: get_run wait_seconds instead of polling, in the tool descriptions, errors, skill and README

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Son doğrulama

- [ ] **Step 1: Tüm birim testleri**

Run: `rtk proxy npx vitest run`
Expected: PASS (titrek iki test için Task 1 Step 6'daki not geçerli).

- [ ] **Step 2: e2e (sahte HOME ile)**

Kullanıcının canlı Hasat MCP'si ana checkout'un build'ini kullanıyor; e2e gerçek `~/.hasat`'a dokunmamalı.

```bash
S=/private/tmp/claude-501/-Users-batuhan-Desktop-Projeler-Web-Scraper--claude-worktrees-sharp-hopper-2cdc7c/0132131e-ac2c-408e-875e-31cc620790b1/scratchpad
mkdir -p $S/home $S/tmp
HOME=$S/home TMPDIR=$S/tmp PLAYWRIGHT_BROWSERS_PATH=/Users/batuhan/Library/Caches/ms-playwright rtk proxy npm run test:e2e
```

Expected: PASS. `get_run` e2e'de `limit` ile çağrılıyor; `wait_seconds` verilmediğinde davranış aynı.

- [ ] **Step 3: Kabul kontrolü (spec §4.3)**

Şunların her birini bir testle eşleştir:
- çalışan run'da `wait_seconds` bitişte döner ("waits for a running run to end…")
- bitmiş ya da haritada olmayan run'da hemen döner ("a run this daemon is not running…")
- süre dolarsa `status: "running"` ("answers running once wait_seconds is up…")
- `limit: 0` yalnızca durum ("…limit 0 is the status only")

Canlıya alma bu fazın parçası değil; [[live-mcp-uses-repo-build]] adımları Faz 8'de bütün turla birlikte yapılır.
