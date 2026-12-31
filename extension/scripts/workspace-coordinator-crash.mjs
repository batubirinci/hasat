// Actual Chromium IndexedDB + actual loopback SQLite service. Kill the owning page before or
// after the SQL decision and reopen its disposable browser profile. No live website/customer.
// This fixture's binding forwards only workspace_transfer to the isolated daemon; the main
// action-film separately exercises the actual extension UI, its bridge and all 8 viewports.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {DatabaseSync} from "node:sqlite";
import {chromium} from "playwright";
import {build} from "esbuild";
import {startFixtureService} from "./rehearsal-daemon.mjs";
const repo=process.cwd(),root=await fs.mkdtemp(path.join(os.tmpdir(),"hasat-h09-restart-")),evidence=path.join(repo,"artifacts/workspace-transfer/coordinator-native.json");
const revision=spec=>execFileSync("git",["rev-parse",spec],{cwd:repo,encoding:"utf8"}).trim();
const out={status:"incomplete",commit:revision("HEAD"),tree:revision("HEAD^{tree}"),cases:[]},origin="https://hasat-fixture.invalid";
const save=async()=>{await fs.mkdir(path.dirname(evidence),{recursive:true});await fs.writeFile(evidence,JSON.stringify(out,null,2));};
await save();let src,sql,ctx;
const bundle=await build({stdin:{contents:'import * as co from "./extension/src/workspace-coordinator"; import {getRows,getTable} from "./extension/src/db"; globalThis.probe={...co,getRows,getTable};',resolveDir:repo},write:false,bundle:true,platform:"browser",format:"iife",define:{"process.env.NODE_ENV":'"production"'},loader:{".tsx":"tsx"}});
async function open(profile){
 ctx=await chromium.launchPersistentContext(profile,{chromiumSandbox:true,channel:"chromium",headless:true,args:["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"]});
 await ctx.route("**/*",route=>route.request().url()===origin+"/"?route.fulfill({contentType:"text/html",body:"<!doctype html><title>Hasat isolated storage test</title>"}):route.abort());
 const page=await ctx.newPage();page.setDefaultTimeout(10000);await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});return page;
}
function totals(home){const db=new DatabaseSync(path.join(home,"hasat.db"),{readOnly:true});try{return ["recipes","runs","rows"].map(t=>db.prepare("SELECT count(*) AS n FROM "+t).get().n);}finally{db.close();}}
try{
 src=await startFixtureService(path.join(root,"source"),repo);
 const recipe="catalog-1",rid="run-1",url="https://catalog.example.invalid/products";
 await src.api("save_recipe",{id:recipe,name:"Katalog İstanbul",mode:"json",key:"sku",start:{urls:[url]}});
 const db=new DatabaseSync(path.join(root,"source/hasat.db"));
 try{db.prepare("INSERT INTO runs(id,recipe_id,status,browser,row_count,started_at,finished_at,spec) VALUES(?,?,'completed','none',1,1700000000000,1700000000001,'{}')").run(rid,recipe);
 db.prepare("INSERT INTO rows(run_id,idx,data) VALUES(?,0,?)").run(rid,JSON.stringify({sku:"1",price:2.5}));}finally{db.close();}
 const panel={meta:{id:22,name:"Panel 22",kind:"list",url,createdAt:1700000000000,columns:["sku","price"],rowCount:2,status:"completed"},rows:[{sku:1,price:2.5},{sku:"1",price:null}]};
 const {file}=await src.api("workspace_transfer",{action:"export",recipe_ids:[recipe],history:true,panels:[panel]});
 for(const when of ["before-sql","after-sql"]){
   const home=path.join(root,when,"service"),profile=path.join(root,when,"profile");await fs.mkdir(profile,{recursive:true});
   sql=await startFixtureService(home,repo);const page=await open(profile);let reached,release;const boundary=new Promise(r=>{reached=r}),held=new Promise(r=>{release=r});
   await page.exposeFunction("transfer",async a=>{
     if(a.action!=="commit")return sql.api("workspace_transfer",a);
     const response=when==="after-sql"?await sql.api("workspace_transfer",a):null;reached();await held;
     // Deliberately never send/redo a before-sql request after its initiating page closed.
     return response;
   });
   const interrupted=page.evaluate(async f=>{await window.probe.importWorkspace(f,window.transfer);return "unexpected acknowledgement";},file).then(x=>x,()=>"interrupted");
   let timeout;try{await Promise.race([boundary,new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error("durable boundary not reached")),15000);})]);}finally{clearTimeout(timeout);}
   const before=totals(home);assert.deepEqual(before,when==="before-sql"?[0,0,0]:[1,1,1]);
   await page.close();release();assert.equal(await interrupted,"interrupted");await ctx.close();ctx=null;await sql.close();sql=null;
   sql=await startFixtureService(home,repo);const after=await open(profile);await after.exposeFunction("transfer",a=>sql.api("workspace_transfer",a));
   const wrong=await after.evaluate(async()=>{try{await window.probe.recoverWorkspace(async a=>({state:"unknown",ticket:a.ticket,digest:a.digest}));return "published";}catch(e){return e.message;}});
   assert.equal(wrong,"workspace:pending");
   const proof=await after.evaluate(async({file,id})=>{
     const {probe,transfer}=window;await Promise.all([probe.recoverWorkspace(transfer),probe.recoverWorkspace(transfer)]);
     return {panels:await probe.readWorkspacePanels([id]),repeat:await probe.importWorkspace(file,transfer)};
   },{file,id:panel.meta.id});
   assert.deepEqual(proof.panels,[panel]);assert.deepEqual([proof.repeat.newRecipes,proof.repeat.newRuns,proof.repeat.newPanels],[0,0,0]);assert.deepEqual(totals(home),[1,1,1]);
   out.cases.push({when,interrupted:true,sqlBefore:before,sqlAfter:totals(home),panelRows:proof.panels[0].rows.length,wrongStore:wrong,repeat:[0,0,0]});await save();
   await ctx.close();ctx=null;await sql.close();sql=null;
 }
 out.status="passed";await save();console.log(JSON.stringify(out));
}finally{if(ctx)await ctx.close();if(sql)await sql.close();if(src)await src.close();await fs.rm(root,{recursive:true,force:true});}
