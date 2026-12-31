import "./workspace-stable-peer-fixture";
import "fake-indexeddb/auto";
import {act} from "react";
import {beforeEach, it, expect, vi} from "vitest";
import {render} from "./render";
import {settleWorkspace} from "./settle-workspace";
import {coherentWorkspaceRead,workspaceTx,workspaceMarker,revisionKey,reqResult,listTables,type TableMeta} from "../src/db";
import {setLang,t} from "../src/ui/i18n";
import {App} from "../src/ui/masa/App";
import {Recipes} from "../src/ui/masa/Recipes";
import {RecipePage} from "../src/ui/masa/RecipePage";
import {RunList} from "../src/ui/masa/RunList";
import {Home} from "../src/ui/sidepanel/Home";
const svc=vi.hoisted(()=>({rpc:vi.fn(),connected:true}));
vi.mock("../src/ui/daemon",async orig=>({...await orig<typeof import("../src/ui/daemon")>(),daemonCall:svc.rpc,daemonConnected:async()=>svc.connected,useBridgeStatus:()=>svc.connected?"connected":"unpaired"}));
vi.mock("../src/db",async orig=>({...await orig<typeof import("../src/db")>(),listTables:vi.fn()}));
const lists=vi.mocked(listTables);
const offline=new Error("workspace:pending");
const table=(name:string):TableMeta=>({id:31,name,url:"",kind:"list",rowCount:1,columns:["sku"],createdAt:1000,status:"completed"});
const sql=(name:string)=>({runs:[{run_id:"run-1",status:"completed",row_count:2,started_at:new Date(10).toISOString(),mode:"list",recipe_name:name}],total:1});
const settle=settleWorkspace;
async function until(test:()=>boolean){
 const deadline=Date.now()+4000;
 while(!test()&&Date.now()<deadline){
   await settleWorkspace();
   if(!test())await act(async()=>{await new Promise(r=>setTimeout(r,5));});
 }
 expect(test()).toBe(true);
}
const invalidate=()=>act(()=>{window.dispatchEvent(new Event("hasat-workspace-changed"));});
beforeEach(()=>{
 setLang("en");svc.connected=true;lists.mockReset();svc.rpc.mockReset();location.hash="#/runs";
 const noop={addListener(){},removeListener(){}};
 vi.stubGlobal("chrome",{tabs:{query:async()=>[],onActivated:noop,onUpdated:noop},runtime:{sendMessage:async()=>({status:"connected"})}});
});

function enterSearch(el:HTMLElement){
 const i=el.querySelector(".msearch input") as HTMLInputElement;
 act(()=>{i.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(i,"widget");i.dispatchEvent(new Event("input",{bubbles:true}));});
}
it("search never turns unknown panel data or failed SQL into a false no-result; true no-result only after recovery",async()=>{
 lists.mockRejectedValue(offline);svc.rpc.mockResolvedValue({runs:[],recipes:[],total:0});
 const {el}=render(<App/>);enterSearch(el);
 const r=()=>el.querySelector(".msearch-results")!;await until(()=>Boolean(r()?.textContent?.includes(t("workspace.pendingView"))));
 expect(r().textContent).toContain(t("workspace.pendingView"));expect(r().textContent).not.toContain(t("masa.noResults"));
 lists.mockResolvedValue([]);svc.rpc.mockRejectedValue(new Error("offline"));invalidate();await until(()=>Boolean(r()?.textContent?.includes(t("workspace.pendingView"))));
 expect(r().textContent).toContain(t("workspace.pendingView"));expect(r().querySelector("a")).toBeNull();
 svc.rpc.mockImplementation(async n=>n==="list_runs"?{runs:[],total:0}:{recipes:[]});invalidate();await until(()=>r()?.textContent===t("masa.noResults"));
 expect(r().textContent).toBe(t("masa.noResults"));
});
it("fresh SQL must never be rendered with a stale/failed panel refresh; older delayed response cannot overwrite the newer frame",async()=>{
 lists.mockResolvedValue([table("old panel")]);svc.rpc.mockResolvedValue(sql("old SQL"));
 const {el}=render(<RunList/>);await settle();expect(el.textContent).toContain("old panel");
 let release!:(v:TableMeta[])=>void;const pending=new Promise<TableMeta[]>(r=>{release=r;});
 lists.mockImplementation(()=>pending);svc.rpc.mockResolvedValue(sql("bad mixture"));invalidate();await settle();
 lists.mockRejectedValue(offline);invalidate();await settle();expect(el.querySelector('tbody')).toBeNull();
 expect(el.querySelector('[role=alert]')?.textContent).toBe(t("workspace.pendingView"));
 release([table("obsolete delayed panel")]);await settle();expect(el.textContent).not.toMatch(/bad mixture|obsolete delayed panel|old panel/);
 lists.mockResolvedValue([table("new panel")]);svc.rpc.mockResolvedValue(sql("new SQL"));invalidate();await settle();
 expect(el.querySelector('[role=alert]')).toBeNull();expect(el.textContent).toMatch(/new panel/);expect(el.textContent).toMatch(/new SQL/);
});
it("side panel Home: unknown is not empty, and a later committed snapshot clears the warning",async()=>{
 lists.mockRejectedValue(offline);const {el}=render(<Home onOpen={()=>{}}/>);await settle();
 expect(el.textContent).toContain(t("workspace.pendingView"));expect(el.textContent).not.toContain(t("home.noRuns"));
 lists.mockResolvedValue([table("recovered row")]);invalidate();await settle();
 expect(el.querySelector(".run-row")?.textContent).toContain("recovered row");expect(el.textContent).not.toContain(t("workspace.pendingView"));
});
it("actual v1 marker prevents daemon-only recipe screen reads until the original paired store confirms its decision",async()=>{
 const ticket="bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb",digest="f".repeat(64);
 const recipe={id:"rcp_100",name:"persisted imported catalog",mode:"list",start:{urls:[]},options:{},sinks:[]};
 await workspaceTx("readwrite",async tx=>{await reqResult(tx.objectStore("rows").put({...workspaceMarker,ticket,digest,file:"fixture",held:[],inserted:[]}));});
 let paired=false;
 svc.rpc.mockImplementation(async name=>{
   if(name==="workspace_transfer")return {ticket,digest,state:paired?"committed":"unknown",recipes:1,newRecipes:1,runs:0,newRuns:0,rows:0,conflicts:0};
   if(name==="list_recipes")return {recipes:[recipe]};
   if(name==="get_recipe")return {recipe};
   return {runs:[],total:0};
 });
 const {el}=render(<><Recipes/><RecipePage id="rcp_100"/></>);await until(()=>el.textContent?.split(t("workspace.pendingView")).length===3);
 expect(el.textContent?.split(t("workspace.pendingView"))).toHaveLength(3);
 expect(el.textContent).not.toContain(recipe.name);
 expect(svc.rpc.mock.calls.every(([name])=>name==="workspace_transfer")).toBe(true);
 paired=true;invalidate();
 await until(()=>el.querySelector("tbody a")?.textContent===recipe.name&&[...el.querySelectorAll("h1")].some(h=>h.textContent===recipe.name));
 expect(el.querySelector("tbody a")?.textContent).toBe(recipe.name);
 expect([...el.querySelectorAll("h1")].some(h=>h.textContent===recipe.name)).toBe(true);
 expect(el.textContent).not.toContain(t("workspace.pendingView"));
});

it("SQL result obtained before the IDB publication revision changed is discarded, not paired with its successor",async()=>{
 let passes=0;const fresh=await coherentWorkspaceRead(async()=>{
   if(++passes>1)return "post-commit";
   await workspaceTx("readwrite",async tx=>{await reqResult(tx.objectStore("rows").put({tableId:revisionKey[0],idx:revisionKey[1],ticket:"after-publication"}));});
   return "stale";
 });
 expect(passes).toBe(2);expect(fresh).toEqual({revision:"after-publication",value:"post-commit"});
});
