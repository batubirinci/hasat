import "fake-indexeddb/auto";
import {act} from "react";
import {afterEach,expect,it,vi} from "vitest";
import {App} from "../src/ui/masa/App";
import {setLang,t} from "../src/ui/i18n";
import {click,render} from "./render";
import {settleWorkspace} from "./settle-workspace";
const generation="a0000000-0000-4000-8000-000000000001";
const words=(s:string)=>(s.match(/[←→↑↓]+(?:\/[←→↑↓]+)*|[\p{L}\p{N}]+(?:[-’'][\p{L}\p{N}]+)*/gu)||[]).length;
function go(hash:string){act(()=>{location.hash=hash;dispatchEvent(new HashChangeEvent("hashchange"));});}
async function until(fn:()=>boolean){const limit=Date.now()+4000;while(!fn()&&Date.now()<limit){await settleWorkspace();if(!fn())await act(()=>new Promise(r=>setTimeout(r,5)));}expect(fn()).toBe(true);}
afterEach(()=>{vi.unstubAllGlobals();});
function fixture(recipes:{id:string,name:string,mode:string}[]=[],paired=true){
 const requests:{tool:string,args:any}[]=[];
 vi.stubGlobal("chrome",{runtime:{sendMessage:async()=>({status:paired?"connected":"unpaired"}),getManifest:()=>({version:"1.0.0"})},storage:{local:{get:async()=>({})}}});
 vi.stubGlobal("fetch",async(u:string,init:RequestInit)=>{
  const tool=u.split("/").pop()!,args=JSON.parse(String(init.body));requests.push({tool,args});
  const response=(v:unknown)=>Response.json(v,{headers:{"X-Hasat-Workspace-Generation":generation}});
  if(tool==="workspace_transfer"&&args.action==="identity")return response({generation});
  if(tool==="list_recipes")return response({recipes,site_budget_active:false});
  if(tool==="list_runs")return response({runs:[],total:0});
  throw Error("unexpected fixture RPC");
 });
 return requests;
}
// The immutable production UX2 browser capture has baseline TR 13 and EN 12 words
// in main, including the pre-existing Import control; V9 had 14 and 13. This DOM
// regression asserts composition only, not native viewport/contrast equivalence.
it.each(["tr","en"] as const)("paired empty recipes preserves old controls and concise copy while transfer is a discoverable destination (%s)",async lang=>{
 setLang(lang);const calls=fixture();go("#/recipes");const {el}=render(<App/>);
 await until(()=>el.querySelector("main")?.textContent?.includes(t("recipes.empty"))===true);
 const main=el.querySelector("main")!;
 const controls=[...main.querySelectorAll("button,a[href],input,textarea,select")].filter(x=>!x.matches('[type=hidden],[type=file]'));
 expect(controls.map(x=>x.textContent?.trim())).toEqual([t("recipes.import")]);
 expect(words(main.textContent??"")).toBeLessThan(lang==="tr"?13:12);
 expect(main.querySelector("#open-workspace")).toBeNull();
 const nav=el.querySelector(".mnav #open-workspace") as HTMLAnchorElement;
 expect(nav?.getAttribute("href")).toBe("#/workspace");expect(nav?.title).toBe(t("workspace.title"));expect(words(nav?.textContent??"")).toBe(1);
 act(()=>nav.focus());click(nav);
 await until(()=>el.querySelector("#ws-title")?.textContent===t("workspace.title")&&!(el.querySelector("#ws-choose") as HTMLButtonElement).disabled);
 expect(document.activeElement?.id).toBe("ws-title");expect(el.querySelector("#open-workspace")?.getAttribute("aria-current")).toBe("page");expect(el.querySelector("#ws-export")).toBeNull();
 click(el.querySelector("#ws-close"));await until(()=>el.querySelector("main")?.textContent?.includes(t("recipes.empty"))===true);
 expect(document.activeElement?.id).toBe("open-workspace");expect(calls.filter(x=>x.tool==="workspace_transfer").every(x=>x.args.action==="identity")).toBe(true);
});
it("direct workspace navigation in a populated source uses actual recipe roster and only explicit selection",async()=>{
 setLang("en");fixture([{id:"catalog-1",name:"Catalog 1",mode:"list"}]);go("#/workspace");const {el}=render(<App/>);
 await until(()=>el.querySelector(".workspace-picks")?.textContent?.includes("Catalog 1")===true);
 const save=el.querySelector("#ws-export") as HTMLButtonElement;expect(save.disabled).toBe(true);click(el.querySelector("#ws-all"));expect(save.disabled).toBe(false);
 expect((el.querySelector("#ws-history") as HTMLInputElement).checked).toBe(true);
});
it("unpaired direct workspace route offers pairing, not an enabled package picker",async()=>{
 setLang("en");const calls=fixture([],false);go("#/workspace");const {el}=render(<App/>);
 await until(()=>el.querySelector("main a[href='#/connections']")!==null);
 expect(el.querySelector("#ws-choose")).toBeNull();expect(el.querySelector("main h1")?.textContent).toBe(t("workspace.title"));expect(calls).toEqual([]);
});
it("source panel history can discover the same single transfer destination from Runs without adding a command to the run roster",async()=>{
 setLang("en");fixture();go("#/runs");const {el}=render(<App/>);
 await until(()=>el.querySelector(".mnav #open-workspace")!==null);
 expect(el.querySelectorAll("#open-workspace")).toHaveLength(1);expect(el.querySelector("main #open-workspace")).toBeNull();
 click(el.querySelector("#open-workspace"));await until(()=>el.querySelector("#ws-title")!==null);expect(location.hash).toBe("#/workspace");
});
