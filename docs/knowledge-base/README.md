# Hasat bilgi tabanı

Web sayfasından bir kez tablo çıkaracaksan **Chrome yan panelinden**, düzenli tekrar edecek bir işi kuracaksan **tariflerden**, bir ajana sayfa veya belge okutacaksan **yerel MCP aracından** başla. Üçü de Hasat; başlangıç noktaları ve veriyi sakladıkları yer farklı.

## Hangi soru için nereye bakılır?

| İş | Ne yapar? | Kaynak |
| --- | --- | --- |
| İlk kurulum | Node ≥22.13 ile kurulur; geliştirici modunda derlenmiş eklenti klasörü yüklenir. Manifest Chrome 120+ ve MV3 belirtir. | [Kurulum](../../README.md#install), [manifest](../../extension/static/manifest.json) |
| Listeden tablo | Panelde listeyi seç, alanları önizle ve sonucu al. Sonuç tarayıcı profilindeki IndexedDB'dedir. | [Yan panel](../../extension/src/ui/sidepanel), [tarayıcı deposu](../../extension/src/db.ts) |
| Belgeyi okumak | Ajan, MCP üzerinden web belgesi, PDF veya desteklenen Office dosyasını okuyabilir. Taranmış PDF için yerel OCR desteği makineye bağlıdır. | [Araç rehberi](../../skill/SKILL.md), [PDF OCR](../../daemon/src/pdf_ocr.ts), [Office okuyucu](../../daemon/src/office_extract.ts) |
| Ürünün stok geçmişi | 30 UTC günde yalnızca gözlemlenen durumlar; bilinmeyen günler oran dışıdır. | [Stok geçmişi](stok-gecmisi.md) |
| Tekrarlayan işleri izlemek | Tarif, elle veya zamanlanarak çalışır; koşular karşılaştırılabilir. MCP ve tarif koşularının deposu yerel SQLite'tır (varsayılan `~/.hasat`). Zamanlayıcı yerel servis çalışırken aktiftir. | [Tarif ekranı](../../extension/src/ui/masa/Recipes.tsx), [zamanlayıcı](../../daemon/src/scheduler.ts), [depo](../../daemon/src/store.ts), [fark](../../daemon/src/diff.ts) |
| İki kataloğu eşleştirmek | İki tamamlanmış yerel kaydı karşılaştır; barkod/üretici kodu kanıtını incele, belirsizleri onayla veya reddet. Kaynaklar değişmez. | [Kullanım ve sınırlar](../catalog-identity.md), [doğrulama](../../extension/test/catalog-identity.test.ts) |
| Seçili çalışma alanını taşımak | Yerel Masa’da tarifleri ve iki depodaki tamamlanmış koşuları ayrı tarayıcı profiline önizleyip ekleyin; farklı olanı ezmez, belirsiz içerikte durur. | [H09 kapsam ve kabul sınırları](../local-workspace-transfer.md) |
| Sonucu teslim etmek | Masa'da tabloyu incele ve dosya al; tarifle dosya, webhook, Sheets veya PostgreSQL gibi hedeflere gönderim ayrı bir akıştır. | [Masa](../../extension/src/ui/masa/RunView.tsx), [dışa aktarma](../../extension/src/ui/grid/ExportMenu.tsx), [teslim hedefleri](../../daemon/src/sinks.ts) |

**Bileşenler:** [Chrome eklentisi](../../extension/) kullanıcının seçim ve görünümünü, [daemon](../../daemon/src/) yerel API, MCP, okuma ve saklamayı, [shared](../../shared/src/) ortak veri tipleri ve kuralları taşır. [Ajan rehberi](../../skill/SKILL.md) aracı nasıl çağıracağını anlatır; ayrı bir veri deposu değildir. “Yerel” demek “ağsız” demek değildir: kaynak siteler ve etkinleştirilen dış teslim hedefleri ağ kullanabilir.

## Ekran metinleri

[İki dilde ekran metni ölçümü](./ekran-metinleri.md): başlangıç ekranlarında hangi talimatın gerekli olduğu ve değişikliğin gerçek eklentide nasıl karşılaştırıldığı.

## Doğru yorumlama

- **Önizleme, tamamlanmış çıktı değildir.** Masa'nın daemon koşusu görünümünde, sayfalar hâlâ yükleniyorsa, hata varsa veya yüklenen satır sayısı bildirilen toplamdan farklıysa dışa aktarma açılmaz. Bu, yarım dosyayı tam dosya sanmayı önler; kaynak sayfadaki her değerin doğru olduğunu garanti etmez. [Düzeltme #16](https://github.com/batubirinci/hasat/pull/16) · [regresyon testleri](../../extension/test/runview.test.tsx)
- **Kod, test ve dağıtım farklı kanıtlardır.** [CI tanımı](../../.github/workflows/ci.yml) kurulum, derleme, test ve tip denetimini gösterir. [Bu sürümün CI koşusu](https://github.com/batubirinci/hasat/actions/runs/52708077323) kaynak sürümünün kontrolüdür; mağaza yayını veya tüm gerçek sitelerde başarı anlamına gelmez.
- [Tasarım ve faz belgeleri](../superpowers/) geçmiş kararları, [deney kayıtları](../../daemon/eval/results/) belirli örneklerdeki sonuçları saklar. Eski plan veya deney, güncel kodla çelişirse tarihini koruyup yeni kaynağa bak.

**Bakım:** Kullanıcı akışı değişen bir PR'da ilgili satırı güncelle. Beklenen davranışın yanına kod/test bağlantısı; ölçüm varsa örneklem, sürüm ve sonucu koy. Yayımlandı denecekse ayrı bir dağıtım kanıtı ekle. Son içerik denetimi: [30 Aralık 2026 kaynak ağacı](https://github.com/batubirinci/hasat/tree/e5df4eca782b91bba2fd526bf02acc4b35f1d3f4).

- [Kayıtlı tariflerde ortak site trafik bütçesi (H05)](site-trafik-butcesi.md)

- [Koordinatlı satırları çevrimdışı alanda seçme (H07)](../H07-local-area.md): Sınırdaki noktalar dahil; eksik veya geçersiz koordinatlar ayrı sayılır.
