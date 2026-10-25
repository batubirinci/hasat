# Hasat — üçüncü tur raporundan dördüncü tura

Tarih: 2026-10-23
Durum: brainstorming'de onaylandı; yazılı spec incelemesi bekleniyor
Kaynak: "Hasat Üçüncü Tur" raporu (aynı OpenRouter görevi, 23 Ekim 2026, `join` / `aggregate` sonrası sürüm)
Üzerine kurulur: [join-aggregate planı](../plans/2026-10-23-join-aggregate.md), [agent-feedback roadmap](../plans/2026-10-23-agent-feedback-roadmap.md), [trust layer](2026-10-21-hasat-trust-layer-design.md)

## 1. Amaç

Aynı görev (OpenRouter modelleri, fiyat, batch, AA zekâ, hız, gecikme → tek tablo) **en fazla 8 Hasat çağrısında** ve **sessiz veri hatası olmadan** bitsin. Bugün 14 çağrı gerekiyor ve iki yerde veri sessizce yanlış çıkabiliyor:

- `join` tekrar eden anahtarda ilk satırı alıyor. 226 zekâlı modelin 59'unda değer, en yüksek kayıttan düşük geliyor.
- `fan_out.values_from` dar bir kaynağı öneriyor. İzlenirse hız kapsamı 373 modelden 223'e düşüyor ve hiçbir uyarı gelmiyor.

Hasat bir çıkarma motoru olarak kalıyor (trust-layer konumlandırması). Görevin kendi iş kuralları (birim çevirme, `:batch` birleştirme, sıralama) ajanda kalıyor.

## 2. Üçüncü turda neyi düzeltmiştik (bu spec dokunmuyor)

3. tur bunları birebir doğruladı; regresyon testleri yerinde kalıyor.

| Konu | Kanıt (3. tur) |
| --- | --- |
| Hasat dışına çıkış | %0 (1. tur ~%50) |
| İstemci limitini aşan yanıt | 0 (2. tur 64.890 ve ~31K) |
| json `max_items` / fan-out `max_urls` | `max_items: 3` → 3 satır; `max_urls: 3` → 3 URL |
| `response_skipped` doğru hedef | `skipped.next_call` → `catalog/models`, `max_items: 20` |
| İd anahtarlı harita | tek JSON hücresi (`y`), 1.400+ kolon yok |
| `aggregate` | son gün / en iyi / medyan / sayım, 3 modelde ham seriyle birebir |
| Boş URL'ler | `_status: "empty"`, `quality.empty: 20`, join eşleştirmiyor |
| Eksik değer | `null`, `""` yok (JSON modları) |
| robots.txt | `robots: "allowed"`, `/seo/` → `robots_disallowed` |
| Gürültü | PostHog gizli (`hidden_noise: 5`), JSON-LD tekrarı yok |
| `preview_rows: 0` | `columns` dolu, yanıt 300–850 karakter |
| Recipe zinciri | `urlsFrom` / `join` recipe'leri doğru run'ları buldu |

## 3. Eksikler ve kökleri

Rapordaki numaralar korunuyor (R = "Bu turda bulunan sorunlar", A/B = önceki kartlar).

| # | Sorun | Kökü (kod) | Öncelik | Bölüm |
| --- | --- | --- | --- | --- |
| R1 | `join` tekrar eden anahtarda ilk satır | `combine.ts` `joinRows`: `index.has(k) ? duplicates++ : index.set(k, r)` | P0 | 4.1 |
| R2 / B6 | `values_from` dar kaynak | `netapi.ts` `valuesFrom`: aday **satır** sayısıyla seçiliyor; 1 MB üstü yanıt aday değil | P0 | 4.5 |
| R3 | Taban run iki kez çekiliyor | `join` yalnızca bir scrape'in `finish()` adımında var; ağsız run yok | P1 | 4.2 |
| R5 | Beklemenin hafif yolu yok | `waitView` yalnızca scrape / run_recipe'te | P1 | 4.3 |
| R4 / B1 | Küçük bütçede meta taşıyor | `api.ts` `view()`: `fit` yalnızca `rows`'u kesiyor | P1 | 4.4 |
| R6 | capture_api sınırda ve tekrar dolu | `fanOut()` her endpoint'e aynı `how` ve `values_from`'u yazıyor | P2 | 4.6 |
| R7 / A8 | `shape_groups` anahtarları ayırt etmiyor | `shapes.ts`: `tell` her kümede farklı değer istiyor; AA'nın 5 llm kümesi aynı değerde | P2 | 4.7 |
| R8 | `aggregate` sonrası `y: "null"` | Geçip giden boş / başarısız satırlar `of` kolonunu taşıyor | P2 | 4.8 |
| R8 / A6 | robots.txt text run'ı `partial` + "paywall" | `status.ts`: az kelime → partial; text/plain ayrımı yok | P2 | 4.8 |
| R8 / B7 | text modunda `word_count` string | `text.ts`: `String(countWords(text))` | P2 | 4.8 |
| R8 / A3 | `/api/v1/models` bulunamıyor | Sayfa çağırmıyor; Hasat yalnızca ağ ve gömülü veriye bakıyor | P2 | 4.8 |
| A3 | `/models`'te RSC girişi yok | Bilinmiyor: sayfada RSC model listesi var mı? | P2 (araştırma) | 4.8 |

## 4. Tasarım

### 4.1 `join[].pick` (R1)

```
join: [{ run_id | recipe_id, on, columns?, prefix?, pick?: {max: "<kolon>"} | {min: "<kolon>"} }]
```

- `pick` yoksa davranış değişmez: tekrar eden anahtarda ilk satır alınır.
- `pick.max` / `pick.min`: aynı anahtarlı satırlardan o kolonu en büyük / en küçük olan alınır. Sayılar ve sayı yazılmış metin sayı olarak karşılaştırılır (mevcut `NUMERIC`). `null` ya da sayı olmayan değer her sayıya kaybeder; eşitlikte ilk satır kalır.
- `pick` kolonu diğer run'da yoksa hata verir (mevcut `need()`, kolon listesi 100 ile sınırlı).
- Join sayılarına `picked: "first" | "max:<kolon>" | "min:<kolon>"` eklenir.
- `duplicate_keys > 0` ve `pick` yoksa hint: `join[i]: N extra rows of repeated keys — the first row of each key was taken; pick … chooses one`. `duplicate_keys` farklı anahtarları değil, tekrar eden anahtarların fazladan satırlarını sayar (bir modelin 3 kaydı → 2).
- `joinOptions` şeması scrape ile recipe (`join[].recipeId`) arasında ortak, iki taraf da `pick`'i aynı yerden alır.

**Test:** Aynı anahtarlı 3 satır (53,6 / 57,6 / null) → `max` 57,6, `min` 53,6, `pick` yokken 53,6 + hint. Sayı yazılmış metin. Olmayan `pick` kolonu → hata.

### 4.2 `scrape {mode: "join"}` (R3)

```
scrape { mode: "join", base: {run_id | recipe_id}, join: [...] (en az 1), aggregate?, wait_seconds?, preview_rows?, max_cell_chars?, max_response_chars? }
```

- Ağa çıkmaz, tarayıcı açmaz, robots kontrolü yapmaz. `url`, `urls`, `urls_from` ve tarayıcı seçenekleri bu modda reddedilir.
- Yeni bir run üretir (`mode: "join"`, spec'te `base` ve `join`). Satırları tabanın satırlarıdır; sonra `aggregate` (verilmişse) ve `join` uygulanır (mevcut `combineRows`). `get_run`, `export_run`, `diff_runs` ve sink'ler değişmeden çalışır.
- **Çalışan kaynağı bekler.** `run_id` ile verilen bir kaynak (taban ya da join) hâlâ `running` ise join run'ı da `running` kalır; `progress.message` "N run bekleniyor" der. Kaynaklar bitince birleştirir. Bekleme en fazla 30 dakika sürer, sonra run `failed` olur ("run X 30 dakikada bitmedi").
- Kaynak `failed` ya da `cancelled` biterse join run'ı `failed` olur ve hata hangi kaynak olduğunu yazar. `partial` biten kaynak kabul edilir, çünkü satırları vardır.
- `recipe_id`: o recipe'in **çalışan** bir run'ı varsa join onu bekler (aynı 30 dakika kuralı), yoksa son tamamlanmış run'ı kullanılır. Böylece bir join recipe'i, kaynağı geç kalan bir fan-out'un önceki günkü verisini sessizce sink'lere göndermez (kalite incelemesinde bulundu, kullanıcı kararı 2026-10-23).
- Diğer modlardaki `join` bugünkü kurala uyar ve çalışan kaynağı reddeder (17f76c7 değişmez).
- **Recipe:** `mode: "join"`, `base: {recipeId}`, `join[].recipeId`. `save_recipe`, `run_recipe`, zamanlama ve sink'ler aynı hattan geçer; tarayıcı açılmaz. Recipe zincirinde sırayı zamanlama sağlar (ör. 06:15 fan-out'lar, 06:30 join); geç kalan bir kaynak recipe beklenir (yukarıda).
- Bekleme için 4.3'teki `ending` haritası kullanılır. Daemon açılışta öksüz `running` run'ları zaten kapatıyor (`store.ts` recoverOrphans), bu yüzden `running` görünen her run'ın haritada bir promise'i vardır.

**Test:** Tamamlanmış kaynaklarla birleştirme. Çalışan bir fan-out'u bekleyip sonra birleştirme. Kaynak `failed` → join `failed` + kaynak adı. Recipe `mode: "join"` zamanlanmış çalıştırma. Başka modda çalışan kaynağın hâlâ reddedilmesi.

### 4.3 `get_run {wait_seconds}` (R5)

- `wait_seconds` 0–240, varsayılan 0 (bugünkü davranış). Run `running` değilse ya da süre dolunca normal görünüm döner; `limit` ve bütçe aynı.
- `startRun` içine `ending: Map<runId, Promise<void>>` eklenir; run bitince silinir. Haritada olmayan run beklenmez.

**Test:** Çalışan bir run'da `wait_seconds: 2` bitişte döner. Bitmiş run'da hemen döner. Süre dolarsa `status: "running"` + `progress`.

### 4.4 Bütçe önce meta'ya (R4 / B1)

`view()` bugün yalnızca `rows`'u kısıyor; `columns` (100 ad), `column_types` ve `shape_groups` tam kalıyor. Yeni sıra, `b.responseChars` açıkken:

1. Satırsız yanıt, en sert kesilmiş (10 karakterlik hücreli) tek bir satırla birlikte bütçeye sığmıyorsa sırayla (ilk sürümdeki "bütçenin yarısı" kuralı uzun kolon adlarında bütçeyi aşıyor ve varsayılan 24K'da gereksiz küçültüyordu; kalite incelemesinden sonra değişti):
   1. `shape_groups` yalnızca `{key, count}` olur (grup kolonları düşer).
   2. `column_types` tip başına sayıya iner: `{number: 5, boolean: 31}` ve `column_types_cut: true`.
   3. `columns` gösterilen kolon sayısını yarıya indire indire en az 10'a kadar azaltır; `columns_more` kalanı sayar ve satırlar yalnızca gösterilen kolonları taşır.
2. Sonra bugünkü gibi `rows` kesilir (en az 1 satır), gerekirse `row_cut`.
3. `max_response_chars` 0 (sınırsız) ya da ≥ 2000 olabilir; 1–1999 şema hatasıdır.

**Söz:** `max_response_chars ≥ 2000` olan her çağrıda `JSON.stringify(yanıt).length ≤ max_response_chars`.

**Test:** 484 kolonluk, 7 şekilli fixture; bütçe 2000 / 4000 / 24000 için sözün tutması. 24000'de bugünkü yanıtla aynı içerik (regresyon).

### 4.5 `values_from` tekil değere göre (R2 / B6)

`extension/src/core/netapi.ts` `valuesFrom`:

- Adaylar, değeri içeren alanın **tekil değer sayısına** göre sıralanır (bugün satır sayısına göre).
- `values_from` şu biçimi alır: `{param, url_pattern, items_path, path, distinct, alternatives?: [{url_pattern, path, distinct}] (en fazla 2)}`.
- capture_api, capture'da atlanan (>1 MB) bir yanıt varsa ve bir `fan_out` `values_from` kullanıyorsa üst düzeye `values_note` ekler: `değerler <url_pattern>'den (<distinct> tekil); daha büyük bir yanıt tutulmadı (<skipped.largest>) — skipped.next_call + fields [{name: "<param>", path: "<path>"}] daha fazla değer tutabilir`.
- Ağ isteği yok; atlanan yanıt yeniden çekilmiyor.

**Test:** Aynı değeri tutan iki liste (616 satır / 355 tekil ve 400 satır / 382 tekil) → 382'li olan seçilir, diğeri `alternatives`'e girer. `skipped.too_large > 0` → `values_note`.

### 4.6 capture_api tekrarı (R6)

- `fan_out.how` endpoint'ten çıkar ve üst düzeyde bir kez yazılır (`fan_out_how`, her `values_from` kaynağı için bir metin).
- Bütün `fan_out`'lar aynı `values_from`'u kullanıyorsa o da üst düzeyde bir kez yazılır; endpoint'te `url_template` ve `items_path` kalır.
- `next_call` kısaltılmaz, çünkü "olduğu gibi çalıştır" özelliği korunuyor.

**Beklenen:** OpenRouter model sayfası ~24K'dan yaklaşık 17K'ya iner, `endpoints_more` 0 olur. **Test:** 18 fan-out'lu fixture'da `how` metninin bir kez geçmesi.

### 4.7 `shape_groups` ayırıcı kolonla (R7 / A8)

`shared/src/shapes.ts`:

- Ortak kolonlardan, her kümede baskın tek değeri olan ve en fazla 10 farklı değer taşıyan bir kolon varsa kümeler o değere göre **birleştirilir**. AA'da sonuç: `benchmark_data.model_type=llm 568`, `=text-to-image 27`, …; filter `$.benchmark_data.model_type == 'llm'`.
  - Uygulamada (Faz 6, gerçek run'lar salt-okunur yeniden oynatıldıktan sonra): gerçek AA'da görsel, video ve ses modelleri aynı kolonları doldurup tek bir karışık kümede toplanıyor. Bu yüzden bir kümenin değerleri karışık olabilir, yeter ki başka bir kümenin kendi değerini taşımasın. Kümeler %5 eşiğiyle sayılır; değerler bütün satırlardan sayılır (2–10 arası); en çok değerli kolon kazanır. Gerçek AA sonucu: llm 568 / text-to-image 27 / text-to-video 8 / image-to-video 8 / text-to-speech 5.
- Böyle bir kolon yoksa anahtar, yalnızca o grupta olan ilk kolon olur (`with <kolon>`); yine çakışırsa `#2`, `#3` eklenir. Anahtarlar her zaman benzersizdir.
- Hint anahtarları tekrarlamaz; filter varsa onu, yoksa "fields birinin kolonlarını seçer" der.
- Toplamın `row_count`'a eşit olması (`other` dahil) korunur.

**Test:** AA benzeri fixture (5 llm şekli + 4 tür) → türe göre gruplar. catalog benzeri fixture (aynı ilk üç kolon) → benzersiz anahtarlar.

### 4.8 Küçükler (R8, A3, A6, B7)

1. **`aggregate` kaynak kolonu bırakmaz:** Geçip giden başarısız ve boş satırlardan `columns[].of` kolonları düşer; `column_types`'ta `y: "null"` kalmaz.
2. **text/plain:** text modu `content-type: text/plain` bir yanıtta az kelime için `partial` ve "paywall" uyarısı vermez; metin varsa `ok` olur.
3. **text modu sayıları:** `word_count` ve `_http_status` sayı olur. CSV çıktısı aynı kalır (xlsx'te artık sayı hücresi); `diff_runs` metin karşılaştırması etkilenmez (`cellText`).
4. **`public_api_hints`:** capture_api, sayfanın DOM'undaki `/docs`, `/api`, `developers`, `llms.txt` içeren aynı site bağlantılarını en fazla 5 tane listeler. Yalnızca bağlantı verir, istek atmaz.
5. **RSC araştırması (A3):** `/models` sayfasında `self.__next_f` içinde model listesi var mı, Hasat ile bakılır (`capture_api detail`). Varsa `embedded`'a girmemesinin nedeni (boyut, ayrıştırma) düzeltilir. Yoksa bu spec'e "sayfada RSC model listesi yok" notu düşülür ve madde kapanır. **Sonuç (2026-10-24):** `/models` RSC'de bir model listesi taşıyor (`e4` satırı, `$[3].initialListing.models`), ama yalnızca ilk sayfanın 20 modeli (JSON-LD ile aynı). İki hata yüzünden görünmüyordu: flight `\n` ile bölünüyordu (uzunluk önekli `T` metin satırları satır sonuyla bitmez) ve `findItemsPath` React eleman dizilerinin içine inmiyordu. Faz 7'de ikisi de düzeltildi; `findItemsPath` artık yalnızca React elemanlarının (ve onların listelerinin) içine iniyor, bu yüzden diğer API yanıtları eskisiyle aynı `items_path`'i seçer. Tam liste için `catalog/models` ya da `/api/v1/models` gerekiyor.

**Test:** Her madde için birim testi; madde 5 için araştırma sonucunun bu dosyaya yazılması.

## 5. Dokümantasyon

Tool açıklamaları (`daemon/src/mcp.ts`), skill (`skill/`) ve README şunları anlatır: `pick`, `mode: "join"` ve bekleme, `get_run wait_seconds`, `values_from.distinct` / `values_note`, meta bütçesi. Skill'deki OpenRouter benzeri örnek hedef akışa göre yazılır. Typecheck her commit'ten önce çalışır.

## 6. Kabul

**Birim + e2e:** 4.1–4.8'deki testler; mevcut e2e'ye OpenRouter benzeri tam akış: models → AA (aynı anahtarlı çok kayıt) → iki fan-out → `mode: "join"` + `pick` → export.

**Eval (4. tur):** Aynı OpenRouter görevi subagent eval'iyle koşulur.

| Ölçü | 3. tur | Hedef | 4. tur (2026-10-24) |
| --- | --- | --- | --- |
| Toplam çağrı (veri + join + export + durum) | 14 | ≤ 8 | **8** (`round4-table`, çevrimdışı; ikisi 20 satırlık ön bakış) |
| Durum çağrısı (`list_runs` / `get_run` bekleme için) | 4 + yerel `sleep` | 0 | **0** (join çağrısı fan-out'ları kendisi bekledi) |
| v1 kaç kez çekildi | 2 | 1 | **1** (`mode: "join"` + `base`) |
| Zekâ seçimi | yerelde (59 fark) | Hasat içinde (`pick`), yerelde yok | **Hasat içinde** (`pick: {max}`, 18 tekrar; `pick` olmasa cevap yanlış çıkardı) |
| `max_response_chars`'ı aşan yanıt | 1 (4K istendi, ~12K) | 0 | **0** (2000–30000 taraması ve eval) |
| capture_api model sayfası | ~23–24K, `endpoints_more: 1` | ≤ ~18K, `endpoints_more` yok | canlıya alınınca ölçülecek (Faz 8 Task 7) |
| Hasat dışına çıkış | %0 | %0 | **%0** (eval ve 9 persona sorusu) |
| Kapsam (satır / batch / zekâ / hız / gecikme) | 393 / 75 / 226 / 373 / 375 | aynı | koşulmadı (canlı tablo görevi kullanıcı kararıyla atlandı) |

**4. tur özeti:**
- **Çevrimdışı eval:** 20/20 doğru ([round4](../../../daemon/eval/results/2026-10-24-round4.md)). 3. turun görevi çevrimdışı kopyasında 8 çağrıda bitti; yerelde birleştirme ve bekleme döngüsü yok.
- **Persona testi:** Gerçek sitelerde 9/9 doğru ([personas](../../../daemon/eval/results/2026-10-24-personas.md)). Test, bütçe dışında kalan tek aracı buldu: `detect_lists` arXiv'de 584K döndürüyordu. Düzeltildi; gerçek sayfada 8.950 karakter.
- **Hâlâ yerelde kalanlar:** Bir run üzerinde "filtrele, sonra en küçüğü"; Shopify satırlarında başlığın varyant satırlarına taşınması. Sonraki tur için not edildi.

Hedef akış: `capture_api /models` → `capture_api model sayfası` → `scrape json v1` → `scrape api AA` → `scrape json tps fan-out` → `scrape json latency fan-out` → `scrape mode join (wait_seconds 240, pick max)` → `export_run xlsx`. İsteğe bağlı `max_urls` denemesi hedefe sayılmaz ama raporda yazılır.

Yerelde kalması beklenen: ×1e6 fiyat, negatif fiyat, `:batch` birleştirme, sıralama.

## 7. Kapsam dışı

- Birim çevirme, negatif fiyat temizliği, `:batch` birleştirme, sıralama, hesaplanmış kolonlar: görevin iş kuralları.
- `explode`, `example_url`: bu görev için `aggregate` ve `fan_out.url_template` yetiyor.
- capture_api'nin atlanan yanıtı yeniden çekmesi (4.5'te uyarı yeterli görüldü).
- `next_call`'u kısaltmak.
- Diğer modlardaki `join`'in çalışan kaynağı beklemesi.

## 8. Fazlar

Her faz kendi commit'leriyle; planlar bu sırayla, bir önceki fazın bıraktığı koda karşı yazılır.

1. `join[].pick` + hint (4.1)
2. `get_run wait_seconds` + `ending` haritası (4.3)
3. `mode: "join"` scrape + recipe, bekleme (4.2)
4. Meta bütçesi (4.4)
5. `values_from` distinct + `values_note` (4.5) ve capture_api tekrarı (4.6)
6. `shape_groups` (4.7)
7. Küçükler + RSC araştırması (4.8)
8. Dokümantasyon (5) ve eval (6)

## 9. Riskler

- **`mode: "join"` beklemesi 30 dakikayla sınırlı:** Daha uzun bir fan-out'u beklemek için ajan join'i sonra çağırır. Sınır şemada değil, sabit.
- **`pick` yalnızca tek kolon:** "en yüksek zekâ, eşitlikte en yeni" gibi çok kolonlu bir seçim yok. Gerekirse sonra `pick: [{max}, {max}]` dizisine genişler.
- **`values_note` atlanan yanıtın değeri içerip içermediğini bilmiyor:** Yalnızca "olabilir" diyor; kesin kapsamı ajan `skipped.next_call` ile görür.

## 10. Sekiz fazdan sonra: persona turları

Faz 8'in ardından 9 soruluk ve 100 soruluk (10 persona × 10 gerçek site) gerçek site turları yapıldı; ayrıntı ve her maddenin durumu `daemon/eval/results/2026-10-24-personas-100.md` içinde. Spec'in dışında eklenenler (hepsi bağımsız gözden geçirmeden geçti):

- **Veri okuma:** `json` modu tek nesneyi tek satır okur (`items_path "$"`), CSV/TSV ve XML/RSS/Atom okur; XML/CSV/JSON belgeleri `detect_lists`, list, text, details, contacts, images ve `capture_api` tarafından `mode json`'a yönlendirilir.
- **Çalıştırma:** hub'da bağlantı başına FIFO sıra (`MAX_CONCURRENT_RUNS = 3`), `timeout_seconds` ve zaman aşımında tek otomatik yeniden deneme, `robots.txt` ulaşılamazsa 3 deneme ve 60 sn hafıza, headless Chromium "Headless" içermeyen UA ve `en-US` dil ile açılır, `hasat setup` tek komut kurulum.
- **Sayfalama ve alanlar:** `auto` sayfalama "Next →" izler ve tekrar eden sayfada durur, benzer satırlar birleştirilmez; `autoFields` seyrek yaprakları sessizce düşürmez (seri uzantısı, sonraki sayfalarda sütun büyümesi, `fields_rare`, `fields_add`); tablo sütunları başlık adıyla, tablo adayları sıralamada korunur, çok satırlı kayıtlar (`+N css`) tek aday.
- **Dürüst kararlar:** `capture_api` çerez onayı yanıtlarını gizler, büyük yanıtı ilk baytına göre sayar, `page_blocked` ve `window_cut` bildirir; contacts hücreleri bütün kalır; MCP ilerleme bildirimleri uzun `detect_lists`/`capture_api` çağrılarında gider.
- **Teslimat:** Sheets sink başlıkta olmayan sütunları sağa ekler; kayıtlı `auto` tariflerin sütun adları adlandırma iyileşince değişebilir.
- **Bilinçli olarak yapılmayanlar:** sonraki sayfada ilk kez görünen (büyüyen seri dışındaki) yaprak sütun olmaz; python docs işlev tablosu ve arXiv `dl` için özel bir kural yok.
