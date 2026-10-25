# Hasat — ajan geri bildirimi (IMDb / JustWatch oturumu): planlama

2026-10-26 · Kaynak: başka bir oturumda Hasat'ı kullanan bir ajanın gerçek denemeleri (IMDb listesi, 60 film, JustWatch izleme bağlantıları). Durum: **planlandı, uygulanmadı.** Açık maddeler dalı (`claude/hasat-acik-maddeler`) bittikten sonra ayrı faz(lar) olarak ele alınacak; her madde için ayrı plan yazılır.

Ajanın gördüğü: tek sayfadan liste bulma iyi çalıştı (IMDb'de başlık, sıra ve puan sütunları otomatik geldi). Asıl eksik, çok sayfalı işi tek bir yapılandırılmış görev olarak yürütememek.

## Maddeler

| # | Gözlem (kodda doğrulandı) | Ajana etkisi | Önerilen tasarım | Kabul |
| --- | --- | --- | --- | --- |
| A1 | `scrape` list modu yalnızca `url` alıyor; `urls` verilince `list mode needs url` (`daemon/src/api.ts:117`). | 60 film için 60 ayrı çalıştırma. | List modu `urls` ve `urls_from` alır: aynı `item` / `fields` / `fields_add` / `pagination` her URL'de; satırlara `_source_url` (ve `_fetched_at`); her URL'nin ayrı durumu (`_status`, `quality` URL başına) ve URL başına sayfalama. `item` bir URL'de yoksa o URL'nin satırı `_status: empty` + neden, run başarısız olmaz. Ayrı bir `scrape_many` aracı yerine mevcut `scrape`'in genişlemesi (araç sayısı artmaz). | 60 URL tek çağrı; her satır kaynağını taşır; bir URL'nin başarısızlığı diğerlerini durdurmaz; e2e. |
| A2 | HTML listesinde sunucu tarafı filtre, sütun seçme ve sıralama yok (`json.filter` / `json.fields` yalnızca JSON için). İlk yanıt satır 48'de kesildi. | 100 satırı alıp kendisi süzdü; devamını `get_run` ile çekti. | `get_run` ve `scrape` (ve `run_recipe`) cevabına görünüm seçenekleri: `where` (mevcut filtre sözdizimi, kolon adlarıyla: `rating > 6.5 && year >= 2000`; sayı gibi yazılmış metinler sayı karşılaştırılır), `columns` (yalnızca bu kolonlar), `sort` (`[{by, desc?}]`). Run'ın kendisi değişmez; `export_run` aynı seçenekleri alır. Bütçe süzülmüş satırlara uygulanır. | `rating > 6.5`, yalnız `title/rating/rank`, puana göre sıralı tek çağrı; testler (türler, boş değer, metin-sayı). |
| A3 | Engel nedenleri her zaman net değil: robots açık raporlanıyor, IMDb WAF doğrulaması `no_content_seen` / boş liste göründü (AWS WAF tespiti yok). | Ajan "sayfa boş" ile "koruma engelledi"yi karıştırabilir. | Tek bir durum sözlüğü, satır `_status`, `detect_lists` ipucu ve `capture_api` kararında aynı: `robots_disallowed`, `waf_challenge` (Cloudflare, AWS WAF: `x-amzn-waf-action`, `challenge.js`, 202/405; Akamai, DataDome, PerimeterX), `login_required` (giriş formu / 401 / login'e yönlendirme), `rate_limited` (429 / Retry-After), `timeout`, `blocked` (403), `empty` (sayfa açıldı, liste yok); her biri için güvenli sonraki adım (`browser: "chrome"` ve `use_session`, bekle-tekrar dene, `timeout_seconds`…). Mevcut `page_blocked` ve `blocked:<category>` bu sözlüğe bağlanır. | IMDb WAF sayfası `waf_challenge` döner, boş liste değil; gerçek sitelerde tekrar; geriye uyumluluk notu. |
| A4 | Takip bağlantıları (JustWatch) uzun yönlendirme URL'leri; gerçek sağlayıcı adresi `r=` parametresinden elle çıkarıldı. | Ajan kullanıcıya Prime Video yerine yönlendirme URL'si verebilir. | Bağlantı kolonları için çözümleme: (1) bilinen yönlendirme parametreleri (`r`, `u`, `url`, `target`, `dest`, `redirect`) içinde mutlak bir URL varsa `<kolon>_destination` (ağsız, her zaman güvenli); (2) isteğe bağlı `resolve_redirects: true` HEAD ile son adresi izler (robots ve hız sınırına uyar). JustWatch'a özel alanlar (`provider`, `monetization: subscription/rent/buy/free`, ülke) sağlayıcı alan adı tablosuyla `_destination` üzerinden. | JustWatch sayfasında her izleme bağlantısının gerçek sağlayıcı adresi ve sağlayıcı adı kolonda. |
| A5 | `item` ile `container` karışıyor; container CSS'i `item` olarak geçilince `list … not found on page; call detect_lists again` (`extension/src/sw/remote.ts:80`). | Doğru aday bulunmuşken yanlış alan geçilince liste bulunamadı. | (1) `scrape` yalnız `candidate` (indeks) ile çalışır — bugün de varsayılan 0; belgelerde öne çıkar. (2) `item` bir adayın `container`'ına eşitse ya da sayfada tek bir eleman seçiyorsa hata "bu container: item'ı `<item>`" der ve o adayı önerir. (3) `detect_lists` cevabında rol adları netleşir (`item` → "her satırın seçicisi", `container` → "listenin kabı, scrape'e verilmez"). | Container geçilince açık hata ve doğru `item`; e2e. |
| A6 | Robots varsayılan açık (iyi). Kapatma `respect_robots: false` ile serbest. | Güvenli ama kayıt eksik. | `respect_robots: false` bir `robots_reason` (kısa metin, kullanıcının izni) ister; run spec'inde ve `list_runs` / `get_run` cevabında görünür; tarifte saklanırsa her çalışmada kayda geçer. | Gerekçesiz kapatma reddedilir; gerekçe run'da görünür. |

Ajanın önerdiği tek özellik ("örnekten tam taramaya geçen, çok URL'li ve filtreli bir `fetch_many`") A1 + A2'nin birleşimidir: `scrape` list modu `urls` + `where` / `columns` / `sort` ile aynı işi tek çağrıda yapar; her satırda kaynak URL ve zaman damgası, her sayfada başarı / engel / boş / eksik durumu.

## Sıra önerisi

1. A1 (çok URL'li liste) ve A2 (görünüm: filtre, kolon, sıralama) — ajanın en büyük yükü.
2. A3 (durum sözlüğü) — yanlış "boş" sonuçlarını önler; A1'in URL başına durumları da bunu kullanır.
3. A5 (item/container hata ve öneri) — küçük.
4. A4 (yönlendirme çözümleme) — ağsız kısım önce, HEAD izleme isteğe bağlı.
5. A6 (robots gerekçesi) — küçük; geriye uyumluluk için önce uyarı, sonra zorunlu.

## Karar bekleyenler

- A1: list modu genişlemesi mi, ayrı `scrape_many` aracı mı? (Öneri: genişleme.)
- A2: görünüm seçenekleri yalnız cevapta mı, yoksa run'a kalıcı süzme (`keep_where`) de mi? (Öneri: yalnız görünüm; kalıcı süzme için mevcut `json.filter` benzeri bir `list.filter` sonra.)
- A6: gerekçe hemen zorunlu mu, bir sürüm uyarı mı? (Öneri: bir sürüm uyarı.)
