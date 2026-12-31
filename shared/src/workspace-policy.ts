import {publicDistricts} from "./workspace-districts";
import {parsePath} from "./jsonpath";
/** V2 positive public-catalog policy. Unknown text is not treated as safe just because no PII pattern matched.
 * Stored spelling (including case, Unicode, whitespace and empty cells) is never normalized or rewritten.
 * This module has no I/O; run it in the browser before sending panel data to the paired loopback API. */
const words=new Set(("catalog catalogues catalogues catalogue katalog kataloglar list liste lists tablo table feed source kaynak data veri local yerel public açık demo test sample örnek workspace namespace ns cmp src ref ilişkiler dataset datasets records record results result kayıt kayıtlar table çalışma alan geliştirme demo depolar feed fiyatlı taban kaynaklar birleştirme birleştirilmiş geçmiş kayıt kimlik koşular koşusu zamanlı paketi paketi günlükler günleri fixtures fixture synthetic sentetik example deneme denetim aktarım kaynaklı v1 v2 db panel sqlite idb ws rcp rec src api key feed chain variant inventory sub base input output goods batch item sku ürün ürünler urun product products goods item items örnekler stok stock stocks stockroom inventory available unavailable mevcut doğrudan tükenmiş var yok açık kapalı erişilebilir satış satışta tükendi in out pre order in_stock out_of_stock instock outofstock " +
"reçete tarif recipe join eşleştir eşleşme birleştir ilişki link links bağlantı URL fiyat fiyatı fiyatlar price prices fiyatlandırma cost costs net brüt gross amount tutar stoklar currency para birimi TL TRY USD EUR GBP miktar quantity count sayı adet numara kod sku id fiyatı ürünün " +
"daily haftalık weekly günlük monthly aylık zaman history geçmişi geçmiş gün güncel değerler value summary özet raw ham details detay detaylar ayrıntı listesi snapshot anlık for of with ve ile iletmeden hedef target base temel ana anahtar birincil ikincil secondary primary birleşik kaynakları " +
"istanbul ankara izmir bursa antalya adana konya trabzon mersin eskişehir türkiye turkiye paris berlin london münchen münich café çay kahve fincan kupa ürün not notu note notes satır satırı line new yeni eski boş empty normal özel special first second ilk ikinci üçüncü north south kuzey güney doğu batı şube region şehir market mağaza raf depo merkez small large medium küçük büyük orta boy size renk color yeşil kırmızı mavi siyah beyaz sarı pembe lacivert blue red green white black taş metal ahşap gümüş altın fresh fresh food gıda süt ekmek elma armut muz meyve sebze organik gram kg cm paket box kutu kalem defter kitap book books shoes ayakkabı bot pamuk cotton wool yün gözlem standart seri varyant model export import panel daemon masa service servis koşu run runs history panelden kaydı profil paket zincir seri eş test kullanıma hazır grup groups group set veri sipariş etiket etiketli kalite QA CSV JSON A B C D E F G seri Alfa Beta Gamma Delta Alfa beta temel kaynak x y z ve or").toLocaleLowerCase("tr").split(/\s+/));
export function catalogWords(s:unknown,allowBlank=false){if(typeof s!=="string"||s.length>240)return false;if(s==="")return allowBlank;
 if(!/^[\p{L}\p{M}\p{N}\s'"“”‘’.,()\/_\-:×]+$/u.test(s)||/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(s))return false;
 if((s.match(/\p{N}/gu)??[]).length>6)return false;
 const tokens=s.normalize("NFC").split(/[\s'"“”‘’.,()\/_\-:×]+/u).filter(Boolean);return !!tokens.length&&tokens.every(t=>/^\d{1,6}$/.test(t)||words.has(t.toLocaleLowerCase("tr"))||words.has(t.toLowerCase()));}
const pathSegments=new Set(["data","products","items","catalog","catalogue","rows","records","result","results","entries","list","lists","feed","inventory","prices","variants","nodes","edges","collection","collections","catalogs"]);
export function catalogPath(x:unknown):boolean {
 if(typeof x!=="string"||!x.length||x.length>100||!/^[\p{L}\p{M}\d_.$\[\]'"]+$/u.test(x))return false;
 try {const steps=parsePath(x);return steps.length<=8&&steps.every(p=>typeof p==="number"?Number.isSafeInteger(p)&&p>=0&&p<=999:typeof p==="string"&&(pathSegments.has(p)||publicField(p)));}catch{return false;}
}
export function catalogId(x:unknown){return typeof x==="string"&&x.length<=100&&(/^(?:rcp_)?[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(x)||/^[A-Za-z0-9_-]+$/.test(x)&&catalogWords(x));}

/** A review candidate is NOT approved content. Unknown prose is never portable by default.
 * Eligible novel words need positive catalogue context and explicit selection-specific review;
 * contact, private or credential-like material is not reviewable. No universal PII classifier. */
const fold=(v:string)=>v.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase().replace(/ı/g,"i");
const contextRoot=/^(?:catalog|katalog|urun|product|goods|stok|stock|envanter|inventory|fiyat|price|tarif|recipe|pazar|market|magaza|veri|data|liste|list|siparis|kategori|category|koleksiyon|collection|varyant|variant|tasarim|design|agirlik|weight|hacim|volume|gramaj|ebat|olcu|measurement|adet|paket|pack|malzeme|material|seri(?:si)?|ev(?:i|ler|de)?|home|mutfak|kitchen|sofra|masa|mobilya|furniture|dekor|decor|bahce|garden|banyo|bath|salon|tekstil|textile|kumas|fabric|pamuk|cotton|seramik|ceramic|porselen|porcelain|ahsap|wood|celik|steel|metal|cam|glass|plastik|plastic|deri|kece|kagit|paper|bambu|bamboo|tas|granite|mermer|mermer|bakir|copper|dokum|dokuma|yemek|meal|tabak|plate|kase|bowl|bardak|glass|fincan|cup|mug|kupa|kahve|coffee|cay|teapot|sise|bottle|kavanoz|jar|tepsi|tray|tava|pan|tencere|pot|saklama|storage|havlu|towel|yastik|pillow|lamba|lamp|catal|fork|kasik|spoon|bicak|knife|caydanlik|demlik|dolap|cupboard)/;
const strongContext=(s:string)=>s.split(/[^a-z]+/).some(t=>contextRoot.test(t));
const publicAdjective=/^(?:standart|klasik|modern|geleneksel|sade|minimal|retro|vintage|dogal|dekoratif|katlanabilir|manyetik|ithal|zirhli|sicak|soguk|renkli|desenli|yeni|premium|ekonomik|yazlik|kislik|yaz|kis|firsat|gunun|aylik|dilim|farkli|tasarim|yemek|kahvalti|demleme|pisirme|el.?yapimi|durable|classic|modern|household|ceramic|small|large|decorative|petit|grand|blanc|noir|rouge|vert|bleu|nouveau|alt|neu|klein|gross)$/u;
function suspicious(s:string){
 const f=fold(s);
 return /(?:[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]|[@=+%\\<>]|:\/\/|www\.|(?:[a-z0-9-]+\.)+(?:com|org|net|io|tr)\b)/iu.test(s)||
 /(telefon|phone|mobile|cep\s*tel|eposta|e\s*mail|e\s*posta|contact|iletisim|adres|address|cadde|sokak|mahalle|passport|pasaport|dogum|birthday|birth|musteri|customer|patient|hasta|owner|sahibi|isim\s*soy|ad\s*soy|soyad|firstname|lastname|adresi|tckn|kimlik|social\s*security|ssn|iban|credit.?card|kart.?num|token|password|parola|sifre|secret|bearer|basic\s+auth|authorization|cookie|session|credential|api.?key|private|gizli|personel|employee|hasta)/u.test(f)||
 /(?:\d[\s.,/()_\-]*){7,}/u.test(f)||/[\p{L}\p{N}]{30,}/u.test(s)||/[\p{Ll}\p{Lu}]{3,}\d+[\p{Ll}\p{Lu}]{3,}/u.test(s)||
 /\b(?:mr|mrs|ms|dr|bay|bayan|sayin)\.?\s+\p{L}/iu.test(f);
}
// Public regions/provinces are a closed product choice (not a geocoder). Never infer that
// an unknown capitalized token is a place. A city label alone does not make private prose eligible.
const locations=new Set(("marmara ege karadeniz akdeniz anadolu trakya kapadokya rumeli adalar " +
 "adana adiyaman afyonkarahisar agri aksaray amasya ankara antalya ardahan artvin aydin balikesir bartin batman bayburt bilecik bingol bitlis bolu burdur bursa canakkale cankiri corum denizli diyarbakir duzce edirne elazig erzincan erzurum eskisehir gaziantep giresun gumushane hakkari hatay igdir isparta istanbul izmir kahramanmaras karabuk karaman kars kastamonu kayseri kirikkale kirklareli kirsehir kilis kocaeli konya kutahya malatya manisa mardin mersin mugla mus nevsehir nigde ordu osmaniye rize sakarya samsun siirt sinop sivas sanliurfa sirnak tekirdag tokat trabzon tunceli usak van yalova yozgat zonguldak").split(" "));
const geo=(w:string)=>locations.has(w)||["da","de","ta","te","dan","den","tan","ten","daki","deki"].some(s=>w.endsWith(s)&&locations.has(w.slice(0,-s.length)));
const placeWord=/^(?:ic|orta|dogu|bati|kuzey|guney|guneydogu|kuzeydogu|yores(?:el|i|inde)?|yer(?:el|li)|bolge(?:sel|si|sinde|de)?|sehir(?:de|lerde)?|ilce(?:si|de)?|il|iller|yurtici|magaza(?:si|da)?|saha(?:si|da)?|kayit(?:ta|lar|lari)?|satir(?:i|da)?|etiket(?:i|li)?|not(?:u|lar|larinda)?|ornek(?:tir|leri|leme)?|aciklama(?:si)?|goster(?:ir|imi)?|miktar(?:i)?|tek|cift|say[iu](?:si|lar|sal)?|adet(?:i)?|locale|area|region|regional|district|city|label|annotation|sheet|daki|deki|nda|nde|dan|den|da|de)$/;
const qtyWord=/^(?:(?:tek|bir|iki|uc|dort|bes|alti|yedi|sekiz|dokuz|on|cok|cift)(?:li|lu|li[kğ]|lu[kğ])?|birli|ikili|uclu|dortlu|besli|altili|yedili|sekizli|dokuzlu|onlu|coklu|ciftli|tekli|double|triple|single|pair|duo|trio|multi)$/;
const setNoun=/^(?:set(?:i|ler|leri)?|takim(?:i|lar|lari)?|koleksiyon(?:u)?|paket(?:i|ler|leri)?|seri(?:si)?|demet(?:i)?|kutu(?:su)?|parca(?:li|si)?|grup|grubu)$/;
// Interpret a bounded East-Asian quantity, not arbitrary Han prose or long digit sequences.
// Source bytes are preserved; normalization is only for deciding whether review is possible.
const hanUnit="(?:个|個|件|枚|本|只|盒|箱|包|组|組|套|瓶|袋|张|張|台|臺|米|克|升|斤|寸)";
const cnDigit="[一二三四五六七八九两兩]";
const hanQuantity=new RegExp("^(?:(?:[零〇]|"+cnDigit+"|"+cnDigit+"?十"+cnDigit+"?|"+cnDigit+"百(?:[零〇]"+cnDigit+"|"+cnDigit+"十"+cnDigit+"?)?)"+hanUnit+"?|"+hanUnit+")$","u");
export function catalogPublicText(s:unknown,blank=false,role:"title"|"note"="title"):boolean{
 if(typeof s!=="string"||suspicious(s))return false;if(catalogWords(s,blank))return true;if(s.length>200||!s.length)return false;
 if(!/^[\p{L}\p{M}\p{N}\s'"“”‘’.,()/_\-:;!×·–—]+$/u.test(s))return false;
 const matches=[...s.matchAll(/\p{L}[\p{L}\p{M}]*/gu)],tokens=matches.map(m=>m[0]),folded=tokens.map(fold);
 // A single product variant symbol is meaningful only inside an already scoped public
 // note. Preserve its exact bytes (even combining marks); never infer an arbitrary name.
 if(/(?:^|[^\p{L}])\p{L}\p{M}{0,2}\s*\.\s*\p{L}\p{M}{0,2}\s*\./u.test(s))return false;
 const labels=matches.map(m=>{
  if(role!=="note"||!/^\p{L}\p{M}{0,2}$/u.test(m[0]))return false;
  const left=s.slice(0,m.index).trimEnd(),right=s.slice(m.index!+m[0].length).trimStart();
  return [['"','"'],["'","'"],["“","”"],["‘","’"]].some(([a,b])=>left.endsWith(a)&&right.startsWith(b)) ||
    /(?:^|[^\p{L}])(?:varyant|variant|grade|tip|type|boyut|beden|size|seri|series)\s*[:–—-]?$/iu.test(left);
 });
 if(!tokens.length||tokens.length>32||tokens.some((w,i)=>w.length>20||/\p{Script=Han}/u.test(w)&&!hanQuantity.test(w)&&!labels[i]))return false;
 const regional=role==="note"&&folded.some(geo),product=strongContext(fold(s)),packTitle=folded.some(x=>qtyWord.test(x))&&folded.some(x=>setNoun.test(x));
 if(!product&&!packTitle&&!regional)return false;
 // Accept a district only together with its actual parent province in this label. Match
 // multiword district names as complete phrases; do not infer localities from personal names.
 const places=new Set<string>(),phrase=" "+folded.join(" ")+" ";
 if(regional)for(const province of folded){const districts=Object.hasOwn(publicDistricts,province)?publicDistricts[province]:undefined;if(!districts)continue;
  for(const district of districts)if(phrase.includes(" "+district+" "))for(const word of district.split(" "))places.add(word);
 }
 for(let i=0;i<tokens.length;i++){
  const w=tokens[i],f=folded[i];
  const known=labels[i]||catalogWords(w)||strongContext(f)||publicAdjective.test(f)||qtyWord.test(f)||setNoun.test(f)||hanQuantity.test(w)||(regional&&(geo(f)||placeWord.test(f)||places.has(f)));
  if(!known&&(/^\p{Lu}\p{Ll}{2}/u.test(w)||(!product&&!packTitle)))return false;
 }
 return true;
}
/** Legacy application slugs may be projected to inert IDs; never transmit an unknown original slug. */
export function legacyCatalogId(x:unknown):x is string{
 return typeof x==="string"&&(catalogId(x)||x.length<=72&&/^[A-Za-z0-9_-]{1,72}$/.test(x)&&!suspicious(x)&&x.split(/[-_]/).every(t=>t.length<=20)&&!/^[A-Z\d]{16,}$/u.test(x));
}
export function catalogUrl(x:unknown){if(typeof x!=="string"||x.length>360||/[#?%@\\\s]/.test(x)||/(^|\/)\.{1,2}(\/|$)/.test(x))return false;try{const u=new URL(x);if(u.protocol!=="https:"||u.username||u.password||u.port)return false;
 const allowed=["dummyjson.com","fakestoreapi.com","trendyol.com","www.trendyol.com","books.toscrape.com","example.com","example.org"];const h=u.hostname.split(".");
 if(!allowed.includes(u.hostname)&&!(h.at(-1)==="invalid"&&h.slice(0,-1).every(l=>l==="example"||catalogWords(l))))return false;
 const lex=new Set(["api","v1","v2","v3","v4","index","html","json","csv","catalogue","page","public","demo","products","items","feed","datasets","data","shop","product","products","collection","category","assets","example","index","p","q"]);
 return u.pathname.split(/[/._-]/).filter(Boolean).every(p=>lex.has(p.toLowerCase())||catalogWords(p)||/^P?\d{1,6}$/i.test(p));}catch{return false;}}
const idCols=new Set(["id","sku","product_id","ürün_kodu","ürün_id","code","model_no"]);
const numCols=new Set(["price","net_amount","price_net","net_price","net","amount","total","quantity","qty","stock","rating","count","stok_adedi","fiyat","net_tutar","tutar"]);
const boolCols=new Set(["in_stock","available","stokta","active","stok","is_available"]);
const noteCols=new Set(["product","name","product_name","title","label","category","variant","variant_name","city","region","note","notes","description","comment","ürün","ürün_adı","ürün_notu","not","notlar","şehir","renk","boyut"]);
const linkCols=new Set(["link","url","product_url","_source_url"]);
export const publicField=(k:unknown)=>typeof k==="string"&&(idCols.has(k)||numCols.has(k)||boolCols.has(k)||noteCols.has(k)||linkCols.has(k)||["currency","availability","status","stock_status"].includes(k));
export function catalogCell(k:string,v:unknown):boolean{if(!publicField(k))return false;if(v===null||v==="")return true;if(idCols.has(k))return typeof v==="number"?Number.isSafeInteger(v)&&v>=0&&v<=9_999_999:typeof v==="string"&&(/^(?:[A-Z]{1,8}[-_])?\d{1,7}$/.test(v)||catalogWords(v));if(k==="stock" && typeof v==="boolean")return true;if(numCols.has(k))return typeof v==="number"&&Number.isFinite(v)&&Math.abs(v)<=99_999_999||typeof v==="string"&&/^-?\d{1,7}(?:[.,]\d{1,6})?$/.test(v);if(boolCols.has(k))return typeof v==="boolean";if(noteCols.has(k))return catalogPublicText(v,true,"note");if(k==="availability"||k==="status"||k==="stock_status")return catalogWords(v,true);if(linkCols.has(k))return catalogUrl(v);return typeof v==="string"&&/^(TRY|USD|EUR|GBP|CAD|AUD|JPY|CHF|SEK|NOK|PLN)$/.test(v)}
export function catalogRow(x:unknown){return !!x&&typeof x==="object"&&!Array.isArray(x)&&Object.entries(x).length<=60&&Object.entries(x).length>0&&Object.entries(x).every(([k,v])=>catalogCell(k,v));}

const object=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==="object"&&!Array.isArray(x);
const int=(x:unknown,lo:number,hi:number)=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=lo&&x<=hi;
const only=(x:Record<string,unknown>,keys:string[])=>Object.keys(x).every(k=>keys.includes(k));
/** Panel drafts are optional and only noninteractive, explicitly understood draft shapes are portable. */
function draft(x:unknown):boolean{
 if(!object(x)||!only(x,["mode","start","options","json","requiresSession","respectRobots","cleaning","key","browser","candidate","pagination","urlsFrom","base","join"]))return false;
 if(!["list","json","shopify","join"].includes(x.mode as string))return false;
 if(x.start!==undefined&&(!object(x.start)||!only(x.start,["urls"])||x.start.urls!==undefined&&(!Array.isArray(x.start.urls)||x.start.urls.length>20||!x.start.urls.every(catalogUrl))))return false;
 if(x.options!==undefined&&(!object(x.options)||!only(x.options,["maxItems","delayMs","jitterPct","timeoutMs","concurrency"])||!Object.values(x.options).every(v=>int(v,0,1000000))))return false;
 if(x.json!==undefined&&(!object(x.json)||!only(x.json,["itemsPath","retries"])||x.json.itemsPath!==undefined&&!catalogPath(x.json.itemsPath)||x.json.retries!==undefined&&!int(x.json.retries,0,5)))return false;
 if(x.cleaning!==undefined && x.cleaning!==false || x.requiresSession!==undefined && x.requiresSession!==false || x.respectRobots!==undefined&&x.respectRobots!==true)return false;
 if(x.key!==undefined&&!publicField(x.key)||x.browser!==undefined&&!["auto","chrome","headless"].includes(x.browser as string)||x.candidate!==undefined&&!int(x.candidate,0,50))return false;
 if(x.pagination!==undefined&&(!object(x.pagination)||!only(x.pagination,["method","maxPages"])||!["none","auto","scroll"].includes(x.pagination.method as string)||x.pagination.maxPages!==undefined&&!int(x.pagination.maxPages,1,200)))return false;
 if(x.urlsFrom!==undefined&&(!object(x.urlsFrom)||!only(x.urlsFrom,["recipeId","column"])||!legacyCatalogId(x.urlsFrom.recipeId)||x.urlsFrom.column!==undefined&&!linkCols.has(x.urlsFrom.column as string)))return false;
 if(x.base!==undefined&&(!object(x.base)||!only(x.base,["recipeId"])||!legacyCatalogId(x.base.recipeId)))return false;
 if(x.join!==undefined&&(!Array.isArray(x.join)||x.join.length>10||!x.join.every(j=>object(j)&&only(j,["recipeId","on","columns"])&&legacyCatalogId(j.recipeId)&&object(j.on)&&Object.entries(j.on).every(([k,v])=>publicField(k)&&publicField(v))&&(j.columns===undefined||Array.isArray(j.columns)&&j.columns.every(publicField)))))return false;
 return true;
}
export function catalogPanel(x:unknown):boolean{
 if(!object(x)||!only(x,["meta","rows"])||!object(x.meta)||!Array.isArray(x.rows)||x.rows.length>5000)return false;
 const m=x.meta;if(!only(m,["id","name","url","kind","createdAt","columns","rowCount","status","ms","recipe"])||!int(m.id,1,2147483647)||!catalogPublicText(m.name)||!catalogUrl(m.url)||!["list","json","shopify","join","table","catalog","panel"].includes(m.kind as string)||!int(m.createdAt,946684800000,4102444800000)||m.status!=="completed"||m.rowCount!==x.rows.length||m.ms!==undefined&&!int(m.ms,0,86_400_000))return false;
 return Array.isArray(m.columns)&&m.columns.length<=60&&new Set(m.columns).size===m.columns.length&&m.columns.every(publicField)&&x.rows.every(r=>catalogRow(r)&&Object.keys(r).every(k=>(m.columns as string[]).includes(k)))&&(m.recipe===undefined||draft(m.recipe));
}
export const catalogNoteField=(k:string)=>noteCols.has(k);
