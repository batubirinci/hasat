// Synthetic ground truth independent of the exporter; intentionally no real names or destinations.
export const plans=[
 {id:"00000001-0000-4000-a000-000000000001",name:"Buyer",fields:["SKU","Malzeme","Liste ₺"]},
 {id:"00000002-0000-4000-a000-000000000002",name:"Warehouse",fields:["SKU","Stock","Bin"]},
 {id:"00000003-0000-4000-a000-000000000003",name:"Publisher",fields:["SKU","Başlık","Renk"]},
];
export function given(n=100){return Array.from({length:n},(_,i)=>({
 SKU:"SKU-"+String(i+1).padStart(4,"0"),Malzeme:i%2?"Çelik":"Pamuk","Liste ₺":100+i,Stock:i%3!==0,Bin:i%3?"A-"+i:null,
 Başlık:i%5===0?'=literal':i%5===1?'  +literal':i%5===2?'çift "tırnak", satır\nsonu':i%5===3?"−20°C":"Ölçü "+i,
 Renk:i%2?"Kırmızı":"Yeşil",secretNote:"NEVER-DELIVER-"+i,customerPhone:"NOT-A-REAL-PHONE-"+i,
 _source_url:"SOURCE-SENTINEL-"+i,price:"ALIAS-DENIED-"+i,Price:"CASE-COLLISION-"+i,nested:{onlyInside:"NESTED_PRIVATE_"+i}
}));}
export const cols=Object.keys(given(1)[0]), forbidden=["secretNote","customerPhone","_source_url","price","Price","nested","NEVER-DELIVER-","NOT-A-REAL-PHONE-","SOURCE-SENTINEL-","ALIAS-DENIED-","CASE-COLLISION-","NESTED_PRIVATE_"];
export function oracleValue(k,i){
 switch(k){
 case "SKU":return "SKU-"+String(i+1).padStart(4,"0");
 case "Malzeme":return ["Pamuk","Çelik"][i%2];
 case "Liste ₺":return String(100+i);
 case "Stock":return i%3?"true":"false";
 case "Bin":return i%3?"A-"+i:"";
 case "Başlık":return ["'=literal","'  +literal",'çift "tırnak", satır\nsonu',"−20°C","Ölçü "+i][i%5];
 case "Renk":return ["Yeşil","Kırmızı"][i%2];
 default:throw Error("bad fixture field");}}
export function expected(keys,ix){const q=s=>s.match(/[",\r\n]/)?'"'+s.split('"').join('""')+'"':s;
 return "\uFEFF"+[keys,...ix.map(i=>keys.map(k=>oracleValue(k,i)))].map(r=>r.map(q).join(",")).join("\r\n");}
