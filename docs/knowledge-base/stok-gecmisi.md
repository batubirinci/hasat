# H08 · Ürün stok geçmişi
Masa → Tarifler → ürün anahtarı olan tarif → **Stok geçmişi**. Ürün seçilince son 30 UTC günü görünür. Bir güne tıklamak durumu açıklar; **Veri özeti** yalnızca ölçülebilen günler üzerinden oran verir. 16 stokta, 9 yok, 5 bilinmiyor = **16/25 = %64**; sıfır bilinen günde oran gösterilmez.

- Gözlemin günü tamamlanma zamanıdır; kesintisiz stok süresi çıkarılmaz. Tek ürün anahtarının sayısal ve metinsel değerleri karışmaz. Çelişen/okunamayan bilgiler ve ürünün hiç görülmemesi “bilinmiyor” olarak gösterilir; “stokta yok” sayılmaz.
- Yalnızca aynı kaynağa ve anahtara ait, başarıyla tamamlanan planlı çalışmalardaki doğrudan gözlemler kullanılır. Kaynak kimliği, yeni planlı iş başlarken tarifin o anki yapısından yerelde üretilir; ham adres, başlık veya anahtar değeri kimliğin içine kopyalanmaz. Eski damgasız çalışmalara kimlik tahmin edilmez. Kaynak/anahtar/çıkarım değişirse eski veri birleştirilmez. Dinamik kaynaklı ve join tarifleri bu ilk sürümde desteklenmez; elle taramalar ve giriş duvarına takılan çalışmalar dışarıdadır.
- Açık TR/EN stok etiketleri, boolean veya negatif olmayan açık stok adedi okunur. Belirsiz serbest metin, ön sipariş ve başarısız satır yorumlanmaz. 30 günde en çok 2.000 çalışma, 50.000 uygun veri satırı, 32 MiB ve 1.000 ürün anahtarı; sınır veya bütünlük hatası kısmi veri yerine uyarı verir.
- Okuma, geçmiş kaynakları değiştirmez ve dış siteye istek atmaz. Yeni MCP aracı yoktur. Yerel eşleme ve mevcut yetkiler geçerlidir.

## Kabul ve tekrar
`.github/workflows/stock-history.yml`: gerçek derlenmiş Masa ile yerel geçici SQLite/HTTP; TR/EN × 390/1280 × açık/koyu. Sabit temel ve adayda 72 eylem çifti, 144 PNG, 16 video gerekir. Doğru günler/özet, kaynak değişmezliği, odak, kontrast, geometri, her görüntüde gerçek fark ve tam video çözme doğrulanır. Bir tarayıcı çalışmadan geçmiş sayılamaz. Diğer CI kapıları aynen kalır.
