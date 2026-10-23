# Faz 7 — Küçükler ve RSC: uygulama planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 3. turun küçük maddelerini kapatmak ve OpenRouter `/models`'te RSC verisinin neden `embedded`'a girmediğini düzeltmek.

**Kaynak:** [Spec §4.8](../specs/2026-10-23-hasat-ucuncu-tur-design.md) (R8, A3, A6, B7).

**RSC araştırmasının sonucu (2026-10-24, planlama sırasında):** Hasat `capture_api https://openrouter.ai/models` yalnızca `ld_json/4` (20) ve `ld_json/2` (2) döndürdü, `next_f` girişi yoktu. Sayfa uygulama içi tarayıcıda okunarak bakıldı (salt-okunur):
- Sayfa 3 tane `__next_f.push([1, "…"])` script'i taşıyor, flight ~228K. Ham metinde 118 `permaslug` var.
- **Hata 1, flight ayrıştırma:** `nextFlight` flight'ı `\n` ile bölüyor. RSC metin satırları (`id:T<hex uzunluk>,<metin>`) uzunluğu önden verilen ve **satır sonuyla bitmeyen** satırlardır. Bu yüzden bir model açıklamasının sonu ile sonraki JSON satırı aynı "satıra" düşüyor ve 118 `permaslug`'lı satır `It is suited for coding, termi…` diye başlıyor; `id:` deseni tutmuyor. Bayt uzunluğuna göre doğru ayrıştırınca 231 satır ve 3 metin satırı çıkıyor.
- **Hata 2, items path:** Model listesi `e4` satırında `$[3].initialListing.models` yolunda; satırın kendisi bir React eleman dizisi (`["$", "$L…", null, {…}]`). `findItemsPath` yalnızca nesnelerin içine iniyor, dizilerin içine inmiyor; bu yüzden listeyi bulamıyor.
- **İkisi düzeltilince:** Gerçek sayfada `embedded:next_f/e4` `$[3].initialListing.models` altında 20 model veriyor; 3+ öğeli başka RSC kaydı yok (toplam 5 aday, 4'ü 1–2 öğeli).
- **Sonuç:** RSC'de yalnızca ilk sayfanın 20 modeli var (JSON-LD ile aynı). Tam liste değil, bu yüzden `catalog/models`'in ya da `/api/v1/models`'in yerini tutmaz. Düzeltme yine de genel bir hata (başka app-router sitelerinde tam liste RSC'de olabilir), bu yüzden yapılır.

**Architecture:**
1. **`aggregate`:** Geçip giden başarısız / boş satırlardan `of` kolonları düşer (`y: "null"` kalmaz).
2. **text/plain:** text modunda `content-type: text/plain` olan bir sayfada az kelime `partial` + "paywall" uyarısı üretmez.
3. **Sayılar:** `word_count` (text modu) ve `_http_status` (sayfa ve json satırları) sayı olur. CSV / xlsx aynı görünür; `diff_runs` `cellText` ile karşılaştırdığı için etkilenmez.
4. **`public_api_hints`:** capture_api, sayfanın DOM'undaki aynı site bağlantılarından adresinde `docs`, `api`, `developer(s)`, `reference` ya da `llms.txt` geçenleri en fazla 5 tane listeler. Yalnızca bağlantıdır, istek atılmaz.
5. **RSC:** `nextFlight` satırları bayt uzunluğuyla ayrıştırır (metin satırları atlanır). `findItemsPath` nesnelerin yanında, çoğu nesne olmayan dizilerin (React eleman dizileri) içine de iner. Bir nesne listesinin içindeki başka listelere inmez, bu yüzden bugünkü `items_path`'ler değişmez. `next_f` kayıtları en az 3 öğe ister.

**İnceleme sonrası (Task 3+4):** `findItemsPath` her "çoğu nesne olmayan" dizinin içine inince sayfa dizisi `[[…],[…]]` ya da bir detay nesnesinin `attrs` dizisi gibi sıradan API yanıtlarında seçim değişiyordu (json modu da etkileniyordu). Bu yüzden iniş yalnızca React elemanlarına (`v[0] === "$"`) ve onların listelerine daraltıldı; diğer yanıtlar fazdan önceki gibi kalıyor. Flight ayrıştırıcısında negatif ya da hex olmayan `T` uzunluğu sonsuz döngüye sokuyordu, kolon araması da karesel büyüyebiliyordu; ikisi de düzeltildi. `apiHints`'e şu değişiklikler geldi: ülke alan adları (co.uk, com.tr) için site tahmini, `api` yalnızca alt alan adı ya da son yol parçası olarak, `-` sınır sayılmıyor, sorgu dizesi atılıyor. `pageOf` bağlantıları sayfada süzüp öyle sınırlıyor.

**Tech Stack:** TypeScript, Vitest (+ jsdom extension testlerinde). Testler repo kökünden `rtk proxy npx vitest run <dosya>` ile koşulur (rtk, vitest çıktısını yutar). Typecheck `npm run typecheck`. e2e sahte HOME ile koşulur (Task 6).

---

## Dosya yapısı

| Dosya | Değişiklik |
| --- | --- |
| `daemon/src/combine.ts` | `aggregate`: geçen satırlardan `of` kolonları düşer |
| `shared/src/status.ts` | text/plain; `_http_status` sayı |
| `extension/src/core/text.ts` | `word_count` sayı |
| `extension/src/sw/json.ts` | `_http_status` sayı |
| `extension/src/core/netapi.ts` | `findItemsPath` eleman dizilerine iner; `apiHints` |
| `extension/src/core/embedded.ts` | `nextFlight` bayt uzunluklu ayrıştırma; `next_f` ≥ 3 öğe |
| `extension/src/sw/capture.ts` | `pageOf` bağlantıları da okur; `public_api_hints` |
| `shared/src/protocol.ts` | `CaptureResult.public_api_hints?` |
| `daemon/src/api.ts` | capture_api yanıtında `public_api_hints` |
| `daemon/src/mcp.ts`, `README.md`, `skill/SKILL.md` | açıklamalar |
| testler | `daemon/test/combine.test.ts`, `extension/test/status.test.ts`, `text.test.ts`, `json.test.ts`, `contacts.test.ts`, `netapi.test.ts`, `embedded.test.ts`, `daemon/test/api.test.ts`, `daemon/e2e/mcp.e2e.test.ts` |

---

### Task 1: `aggregate` geçen satırlardan `of` kolonlarını düşürür

**Files:**
- Modify: `daemon/src/combine.ts` (`aggregate` içindeki `if (failed(r) || !k)` dalı)
- Test: `daemon/test/combine.test.ts` (`describe("aggregate")`)

- [ ] **Step 1: Failing test**

`describe("aggregate", …)` içine ekle:

```ts
  it("a failed or empty URL's row passes through without the of columns (no y: null column left over)", () => {
    const rows = [day("a", "2026-10-22", { [U1]: 10 }), { permaslug: "b", _source_url: "u", _status: "empty", _warning: "0 items at $.data", y: null }];
    const out = aggregate(rows, { by: "permaslug", last: "x", columns: [{ name: "best", of: "y", fn: "max" }] });
    expect(out[1]).toEqual({ permaslug: "b", _source_url: "u", _status: "empty", _warning: "0 items at $.data" });
    expect(out.some((r) => "y" in r)).toBe(false);
  });
```

Run: `rtk proxy npx vitest run daemon/test/combine.test.ts -t "without the of columns"`
Expected: FAIL (`y: null` kalıyor).

- [ ] **Step 2: Uygula**

`aggregate`'te `if (failed(r) || !k) { order.push(r); continue; }` bloğundaki `order.push(r);` satırını değiştir:

```ts
      order.push(Object.fromEntries(Object.entries(r).filter(([key]) => !a.columns.some((c) => reads(key, c.of))))); // the map a failed URL never had
```

ve fonksiyonun doc yorumundaki `A failed or empty URL's row (_status) and a row without a.by pass through as they are.` cümlesini `A failed or empty URL's row (_status) and a row without a.by pass through, without the of columns.` yap.

- [ ] **Step 3: Testler, typecheck, commit**

Run: `rtk proxy npx vitest run daemon/test/combine.test.ts daemon/test/api.test.ts`
Expected: PASS. api testindeki "aggregate: … a failed URL's row stays" testi `rows[1]`'i `toMatchObject` ile `{permaslug: "b", _status: "http_error"}` olarak kontrol ediyor ve değişmeden geçer.

Run: `npm run typecheck` → hatasız.

```bash
git add daemon/src/combine.ts daemon/test/combine.test.ts
git commit -m "fix(daemon): aggregate drops the of columns from a failed URL's row too

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: text/plain ve sayı olan `word_count` / `_http_status`

**Files:**
- Modify: `shared/src/status.ts` (`assessRow` text dalı; `pageRow`)
- Modify: `extension/src/core/text.ts:69`
- Modify: `extension/src/sw/json.ts:113-114`
- Test: `extension/test/status.test.ts`, `extension/test/text.test.ts`, `extension/test/json.test.ts`, `extension/test/contacts.test.ts`, `daemon/test/api.test.ts`, `daemon/e2e/mcp.e2e.test.ts`

- [ ] **Step 1: Failing testler**

`extension/test/status.test.ts`'e ekle (dosyanın `describe` bloğunun içine):

```ts
  it("text: a plain-text file (robots.txt) with a few words is ok, not a paywall", () => {
    expect(assessRow({ _url: "u", text: "User-Agent: * Allow: /", word_count: 5 }, "text", { contentType: "text/plain" })).toEqual({ _status: "ok" });
    expect(assessRow({ _url: "u", text: "", word_count: 0 }, "text", { contentType: "text/plain" })).toEqual({ _status: "empty", _warning: "no main text" });
  });
```

Aynı dosyadaki `pageRow` testinin beklentisini sayıya çevir:

```ts
    expect(r).toEqual({ _url: "http://a/x", word_count: "120", _status: "ok", _http_status: 200, _final_url: "https://a/x", _fetched_at: "2026-10-21T10:00:00.000Z" });
```

(Satırın geri kalanını mevcut haliyle koru; yalnızca `_http_status: "200"` → `_http_status: 200`. `_fetched_at` değeri dosyadakiyle aynı kalmalı.)

`extension/test/text.test.ts`'teki `expect(r.word_count).toBe("25")` → `toBe(25)`, `expect(row.word_count).toBe("15")` → `toBe(15)`.

Run: `rtk proxy npx vitest run extension/test/status.test.ts extension/test/text.test.ts`
Expected: FAIL (text/plain `partial` döndürüyor; değerler hâlâ metin).

- [ ] **Step 2: Uygula**

`shared/src/status.ts`'te `assessRow`'un text dalında `if (words >= THIN_WORDS) return { _status: "ok" };` satırını değiştir:

```ts
    if (words >= THIN_WORDS || /^text\/plain\b/.test(page.contentType ?? "")) return { _status: "ok" }; // a plain file (robots.txt) is short by nature
```

`pageRow`'da `out._http_status = String(page.httpStatus);` → `out._http_status = page.httpStatus;`

`extension/src/core/text.ts:69`'da `word_count: String(countWords(text))` → `word_count: countWords(text)`.

`extension/src/sw/json.ts:113-114`'teki iki `_http_status: String(r.status)` → `_http_status: r.status`.

Tip uyarısı çıkarsa (`Row` hücreleri `string | number | boolean | null`), sayı zaten geçerli bir `Cell`; başka tip değişikliği gerekmez.

- [ ] **Step 3: Diğer beklentileri güncelle**

`rtk proxy grep -rn -e '_http_status: "' -e 'word_count: "' extension/test daemon/test daemon/e2e` ile kalan beklentileri bul ve **yalnızca beklenen değerleri** sayıya çevir (ör. `_http_status: "404"` → `_http_status: 404`). `assessRow`'a girdi olarak verilen `word_count: "300"` gibi değerler dokunulmadan kalabilir; `Number(...)` ikisini de okur. Bilinen yerler: `extension/test/json.test.ts:78`, `extension/test/contacts.test.ts:155`, `daemon/test/api.test.ts:930`, `daemon/e2e/mcp.e2e.test.ts:177, 625, 632`. Çıkan her yeri raporda listele.

- [ ] **Step 4: Testler, typecheck, commit**

Run: `rtk proxy npx vitest run extension/test daemon/test`
Expected: PASS. Bilinen yük altı titrek testler: contacts "stops at 100 pages", tools.test.tsx "List", extension solver.test.ts "a solve slower than the wait". Bunlar düşerse tek başına yeniden koş.

Run: `npm run typecheck` → hatasız.

```bash
git add shared/src/status.ts extension/src/core/text.ts extension/src/sw/json.ts extension/test daemon/test daemon/e2e
git commit -m "fix: a plain-text page is ok however short; word_count and _http_status are numbers

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: RSC flight ayrıştırma ve eleman dizilerindeki listeler

**Files:**
- Modify: `extension/src/core/netapi.ts` (`findItemsPath`)
- Modify: `extension/src/core/embedded.ts` (`nextFlight`)
- Test: `extension/test/netapi.test.ts`, `extension/test/embedded.test.ts`

- [ ] **Step 1: Failing testler**

`extension/test/embedded.test.ts`'e, mevcut RSC testinin altına ekle:

```ts
  it("RSC: a text row (id:T<hex length>,…) holds newlines and ends without one — the JSON row after it is still read", () => {
    const text = "A model.\nIt is suited for coding, terminal work\nand more. Ünïcödé.";
    const bytes = new TextEncoder().encode(text).length.toString(16);
    const flight = `0:["$","main",null,{}]\n1a:T${bytes},${text}e4:["$","$L1b",null,{"initialListing":{"models":${JSON.stringify(models)}}}]\n`;
    const d = doc(`<script>self.__next_f.push([1,${js(flight)}])</script>`);
    expect(embeddedRecords(d)).toEqual([{ url: "embedded:next_f/e4", method: "EMBED", status: 200, body: ["$", "$L1b", null, { initialListing: { models } }] }]);
  });

  it("RSC: a row whose list has under 3 items is no record (rows of a page are many and small)", () => {
    const flight = `7:${JSON.stringify({ links: [{ href: "/a" }, { href: "/b" }] })}\n`;
    expect(embeddedRecords(doc(`<script>self.__next_f.push([1,${js(flight)}])</script>`))).toEqual([]);
  });
```

`extension/test/netapi.test.ts`'e, `findItemsPath`'i kullanan yere yakın bir yere ekle (dosyanın başındaki import'a `findItemsPath` yoksa ekle):

```ts
  it("findItemsPath goes into React element arrays, never into a list of objects", () => {
    expect(findItemsPath(["$", "$L1b", null, { initialListing: { models: [{ a: 1 }, { a: 2 }, { a: 3 }] } }])).toBe("$[3].initialListing.models");
    // a list of 2 products whose first has 5 variants stays the products
    expect(findItemsPath({ items: [{ id: 1, variants: [{ v: 1 }, { v: 2 }, { v: 3 }, { v: 4 }, { v: 5 }] }, { id: 2 }] })).toBe("$.items");
  });
```

Run: `rtk proxy npx vitest run extension/test/embedded.test.ts extension/test/netapi.test.ts`
Expected: FAIL. Metin satırından sonraki `e4` okunmuyor ve `findItemsPath` diziye inmiyor. İkinci `findItemsPath` beklentisi bugün de geçer; bir regresyon korumasıdır.

- [ ] **Step 2: `findItemsPath`**

`extension/src/core/netapi.ts`'te `findItemsPath`'i değiştir:

```ts
/**
 * The path of the largest array of objects in body (≤ 5 levels deep, or null): through objects, and through arrays that
 * are mostly not objects (RSC's React elements: ["$", "$L1b", null, {props}]) — never into the items of a list.
 */
export function findItemsPath(body: unknown): string | null {
  const best = { path: null as string | null, n: 0 };
  const walk = (v: unknown, path: string, depth: number) => {
    if (Array.isArray(v)) {
      const n = v.filter(isObj).length;
      if (n > best.n && n >= v.length / 2) Object.assign(best, { path, n });
      else if (n < v.length / 2 && depth < 5) v.forEach((x, i) => walk(x, `${path}[${i}]`, depth + 1));
    } else if (isObj(v) && depth < 5) for (const [k, x] of Object.entries(v)) if (!k.includes(".")) walk(x, `${path}.${k}`, depth + 1);
  };
  walk(body, "$", 0);
  return best.path;
}
```

(`getPath` / `parsePath` `$[3].a.b` yolunu zaten okuyor: `$.a[0]` desteği var ve `$` ile başlayan bir yol `[` ile devam edebilir. Testler bunu gösterecek; okumazsa raporla.)

- [ ] **Step 3: `nextFlight`**

`extension/src/core/embedded.ts`'te `nextFlight`'ı ve doc yorumunu değiştir:

```ts
/**
 * The app router's RSC flight data: the strings of self.__next_f.push([1, "…"]) joined across scripts, then its rows —
 * "id:json\n", or "id:T<hex byte length>,<text>" with no newline after it (text rows are skipped by their length). A row
 * whose list has 3+ items is a record. ponytail: an undocumented format read by its shape; module rows (I, HL…) are skipped.
 */
function nextFlight(doc: Document): NetRecord[] {
  let flight = "";
  for (const s of doc.querySelectorAll("script:not([src])")) {
    const t = s.textContent ?? "";
    const at = t.indexOf("__next_f.push(");
    if (at < 0) continue;
    const a = parse(t.slice(at + "__next_f.push(".length, t.lastIndexOf(")"))); // one push per script, as Next writes them
    if (Array.isArray(a) && a[0] === 1 && typeof a[1] === "string") flight += a[1];
  }
  const b = new TextEncoder().encode(flight);
  const text = new TextDecoder();
  const out: NetRecord[] = [];
  for (let p = 0; p < b.length; ) {
    const colon = b.indexOf(0x3a, p);
    const nl = b.indexOf(0x0a, p);
    const id = colon < 0 ? "" : text.decode(b.subarray(p, colon));
    if (!/^[0-9a-f]+$/.test(id) || (nl >= 0 && nl < colon)) {
      p = nl < 0 ? b.length : nl + 1; // not a row start: on to the next line
      continue;
    }
    if (b[colon + 1] === 0x54) {
      // T: text of a given byte length, no newline after it
      const comma = b.indexOf(0x2c, colon);
      const n = parseInt(text.decode(b.subarray(colon + 2, comma)), 16);
      p = comma < 0 || Number.isNaN(n) ? b.length : comma + 1 + n;
      continue;
    }
    const end = nl < 0 ? b.length : nl;
    const row = text.decode(b.subarray(colon + 1, end));
    p = end + 1;
    const body = /^[[{]/.test(row) ? parse(row) : undefined;
    const path = body === undefined ? null : findItemsPath(body);
    if (path && (getPath(body, path) as unknown[]).filter(isObj).length >= 3) out.push(record(`embedded:next_f/${id}`, body));
  }
  return out;
}
```

`getPath` ve `isObj` `embedded.ts`'in başında zaten `@hasat/shared`'dan import ediliyor; `findItemsPath` `./netapi`'den import ediliyor.

- [ ] **Step 4: Testler, typecheck, commit**

Run: `rtk proxy npx vitest run extension/test`
Expected: PASS. Mevcut "the app router's RSC flight data…" testi (`5:{models}`, 3 model) geçmeli. `capture.test.ts` ve `netapi.test.ts`'teki `items_path` beklentileri değişmemeli; değişen olursa raporla.

Run: `npm run typecheck` → hatasız.

```bash
git add extension/src/core/netapi.ts extension/src/core/embedded.ts extension/test/embedded.test.ts extension/test/netapi.test.ts
git commit -m "fix(extension): RSC text rows are skipped by their byte length, and lists inside React element arrays are found

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: `public_api_hints`

**Files:**
- Modify: `extension/src/core/netapi.ts` (yeni `apiHints`)
- Modify: `extension/src/sw/capture.ts` (`pageOf`, `captureRemote`)
- Modify: `shared/src/protocol.ts` (`CaptureResult`)
- Modify: `daemon/src/api.ts` (`captureApi` `res`)
- Test: `extension/test/netapi.test.ts`, `daemon/test/api.test.ts`

- [ ] **Step 1: Failing testler**

`extension/test/netapi.test.ts`'e ekle (import'a `apiHints`'i ekle):

```ts
  it("apiHints: same-site links to docs, an API reference, developers or llms.txt — at most 5, each once, no other site", () => {
    const page = "https://openrouter.ai/models";
    expect(
      apiHints(
        [
          "https://openrouter.ai/docs/quickstart",
          "https://openrouter.ai/docs/quickstart#top",
          "https://openrouter.ai/docs/api-reference/list-available-models",
          "https://openrouter.ai/llms.txt",
          "https://openrouter.ai/models/anthropic/claude",
          "https://docs.openrouter.ai/",
          "https://github.com/OpenRouterTeam/docs",
          "https://openrouter.ai/developers",
          "https://openrouter.ai/api/v1/models",
          "mailto:hi@openrouter.ai",
        ],
        page,
      ),
    ).toEqual([
      "https://openrouter.ai/docs/quickstart",
      "https://openrouter.ai/docs/api-reference/list-available-models",
      "https://openrouter.ai/llms.txt",
      "https://docs.openrouter.ai/",
      "https://openrouter.ai/developers",
    ]);
  });
```

`daemon/test/api.test.ts`'te `describe("capture_api / api mode")` içine ekle:

```ts
  it("capture_api passes the page's API documentation links on as public_api_hints", async () => {
    const reply = { endpoints: [], page_words: 20, skipped: { too_large: 0, not_json: 0 }, public_api_hints: ["https://s.test/docs/api"] };
    expect(await captureApi(deps([], 0, { request: async () => reply }), { url: "https://s.test/models" })).toMatchObject({ public_api_hints: ["https://s.test/docs/api"] });
    const none = await captureApi(deps([], 0, { request: async () => ({ ...reply, public_api_hints: [] }) }), { url: "https://s.test/models" });
    expect(none.public_api_hints).toBeUndefined();
  });
```

Run: `rtk proxy npx vitest run extension/test/netapi.test.ts daemon/test/api.test.ts -t "apiHints|public_api_hints"`
Expected: FAIL.

- [ ] **Step 2: `apiHints`**

`extension/src/core/netapi.ts`'e ekle:

```ts
const DOC_LINK = /(^|[./-])(docs?|api|developers?|reference)([./-]|$)|\/llms(-full)?\.txt$/i;
/**
 * The page's links that point at the site's API documentation (docs, api, developers, reference, llms.txt) — on its own
 * host or a subdomain of the same site — at most 5, each once (no #hash): where a public API may be described. Links only;
 * nothing is fetched.
 */
export function apiHints(links: string[], page: string): string[] {
  const site = new URL(page).hostname.split(".").slice(-2).join(".");
  const out = new Set<string>();
  for (const l of links) {
    if (!URL.canParse(l)) continue;
    const u = new URL(l);
    if (!/^https?:$/.test(u.protocol) || !(u.hostname === site || u.hostname.endsWith(`.${site}`))) continue;
    if (!DOC_LINK.test(u.hostname.replace(site, "")) && !DOC_LINK.test(u.pathname)) continue;
    u.hash = "";
    out.add(u.href);
    if (out.size === 5) break;
  }
  return [...out];
}
```

(Örnekte `https://openrouter.ai/api/v1/models` de `api` içeriyor ama altıncı olduğu için sınırda kalır. `models/anthropic/claude`, github ve `mailto:` elenir.)

- [ ] **Step 3: `pageOf` ve `captureRemote`**

`extension/src/sw/capture.ts`'te `pageOf`'u bağlantıları da okuyacak şekilde değiştir:

```ts
/** The page as the user would see it after the actions: its URL (page_params), visible text (page_text_match) and links (public_api_hints). */
async function pageOf(tabId: number): Promise<{ url: string; text: string; links: string[] } | undefined> {
  try {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => ({ text: document.body?.innerText ?? "", links: [...document.querySelectorAll("a[href]")].map((a) => (a as HTMLAnchorElement).href).slice(0, 2000) }),
    });
    const res = (r?.result ?? {}) as { text?: string; links?: string[] };
    return { url: (await chrome.tabs.get(tabId)).url ?? "", text: String(res.text ?? ""), links: Array.isArray(res.links) ? res.links : [] };
  } catch {
    return undefined; // a page that navigated away or closed: the endpoints without page matching
  }
}
```

`captureRemote`'un döndürdüğü nesneye ekle (`import { apiHints, … } from "../core/netapi"` gerekir; dosyada `summarize` zaten oradan geliyor):

```ts
      public_api_hints: page ? apiHints(page.links, page.url || url) : [],
```

`summarize([...], page)` çağrısı `page`'i `{url, text}` olarak kullanıyor; fazladan `links` alanı zarar vermez. Tip uyuşmazlığı çıkarsa `summarize`'a `page && { url: page.url, text: page.text }` geçir.

- [ ] **Step 4: Tip ve daemon**

`shared/src/protocol.ts`'te `CaptureResult`'ı değiştir:

```ts
/** What the extension answers a capture: endpoints (embedded data as "embedded:…" patterns), the page's word count, the responses not kept, links to the site's API docs. */
export type CaptureResult = { endpoints: Endpoint[]; page_words: number; skipped: Skipped; public_api_hints?: string[] };
```

`daemon/src/api.ts`'te `captureApi`'nin `res` nesnesinde `page_words: got.page_words || undefined,` satırının altına ekle:

```ts
    public_api_hints: got.public_api_hints?.length ? got.public_api_hints : undefined, // links to the site's API docs on the page: nothing was fetched
```

- [ ] **Step 5: Testler, typecheck, commit**

Run: `rtk proxy npx vitest run extension/test daemon/test`
Expected: PASS. `capture.test.ts`, `pageOf`'u gerçek bir sayfayla kullanıyorsa yeni alanla da geçmeli; düşerse raporla.

Run: `npm run typecheck` → hatasız.

```bash
git add extension/src/core/netapi.ts extension/src/sw/capture.ts shared/src/protocol.ts daemon/src/api.ts extension/test/netapi.test.ts daemon/test/api.test.ts
git commit -m "feat: capture_api lists the page's links to the site's API docs (public_api_hints) — links only, nothing fetched

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Açıklamalar, README, skill ve spec notu

**Files:**
- Modify: `daemon/src/mcp.ts:114` (capture_api)
- Modify: `README.md`, `skill/SKILL.md`
- Modify: `docs/superpowers/specs/2026-10-23-hasat-ucuncu-tur-design.md` (§4.8 madde 5)

Düzenlemeleri python ile, tam alt-dize değiştirme ve bir kez geçtiğini kontrol eden bir `assert` ile yap. capture_api açıklaması **tek tırnaklı** bir JS string'i; eklenen metinde kesme işareti kullanma.

- [ ] **Step 1: capture_api açıklaması**

`daemon/src/mcp.ts:114`'te `robots says whether robots.txt was followed.` cümlesinin hemen önüne ekle:

```
public_api_hints lists the page links to the site API docs (docs, api, developers, reference, llms.txt; nothing fetched) — where a public JSON API such as /api/v1/models may be described. 
```

- [ ] **Step 2: README ve skill**

`README.md:32`'de `_http_status` geçen cümleye `(a number)` ekle: `` `_http_status` (a number) ``.

`README.md:135`'te capture_api maddesinin sonuna ekle:

```
 Links on the page to the site's API docs (`docs`, `api`, `developers`, `reference`, `llms.txt`) come as `public_api_hints` — nothing is fetched; a documented public API (OpenRouter's `/api/v1/models`) is often the shortest way to the whole list.
```

`skill/SKILL.md`'de capture_api'nin anlatıldığı yere (tablodaki "SPA / JSON API" satırı ya da "Answers, types and shapes" bölümü; `rtk proxy grep -n "capture_api" skill/SKILL.md` ile bul) bir cümle ekle:

```
`public_api_hints` lists the page's links to the site's API docs — read them (scrape mode text) before fanning out: a documented endpoint such as `/api/v1/models` may give the whole list in one call.
```

Eklediğin yeri raporda yaz.

- [ ] **Step 3: Spec notu**

`docs/superpowers/specs/2026-10-23-hasat-ucuncu-tur-design.md`'de §4.8'in 5. maddesinin (`**RSC araştırması (A3):**`) sonuna ekle:

```
 **Sonuç (2026-10-24):** `/models` RSC'de bir model listesi taşıyor (`e4` satırı, `$[3].initialListing.models`), ama yalnızca ilk sayfanın 20 modeli (JSON-LD ile aynı). İki hata yüzünden görünmüyordu: flight `\n` ile bölünüyordu (uzunluk önekli `T` metin satırları satır sonuyla bitmez) ve `findItemsPath` React eleman dizilerinin içine inmiyordu. Faz 7'de ikisi de düzeltildi. Tam liste için `catalog/models` ya da `/api/v1/models` gerekiyor.
```

- [ ] **Step 4: Testler, typecheck, commit**

Run: `rtk proxy npx vitest run daemon/test/skill.test.ts daemon/test/api.test.ts`
Expected: PASS.

Run: `npm run typecheck` → hatasız.

```bash
git add daemon/src/mcp.ts README.md skill/SKILL.md docs/superpowers/specs/2026-10-23-hasat-ucuncu-tur-design.md
git commit -m "docs: public_api_hints, numeric _http_status, and the RSC finding

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Son doğrulama

- [ ] **Step 1: Tüm birim testleri ve typecheck**

Run: `rtk proxy npx vitest run`
Expected: PASS.

Run: `npm run typecheck` → hatasız.

- [ ] **Step 2: e2e (sahte HOME ile)**

```bash
S=/private/tmp/claude-501/-Users-batuhan-Desktop-Projeler-Web-Scraper--claude-worktrees-sharp-hopper-2cdc7c/0132131e-ac2c-408e-875e-31cc620790b1/scratchpad
mkdir -p $S/home $S/tmp
HOME=$S/home TMPDIR=$S/tmp PLAYWRIGHT_BROWSERS_PATH=/Users/batuhan/Library/Caches/ms-playwright rtk proxy npm run test:e2e
```

Expected: PASS (50 test; `_http_status` beklentileri Task 2'de sayıya çevrildi).

- [ ] **Step 3: Gerçek sayfa doğrulaması (controller)**

Faz 6'daki ders ([[replay-real-runs]]) gereği, RSC düzeltmesi gerçek sayfaya karşı denenir:
1. Uygulama içi tarayıcıda `https://openrouter.ai/models` açılır.
2. Sayfanın `__next_f.push` script'lerinin metni (yalnızca bunlar, ~230K) bir jsdom fixture'ına aktarılır. Yöntem, kullanıcıdan izin alınarak sayfanın HTML'inin scratchpad'e kaydedilmesidir.
3. `embeddedRecords` çalıştırılır.

Beklenen: `embedded:next_f/e4` ve `findItemsPath` → `$[3].initialListing.models`, 20 öğe. Kayıt dosyası repoya girmez.

- [ ] **Step 4: Kabul kontrolü (spec §4.8)**

- `aggregate` sonrası `y` yok ("…without the of columns")
- text/plain `ok` ("plain-text file…")
- `word_count` ve `_http_status` sayı (status, text, json testleri ve e2e)
- `public_api_hints` (netapi "apiHints…", api "…public_api_hints")
- RSC: metin satırından sonraki JSON satırı okunuyor, eleman dizisindeki liste bulunuyor, gerçek sayfada 20 model (Step 3)

Canlıya alma bu fazın parçası değil; [[live-mcp-uses-repo-build]] adımları Faz 8'de bütün turla birlikte yapılır. Bu faz extension'ı ve `shared`'ı değiştiriyor; canlıya alırken extension yeniden yüklenmeli.
