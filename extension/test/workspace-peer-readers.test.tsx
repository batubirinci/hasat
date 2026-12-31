import "fake-indexeddb/auto";
import {act} from "react";
import {beforeEach,it,expect,vi} from "vitest";
import {App} from "../src/ui/masa/App";
import {RunList} from "../src/ui/masa/RunList";
import {setLang,t} from "../src/ui/i18n";
import {render} from "./render";
import {settleWorkspace} from "./settle-workspace";
const A="10000000-0000-4000-8000-000000000001",B="20000000-0000-4000-8000-000000000002";
let peer=A,held:Promise<unknown>|null=null,requests=0,bridge="connected";
const listeners=new Set<(keys:Record<string,{}>,area:string)=>void>();
const row=(value:string)=>({run_id:value,recipe_name:value,mode:"list",status:"completed",source:"mcp",row_count:1,started_at:"2026-01-01T00:00:00Z"});
async function until(f:()=>boolean){const limit=Date.now()+4500;while(!f()&&Date.now()<limit){await settleWorkspace();if(!f())await act(()=>new Promise(r=>setTimeout(r,5)));}expect(f()).toBe(true);}
const changed=()=>act(()=>{for(const f of listeners)f({daemonPort:{}},"local");});
const focus=()=>act(()=>{window.dispatchEvent(new Event("focus"));});
beforeEach(()=>{
 setLang("en");peer=A;held=null;requests=0;bridge="connected";
 vi.stubGlobal("chrome",{runtime:{sendMessage:async()=>({status:bridge})},storage:{onChanged:{addListener:(f:typeof listeners extends Set<infer U>?U:never)=>listeners.add(f)},local:{get:async()=>({})}}});
 vi.stubGlobal("fetch",async(url:string,init:RequestInit)=>{const tool=url.split("/").pop(),arg=JSON.parse(String(init.body));
   const stamp=peer;const respond=(v:unknown)=>Response.json(v,{headers:{"X-Hasat-Workspace-Generation":stamp}});
   if(tool==="workspace_transfer"&&arg.action==="identity")return respond({generation:peer});
   if(tool==="list_runs"){requests++;const data=held?await held:{runs:[row(peer===A?"A-only":"B-only")],total:1};return respond(data);}
   if(tool==="list_recipes")return respond({recipes:[]});
   throw Error("unexpected fixture RPC");
 });
});
it("RunList discards a pending old response on re-pair, never merges A rows into B; malformed new identity fails closed",async()=>{
 const {el}=render(<RunList/>);await until(()=>!!el.textContent?.includes("A-only"));
 let release!:(v:unknown)=>void;held=new Promise(r=>{release=r;});const old=requests;focus();await until(()=>requests>old);
 peer=B;held=null;changed();await until(()=>!!el.textContent?.includes("B-only"));expect(el.textContent).not.toContain("A-only");
 release({runs:[row("delayed-A")],total:1});await settleWorkspace();expect(el.textContent).not.toContain("delayed-A");
 peer="";focus();await until(()=>el.querySelector("[role=alert]")?.textContent===t("workspace.pendingView"));expect(el.querySelector("tbody")).toBeNull();
});
it("same configured endpoint with a different DB generation during search never publishes the old response",async()=>{
 const {el}=render(<App/>),i=el.querySelector(".msearch input") as HTMLInputElement;
 let release!:(v:unknown)=>void;held=new Promise(r=>{release=r;});const old=requests;
 act(()=>{i.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(i,"only");i.dispatchEvent(new Event("input",{bubbles:true}));});
 await until(()=>requests>old);peer=B;held=null;release({runs:[row("A-only")],total:1});
 const view=()=>el.querySelector(".msearch-results")?.textContent??"";
 await until(()=>view().includes("B-only")||view().includes(t("workspace.pendingView")));
 expect(view()).not.toContain("A-only");focus();await until(()=>view().includes("B-only"));expect(view()).not.toContain("A-only");
});
it("A→B→A ABA: both identity probes can say A; an individual roster reply served by B is still rejected",async()=>{
 const resp=(value:unknown,stamp:string)=>Response.json(value,{headers:{"X-Hasat-Workspace-Generation":stamp}});
 vi.stubGlobal("fetch",async(url:string,_:RequestInit)=>url.endsWith("/workspace_transfer")?resp({generation:A},A):resp({runs:[row("wrong-middle-database")],total:1},B));
 const {el}=render(<RunList/>);await until(()=>el.textContent?.includes("wrong-middle-database")||el.querySelector("[role=alert]")!==null);
 expect(el.textContent).not.toContain("wrong-middle-database");expect(el.querySelector("[role=alert]")?.textContent).toBe(t("workspace.pendingView"));
});

it("a reconnect at the same endpoint never restores the previous connected roster, even without a pairing-change event",async()=>{
 const {el}=render(<RunList/>);await until(()=>!!el.querySelector("tbody")?.textContent?.includes("A-only"));
 bridge="connecting";await until(()=>!!el.textContent?.includes(t("runs.disconnected")));
 peer=B;bridge="connected";await until(()=>!!el.querySelector("tbody")?.textContent?.includes("B-only"));
 expect(el.querySelector("tbody")?.textContent).not.toContain("A-only");
},12000);
