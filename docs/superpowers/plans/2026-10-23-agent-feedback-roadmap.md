# Hasat — gerçek oturum geri bildirimi: fazlı yol haritası

Tarih: 2026-10-23 · Kaynak: OpenRouter + Artificial Analysis verisini Hasat ile toplayan bir ajan oturumunun Q/A raporu (8 takılma + 5 ilke).
İlişkili: [trust layer spec](../specs/2026-10-21-hasat-trust-layer-design.md) (M2 robots ve M4 capture_api teşhisi bu yol haritasının içine alındı).

## Karar

Raporun her maddesi kökteki nedeninden düzeltilecek: tipler `Row` tipinde, kısa yanıt daemon'un görünüm katmanında, gömülü veri ve sorgu parametreleri capture'ın özetinde, doğrudan JSON ve URL şablonuyla toplu çekim yeni bir `json` modunda, robots ise extension'da (trust M2). Her faz kendi başına yayınlanabilir. Her faz, bir önceki fazın bıraktığı koda göre ayrı bir uygulama planıyla (writing-plans) yazılır. Ölçüm (Faz 0) ilk fazdır, ultra modda ponytail review son fazdır.

## Keşif: belirtiler ve kod tabanındaki nedenleri

| # | Belirti | Neden (dosya:satır) |
|---|---|---|
| 1 | SSR verisi görünmüyor | capture yalnızca fetch/XHR yanıtlarını kaydediyor (`extension/src/core/nethook.ts:65 installNetHook`). Sayfaya gömülü JSON hiç okunmuyor. Repoda `__NEXT_DATA__` ya da `__next_f` geçmiyor. JSON-LD yalnızca details modunda okunuyor (`extension/src/core/structured.ts:34`). |
| 2 | Sorgu parametreleri atılıyor | `pathTemplate` sorguyu bilerek düşürüyor (`extension/src/core/netapi.ts:11`). `summarize` de query bilgisini hiçbir yere taşımıyor (`netapi.ts:78-96`). |
| 3 | Yanıtlar 55 bin karakter | `mcp.ts:45` JSON'u girintili yazıyor (`JSON.stringify(body, null, 2)`). `view()` hücreleri kesmiyor ve yalnızca 1 MB sınırı var (`daemon/src/api.ts:29,174`). capture_api her endpoint için `item_shape` ile 2 düzleştirilmiş örnek dönüyor (`netapi.ts:93-94`). `discover_urls` 1000 URL'yi satır içinde döndürüyor (`api.ts:414`). Trust spec'te "inline önizlemede hücre kesme" non-goal olarak yazılmıştı; bu plan o kararı geri alıyor. |
| 4 | Tipler kayboluyor, iç içe veri yarım düzleşiyor | `Row = Record<string, string>` (`shared/src/index.ts:27`). `flatten` her değeri `String()`/`JSON.stringify` ile çeviriyor ve yalnızca bir seviye açıyor (`netapi.ts:46-54`). Alan seçimi ve filtre yok: `getPath` yalnızca nesne anahtarı izleyebiliyor (`netapi.ts:24`). |
| 5 | Doğrudan JSON ve URL listesiyle toplu çekim yok | `scrapeShape.mode` içinde json modu yok (`daemon/src/schemas.ts:82`). Mod dağıtımı `extension/src/sw/remote.ts:75-81`'de. Bir run'ın kolonundan URL üretme imkânı yok. Retry yok (repoda `Retry-After` geçmiyor). |
| 6 | robots.txt'i ajan okuyor | Skill "kendin oku" diyor (`skill/SKILL.md:31,74`). robots.txt yalnızca sitemap satırları için okunuyor (`daemon/src/sitemap.ts:125`). Trust spec §4 (M2) bunu tasarladı ama henüz yapılmadı. |
| 7 | Gürültü endpoint'leri | `summarize` filtre uygulamıyor ve yalnızca `item_count`'a göre sıralıyor (`netapi.ts:96`). |
| 8 | Farklı yapıdaki kayıtlar uyarısız karışıyor | `view()` yalnızca kolon birleşimini dönüyor (`api.ts:199`). Yapı grubu analizi yok. |
| İlke 1 | Yanıt bir sonraki çağrıyı hazırlamalı | capture_api yalnızca açıklamada "sonra scrape çağır" diyor (`mcp.ts:114`). |
| İlke 4 | "Neden boş?" | `HINTS` yalnızca list, api ve maps için var ve sabit metin (`api.ts:30-34`). Trust M4'ün verdict'i yapılmadı. |

Bilinen kısıtlar:
- Side panelin masası `get_run` çağrısını `limit: 500` ile aynı HTTP API'den yapıyor (`extension/src/ui/masa/RunView.tsx:158`, `RunList.tsx:49`). Hücre kesme varsayılanı masayı bozmamalı.
- `Row`, 40 dosyada kullanılıyor.
- Service worker cache düzeltmesi 616bf0b henüz main'de değil; yalnızca `claude/hasat-product-feedback-19e51a` dalında.

## Madde → faz eşlemesi

| Rapor maddesi | Faz |
|---|---|
| 1 Gömülü veri (`__NEXT_DATA__`, `__next_f`, `application/json`, JSON-LD) | 6 |
| 2 `query_params`, örnek URL, maskeleme, sayfaya bağlı parametre | 5 |
| 3 Kısa özet, `detail`/`endpoint`, 200 karakterde kesme, `preview_rows`, `max_response_chars` | 1 |
| 4a JSON tiplerinin korunması, derin düzleştirme, kolon tipleri | 2 |
| 4b JSONPath `fields` ve `filter` | 3 |
| 5 `mode: "json"`, `url_template`, `urls_from`, eşzamanlılık, gecikme ve retry, recipe | 4 |
| 6 robots (`scrape`, `discover_urls` ve diğer tüm araçlar) | 7 |
| 7 Gürültü gizleme (`include_noise`) ve alaka sıralaması | 5 |
| 8 `shape_groups` | 8 |
| İlke 1 `next_call` | 5 (endpoint), 6 (gömülü veri), 8 (filtre önerisi) |
| İlke 2 Yanıt ≤ ~8k token | 1 (ve her fazın bitti tanımında tekrar) |
| İlke 3 Tip ve şema | 2, 3 |
| İlke 4 "Neden boş?" | 4 (JSON URL'si), 6 (verdict), 8 (tüm modlar) |
| İlke 5 Eval seti ve metrikler | 0 (taban ölçüm), 10 (tekrar ve kabul) |

---

## Faz 0 — Ölçüm tabanı: fixture'lar ve eval seti

Önce oturumu yeniden üret, sonra düzelt. Her sonraki fazın e2e testi buradaki fixture'ları kullanır.

- `daemon/e2e/fixtures.ts`'e sayfalar ekle:
  - `/ssr/next`: `<script id="__NEXT_DATA__">` içinde 30 model
  - `/ssr/app`: `self.__next_f.push([1,"…"])` RSC parçaları; gerçek bir Next 15 sayfasından küçültülmüş anlık görüntü
  - `/ssr/jsonld`
  - `/ssr/script-json`: `<script type="application/json">`
  - `/models/:slug`: sayfa açılınca `/stats/throughput?permaslug=<slug>` çağırır; parametre yoksa 400 ve gövdesinde "permaslug required" döner
  - `/api/v1/models`: doğrudan JSON; `model_type` değeri llm, image ya da video olan karışık kayıtlar; iç içe `benchmark_data.evaluations`; 5.000 karakterlik bir hücre
  - `/stats/throughput`: bazı slug'lar için önce 429 + `Retry-After: 1`, sonra 200
  - Gürültü istekleri: ikinci bir hostname'de (`localhost` ile `127.0.0.1`) `/v1/client` (clerk benzeri), `/initialize` (statsig benzeri) ve `/newsletter`
  - `/robots.txt`: `Disallow: /seo/`
  - `/seo/x`
  - 1,2 MB'lık bir JSON yanıtı
- `daemon/eval/tasks.ts`: 24 görev; beklenen cevaplar fixture verisinden hesaplanır.
  - 18'i offline fixture üzerinde çalışır: SSR (4), SPA ve parametreli API (4), doğrudan JSON (2), şablonla toplu çekim (2), çok kaynaklı birleştirme (2), karışık yapı (2), robots (2). Biri bu oturumun bire bir kopyasıdır: "LLM'lerin zeka endeksi ve hızı tablosu".
  - 6'sı `live: true` olarak işaretlenir ve CI'da çalışmaz. Bunlara OpenRouter /models ve AA da dahildir.
  - Her görevde bir istem ve beklenen cevabın kontrolü bulunur (satır sayısı ya da belirli bir değer).
- `daemon/eval/run.ts` (`npm run eval`): her görev için `claude -p --output-format stream-json` çalıştırır. Yalnızca Hasat araçlarına izin verir; Hasat izole bir `HASAT_HOME` ve 7878 dışında bir port kullanır. `claude`'un girişi gerçek HOME'da kaldığı için HOME değiştirilmez. Ölçtükleri:
  - `tool_calls` ve `hasat_calls`
  - `off_hasat`: Bash, WebFetch, Write gibi Hasat dışı araç çağrıları
  - `tokens`: usage alanından
  - `max_tool_response_chars` ve `oversize`: Claude Code'un kestiği ya da dosyaya döktüğü yanıtlar; gerçek boyut stream'e ulaşmadığı için ayrıca sayılır
  - `success`
  
  Sonuçları `daemon/eval/results/<tarih>.md` tablosuna yazar. Framework yok, tek dosya.
- **Bitti:** taban tablo commit'lendi. Oturum görevinin offline kopyasında `off_hasat > 0` ya da yanlış/boş cevap ve en az bir `oversize` görülüyor; bu, sorunun yeniden üretildiğini kanıtlar. Ayrıntılı uygulama planı: [2026-10-23-faz0-eval-baseline.md](2026-10-23-faz0-eval-baseline.md).
- **Durum (2026-10-23): tamamlandı.** Taban ölçüm [results/2026-10-23-baseline.md](../../../daemon/eval/results/2026-10-23-baseline.md): 18/18 doğru ama 40 Hasat çağrısına karşı 34 Hasat dışı web erişimi, 11 yanıt 24k bütçenin üstünde (en büyüğü 87.779 karakter). Ölçüm `claude -p` yerine bu oturumun alt ajanlarıyla yapıldı (`daemon/eval/subagents.ts`); ek giriş ya da API anahtarı gerekmez.

## Faz 1 — Yanıt bütçesi (madde 3, ilke 2)

- `daemon/src/mcp.ts:45`: girintisiz JSON (`JSON.stringify(body)`). Tek başına çıktıyı yaklaşık %25 küçültür.
- `daemon/src/schemas.ts`: `get_run`, `scrape` ve `run_recipe` yeni parametreler alır.
  - `max_cell_chars`: varsayılan 200; 0 verilirse kesme yapılmaz.
  - `preview_rows`: scrape ve run_recipe için varsayılan 10.
  - `max_response_chars`: varsayılan 24.000, yaklaşık 8k token.
- `daemon/src/api.ts:174 view()` iki işi yapar:
  - String hücreleri `…(+4812)` biçiminde keser. Sayılar ve boolean'lar zaten kısadır.
  - Mevcut `MAX_RESPONSE_BYTES` döngüsünü (`api.ts:181-188`) `max_response_chars`'a genelleştirir. Bütçe dolunca `truncated: true` ve `next_offset` döner.
  
  Masa (`RunView.tsx:158`, `RunList.tsx:49`) açıkça `max_cell_chars: 0` gönderir. Export ve sink'ler kesmeden etkilenmez, çünkü `store.rows` kullanırlar.
- `capture_api` varsayılan olarak özet döner. Her endpoint için yalnızca şunlar gelir: `url_pattern`, `method`, `count`, `status`, `items_path`, `item_count`, `fields` (en çok 30 isim, fazlası `+N more`).
  - `detail: true`: buna ek olarak `item_shape` ve hücreleri kesilmiş 2 örnek.
  - `endpoint: "<url_pattern>"`: yalnızca o endpoint, detaylı.
  
  Kısaltma daemon'daki `captureApi` (`api.ts:403`) içinde yapılır. Extension tam veriyi göndermeye devam eder.
- `discover_urls`: sitemap sonucu da bir run olur. Satırlar `{url}` biçimindedir; run kaydı store'a doğrudan yazılır ve tarayıcı alanı `"daemon"` olur. Yanıt `run_id`, `count`, `tree` ve bütçeye sığacak kadar `urls` döner. Gerisi Faz 4'teki `urls_from` ile beslenir; ajan URL'leri argümana kopyalamaz.
- `diff_runs`: değişen değerler aynı hücre kesmesinden geçer.
- **Bitti:**
  - e2e: her aracın yanıtı fixture'larda ≤ 24.000 karakter (tüm testlere eklenen bir assert).
  - `/api/v1/models` capture'ı ≤ 4.000 karakter.
  - 5.000 karakterlik hücre önizlemede `…(+4800)` olarak görünüyor; `export_run` json çıktısında tam.
  - Masa testi tam hücreyi görüyor.

- **Durum (2026-10-23): tamamlandı.** Plan: [2026-10-23-faz1-response-budget.md](2026-10-23-faz1-response-budget.md). e2e her yanıtı ≤ 24.000 karakterle sınırlar. Spot eval [results/2026-10-23-faz1-spot.md](../../../daemon/eval/results/2026-10-23-faz1-spot.md): aynı 6 görevde bütçe aşımı 11 → 0, ama Hasat dışı erişim 1 → 10 (doğrudan JSON URL'si artık kesik geliyor; json modu Faz 4'te). Plana ek: kesilen hücreli yanıt, tam veriyi veren `get_run` çağrısını `hint` olarak verir.

## Faz 2 — Tipli hücreler (madde 4a, ilke 3)

- `shared/src/index.ts:27`:
  - `type Cell = string | number | boolean | null`
  - `type Row = Record<string, Cell>`
  - `cellText(v)` yardımcısı
  
  40 dosyadaki tsc hataları mekanik olarak düzeltilir: `clean.ts:82` (`.trim()` → `cellText`), sink'ler, CSV/XLSX (XLSX artık gerçek sayı yazar), postgres/sheets (metin), UI grid (render).
- `netapi.ts:46 flatten`: sayı, boolean ve null olduğu gibi kalır. Nesneler 4 seviyeye kadar `a.b.c` anahtarlarıyla açılır. Diziler ve daha derin değerler JSON string olur.
  - `ponytail:` 4 seviye sınırı kolon patlamasına karşıdır; derindeki alan için `fields` (Faz 3) kullanılır.
- `daemon/src/diff.ts:14`: değerleri `cellText` ile karşılaştırır. Güncelleme öncesinin `"0.74"` string run'ı ile sonrasının `0.74` sayı run'ı "değişti" sayılmaz.
- `view()`: `column_types: {col: "number" | "boolean" | "string" | "json" | "mixed"}`. Okuma anında SQL ile hesaplanır: `json_each` + `json_type`, şema değişikliği yok.
- DOM modları string üretmeye devam eder. İstisna: mevcut `<price>_amount` kolonları artık sayıdır (`shared/src/amount.ts`).
- **Bitti:**
  - Fixture api run'ında `0.743363` sayı ve `true` boolean olarak geliyor.
  - `benchmark_data.evaluations.artificial_analysis_intelligence_index` kendi sayı kolonunda.
  - `column_types` doğru.
  - Eski run ile yeni run arasındaki diff'te sahte değişiklik yok (unit test).
  - `npm run typecheck` ve `npm test` yeşil.

- **Durum (2026-10-23): tamamlandı.** `Cell = string | number | boolean | null` (`shared/src/cell.ts`, `cellText`, `sameCell`). `flatten` tipleri korur ve 4 seviye açar. `column_types` yalnızca metin olmayan kolonları sayar (ilk 5000 satır). `_amount` sayıdır. diff, `"100.00"` ile `100`'ü aynı sayar. e2e api ve json'da tipleri doğrular.

## Faz 3 — JSONPath alan seçimi ve satır filtresi (madde 4b)

- `shared/src/jsonpath.ts` (yeni). `netapi.ts:24 getPath` buraya taşınır ve şu alt kümeyi destekler: `$`, `.key`, `['anahtar.noktalı']`, `[n]`.
  - Filtre ifadesi: `<path> <op> <literal>`. Operatörler `== != > >= < <=`; literal `'str'`, sayı, `true`, `false` ya da `null` olabilir. Koşullar `&&` ile birleşir. İfade bir kez parse edilir; hatalı ifade zod sınırında anlaşılır bir hata verir.
  - `ponytail:` `||`, `..` ve `[*]` yok; gerçek bir görev isterse eklenir. Yeni bağımlılık yok.
- `api` ve `json` (Faz 4) seçenekleri:
  - `fields: [{name, path}]`: verilirse yalnızca bu kolonlar, tipli.
  - `filter: "$.model_type == 'llm'"`: ham kayda, düzleştirmeden önce uygulanır.
  - `apiRows` (`netapi.ts:57`) önce filtreyi, sonra alanları ya da `flatten`'ı uygular.
- Recipe şemasına (`daemon/src/recipe.ts`, `api` nesnesi) `fields` ve `filter` eklenir.
- **Bitti:** jsonpath ve filtre için unit testler (tablo testi). Karışık fixture'da filtre 30 satırı 12'ye indiriyor ve `fields` yalnızca istenen tipli kolonları döndürüyor.

- **Durum (2026-10-23): tamamlandı.** `shared/src/jsonpath.ts`: `parsePath`/`getAt` (`$`, `.key`, `['key']`, `[n]`), `parseFilter` (`== != > >= < <=`, `&&`), `itemRow`; `flatten` buraya taşındı. api ve json modları ile recipe'leri `fields`/`filter` alır; şema hatalı yolu ya da filtreyi nasıl yazılacağını söyleyerek reddeder. e2e: filtreli kaynak run, 30 yerine 12 isteklik toplu çekim.

## Faz 4 — `mode: "json"`, URL şablonu ve `urls_from` (madde 5)

- Şema (`schemas.ts:82`):
  - `mode: "json"`.
  - `url` ya da `urls`, veya `json.url_template: "…/throughput?permaslug={slug}"`. `{x}` encodeURIComponent ile, `{+x}` ham olarak açılır (RFC 6570 adlandırması).
  - `json: {items_path?, fields?, filter?, retries (varsayılan 2)}`.
  - `concurrency`: json için varsayılan 4, en çok 10. `delay_ms`.
  - Raporun önerdiği `api.url_template` yerine `json` altında: api modu "sayfanın kendi istekleri" anlamına geliyor, şablonlu çekim ise doğrudan fetch.
- `urls_from: {run_id | recipe_id, column}`; şablondaki değişken adı kolon adıdır tüm çok-URL modlarında (details, text, contacts, images, json) geçerlidir.
  - Daemon değerleri `store.rows`'tan okur, tekilleştirir ve boşları atar.
  - Kolon yoksa hata mevcut kolonları listeler (`diffRuns`'taki gibi, `api.ts:447`).
  - `recipe_id`, o recipe'nin son tamamlanmış run'ı demektir. Zamanlanmış zincir böyle çalışır.
- Extension: yeni `extension/src/sw/json.ts`. `remote.ts:75` dağıtımına ve `RemoteJob`'a (`shared/src/protocol.ts:17`) eklenir.
  - `core/pool.ts` ile eşzamanlılık ve `jitter` gecikmesi.
  - `fetch(url, {credentials: "include"})`: tarayıcının ağ yığını kullanılır, yani proxy ve çerezler sayfa açmakla aynıdır.
  - Retry: 429, 5xx ve ağ hatalarında üstel bekleme. `Retry-After`'a uyulur, tavan 30 sn.
  - `items_path` verilmezse `findItemsPath` kullanılır. Dizi yoksa nesnenin kendisi tek satır olur.
  - Satırlara `_source_url` ve şablon değişkeni (ör. `slug`) eklenir; bu, birleştirme anahtarıdır.
  - 4xx yanıtta `_status: http_error`, `_error: "HTTP 400: <gövdenin ilk 200 karakteri>"`. Gövde eksik parametreyi söyler.
  - JSON olmayan yanıtta `_status: unsupported_format`.
- Daemon:
  - `PAGE_MODES`'a json eklenir (`api.ts:91`), böylece `quality` ve all-failed davranışı çalışır.
  - Recipe: `mode: "json"`, `json`, `urlsFrom` (`recipe.ts`, `recipeToJob`).
  - Masa i18n'ine mod etiketi (`ui/i18n/tr.ts`, `en.ts`).
- "Neden boş" (bu moda ait kısım): details, text ya da list modunda verilen URL'nin `document.contentType`'ı JSON ise satır `unsupported_format` olur ve `_error: "this URL returns JSON — use mode json"`. List modunda hint de aynı şeyi söyler.
- **Bitti:**
  - e2e: `scrape {mode:"json", url:"/api/v1/models", json:{items_path:"$.data", filter:"…"}}` tipli satırlar döndürüyor.
  - 40 slug'lık şablon run'ı: concurrency 4, 429'lar retry ile geçiyor, `quality.ok = 40`. Parametresiz çağrı `http_error` veriyor ve gövde metni görünüyor.
  - `save_recipe` + `run_recipe` (`urlsFrom.recipeId` ile) çalışıyor.
  - Oturumun offline kopyası en çok 5 Hasat çağrısında bitiyor: capture → json models → json template → export.

- **Faz 4 durumu (2026-10-23): tamamlandı**, Faz 2–3'ten önce. Plan: [2026-10-23-faz4-json-mode.md](2026-10-23-faz4-json-mode.md). e2e: json modu, 429 retry'lı şablonlu toplu çekim, yanlış parametrede gövdeyi taşıyan `http_error` satırları, recipe zinciri, JSON URL'si uyarısı. Spot eval [results/2026-10-23-faz4-spot.md](../../../daemon/eval/results/2026-10-23-faz4-spot.md): veri çekimi Hasat'a döndü; oturum görevi 5 Hasat çağrısı. Kalan Hasat dışı iş: sorgu parametresinin adını sayfa HTML'inden bulmak (Faz 5). Plana ek: api ve json run'ları seyrek kolonları silmez (bir öğe şeklinin alanları, ör. `elo_video`).

## Faz 5 — capture_api: sorgu parametreleri, gürültü, sıralama, `next_call` (madde 2, 7, ilke 1)

- `netapi.ts summarize`, her grup için şunları hesaplar:
  - `query_params`: en çok kayıt içeren yanıtın parametreleri.
  - `example_url`.
  - `varying_params`: grup içinde değeri değişen parametreler.
  - `page_params`: değeri sayfa URL'sinin yolunda ya da sorgusunda geçen parametreler (decode edilerek karşılaştırılır). "Sayfadaki modele göre değişen" işareti budur.
- Maskeleme: adı `token|key|secret|sig|auth|session|password|code` kalıbına uyan anahtarların değeri ve JWT görünümlü değerler `<masked>` olur. `ponytail:` isim ve biçim sezgiseli; uzun hex/base64 değerler bilerek maskelenmez, çünkü slug'ları da yakalar.
- Gürültü: yeni `shared/src/noise.ts`, yaklaşık 25 host soneki ve yol kalıbı. Örnekler: clerk, statsig, segment, google-analytics, googletagmanager, doubleclick, sentry, intercom, hotjar, mixpanel, amplitude, launchdarkly, posthog, datadog-rum, newrelic, hubspot, `/newsletter`, `/signup`, `/auth`, `/session`.
  - Varsayılan olarak gizlenir; `include_noise: true` gösterir. Yanıt `hidden_noise: 7` der.
- Sıralama skoru `item_count` ile `page_text_match`'i birleştirir. `page_text_match`, sayfanın ana metnindeki 4 harften uzun ayırt edici kelimelerin, JSON string değerlerinde geçme oranıdır (trust spec §6'daki tanım).
- `next_call`, her endpoint için olduğu gibi çalıştırılabilir:
  - `{tool: "scrape", args: {mode: "api", url, api: {url_pattern, items_path}}}`.
  - GET ve maskesiz bir endpoint için ek olarak `{mode: "json", url: example_url}` alternatifi.
  - `page_params` varsa şablon önerisi: `json.url_template` ile `urls_from: {run_id: "<slug kolonu olan run>", column: "…"}`. Hangi run'ın kullanılacağını ajan bilir; öneri metin olarak gelir.
- **Bitti:**
  - e2e: `/models/a-b` capture'ında `query_params.permaslug` var, `page_params: ["permaslug"]` dönüyor, gürültü gizleniyor ve sayılıyor.
  - Test, `next_call.args`'ı **değiştirmeden** scrape'e veriyor ve satır sayısı > 0 geliyor.
  - Unit: maskeleme tablosu.

- **Durum (2026-10-23): tamamlandı.** `summarize(records, page)`: `query_params` (maskeli), `example_url`, `varying_params`, `page_params`, `page_text_match` ve sıralama. `shared/src/noise.ts` + `include_noise`/`hidden_noise`. `next_call` olduğu gibi çalışır; `fan_out` bir `json.url_template` ve nasıl besleneceğini verir. e2e: model sayfası yakalaması → `next_call` → `fan_out` + filtreli ve yeniden adlandırılmış kaynak run → 36 satır.

## Faz 6 — Gömülü veri ve capture verdict'i (madde 1, trust M4, ilke 4)

- Yeni `extension/src/core/embedded.ts`. Saf fonksiyondur, jsdom ile test edilir ve DOM'u okur, MAIN world gerekmez.
  - `script#__NEXT_DATA__`.
  - `script[type="application/json"]` (Nuxt'ın `__NUXT_DATA__`'sı da bu kapsama girer).
  - JSON-LD: `structured.ts:34` parser'ı yeniden kullanılır.
  - Satır içi `self.__next_f.push([1,"…"])` script'leri: string'ler birleştirilir, `^[0-9a-f]+:` satırlarına bölünür, `[`/`{` ile başlayan payload'lar JSON.parse edilir.
  - `ponytail:` RSC biçimi belgelenmemiş; sezgisel bir okuma. Next sürümü değişirse fixture anlık görüntüsü yenilenir.
- Eval'de bulunan ayrı açık: `details` modu varsayılan `json_ld` eylemiyle bir JSON-LD `ItemList`'i okumuyor ("nothing found on the page", `/ssr/jsonld`). `structured.ts` ItemList öğelerini de satıra çevirmeli.
- Her kaynak bir `NetRecord` olur:
  - `url`: `embedded:next_data`, `embedded:next_f/<id>`, `embedded:json/<id|i>` ya da `embedded:ld_json/<i>`
  - `method`: `"EMBED"`
  
  `summarize` bunları endpoint'lerle aynı şekilde gruplar ve `items_path` ile kayıt sayısını bulur. capture_api yanıtında ayrı bir `embedded` bölümü olur: "veri sayfaya gömülü: `$.props.pageProps.models` içinde 312 kayıt" ve `next_call`.
- api modu gömülü veriyi de okur: `runApi`'deki `read()` (`capture.ts:105`) her sayfada gömülü kayıtları da ekler. `api.url_pattern: "embedded:next_data"`, mevcut `urlMatches` (`netapi.ts:21`) ile eşleşir; yeni bir mod gerekmez.
- Verdict, trust spec §6'ya göre yazılır. Yeni fonksiyon `shared/src/verdict.ts captureVerdict`. Sıra: `api_has_content` → `embedded_has_content` (yeni) → `response_skipped` → `content_in_dom` → `no_content_seen`. Her biri bir `suggestion` ile gelir.
  - Hook, atlanan yanıtlar için bir taslak (stub) gönderir: `nethook.ts:71`, `{url, content_type, bytes}`, gövde yok.
  - `page_words`, `mainText`'ten gelir.
- **Bitti:**
  - e2e: dört SSR fixture'ının her birinde verdict `embedded_has_content`, yol ve sayı doğru, `next_call` çalışıyor ve kayıtları döndürüyor.
  - 1,2 MB yanıt `response_skipped` veriyor; DOM'da içerik olan sayfa `content_in_dom` veriyor.
  - Unit: verdict tablosu.

- **Durum (2026-10-23): tamamlandı.** `extension/src/core/embedded.ts` (`__NEXT_DATA__`, RSC `__next_f`, `application/json`, JSON-LD; yalnızca nesne listesi tutanlar) + `embedded` içerik komutu; api modu `embedded:…` desenini okur. Hook atlanan yanıtlar için taslak gönderir (`too_large`, `not_json`); bir tee kolunun `cancel()`'ının beklenmesinden doğan takılma da giderildi. `shared/src/verdict.ts`: `captureVerdict`. Boş details/text satırları ve list modu, sayfa veri gömüyorsa okuma yolunu söyler. e2e: 4 SSR sayfası, 1,28 MB feed, JSON-LD ItemList. Ayrıca Faz 5 commit'indeki (`42315a0`) `mcp.ts` sözdizimi hatası (açıklamadaki kaçırılmamış kesme işareti) burada düzeltildi.

## Faz 7 — robots.txt (madde 6, trust M2)

- Trust spec §4 olduğu gibi uygulanır. RFC 9309 kuralları: 24 saatlik önbellek, 5xx gelirse tamamı yasak, `Crawl-delay`. Opt-out `respect_robots: false` ve recipe alanı `respectRobots`; Maps varsayılan olarak durur; side panel anahtarı da dahil.
- Spec'e iki ek:
  - Karar fonksiyonu (metin + URL → izin) `shared/src/robots.ts` içinde saf fonksiyon olur. Extension (`sw/robots.ts`: fetch ve önbellek) ile daemon (`sitemap.ts:125`) aynı fonksiyonu kullanır. Bağımlılık: `robots-parser` (spec kararı, bağımlılığı yok).
  - json modunun fetch'leri de kapsama girer.
- Yanıt alanı string'dir, raporun önerdiği biçimdedir:
  - `robots: "allowed"`
  - `"disallowed: /seo/ (Disallow: /seo/)"`
  - Çok origin'li run'da `"3 of 40 pages disallowed — see _status robots_disallowed"`
  - Varsa `robots_warnings: [...]`
  
  Spec'teki nesne biçimi yerine bu kullanılır: ajan tek bir string okur.
- `discover_urls`, `scrape`, `detect_lists`, `capture_api` ve `run_recipe` bu alanı döndürür. Tek URL'lik işler yasak path'te hemen durur ve hata mesajı opt-out'u adıyla söyler.
- **Bitti:**
  - e2e: `/seo/x` details sonucunda `robots_disallowed` var. `/seo/` list run'ı hemen hata veriyor. HTML olarak servis edilen robots dosyası uyarı üretiyor ve izin veriyor. `discover_urls` yanıtında `robots` alanı var.
  - Unit: Maps varsayılan olarak hata veriyor.
  - Parity testlerindeki webscraper.io yolları robots'a izinli (`npm run test:parity` yeşil).

- **Durum (2026-10-23): tamamlandı.** `shared/src/robots.ts` (`parseRobots`, `robotsDecision`; yeni bağımlılık yok, `robots-parser` yerine ~50 satır), `extension/src/sw/robots.ts` (origin başına 24 saat önbellek, eşzamanlı tek fetch; 4xx/HTML izin; 5xx iki kez → tamamı yasak; `Crawl-delay`). `laneTabs` URL başına denetler (details, text, contacts, images); list/api/capture/detect/shopify/maps başlangıçta; list'in navigate sayfalaması; crawl bağlantıları; json URL başına. Daemon `respect_robots` (scrape, run_recipe, detect_lists, capture_api, discover_urls) + recipe `respectRobots`; daemon işleri extension'a girerken varsayılan `true` alır, panel işleri masa ayarına ("Follow robots.txt") uyar. Run görünümü `robots` özeti; sitemap URL'leri süzülür. e2e: yasaklı sayfa açılmaz (fixture isteği almaz), opt-out açar, tek sayfalık iş hemen düşer.

## Faz 8 — `shape_groups` ve tüm modlarda "neden boş?" (madde 8, ilke 4)

- Yeni `shared/src/shapes.ts shapeGroups(rows)`:
  - İmza: boş olmayan ve `_` ile başlamayan anahtarlar.
  - İmzalar Jaccard ≥ 0,8 ile kümelenir. Seyrek opsiyonel alanlar tek başına yeni grup açmaz.
  - En az 2 küme varsa ve her biri satırların ≥ %5'i ise ayırt edici kolon aranır: bir kümenin ≥ %90'ında tek değer alan ve kümeler arasında farklı olan kolon. Etiket `model_type=llm` biçimindedir, bulunamazsa `group 1`.
  - Çıktı: `[{key, count, columns}]` (kümeye özgü kolonlar), bir `warning` ve kopyalanabilir bir `filter: "$.model_type == 'llm'"` önerisi (ilke 1).
  - `view()` bunu okuma anında, ilk 5.000 satır üzerinde hesaplar. `ponytail:` örneklem sınırı; büyük run'larda gerekirse finish anında hesaplanıp saklanır.
- "Neden boş?" (`api.ts:30 HINTS`, sabit metin yerine nedene göre):
  - api modunda 0 satır: extension `done` mesajına `{matched_responses, seen_patterns, items_path_candidates}` ekler. Hint şöyle olur: "url_pattern 3 yanıtla eşleşti ama items_path $.x boş; adaylar: $.data.items".
  - json modunda 0 satır: "items_path bulunamadı; üst anahtarlar: data, meta".
  - list modunda 0 satır ve sayfada gömülü veri var: "veri sayfaya gömülü → capture_api'nin embedded bölümü / mode api url_pattern embedded:…".
- **Bitti:**
  - Unit: AA benzeri fixture `model_type` ile 3 grup veriyor; tek yapılı run'da `shape_groups` yok.
  - e2e: yanlış `items_path` verildiğinde hint doğru yolu söylüyor.

- **Durum (2026-10-23): tamamlandı.** `shared/src/shapes.ts` `shapeGroups` (Jaccard ≥ 0,7 ile kümeler, ≥ %5 paylı gruplar, %90 baskın değerli ayırıcı kolon, en büyük grup için `filter`); görünüm api/json run'larında (ilk 5000 satır, yalnızca bütçeli ajan yanıtlarında) `shape_groups` ve ipucu verir. `apiEmptyReason`: satırsız api run'ı hiçbir yanıt eşleşmediyse sayfanın çağırdıklarını, eşleştiyse `items_path` adaylarını, filtre her şeyi elediyse onu söyleyerek başarısız olur. json'un boş ipucu filtreyi de anar. e2e: 30 karışık model → 3 grup ve filtre; yanlış `items_path` → doğru yolu söyleyen hata.

## Faz 9 — Skill, README, araç açıklamaları ve canlıya alma

- `skill/SKILL.md`:
  - "robots'u kendin oku" satırları (31, 74) kaldırılır.
  - Yeni akış: capture_api özeti → `next_call` → json, şablon ve `urls_from` → `fields`/`filter` → `shape_groups` → `quality`.
  - Bütçe parametreleri ve `max_cell_chars: 0` ile tam hücre alma anlatılır.
- `daemon/src/mcp.ts` araç açıklamaları güncellenir ve kısaltılır. Her oturumda okunurlar; scrape açıklaması bugün yaklaşık 2.000 karakter.
- README:
  - Özellikler.
  - Upgrading notları: robots, disallowed path'leri olan zamanlanmış recipe'leri durdurur. JSON/XLSX export artık tipli değer yazar, CSV değişmez. MCP önizlemesinde hücre kesme yapılır.
  - Bilinen kısıtlar: RSC sezgiseli, JSONPath alt kümesi.
- Trust spec güncellenir: hücre kesme non-goal'ü kaldırılır; M2 ve M4'e "bu planda yapıldı" bağlantısı eklenir.
- Sürüm: extension 1.0.0 → 1.1.0, MCP server sürümü.
- Canlıya alma (hafızadaki dört adım):
  1. Main'de `npm run build`.
  2. `list_runs` ile çalışan run olmadığını kontrol et, sonra `cli.mjs stop`.
  3. Extension'ı Chrome'da yeniden yükle.
  4. `diff` ile kontrol ettikten sonra `skill/` dizinini `~/.claude/skills/hasat/`'a kopyala.
  
  Ardından bir canlı headless `scrape` ile yeni davranış doğrulanır. 616bf0b main'e girmediyse önce o dal birleştirilir ya da `Default/Service Worker` elle kenara alınır.

- **Durum (2026-10-23): kod ve belgeler tamamlandı; canlıya alma kullanıcı onayını bekliyor.** SKILL.md yeni akışa göre yazıldı (robots satırları kaldırıldı; json, `urls_from`, gömülü veri, teşhis, `fields`/`filter`, tipler, `shape_groups`, bütçe). `scrape` (4.054 → 1.768 karakter) ve `capture_api` (1.614 → 957) açıklamaları kısaldı; araç tanımları toplamı 39.459 karakter. Sürüm 1.1.0. Trust spec'e M2/M4 bağlantıları ve geri alınan non-goal notu eklendi. Canlıya alma (main'e birleştirme, main'de build, canlı daemon'u durdurma, eklentiyi yeniden yükleme, skill kopyası) bu dal birleştirilince yapılacak.

## Faz 10 — Eval tekrarı ve kabul

- `npm run eval`, Faz 0'daki tabana karşı çalıştırılır. Kabul ölçütleri:
  - Offline görevlerde `off_hasat = 0`, `success` %100.
  - Oturum görevi en çok 5 Hasat çağrısında bitiyor.
  - Tüm görevlerde `oversize = 0` ve `max_tool_response_chars ≤ 24.000`.
  - Görev başına token, tabana göre düşüyor.
  - Live görevler tek sefer çalıştırılır; sonuç raporlanır ama kabul ölçütü değildir (siteler değişir).
- Sonuç tablosu `daemon/eval/results/` altına commit'lenir. Her sürümde yeniden çalıştırma talimatı README'nin geliştirici bölümüne eklenir.

- **Durum (2026-10-23): tamamlandı.** [results/2026-10-23-final.md](../../../daemon/eval/results/2026-10-23-final.md): 18/18 doğru; Hasat dışı web erişimi 34 → 3 → (skill kuralından sonra yeniden ölçülen 2 görevde) 0; bütçe aşımı 11 → 0; en büyük yanıt 87.779 → 6.446 karakter; token −%28; oturum görevi 4 Hasat çağrısı. Eval sırasında görülen 429 durumu için `endpoint_error` teşhisi eklendi.

## Faz 11 — Ponytail review, ultra mod (son)

- Önce `/ponytail ultra` ile seviye ultra'ya alınır. Ardından tüm dal diff'i (`main...HEAD`) üzerinde `ponytail:ponytail-review` çalıştırılır. Ultra ölçütü: her yeni parametre, dosya ve sezgisel "bu olmasa eval görevi kırılır mı?" sorusuyla savunulur; savunulamayan silinir. Aranacaklar:
  - Tek implementasyonlu soyutlamalar.
  - Gereksiz parametreler.
  - Mevcut bir yardımcıyı yeniden yazan kod. Örnekler: `getPath` ile jsonpath, `pool`, `structured.ts` JSON-LD.
  - Spekülatif seçenekler.
  - `ponytail:` yorumu olmayan sezgiseller.
- Bulgular uygulanır. Ardından `npm run typecheck`, `npm test` ve `npm run test:e2e` çalıştırılır ve Faz 10'un eval'i tekrarlanır; metrikler gerilememelidir.
- Silinen ya da sadeleşen her şey ve kabul edilen her `ponytail:` sınırı review raporunda listelenir.

- **Durum (2026-10-23): tamamlandı** (ultra). Bulgular:
  - `daemon/eval/run.ts` (claude -p runner + API anahtarı yolu): silindi; eval alt ajanlarla çalışıyor.
  - `metrics.ts`'in stream-json/maliyet/auth dalı: silindi; boyutlar `call.ts` günlüğünden geliyor.
  - Rapordaki `$` sütunu: silindi.
  - `isolatedHasat` (tek çağıran): `serve.ts`'e taşındı.
  - netapi'deki tek testlik re-export: silindi.
  - Net −244 satır (68 eklendi, 312 silindi). Yalın bulunanlar: bütçe `fit`, JSONPath alt kümesi, robots eşleyicisi (bağımlılık yerine), gürültü listesi, teşhis, `shapes`, `urls`.
  - Son durumda tip kontrolü, 603 birim testi ve 47 e2e testi yeşil.

---

## Kapsam dışı (bilerek)

- **PDF (trust M3) ve URL dedup (trust M5):** bu raporda yoklar; trust yol haritasında ayrı milestone olarak kalıyorlar.
- **Run'lar arası birleştirme (join) aracı:** şablon değişkeni kolonu (`slug`) her satırda olduğu için birleştirme ajanın ya da export'un işi. Eval'de 2 birleştirme görevi bunu ölçer; gerekirse sonra eklenir.
- **Tam JSONPath:** `..`, `[*]`, yol içi filtre, fonksiyonlar ve filtrede `||`.
- **json modunda POST/GraphQL gövde şablonları ve özel header'lar (API anahtarı):** yalnızca GET. Kimlik, çerezlerle (`credentials: include` ya da `use_session`) sağlanır.
- **DOM modlarında tip çıkarımı:** DOM metni string kalır (`_amount` hariç). Posta kodu "01234" gibi tahminler veri bozar.
- **Side panelden json modlu recipe oluşturma UI'si:** MCP ve recipe ile yapılır. Masa bu recipe'leri gösterir ve çalıştırır.
- **`scrape` yanıtına `save_recipe` taslağı:** skill'deki scrape → recipe alan eşlemesi yeterli.
- **Ajan ortamındaki curl hook'u / Python SSL sorunu:** Hasat'ın değil. Robots'u araçlar kendisi okuyunca ortadan kalkar.

## Riskler ve bilinmeyenler

- **`Row` genişletmesi 40 dosyaya dokunuyor.** tsc çoğunu yakalar ama UI'da render ve sıralama gibi string'e özgü varsayımlar çalışma anında çıkabilir. Faz 2'de masa grid'i elle kontrol edilir.
- **RSC (`__next_f`) belgelenmemiş bir biçim.** Next sürümleri arasında değişebilir. Gerçek sayfa anlık görüntüsü fixture'da tutulur; bozulursa eval görevi kırmızıya döner.
- **Maskeleme gerekli bir değeri gizleyebilir.** `next_call` maskeli değeri `<masked>` olarak taşır ve ajana nedenini söyler. Maskesiz `query_params` hiçbir zaman dönmez (güvenlik sınırı).
- **Şablonla toplu çekim siteye yük bindirir.** Concurrency tavanı 10, varsayılan gecikme var, robots ve `Crawl-delay` uygulanır.
- **Bütçe varsayılanları ajanın ihtiyaç duyduğu veriyi gizleyebilir.** Kaçış yolları `max_cell_chars: 0`, `offset` ve `export_run`; skill bunları anlatır.
- **`claude -p` ile eval belirsiz ve maliyetli.** Doğruluk e2e ile kanıtlanır; eval yalnızca çağrı, token ve Hasat dışına çıkış eğilimini ölçer.
- **Robots, mevcut zamanlanmış recipe'leri bozabilir.** Bu bilerek yapılır (trust spec kararı); README Upgrading notunda yazar.

## Doğrulama (her faz)

- `npm run typecheck`, `npm test`; faz e2e içeriyorsa `npm run test:e2e`.
- Testler `HOME` ve `TMPDIR` scratchpad'e yönlendirilmiş olarak, `PLAYWRIGHT_BROWSERS_PATH=~/Library/Caches/ms-playwright` ile ve 7878 dışında bir portta koşar. Kullanıcının canlı `~/.hasat` dizinine dokunulmaz.
- Alt ajanların teslimatı git diff ve testlerle bağımsız olarak doğrulanır.
- Bilinen kararsız testler: contacts'taki "100 sayfada durur" ve `tools.test.tsx` "List". Kırmızı görünürlerse tekrar koşulur, düzeltme olarak sayılmaz.

## Sıra ve bağımlılıklar

Faz 0 → 1 → **4** → 2 → 3 → 5 → 6 → 7 → 8 → 9 → 10 → 11.

- **2026-10-23 sıra değişikliği (kullanıcı kararı):** Faz 4 (json modu), Faz 1'in spot ölçümünde Hasat dışı erişimi artıran doğrudan JSON açığını kapatmak için Faz 2–3'ten önce yapılıyor. json satırları önce string gelir; tipler (Faz 2) ve `fields`/`filter` (Faz 3) api ve json'a birlikte eklenir. Plan: [2026-10-23-faz4-json-mode.md](2026-10-23-faz4-json-mode.md).

- 2 ve 3, 4'ten önce gelir: json modu ilk günden tipli ve filtreli satır üretir.
- 5 ve 6 aynı dosyaya (`netapi.ts summarize`) dokunur; bu yüzden sıralıdır.
- 7 (robots), json modu var olduktan sonra gelir ki onu da kapsasın.
- 1 ve 7 dosya bakımından bağımsızdır ve paralel yürütülebilir. 1'in değeri yüksek olduğu için önde.
