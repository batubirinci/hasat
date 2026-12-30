import {stockSource} from "./stock_source";
import type {DatabaseSync} from "node:sqlite";
import type {ProductKey, StockHistory} from "@hasat/shared";

const DAY=86_400_000, IN=1, OUT=2, INVALID=4;
const statusKeys=new Set(["availability","stock","stock_status","in_stock","stok","stok_durumu","stokta","available","available_for_sale"]);
const quantityKeys=new Set(["inventory_quantity","stock_quantity","stok_adedi"]);
function stock(row: Record<string,unknown>): number {
  if ((Object.hasOwn(row,"_status") && row._status!=="ok") || row._error || row._warning) return INVALID;
  let flags=0;
  for (const [raw,value] of Object.entries(row)) {
    const field=raw.toLowerCase().replace(/[ -]+/g,"_");
    if(quantityKeys.has(field)){
      const q=typeof value==="number"?value:typeof value==="string"&&/^\d+$/.test(value.trim())?Number(value):NaN;
      flags|=Number.isSafeInteger(q)&&q>=0?(q===0?OUT:IN):INVALID;
    } else if(statusKeys.has(field)) {
      const v=typeof value==="string"?value.toLocaleLowerCase("tr").replaceAll("ı","i").trim().replace(/^https?:\/\/schema\.org\//,"").replace(/[_-]/g," "):value;
      flags|=v===true||["in stock","instock","stokta","var","available","true"].includes(v as string)?IN:
        v===false||["out of stock","outofstock","stokta yok","yok","unavailable","false","tükendi"].includes(v as string)?OUT:INVALID;
    }
  }
  return flags||INVALID;
}
function productKey(x:unknown):x is ProductKey {
  return typeof x==="number"?Number.isSafeInteger(x):typeof x==="string"&&x.trim().length>0&&x.length<=256;
}

/** One read transaction, no changes to source tables. Abort a large/inconsistent read, never silently truncate coverage.
 * Include completed scheduled runs only; an absent row is not an explicit sold-out observation. */
export function stockHistory(db:DatabaseSync,id:string,product:ProductKey|null,now=Date.now()):StockHistory {
  const first=Math.floor(now/DAY)*DAY-29*DAY;
  const products=new Set<ProductKey>(), runsPerDay=Array<number>(30).fill(0), states=Array<number>(30).fill(0);
  let count=0, bytes=0;
  db.exec("BEGIN");
  try{
    const recipe=db.prepare("SELECT data FROM recipes WHERE id=?").get(id);
    const snapshot=recipe&&JSON.parse(String(recipe.data));
    const key=snapshot?.key,scope=stockSource(snapshot);
    if(typeof key!=="string"||!key.trim())throw Error("Recipe has no product key");
    const runs=db.prepare(`SELECT id,finished_at,row_count,stop_reason,error,json_extract(spec,'$.stock_source') AS scope FROM runs WHERE recipe_id=? AND status='completed'
      AND finished_at BETWEEN ? AND ? AND json_type(spec,'$.scheduled')='true' LIMIT 2001`).all(id,first,now);
    if(runs.length>2000)throw Error("Stock history read limit");
    const select=db.prepare("SELECT CASE WHEN length(CAST(data AS BLOB))<=33554432 THEN data END AS data FROM rows WHERE run_id=? ORDER BY idx");
    for(const run of runs){
      if(!scope || run.scope!==scope || run.stop_reason!==null || run.error!==null)continue;
      const expected=Number(run.row_count),day=Math.floor((Number(run.finished_at)-first)/DAY);
      if(!Number.isSafeInteger(expected)||expected<0||expected>50000-count)throw Error("Stock history read limit");
      runsPerDay[day]++;
      let actual=0;
      for(const rec of select.iterate(run.id)){
        if(typeof rec.data!=="string")throw Error("Stock history read limit");
        const data=rec.data;
        if(++actual>expected||(bytes+=Buffer.byteLength(data))>32*1024*1024)throw Error("Stock history read limit");
        const row=JSON.parse(data);
        if(!row||typeof row!=="object"||Array.isArray(row)||!Object.hasOwn(row,key))continue;
        const pk=row[key];
        if(!productKey(pk))continue;
        products.add(pk);
        if(products.size>1000)throw Error("Stock history read limit");
        if(pk===product)states[day]|=stock(row);
      }
      if(actual!==expected)throw Error("Incomplete stock history");
      count+=actual;
    }
    if(product!==null&&!products.has(product))throw Error("Product not in observation window");
    db.exec("COMMIT");
  }catch(e){db.exec("ROLLBACK");throw e;}
  const days:StockHistory["days"]=states.map((f,i)=>({
    date:new Date(first+i*DAY).toISOString().slice(0,10),
    state:f===IN?"in":f===OUT?"out":"unknown",
    reason:f===IN||f===OUT?"observed":(f&(IN|OUT))===(IN|OUT)?"conflict":f?"unreadable":runsPerDay[i]?"missing":"no-run",
  }));
  const inside=days.filter(d=>d.state==="in").length,out=days.filter(d=>d.state==="out").length;
  return {products:[...products].sort((a,b)=>typeof a!==typeof b?(typeof a==="number"?-1:1):a<b?-1:a>b?1:0),
    days:product===null?[]:days,summary:{in:inside,out,unknown:30-inside-out,observed:inside+out}};
}
