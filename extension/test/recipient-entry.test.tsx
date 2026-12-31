import {act} from "react";import {beforeEach,expect,it,vi} from "vitest";import "fake-indexeddb/auto";
import {createTable,addRows,getRows,readPanelView} from "../src/db";import {RunView} from "../src/ui/masa/RunView";
import {setLang,t} from "../src/ui/i18n";import {render} from "./render";
vi.mock("../src/db",async importOriginal=>{
 const actual=await importOriginal<typeof import("../src/db")>();
 return {...actual,readPanelView:vi.fn(actual.readPanelView)};
});
const realDb=await vi.importActual<typeof import("../src/db")>("../src/db");
vi.stubGlobal("chrome",{runtime:{sendMessage:async()=>({status:"disconnected"})},storage:{local:{get:async()=>({})}}});
beforeEach(()=>{setLang("en");vi.mocked(readPanelView).mockReset();vi.mocked(readPanelView).mockImplementation(realDb.readPanelView);});
const gridCount=(el:HTMLElement)=>el.querySelector('.grid-toolbar [role="status"]')?.textContent;
const hasRecipient=(el:HTMLElement)=>[...el.querySelectorAll("details.menu button")].some(b=>b.textContent==="Recipient CSV");
async function panel(status:"completed"|"running",count:number){
 const id=await createTable({name:"Synthetic inventory",url:"",kind:"list",createdAt:12,columns:["sku","internal"],rowCount:count,status});
 await addRows(id,0,[{sku:"P-1",internal:"SYNTHETIC"}]);const {el}=render(<RunView route={{page:"run",source:"panel",id}}/>);
 for(let n=0;n<200&&!el.querySelector("summary");n++)await act(()=>new Promise(r=>setTimeout(r,10)));
 expect(el.querySelector("summary")).not.toBeNull();
 // The fixture seeded one real row regardless of its declared count.
 const loaded=t("home.rows",{count:1});
 for(let n=0;n<200&&gridCount(el)!==loaded;n++)await act(()=>new Promise(r=>setTimeout(r,10)));
 expect(gridCount(el)).toBe(loaded);
 return {id,el};}
it("complete run includes a recipient-specific local file path",async()=>{
 const {id,el}=await panel("completed",1);expect([...el.querySelectorAll("details.menu button")].map(b=>b.textContent)).toContain("Recipient CSV");
 expect(await getRows(id)).toEqual([{sku:"P-1",internal:"SYNTHETIC"}]);});
it("incomplete/running run has no recipient delivery path",async()=>{
 for(const [s,count] of [["completed",2],["running",1]] as const){const {el}=await panel(s,count);expect(el.querySelector("details.menu")?.textContent).not.toContain("Recipient CSV");}});

it.each([
 ["completed",1,true],["completed",2,false],["running",1,false],
] as const)("waits for real IndexedDB rows before judging recipient delivery (%s, declared %s)",async(status,count,expected)=>{
 const id=await createTable({name:"Synthetic inventory",url:"",kind:"list",createdAt:12,columns:["sku","internal"],rowCount:count,status});
 await addRows(id,0,[{sku:"P-1",internal:"SYNTHETIC"}]);
 let release!:()=>void,entered!:()=>void;
 const gate=new Promise<void>(r=>{release=r;}),started=new Promise<void>(r=>{entered=r;});
 // The UI now reads metadata AND rows in one IndexedDB snapshot. Hold delivery of
 // that genuine result rather than intercepting the no-longer-used split row read.
 vi.mocked(readPanelView).mockImplementationOnce(async id=>{
   const persisted=await realDb.readPanelView(id);entered();await gate;return persisted;
 });
 const {el}=render(<RunView route={{page:"run",source:"panel",id}}/>);
 try{
   await act(async()=>{await started;});
   expect(el.textContent).toContain(t("common.loading"));
   expect(el.querySelector(".grid-toolbar, details.menu")).toBeNull();
   expect(hasRecipient(el)).toBe(false);
   await act(async()=>{release();await gate;});
   expect(gridCount(el)).toBe(t("home.rows",{count:1}));
   expect(hasRecipient(el)).toBe(expected);
 }finally{release();}
});
