import "fake-indexeddb/auto";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTable } from "../src/db";
import { RunView } from "../src/ui/masa/RunView";
import { setLang } from "../src/ui/i18n";
import { render } from "./render";

const id="0b6f1c2e-8d4a-4c3b-9e1f-2a3b4c5d6e7f";
const successor="10000000-1111-4000-8000-200000000002";
const generation="a0000000-0000-4000-8000-000000000001";
const headers={"X-Hasat-Workspace-Generation":generation};
type Request={run_id:string;offset:number};
let bridge="connected";
let credentialGate:{wait:Promise<void>;enter:()=>void}|undefined;
const requests:Request[]=[];
vi.stubGlobal("chrome",{
 runtime:{sendMessage:async()=>({status:bridge})},
 storage:{local:{get:async()=>{
  const gate=credentialGate;credentialGate=undefined;if(gate){gate.enter();await gate.wait;}
  return {daemonToken:"ab".repeat(32)};
 }}},
});
vi.stubGlobal("fetch",vi.fn(async (url:string,init:RequestInit)=>{
 if(url.endsWith("/workspace_transfer"))return new Response(JSON.stringify({generation}),{headers});
 if(!url.endsWith("/get_run"))return new Response(JSON.stringify({runs:[]}),{headers});
 const args=JSON.parse(String(init.body)) as Request;
 requests.push({run_id:args.run_id,offset:args.offset});
 const rows=args.offset===0?Array.from({length:500},(_,i)=>({n:i})):[{n:500}];
 return new Response(JSON.stringify({run_id:args.run_id,status:"completed",row_count:501,started_at:"2026-01-01T00:00:00Z",mode:"list",rows,next_offset:args.offset===0?500:null}),{headers});
}));
beforeEach(()=>{bridge="connected";requests.length=0;credentialGate=undefined;setLang("tr");});
const view=(id:string)=><RunView route={{page:"run",source:"daemon",id}}/>;
const until=async(ok:()=>boolean)=>{
 for(let i=0;i<200&&!ok();i++)await act(()=>new Promise(r=>setTimeout(r,5)));
 expect(ok()).toBe(true);
};
const open=()=>new Promise<IDBDatabase>((resolve,reject)=>{
 const req=indexedDB.open("scraper61",1);
 req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
});
/** Use a genuine IDB writer's lock to postpone subsequent read transactions.
 * Only get requests against an absent key keep it active; no data is changed.
 * Both H08 and V8 receive the identical controlled schedule, with real reads after unlock. */
async function holdReader(){
 await createTable({name:"fixture",url:"https://example.test/",kind:"list",createdAt:1,columns:[],rowCount:0,status:"completed"});
 const db=await open(),tx=db.transaction(["tables","rows"],"readwrite");
 let release=false;
 const done=new Promise<void>((resolve,reject)=>{
  tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);tx.onerror=()=>reject(tx.error);
 });
 await new Promise<void>((resolve)=>{
  const store=tx.objectStore("rows");
  const next=()=>{const r=store.get([-1,0]);r.onsuccess=()=>{resolve();if(!release)next();};};
  next();
 });
 return async()=>{release=true;await done;db.close();};
}
async function drainReaders(){
 // Let genuine queued transactions (including the former owner, if any) finish.
 const db=await open();
 try{
  for(let i=0;i<6;i++){
   await act(async()=>{const tx=db.transaction(["tables","rows"],"readwrite");
    await new Promise<void>((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);});});
  }
 }finally{db.close();}
}
describe("daemon get_run lifecycle across the workspace read boundary",()=>{
 it("an unpaired retired view never issues a request when another view connects; exactly offsets [0,500]",async()=>{
  const unlock=await holdReader();
  try{
   bridge="unpaired";const old=render(view(id));
   await until(()=>old.el.textContent?.includes("Bunun için daemon gerekli")??false);
   expect(requests).toEqual([]);
   old.unmount();
   bridge="connected";
   const active=render(view(id));
   await act(unlock);
   await until(()=>requests.filter(r=>r.offset===500).length>=1);
   await drainReaders();
   expect(requests.map(r=>r.offset)).toEqual([0,500]);
   await until(()=>active.el.textContent?.includes("501 satır")??false);
   active.unmount();
  }finally{await unlock();}
 });
 it("a connected view retired behind the IDB boundary cannot launch requests after routing away",async()=>{
  const unlock=await holdReader();
  try{
   const old=render(view(id));
   // The connected page is rendered while both object stores remain locked.
   await until(()=>!!old.el.querySelector(".page"));
   const oldIssuedBeforeClose=requests.length;
   old.unmount();
   const active=render(view(successor));
   await act(unlock);
   await until(()=>requests.some(r=>r.run_id===successor&&r.offset===500));
   await drainReaders();
   expect(requests.slice(oldIssuedBeforeClose)).toEqual([{run_id:successor,offset:0},{run_id:successor,offset:500}]);
   await until(()=>active.el.textContent?.includes("501 satır")??false);
   active.unmount();
  }finally{await unlock();}
 });
 it("a retired request waiting for the transport may not launch a new HTTP read",async()=>{
  let release!:()=>void,entered=false;
  const wait=new Promise<void>(r=>{release=r;});
  const enter=()=>{entered=true;};
  credentialGate={wait,enter};
  try{
   const old=render(view(id));
   await until(()=>entered);
   expect(requests).toEqual([]);
   old.unmount();
   const active=render(view(successor));
   await act(async()=>release());
   await until(()=>requests.some(r=>r.run_id===successor&&r.offset===500));
   await drainReaders();
   expect(requests).toEqual([{run_id:successor,offset:0},{run_id:successor,offset:500}]);
   await until(()=>active.el.textContent?.includes("501 satır")??false);
   active.unmount();
  }finally{release();}
 });
});
