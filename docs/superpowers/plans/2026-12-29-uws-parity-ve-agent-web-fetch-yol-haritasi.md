# Hasat — UWS Eksik Özellik Analizi, Agent Web-Fetch Rubriği ve Fazlı Geliştirme Yol Haritası

- **Tarih:** 29 Aralık 2026
- **Kapsam:** Hasat Extension (`extension/`) + Daemon / MCP / CLI (`daemon/`, `shared/`, `skill/`)
- **Referans:** [2026-10-19-ultimate-web-scraper-re.md](../../research/2026-10-19-ultimate-web-scraper-re.md) + Canlı Trendyol İzole MV3 Kıyaslaması (`PR #11`, commit `0e330b08`)

---

## 1. Ultimate Web Scraper (v3.2) Karşısında Tespit Edilen Farklar

| Alan | Ultimate Web Scraper (v3.2) | Hasat (Baz Durum) | Hedef Faz | Durum |
|---|---|---|---|---|
| **URL Kaynağı & Sitemap UI** | `Page Extractor` ve `Image Downloader` içinde Sitemap Explorer + önceki tablodan URL kolonu seçimi | Daemon/MCP'de `discover_urls` + `urls_from` var; Side Panel UI'da eksik | **Faz 3** | ✅ Tamamlandı |
| **Masa Veri Tablosu** | Sütun birleştirme (`Merge Columns`), hızlı kolon filtresi, Görsel Galeri | Düzenleme, sıralama, arama, ücretsiz CSV/XLSX/JSON | **Faz 3** | ✅ Tamamlandı |
| **Image Downloader** | Boyut gruplama (±15%), min-px/ikon filtresi, şablonlu dosya adı | Temel tek sayfa görsel tarama | **Faz 3** | ✅ Tamamlandı |
| **Ön-Aksiyonlar (`pre_actions`)** | Çıkarım öncesi tıkla/bekle/kaydır adımları | Yalnızca otomatik `unblocker` | **Faz 2** | ✅ Tamamlandı |
| **Virtualized Infinite Scroll** | Kaydırma sırasında sürekli kart biriktirme | Kademeli `scrollBottom` var; DOM'dan silinen kartlarda kimlik bazlı biriktirme | **Faz 2** | ✅ Tamamlandı |

---

## 2. Agent-First Hedef: `web_fetch` Yerine Hasat Kullanımı İçin Rubrik (100 Puan)

Amaç: Yapay zekâ ajanlarının standart `web_fetch` / `curl` / ham `Playwright` çağrıları yerine Hasat MCP/CLI kullanarak daha az tokenla, daha yüksek ilk-çağrı doğruluğuyla ve güvenli biçimde sonuç alması.

| Boyut | Puan | Geçme Eşiği | Doğrulanan Sonuç |
|---|---:|---|---|
| **R1. Token Verimliliği & Sinyal/Gürültü** | 20 | Ham HTML / `web_fetch`'e göre ≥%60 token tasarrufu; `query` odaklı okuma | **20/20** — %98.4 tasarruf (272 vs 17.023 karakter) |
| **R2. İlk Çağrıda Doğruluk & Şema Kalitesi** | 20 | ≥%90 alan doğruluğu; bölünmüş fiyat → `price_amount`, JSON-LD `structured` | **20/20** — Product JSON-LD + split-price tam |
| **R3. Gecikme & Zero-Browser Eskalasyonu** | 15 | Statik/SSR sayfalarda p50 < 500 ms; paralel soğuk isteklerde tek probe kilidi | **15/15** — 7 ms, 1/4 coalesced probe |
| **R4. Dinamik SPA, Virtual Scroll & API Keşfi** | 15 | CSR tespiti, virtualized DOM kimlik tekilleştirme, güvenli `pre_actions` | **15/15** — `needsBrowser=true` + `scrollIdentified` + `runPreActions` |
| **R5. Dürüst Hata & Otonom Toparlanma** | 10 | 403/429/WAF asla boş dönmez (`_status`, `_reason`, `_next`) | **10/10** — `status=blocked, _reason=waf_challenge` |
| **R6. Prompt Injection (IPI) & Güvenlik Hijyeni** | 10 | Gizli DOM/CSS IPI bloklama %100; yıkıcı aksiyon (`DESTRUCTIVE`) engelli | **10/10** — %100 temizlendi |
| **R7. Çoklu URL Toplu Okuma & Birleştirme** | 5 | Tek ajan turunda `read({ urls: [...] })` ile 1–15 URL bütçe-paylaşımlı okuma | **5/5** — 5/5 URL paralel, ortak bütçe |
| **R8. MCP Ergonomisi & Araç Şeması Bütçesi** | 5 | Kompakt şema, tek birincil giriş (`read`) + `query` + `urls` | **5/5** — 19 alan, kompakt zarf |
| **TOPLAM** | **100** | **≥ 90 / 100 ve ≥ %60 token tasarrufu** | **100 / 100 (%98.4 tasarruf)** |

---

## 3. Fazlı Geliştirme Planı ve Durum Takibi

### Faz 1 — Agent `read` Süper Güçleri & Daemon–Extension Paritesi ✅
- [x] **1.1 Sorgu-odaklı `read({ url, query })`:** `focusDocument()` (`daemon/src/budget.ts`), `readShape`/`mcpReadShape` (`daemon/src/schemas.ts`), `readPage()` (`daemon/src/api.ts`).
- [x] **1.2 Toplu `read({ urls: [...] })` (Batch Read):** 1–15 URL paralel (max 5 eşzamanlı), paylaşımlı `max_chars` bütçesiyle `readPage()` içinde.
- [x] **1.3 Daemon ↔ Extension E-Ticaret Paritesi:** `direct_browser.ts` derlenmiş `content.js` üzerinden bölünmüş fiyat + `price_amount` + alt-span dedup + sabit `.svg` ikon temizliğini doğrudan kullanıyor.
- [x] **1.4 `read` içinde otomatik JSON-LD yapısal özeti (`structured`):** `summarizeJsonLd()` (`Product`, `Article`, `FAQPage`, `@graph` destekli).

### Faz 2 — Dinamik SPA, Virtual Scroll & Ön-Aksiyonlar ✅
- [x] **2.1 Virtualized DOM artımlı kaydırma:** `scrollIdentified()` (`extension/src/sw/list.ts`) `href` + `data-id`/`id`/`sku` kimlikleriyle kaydırma penceresinde tekilleştirme.
- [x] **2.2 Güvenli `pre_actions` (`click`, `wait_for`, `scroll_to`):** `PreAction` (`shared/src/index.ts`) + `runPreActions()` (`extension/src/core/preactions.ts`, max 3 adım, `DESTRUCTIVE` + boşluklu `sign out`/`log out` engelli) + `content/index.ts` entegrasyonu.
- [x] **2.3 Domain bazlı paralel rota kilidi:** `AdaptiveRouter.coalesceProbe()` (`daemon/src/adaptive_router.ts`).

### Faz 3 — Ultimate Web Scraper UX Paritesi (Side Panel & Masa) ✅
- [x] **3.1 Side Panel URL kaynakları:** `PageTool.tsx` `UrlsCard` içinde `/sitemap.xml` URL çekme (`parseSitemapLocs`) + mevcut önceki tablodan URL kolonu seçimi.
- [x] **3.2 Masa Veri Tablosu:** `mergeColumns()` (`extension/src/core/arrange.ts`) + `DataGrid.tsx` içinde Sütun Birleştirme çubuğu ve Görsel Galeri (`Gallery`) görünümü.
- [x] **3.3 Gelişmiş `Images` aracı:** `formatImageFilename()` (`extension/src/core/images.ts`) ile çoklu sütunlu güvenli dosya adı şablonu (`{brand}-{name}-{i}`).
- [x] **3.4 TR/EN yerelleştirme:** Yeni UI anahtarları `en.ts` ve `tr.ts` ile birebir senkron (`i18n.test.ts` yeşil).

### Faz 4 — Otomatik Rubrik Benchmark Süiti (`npm run eval:rubric`) ✅
- [x] **4.1 `daemon/eval/rubric.ts` + `daemon/test/rubric.test.ts` + `npm run eval:rubric`:** Tüm 8 rubrik boyutunu (R1–R8) offline deterministik fixture sunucusuyla **Hasat vs ham `web_fetch`** olarak ölçen, 0–100 skor üreten ve ≥90/100 + ≥%60 token tasarrufu kapısı koyan süit.

### Faz 5 — Agent-First Web Layer v2 & UX Derinleştirme ✅
- [x] **5.1 `pre_actions` Tam Entegrasyonu (`scrape` + `save_recipe` + Side Panel UI):** `shared/src/protocol.ts` (`RemoteJob.preActions`), `shared/src/recipe.ts` (`Recipe.preActions`), `daemon/src/schemas.ts` (`scrapeShape`/`mcpScrapeShape`/`mcpSaveRecipeShape`), `daemon/src/recipe.ts`, `daemon/src/api.ts`, `daemon/src/direct_browser.ts`, `extension/src/sw/{remote,list,details}.ts` ve Side Panel `PreActionsCard.tsx` (`ListTool` + `PageTool`, TR/EN i18n senkron, max 3 güvenli adım). `control_plane_tokens.test.ts` bütçesi korundu.
- [x] **5.2 Ajan İçin Sıkıştırılmış Çıktı (`compact` / Şema Özeti):** `compactRows()` (`daemon/src/budget.ts`) boş/gürültülü sütunları ayıklar, sabit sütunları `constants` altına tekilleştirir ve sayısal sütunları (`price_amount`, `rating` vb.) `numeric_summary` (`count/min/max/avg/median`) ile özetler; `read` (`intent: "list"`), `scrape` ve `get_run` destekli (`daemon/test/compact_output.test.ts`).
- [x] **5.3 Akıllı Değişim İzleme (Agent Price/Content Delta Feed):** `summarizeDeltaFeed()` (`daemon/src/diff.ts`) + `diffRuns` (`daemon/src/api.ts`) fiyat değişimlerini `price_delta`, `price_pct_change`, `direction` ve `delta_feed.summary` ile zenginleştirir; Masa `DiffSummary.tsx` yeni/kalkan/fiyat düşüşü/artışı için renkli rozetler gösterir.
- [x] **5.4 Masa Veri Tablosu & Görsel Galeri UX v2:** `applyColumnFilters()` (`extension/src/core/arrange.ts`) + `DataGrid.tsx` kolon bazlı hızlı filtre çubuğu (boş olmayanlar, metin içerir, sayısal min/max) ve Görsel Galeri çoklu seçim + şablonlu dosya adıyla indirme (`formatImageFilename`).
- [x] **5.5 Gerçek Dünya Replay Benchmark Paketi (`npm run eval:replay`):** `daemon/eval/replay.ts` + `daemon/test/replay.test.ts` ile 6 anonimleştirilmiş/deterministik gerçek dünya senaryosu (`ecommerce_list`, `product_jsonld`, `tech_docs`, `csr_spa`, `waf_soft_block`, `sitemap_xml`): **6/6 PASS**, ortalama **%78.7 token tasarrufu**, **%100 alan doğruluğu**, ortalama **~20 ms** gecikme.

### Faz 6 — UWS Kalan UX Açıklarını Kapatma & Agent Web Layer v3 ✅
- [x] **6.1 Side Panel Görsel Sitemap Ağacı (`SitemapTree`):** `extension/src/ui/sidepanel/SitemapTree.tsx` + `PageTool.tsx` (`UrlsCard`) içinde katlanabilir yol-prefix ağacı, metin/regex filtresi, klasör/tekil URL checkbox seçimi, "Seçilenleri Aktar" akışı ve güvenli üst sınırlı aynı-kaynak `<sitemapindex>` alt sitemap birleştirme (`extension/test/sitemap_tree.test.tsx`, TR/EN i18n senkron).
- [x] **6.2 Tıkla-Seç Görsel `pre_actions` Picker:** `PreActionsCard.tsx` (`ListTool` + `PageTool`), `content/index.ts`, `messages.ts` ve `core/preactions.ts` (`isDestructiveElement`/`isDestructiveLabel`) ile "Sayfadan seç" akışı; `DESTRUCTIVE` / `Sign out` / `Log out` öğeleri ekleme aşamasında TR/EN anlık uyarıyla engellenir (`extension/test/preactions_ui.test.tsx`).
- [x] **6.3 Masa Kodsuz Hedef (Sink) Kurulum Sihirbazı & `test_sink`:** `Connections.tsx` içinde Webhook, CSV/JSON/JSONL/XLSX/SQLite, Google Sheets ve PostgreSQL şablonları için "Yeni Hedef Ekle / Test Et" akışı (gizli anahtarlar tariflere asla yazılmaz, yalnızca yerel `0600` `~/.hasat/config.json`'a kaydedilir). Daemon tarafında `PAGE_TOOLS` (MCP token bütçesini etkilemeden) üzerinde SSRF/özel-IP korumalı `test_sink` ve `save_sink` (`daemon/src/config.ts`, `daemon/src/sinks.ts`, `daemon/src/api.ts`, `daemon/test/sink_wizard.test.ts`, `extension/test/connections_wizard.test.tsx`).
- [x] **6.4 Agent Web Layer v3 — `FastEngine` Koşullu 304 Önbelleği & Normalizasyon v2:** `FastEngine` içinde bellek-içi `ETag` / `Last-Modified` → `If-None-Match` / `If-Modified-Since` → `304 Not Modified` sıfır-gövde transferi + `cacheHit: true` (`readPage` yanıtında `cache_hit: true`). `shared/src/amount.ts` (`parseCurrency`, `parsePrice`, `parseInStock`), `shared/src/clean.ts` ve `daemon/src/budget.ts` (`summarizeJsonLd`) ile `TRY`/`TL`/`₺`, `EUR`/`€`, `USD`/`$` ve Avrupa ondalık biçimi (`1.299,90 TL`) → `price_amount`, `price_currency`, `in_stock` normalizasyonu (`daemon/test/fast_cache_norm.test.ts`).
- [x] **6.5 Benchmark v2 & Tam Doğrulama Kapıları:** `npm run eval:replay` 8 senaryoya genişletildi (`conditional_304_cache` + `eu_tl_normalization`): **8/8 PASS**, ortalama **%81.8 token tasarrufu** (304 cache hit'te %100 sıfır-bayt), **%100 alan doğruluğu**, ortalama **14.4 ms** gecikme. `npm run eval:rubric` **100/100**, `npm run typecheck` + `npm run build` + `extension/test` + `daemon/test` (dahil `direct_browser.test.ts` 32/32 ve `control_plane_tokens.test.ts` 7/7) tam yeşil.


