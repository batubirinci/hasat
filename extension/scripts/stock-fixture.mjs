import assert from "node:assert/strict";import path from "node:path";import {createRequire} from "node:module";import {createHash} from "node:crypto";
const {DatabaseSync}=createRequire(import.meta.url)("node:sqlite");
export const DAY=86400000,id="h08-fixture",name="Stock observations",product="A-100";
export function reference(first){assert.ok(Number.isSafeInteger(first)&&first%DAY===0);return Array.from({length:30},(_,i)=>({date:new Date(first+i*DAY).toISOString().slice(0,10),state:i<16?"in":i<25?"out":"unknown"}));}
export const hash=b=>createHash("sha256").update(b).digest("hex");
export function digest(home){const db=new DatabaseSync(path.join(home,"hasat.db"),{readOnly:true});try{return hash(JSON.stringify(["SELECT * FROM recipes ORDER BY id","SELECT * FROM runs ORDER BY id","SELECT * FROM rows ORDER BY run_id,idx"].map(q=>db.prepare(q).all())));}finally{db.close()}}
export async function seed(d,home,first){
 await d.api("save_recipe",{id,name,mode:"json",key:"sku",start:{urls:["http://127.0.0.1/not-fetched"]},json:{retries:0},options:{delayMs:0,jitterPct:0,concurrency:1},browser:"headless"});
 const db=new DatabaseSync(path.join(home,"hasat.db"));try{
 db.exec("BEGIN");
 // Independent fixture encoder: only data used by a run is stable, not its schedule or display title.
 const recipe=JSON.parse(String(db.prepare("SELECT data FROM recipes WHERE id=?").get(id).data));for(const k of ["name","description","schedule","sinks"])delete recipe[k];
 const sort=x=>Array.isArray(x)?x.map(sort):x&&typeof x==="object"?Object.fromEntries(Object.keys(x).sort().map(k=>[k,sort(x[k])])):x;const marker="v1:"+hash(JSON.stringify(sort(recipe)));
 const run=db.prepare("INSERT INTO runs(id,status,browser,started_at,finished_at,spec,recipe_id,row_count) VALUES(?,?,?,?,?,?,?,?)"),row=db.prepare("INSERT INTO rows(run_id,idx,data) VALUES(?,?,?)");
 for(let i=27;i>=0;i--){const runId="r"+i,ts=first+i*DAY+60000;run.run(runId,i===25?"partial":"completed","none",ts-1000,ts,JSON.stringify({scheduled:i!==26,stock_source:marker}),i===27?"unrelated":id,2);row.run(runId,0,JSON.stringify({sku:product,availability:i<16?"InStock":"OutOfStock"}));row.run(runId,1,JSON.stringify({sku:"B-200",availability:"ambiguous"}));}
 db.exec("COMMIT");}finally{db.close()}
}
