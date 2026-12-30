// Test-only lifecycle: a disposable real daemon on loopback, without a customer profile, tokens in artifacts or scheduled work.
import fs from "node:fs/promises";
import path from "node:path";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
export async function startFixtureService(home, repo) {
 const probe=createServer();
 await new Promise((ok,fail)=>probe.once("error",fail).listen(0,"127.0.0.1",ok));
 const port=probe.address().port;
 await new Promise(ok=>probe.close(ok));
 await fs.mkdir(home,{mode:0o700,recursive:true});
 const child=spawn(process.execPath,[path.join(repo,"daemon/dist/cli.mjs"),"daemon"],{cwd:repo,env:{...process.env,HASAT_HOME:home,HASAT_PORT:String(port)},stdio:"ignore"});
 const origin="http://127.0.0.1:"+port;
 async function close(){if(child.exitCode===null&&child.signalCode===null){const done=new Promise(ok=>child.once("exit",ok));child.kill("SIGTERM");await done}}
 try{
  for(let n=0;n<150;n++){
   if(child.exitCode!==null)throw Error("Isolated daemon exited: "+child.exitCode);
   if((await fetch(origin+"/health").then(r=>r.json()).catch(()=>null))?.name==="hasat"){
    const token=(await fs.readFile(path.join(home,"token"),"utf8")).trim();
    return {port,origin,token,close,api:async(tool,args={})=>{
     const r=await fetch(origin+"/api/"+tool,{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+token},body:JSON.stringify(args)});
     if(!r.ok)throw Error(tool+" failed: "+r.status+" "+(await r.text()).slice(0,150));return r.json();
    }};
   }
   await sleep(100);
  }
  throw Error("Isolated daemon did not become ready");
 }catch(e){await close();throw e}
}
