// Real simultaneous processes; no fake clock and no network. Every attempt is within a shared allowance.
import assert from "node:assert/strict";
import fs from "node:fs/promises";import path from "node:path";import {tmpdir} from "node:os";
import {createRequire} from "node:module";import {fork} from "node:child_process";
import {fileURLToPath,pathToFileURL} from "node:url";import {build} from "esbuild";
const {DatabaseSync}=createRequire(import.meta.url)("node:sqlite");
const workerCount=4,perWorker=500,host="wall-clock.example.invalid",url=new URL("https://"+host+"/items");
if(process.argv[2]==="worker"){
 const [, , ,module,file]=process.argv, db=new DatabaseSync(file);db.exec("PRAGMA busy_timeout=10000");
 const {createTrafficLedger}=await import(pathToFileURL(module).href);const ledger=createTrafficLedger(db);
 process.send("ready");process.once("message",()=>{let allowed=0,denied=0;const errors={};
   for(let i=0;i<perWorker;i++){try{if(ledger.reserve(url).allowed)allowed++;else denied++;}catch(e){errors[e.message]=(errors[e.message]??0)+1;}}
   db.close();process.send({allowed,denied,errors});process.disconnect();
 });
}else{
 const dir=await fs.mkdtemp(path.join(tmpdir(),"h05-wall-clock-")),module=path.join(dir,"ledger.mjs"),file=path.join(dir,"state.db");
 const out=path.resolve(process.env.H05_EVIDENCE||"artifacts/site-budget"),kids=[];let db;
 try{
  await build({entryPoints:["daemon/src/site_budget.ts"],platform:"node",format:"esm",bundle:true,outfile:module});
  const {createTrafficLedger}=await import(pathToFileURL(module).href);db=new DatabaseSync(file);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=10000;CREATE TABLE runs(recipe_id TEXT,status TEXT)");
  const ledger=createTrafficLedger(db);ledger.configure(host,workerCount*perWorker);
  const ready=[],done=[];
  for(let i=0;i<workerCount;i++){
   const child=fork(fileURLToPath(import.meta.url),["worker",module,file],{stdio:["ignore","ignore","inherit","ipc"]});kids.push(child);
   ready.push(new Promise((ok,fail)=>{child.once("error",fail);child.once("message",msg=>{try{assert.equal(msg,"ready");ok();}catch(e){fail(e);}});child.once("exit",code=>{if(code)fail(Error("worker exited "+code));});}));
   done.push(new Promise((ok,fail)=>{child.on("message",msg=>{if(msg!=="ready")ok(msg);});child.once("error",fail);child.once("exit",code=>{if(code)fail(Error("worker exited "+code));});}));
  }
  await Promise.all(ready);for(const child of kids)child.send("start");
  const rows=await Promise.all(done),total=rows.reduce((n,r)=>n+r.allowed,0),stored=ledger.status()[0].used;
  const evidence={rows,total,stored,expected:workerCount*perWorker};
  await fs.mkdir(out,{recursive:true});await fs.writeFile(path.join(out,"real-clock.json"),JSON.stringify(evidence));console.log(JSON.stringify(evidence));
  assert.equal(total,workerCount*perWorker);assert.equal(stored,total);
  assert.ok(rows.every(r=>r.denied===0&&Object.keys(r.errors).length===0));
  assert.equal(ledger.reserve(url).allowed,false);
 }finally{db?.close();for(const child of kids)if(child.connected)child.disconnect();await fs.rm(dir,{recursive:true,force:true});}
}
