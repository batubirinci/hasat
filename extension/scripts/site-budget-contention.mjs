// Independent OS processes contending for one real SQLite WAL, not just cooperatively scheduled promises.
import assert from "node:assert/strict";
import fs from "node:fs/promises";import path from "node:path";import {tmpdir} from "node:os";
import {createRequire} from "node:module";import {fork} from "node:child_process";import {fileURLToPath,pathToFileURL} from "node:url";import {build} from "esbuild";
const {DatabaseSync}=createRequire(import.meta.url)("node:sqlite");
if(process.argv[2]==="worker"){
 const [, , ,module,file,identity]=process.argv,db=new DatabaseSync(file);db.exec("PRAGMA busy_timeout=8000");
 const {createTrafficLedger}=await import(pathToFileURL(module).href);const ledger=createTrafficLedger(db);
 process.send("ready");process.once("message",()=>{let grants=0;
   for(let i=0;i<100;i++)if(ledger.reserve(new URL("https://budget.example.invalid/"+i),864000000).allowed)grants++;
   db.close();process.send({id:identity,grants});process.disconnect();
 });
}else{
 const dir=await fs.mkdtemp(path.join(tmpdir(),"h05-sqlite-")),module=path.join(dir,"ledger.mjs"),file=path.join(dir,"state.db");
 const out=path.resolve(process.env.H05_EVIDENCE||"artifacts/site-budget");
 const kids=[];try{
 await build({entryPoints:["daemon/src/site_budget.ts"],platform:"node",format:"esm",bundle:true,outfile:module});
 const {createTrafficLedger}=await import(pathToFileURL(module).href);const db=new DatabaseSync(file);
 db.exec("PRAGMA journal_mode=WAL;CREATE TABLE runs(recipe_id TEXT,status TEXT)");createTrafficLedger(db).configure("budget.example.invalid",100,24,864000000);db.close();
 const ready=[],done=[];
 for(let i=0;i<4;i++){
   const child=fork(fileURLToPath(import.meta.url),["worker",module,file,String(i)],{stdio:["ignore","ignore","inherit","ipc"]});kids.push(child);
   ready.push(new Promise((ok,fail)=>{child.once("error",fail);child.once("message",msg=>{try{assert.equal(msg,"ready");ok();}catch(e){fail(e);}});child.once("exit",code=>{if(code)fail(Error("worker exited "+code));});}));
   done.push(new Promise((ok,fail)=>{child.on("message",msg=>{if(msg!=="ready")ok(msg);});child.once("error",fail);
     child.once("exit",code=>{if(code)fail(Error("worker exited "+code));});}));
 }
 await Promise.all(ready);for(const child of kids)child.send("start");const rows=await Promise.all(done);
 assert.equal(rows.reduce((sum,row)=>sum+row.grants,0),100);
 const verify=new DatabaseSync(file),ledger=createTrafficLedger(verify);assert.equal(ledger.reserve(new URL("https://budget.example.invalid/after"),864000000).allowed,false);
 assert.equal(ledger.reserve(new URL("https://allowed.example.invalid/"),864000000).allowed,true);verify.close();
 await fs.mkdir(out,{recursive:true});await fs.writeFile(path.join(out,"contention.json"),JSON.stringify({status:"passed",rows,totalGranted:100,attempts:400}));
 }finally{for(const child of kids)if(child.connected)child.disconnect();await fs.rm(dir,{recursive:true,force:true});}
}
