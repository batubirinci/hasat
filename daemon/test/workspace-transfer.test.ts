import { describe,it,expect } from "vitest";
import { openStore } from "../src/store";
import { PAGE_TOOLS,type Deps } from "../src/api";
import { recipeSchema } from "../src/recipe";
import { createHash } from "node:crypto";
import { toCSV, type Recipe } from "@hasat/shared";

const ids=(i:number)=>"rcp_00000000-0000-4000-8000-"+String(i).padStart(12,"0");
const rid=(i:number)=>"00000000-0000-4000-8000-"+String(i).padStart(12,"0");
const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
function setup(count=5){
 const s=openStore(":memory:"), ids0=[];
 for(let i=1;i<=count;i++){const id=ids(i);ids0.push(id);const r=recipeSchema.parse({id,name:"Catalog "+i,mode:"json",start:{urls:["https://dummyjson.com/products"]},json:{itemsPath:"products",retries:0},key:"sku",schedule:{enabled:true,cron:"0 8 * * *"},sinks:["local_target"]}) as Recipe;
 s.saveRecipe(r);for(let j=1;j<=4;j++){const n=(i-1)*4+j,run=rid(n);
 s.createRun(run,"none",JSON.stringify({mode:"json",scheduled:true,stock_source:"v1:"+"a".repeat(64),recipe:r.name,url:r.start.urls![0]}),id);
 s.addRows(run,0,[{sku:"SKU-"+i,price:19.9,currency:"EUR",availability:"InStock"},{sku:"SKU-"+n,price:21,availability:"OutOfStock",currency:"TRY"}]);
 s.finishRun(run,"completed",null);
 }}
 return {s,ids:ids0};
}
const call=(s:ReturnType<typeof openStore>,a:any)=>{const api=(x:any)=>PAGE_TOOLS.workspace_transfer({store:s} as Deps,x) as any;if((a.action==="import"||a.action==="prepare")&&!Object.hasOwn(a,"if_generation"))a={...a,if_generation:api({action:"identity"}).generation};return api(a);};
const exported=(d:ReturnType<typeof setup>)=>call(d.s,{action:"export",recipe_ids:d.ids,history:true}).file as string;
function repack(f:string,fn:(v:any)=>void){const e=JSON.parse(f);fn(e.data);e.digest=sha(JSON.stringify(e.data));return JSON.stringify(e);}
describe("H09 explicitly selected local workspace transfer",()=>{
 it("five active source recipes and twenty histories: review is read-only, atomic import, exact CSV, no schedules/stock attestations, second import no writes",()=>{
 const d=setup(),dest=openStore(":memory:");try{const file=exported(d);expect(file).not.toMatch(/local_target|stock_source|0 8 \*|schedule|sinks/);
 const {generation,...preview}=call(dest,{action:"preview",file});expect(generation).toBe(call(dest,{action:"identity"}).generation);expect(preview).toEqual({recipes:5,runs:20,rows:40,newRecipes:5,newRuns:20,conflicts:0});expect(dest.countRuns()).toBe(0);
 expect(call(dest,{action:"import",file})).toEqual(preview);for(const id of d.ids){const r=dest.getRecipe(id)!;expect(r.schedule).toBeUndefined();expect(r.sinks).toBeUndefined();expect(d.s.getRecipe(id)?.schedule?.enabled).toBe(true);for(const run of d.s.recipeRuns(id,10)){const copy=dest.getRun(run.id)!;expect([copy.recipe_id,copy.started_at,copy.finished_at,copy.row_count]).toEqual([id,run.started_at,run.finished_at,2]);expect(copy.spec).not.toMatch(/stock_source|scheduled/);expect(toCSV(dest.columns(run.id),dest.rows(run.id))).toBe(toCSV(d.s.columns(run.id),d.s.rows(run.id)));}}
 expect(call(dest,{action:"import",file})).toEqual({...preview,newRecipes:0,newRuns:0});expect(dest.countRuns()).toBe(20);
 }finally{d.s.close();dest.close();}});
 it("changed source, ambiguous profile, invalid or oversized file: no writes",()=>{
 const d=setup(2),dest=openStore(":memory:");try{const file=exported(d);for(const input of [file.slice(0,-5),file.replace("19.9","18.8")," ".repeat(600_000),JSON.stringify({...JSON.parse(file),version:99}),repack(file,x=>x.runs[0].rows[0].email="not-portable"),repack(file,x=>x.recipes[0].id="../catalog"),repack(file,x=>x.runs[0].recipe_id=ids(9)),repack(file,x=>x.recipes.push(x.recipes[0]))]){
 expect(()=>call(dest,{action:"import",file:input})).toThrow();expect(dest.countRuns()).toBe(0);expect(dest.listRecipes()).toHaveLength(0);}
 const r=d.s.getRecipe(d.ids[1])!;dest.saveRecipe({...r,name:"Catalog 9"});expect(call(dest,{action:"preview",file}).conflicts).toBe(1);expect(()=>call(dest,{action:"import",file})).toThrow();expect(dest.countRuns()).toBe(0);expect(dest.listRecipes()).toHaveLength(1);
 }finally{d.s.close();dest.close();}});
 it("scope, unsafe and unsupported fields fail closed, even on a later row",()=>{
 const d=setup(2);try{const one=call(d.s,{action:"export",recipe_ids:[d.ids[0]],history:false});expect(JSON.parse(one.file).data.runs).toEqual([]);expect(one.file).not.toContain(d.ids[1]);expect(()=>call(d.s,{action:"export",recipe_ids:[],history:true})).toThrow();
 const r=d.s.getRecipe(d.ids[0])!;d.s.saveRecipe({...r,start:{urls:["https://private:secret@example.invalid/catalog"]}});expect(()=>exported(d)).toThrow();d.s.saveRecipe(r);
 d.s.replaceRows(rid(1),[{sku:"SKU-1",price:1},{sku:"SKU-2",address:"not-portable"}]);expect(()=>exported(d)).toThrow();
 }finally{d.s.close();}});
});

it("explicit history selection is exact; unknown run ids, incomplete scopes and unsupported free text are not silently skipped",()=>{
 const d=setup(2);try{
 const file=call(d.s,{action:"export",recipe_ids:[ids(1),ids(2)],history:true,run_ids:[rid(4),rid(7)]}).file;expect(JSON.parse(file).data.runs.map((h:any)=>h.id)).toEqual([rid(4),rid(7)]);
 expect(()=>call(d.s,{action:"export",recipe_ids:[ids(1)],history:true,run_ids:[rid(7)]})).toThrow();
 const original=d.s.getRecipe(ids(1))!;for(const patch of [{name:"Personal Contact"},{requiresSession:true},{preActions:[{}]},{start:{urls:["https://dummyjson.com/products?token=private"]}},{mode:"contacts"},{options:{...original.options,headers:{x:"sensitive"}}}]){
 d.s.saveRecipe({...original,...patch} as any);expect(()=>exported(d)).toThrow();}d.s.saveRecipe(original);
 d.s.createRun(rid(50),"none","{}",ids(1));expect(()=>exported(d)).toThrow();expect(()=>call(d.s,{action:"export",recipe_ids:[ids(1)],history:false})).not.toThrow();
 }finally{d.s.close();}});
it("explicit collision after preview aborts whole batch; never turns incoming rows into trusted scheduled observations",()=>{
 const d=setup(2),dest=openStore(":memory:");try{const f=exported(d);expect(call(dest,{action:"preview",file:f}).conflicts).toBe(0);
 dest.createRun(rid(8),"none","{}",ids(9));expect(()=>call(dest,{action:"import",file:f})).toThrow("workspace:conflict");expect(dest.listRecipes()).toHaveLength(0);expect(dest.countRuns()).toBe(1);
 }finally{d.s.close();dest.close();}
 const s=setup(1),target=openStore(":memory:");try{const f=exported(s);call(target,{action:"import",file:f});const h=target.getRun(rid(1))!;expect(JSON.parse(h.spec)).toEqual({imported_workspace:true});expect(target.stockHistory(ids(1),null).products).toEqual([]);expect(()=>target.stockHistory(ids(1),"SKU-1")).toThrow("Product not in observation window");
 target.replaceRows(rid(4),[{sku:"SKU-1",price:37},{sku:"SKU-4",price:50}]);expect(call(target,{action:"preview",file:f}).conflicts).toBe(1);expect(()=>call(target,{action:"import",file:f})).toThrow("workspace:conflict");expect(target.rows(rid(4))[0].price).toBe(37);
 }finally{s.s.close();target.close();}});
