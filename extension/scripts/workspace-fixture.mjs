import assert from "node:assert/strict";import path from "node:path";import {createRequire} from "node:module";import {createHash} from "node:crypto";
const {DatabaseSync}=createRequire(import.meta.url)("node:sqlite");
export const hash=b=>createHash("sha256").update(b).digest("hex");
export const ids=Array.from({length:5},(_,i)=>"rcp_00000000-0000-4000-8000-"+String(i+1).padStart(12,"0"));
ids[1]="old-violet-source";ids[4]="old-ochre-join";
export const publicIds=ids.map(id=>{if(id.startsWith("rcp_"))return id;const h=hash("hasat/workspace:id:v2:recipe"+String.fromCharCode(0)+id);return "rcp_"+h.slice(0,8)+"-"+h.slice(8,12)+"-4"+h.slice(13,16)+"-8"+h.slice(17,20)+"-"+h.slice(20,32)});
export const reviewText="Seramik kupa vitrinde sunulur · 2 件";
export const runId=n=>{const h=hash("hasat/workspace/daemon-run/v2:"+n);return h.slice(0,8)+"-"+h.slice(8,12)+"-4"+h.slice(13,16)+"-8"+h.slice(17,20)+"-"+h.slice(20,32)};
export const url="https://catalog.example.invalid/products",time=n=>Date.UTC(2026,0,1)+n*60000;
export const cols=["sku","price","currency","available","note","link"];
export const rows=(n,panel=false)=>Array.from({length:n%6},(_,i)=>({sku:i===0?(panel?"CAT-":"SKU-")+n:i===1?String(n):n,price:i===1?"19.90":n/2,currency:"TRY",available:i%2===0,note:i===0&&n===3?reviewText:i===0?'İstanbul "kupa"\nürün notu':i===1?"":null,link:url+"/"+n}));
const esc=v=>{const s=v==null?"":String(v);return /[",\r\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s};
export const csv=(n,panel=false)=>"\ufeff"+[cols,...rows(n,panel).map(r=>cols.map(c=>r[c]))].map(line=>line.map(esc).join(",")).join("\r\n");
export const panelData=Array.from({length:10},(_,i)=>({meta:{id:i+1,name:"Panel "+(i+1),kind:"list",url,createdAt:time(41+i),ms:120+i,columns:cols,rowCount:rows(i+1,true).length,status:"completed",...(i===1?{recipe:{mode:"json",start:{urls:[url]},options:{maxItems:100}}}:{})},rows:rows(i+1,true)}));
export const sourceCount={recipes:5,runs:10,rows:25};
export const summary=(r,n,c=0)=>({recipes:5,runs:20,rows:50,newRecipes:r,newRuns:n,conflicts:c});
function database(h){return new DatabaseSync(path.join(h,"hasat.db"),{readOnly:true})}
export function state(h){const db=database(h);try{return hash(JSON.stringify(["SELECT * FROM recipes ORDER BY id","SELECT * FROM runs ORDER BY id","SELECT * FROM rows ORDER BY run_id,idx"].map(q=>db.prepare(q).all())))}finally{db.close()}}
export function counts(h){const db=database(h);try{return Object.fromEntries(["recipes","runs","rows"].map(k=>[k,db.prepare("SELECT count(*) n FROM "+k).get().n]))}finally{db.close()}}
export const empty={recipes:0,runs:0,rows:0};
export async function seed(d,h){
 for(const [i,id] of ids.entries()){const r={id,name:i===1||i===2?"Katalog İstanbul":"Catalog "+(i+1),mode:"json",key:"sku",start:{urls:[url]},options:{maxItems:100},sinks:["not_disclosed"],schedule:{enabled:false,cron:"0 8 * * *"}};
 if(i===3){r.start={};r.urlsFrom={recipeId:ids[0],column:"link"}}if(i===4){r.mode="join";r.start={};r.base={recipeId:ids[1]};r.join=[{recipeId:ids[2],on:{sku:"sku"},columns:["price","currency"]}]}await d.api("save_recipe",r);}
 const db=new DatabaseSync(path.join(h,"hasat.db"));try{db.exec("BEGIN");const ins=db.prepare("INSERT INTO runs(id,recipe_id,status,browser,row_count,started_at,finished_at,spec) VALUES(?,?,'completed','none',?,?,?,?)"),row=db.prepare("INSERT INTO rows(run_id,idx,data) VALUES(?,?,?)");for(let n=1;n<=10;n++){ins.run(String(n),ids[Math.floor((n-1)/2)],rows(n).length,time(n),time(n)+1400,JSON.stringify({scheduled:true,stock_source:"v1:"+"a".repeat(64),mode:"json",url}));rows(n).forEach((item,i)=>row.run(String(n),i,JSON.stringify(item)));}
 db.exec("COMMIT");}finally{db.close()}
}
export function verifyArchive(file){
 const e=JSON.parse(file);assert.deepEqual(Object.keys(e),["kind","version","data","digest"]);assert.equal(e.version,2);assert.equal(e.digest,hash(JSON.stringify(e.data)));assert.equal(e.data.recipes.length,5);assert.equal(e.data.runs.length,10);assert.deepEqual(e.data.recipes.map(r=>r.id),[...publicIds].sort());assert.equal(e.data.aliases.length,2);for(const [i,id] of ids.entries()){if(id===publicIds[i])continue;assert.ok(!file.includes(id));assert.deepEqual(e.data.aliases.find(a=>a.target===publicIds[i]),{kind:"recipe",fingerprint:hash("hasat/workspace:id:v2:recipe"+String.fromCharCode(0)+id),target:publicIds[i]});}const recipes=publicIds.map(id=>e.data.recipes.find(r=>r.id===id));assert.deepEqual(e.data.panels,panelData);
 assert.doesNotMatch(file,/not_disclosed|stock_source|schedule|sinks|token|cookie|password|@|Bearer/iu);assert.deepEqual(recipes[3].urlsFrom,{recipeId:publicIds[0],column:"link"});assert.deepEqual(recipes[4].base,{recipeId:publicIds[1]});assert.deepEqual(recipes[4].join,[{recipeId:publicIds[2],on:{sku:"sku"},columns:["price","currency"]}]);assert.equal(recipes[1].name,recipes[2].name);
 for(let n=1;n<=10;n++){const h=e.data.runs.find(x=>x.id===String(n));assert.deepEqual(h,{id:String(n),recipe_id:publicIds[Math.floor((n-1)/2)],started_at:time(n),finished_at:time(n)+1400,rows:rows(n)});}
}
export function verifyTarget(h){
 const db=database(h);try{assert.deepEqual(counts(h),sourceCount);
 for(let n=1;n<=10;n++){const id=runId(n),r=db.prepare("SELECT * FROM runs WHERE id=?").get(id);assert.equal(r.recipe_id,publicIds[Math.floor((n-1)/2)]);assert.equal(r.started_at,time(n));assert.equal(r.finished_at,time(n)+1400);assert.equal(r.row_count,rows(n).length);assert.equal(r.status,"completed");assert.equal(r.browser,"imported");assert.deepEqual(JSON.parse(r.spec),{imported_workspace:true,source_id:String(n)});
 const rs=db.prepare("SELECT idx,data FROM rows WHERE run_id=? ORDER BY idx").all(id);assert.deepEqual(rs.map(x=>x.idx),rows(n).map((_,i)=>i));assert.deepEqual(rs.map(x=>JSON.parse(x.data)),rows(n));}
 const rr=publicIds.map(id=>JSON.parse(db.prepare("SELECT data FROM recipes WHERE id=?").get(id).data));assert.deepEqual(rr.map(x=>x.id),publicIds);assert.ok(rr.every(r=>!r.sinks&&!r.schedule));assert.deepEqual(rr[4].base,{recipeId:publicIds[1]});assert.deepEqual(rr[3].urlsFrom,{recipeId:publicIds[0],column:"link"});assert.deepEqual(rr[4].join,[{recipeId:publicIds[2],on:{sku:"sku"},columns:["price","currency"]}]);
 }finally{db.close()}
}
export function conflictFile(s){const p=JSON.parse(s);p.data.recipes.find(r=>r.id===publicIds[0]).name="Catalog 42";p.digest=hash(JSON.stringify(p.data));return JSON.stringify(p);}
