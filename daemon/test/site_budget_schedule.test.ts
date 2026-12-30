import {createServer} from "node:http";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {expect,it} from "vitest";
import {cancelRun,runScheduled,saveRecipe,type Deps} from "../src/api";
import {createHub} from "../src/hub";
import {openStore} from "../src/store";
import {FastEngine} from "../src/fast_engine";

it("a scheduled recipe waits at the same transport gate and can be cancelled without starting Chrome",async()=>{
  const home=mkdtempSync(join(tmpdir(),"h05-schedule-"));
  const store=openStore(join(home,"state.db"));
  const engine=new FastEngine();
  const seen:string[]=[];
  const srv=createServer((req,res)=>{
    seen.push(req.url!);
    if(req.url==="/robots.txt"){res.setHeader("content-type","text/plain");res.end("User-agent: *\nAllow: /\n");}
    else{res.setHeader("content-type","application/json");res.end('[{"synthetic":true}]');}
  });
  await new Promise<void>((ok,err)=>srv.once("error",err).listen(0,"127.0.0.1",ok));
  const origin="http://127.0.0.1:"+(srv.address() as {port:number}).port;
  const d:Deps={cfg:{home,port:0,token:"dummy-local",extensionDir:""},store,hub:createHub(),fastEngine:engine,instance:async()=>{throw Error("Unexpected browser");}};
  try{
    saveRecipe(d,{id:"q",name:"Scheduled QA",mode:"json",browser:"headless",start:{urls:[origin+"/one",origin+"/two"]},options:{delayMs:0,jitterPct:0}});
    store.traffic.configure("127.0.0.1",2,24);
    const done=runScheduled(d,"q");
    await expect.poll(()=>[store.traffic.status()[0]?.waiting,seen.length]).toEqual([1,2]);
    const id=store.traffic.status()[0].runIds[0];cancelRun(d,{run_id:id});await done;
    expect(store.getRun(id)?.status).toBe("cancelled");
    expect(seen.length).toBe(2);expect(seen[0]).toBe("/robots.txt");expect(store.traffic.status()[0].waiting).toBe(0);
  }finally{engine.close();store.close();srv.closeAllConnections();await new Promise<void>(ok=>srv.close(()=>ok()));rmSync(home,{recursive:true,force:true});}
});
