# Ekran metni: seçimi açıklayın, talimatı tekrarlamayın

Kullanıcı, aracı açınca ne yapacağını ve hangi çıktıyı alacağını görebilmeli. Örneğin liste seçiminden önce “Bir öğe seçin; Hasat listeyi ve alanlarını bulur.” görünür. Seçim başladığında aynı talimat iki kez yazılmaz: onun yerini “Sayfadaki bir liste öğesine tıklayın. Esc: iptal.” alır. İptal düğmesi, iptal sonucu ve yeniden deneme görünür kalır.

- Sayfalar, İletişim, Metin, Shopify, Maps ve Görseller: ilk adımda yalnız o araca özgü çıktı veya gerekli girdiyi anlat. Özellikle alt sayfa kapsamını, içe aktarmaya hazır CSV’yi, açık sekme şartını ve indirme/tablo ayrımını kaybetme.
- Masa: kayıt yoksa yan panelden nasıl başlanacağı; tarif yoksa bir çalıştırmadan sonra hangi düğmenin kullanılacağı gösterilir. Servisin eşleşmemesi, filtreye uyan kayıt bulunmaması ve gerçekten boş olması ayrı durumlardır.
- Ad, fiyat, alan adı ve diğer **kullanıcı verileri** açıklama değildir. Gizlenmez. Sonuç önizlemesindeki sütun düğmelerinin tümüne ve yatay tablonun son sütununa ulaşılabilmelidir.

## Faz kanıtı

[Ölçüm sözleşmesi](../../extension/scripts/ux-wave2-contract.json) 10 metni Türkçe ve İngilizce kapsar. [Gerçek eklenti testi](../../extension/scripts/ux-wave2-frames.mjs), sabit önceki sürümle aynı yapay katalogda ve boş yerel veri deposunda aynı adımları çalıştırır; Masa’nın tarif ekranı gerçek geçici yerel servisle eşleşir. Tarayıcı profili, servis dizini ve bağlantı bilgileri yalnız teste aittir.

[CI](../../.github/workflows/ux-wave2.yml) her karşılaştırma için gerçek önce/sonra ekranlarını, eylem kayıtlarını, kelime ve sarılmış satır sayısını ve görünürlük kontrollerini kaydeder. Etkili metin kontrastı, üst yüzeylerin rengi ve saydamlığıyla hesaplanır. Dört kaynak sütun ile bunlardan türetilen üç tutarın sırası ve her sütun etiketine klavyeyle erişim ayrıca sınanır. Dar/koyu ve geniş/açık panel ile iki masaüstü boyutu ölçülür. Bir ekranın geçmesi tüm ürünün, desteklenmeyen boyutların veya gerçek kullanıcıların daha hızlı çalıştığının kanıtı değildir. Sonuç ancak ilgili commit’in manifesti `complete` ve kontrolleri yeşil olduğunda doğrulanmış sayılır.
