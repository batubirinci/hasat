// @vitest-environment node
// The SQLite file is REAL (closed/reopened between decisions). IDB uses fake-indexeddb's
// transaction implementation here; mandatory browser CI is separate and not inferred.
import "fake-indexeddb/auto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { openStore } from "../../daemon/src/store";
import { recipeSchema } from "../../daemon/src/recipe";
import { getRows, getTable } from "../src/db";
import { importWorkspace, recoverWorkspace, readWorkspacePanels, type Panel, type WorkspaceTransport } from "../src/workspace-coordinator";
function fixture(base:number){
 const src=openStore(":memory:"),ids=Array.from({length:5},(_,i)=>"catalog-"+(base+i));
 for(const [i,id] of ids.entries()){
   const r={id,name:i<2?"Katalog İstanbul":"Ürün "+i,mode:"json",start:{urls:["https://catalog.example.invalid/products"]},options:{concurrency:1,delayMs:500,jitterPct:10,timeoutMs:15000},schedule:{enabled:true,cron:"0 8 * * *"},sinks:["never-export"]};
   src.saveRecipe({...recipeSchema.parse(r),id});for(let j=0;j<2;j++){const n=i*2+j,run="run-"+(base+n);
     src.createRun(run,"none","{}",id);src.addRows(run,0,[{sku:n,price:2.5,note:"İstanbul kupa"},{sku:String(n),price:"2.50",note:""}]);src.finishRun(run,"completed",null);
   }
 }
 const panels:Panel[]=Array.from({length:10},(_,i)=>{const n=i===0?0:i===9?6:3;const rows=Array.from({length:n},(_,j)=>({sku:j===0?1:String(j),note:'İzmir "ürün"\nnot',available:j%2===1,price:8}));
   return {meta:{id:base+100+i,name:"Panel "+i,kind:"list",url:"https://catalog.example.invalid/products",createdAt:1700000000000+i,columns:["sku","note","available","price"],rowCount:rows.length,status:"completed"},rows};
 });
 const r=src.workspaceTransfer({action:"export",recipe_ids:ids,history:true,panels}) as {file:string};return {src,ids,panels,file:r.file};
}
it("actual SQLite paired decision survives DB restart: 5 recipes, 10+10 same/different namespace histories and 50 typed rows",async()=>{
 const dir=mkdtempSync(join(tmpdir(),"hasat-ws-two-")),dbfile=join(dir,"target.sqlite"),{src,ids,panels,file}=fixture(1000),other=openStore(join(dir,"wrong.sqlite"));let target=openStore(dbfile);
 try {
   let calls=0;const lost:WorkspaceTransport=async args=>{
     const reply=target.workspaceTransfer(args);if(args.action==="commit"){calls++;throw Error("simulated lost reply after durable SQLite commit");}return reply;
   };
   expect(file).not.toContain("never-export");await expect(importWorkspace(file,lost)).rejects.toThrow("workspace:pending");
   target.close();target=openStore(dbfile);
   expect(target.countRuns()).toBe(10);await expect(recoverWorkspace(async a=>other.workspaceTransfer(a))).rejects.toThrow("workspace:pending");
   await recoverWorkspace(async a=>target.workspaceTransfer(a));expect(calls).toBe(1);
   expect(await readWorkspacePanels(panels.map(p=>p.meta.id))).toEqual(panels);expect(panels.reduce((n,p)=>n+p.rows.length,0)).toBe(30);
   for(const id of ids){expect(src.getRecipe(id)?.schedule?.enabled).toBe(true);const restored=target.getRecipe(id);expect(restored?.schedule).toBeUndefined();expect(restored?.sinks).toBeUndefined();
     for(const r of target.recipeRuns(id,10)){const srcId=JSON.parse(r.spec).source_id;expect(target.rows(r.id)).toEqual(src.rows(srcId));}
   }
   const repeated=await importWorkspace(file,async a=>target.workspaceTransfer(a));expect([repeated.newRecipes,repeated.newRuns,repeated.newPanels]).toEqual([0,0,0]);
 }finally{src.close();target.close();other.close();rmSync(dir,{recursive:true});}
});
it("real SQLite collision introduced between prepare and commit aborts IDB stage without deleting existing SQL data",async()=>{
 const {src,ids,panels,file}=fixture(2000),target=openStore(":memory:");try{
   const t:WorkspaceTransport=async a=>{if(a.action==="commit"){const r=src.getRecipe(ids[0])!;target.saveRecipe({...r,name:"Old"});}return target.workspaceTransfer(a);};
   await expect(importWorkspace(file,t)).rejects.toThrow("workspace:conflict");expect(target.getRecipe(ids[0])?.name).toBe("Old");expect(target.countRuns()).toBe(0);expect(target.listRecipes()).toHaveLength(1);
   for(const p of panels){expect(await getTable(p.meta.id)).toBeUndefined();expect(await getRows(p.meta.id)).toEqual([]);}
 }finally{src.close();target.close();}
});
