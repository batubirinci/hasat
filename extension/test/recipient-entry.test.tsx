import {act} from "react";import {beforeEach,expect,it,vi} from "vitest";import "fake-indexeddb/auto";
import {createTable,addRows,getRows} from "../src/db";import {RunView} from "../src/ui/masa/RunView";
import {setLang,t} from "../src/ui/i18n";import {render} from "./render";
vi.mock("../src/db",async importOriginal=>{
 const actual=await importOriginal<typeof import("../src/db")>();
 return {...actual,getRows:vi.fn(actual.getRows)};
});
const realDb=await vi.importActual<typeof import("../src/db")>("../src/db");
vi.stubGlobal("chrome",{runtime:{sendMessage:async()=>({status:"disconnected"})},storage:{local:{get:async()=>({})}}});
beforeEach(()=>{setLang("en");vi.mocked(getRows).mockReset();vi.mocked(getRows).mockImplementation(realDb.getRows);});
const gridCount=(el:HTMLElement)=>el.querySelector('.grid-toolbar [role="status"]')?.textContent;
const hasRecipient=(el:HTMLElement)=>[...el.querySelectorAll("details.menu button")].some(b=>b.textContent==="Recipient CSV");
async function panel(status:"completed"|"running",count:number,onMetadata?:(el:HTMLElement)=>void){
 const id=await createTable({name:"Synthetic inventory",url:"",kind:"list",createdAt:12,columns:["sku","internal"],rowCount:count,status});
 await addRows(id,0,[{sku:"P-1",internal:"SYNTHETIC"}]);const {el}=render(<RunView route={{page:"run",source:"panel",id}}/>);
 for(let n=0;n<200&&!el.querySelector("summary");n++)await act(()=>new Promise(r=>setTimeout(r,10)));
 expect(el.querySelector("summary")).not.toBeNull();
 onMetadata?.(el);
 // Metadata can render a generic export menu before row loading finishes. The
 // fixture seeded exactly one real row, regardless of the declared run count.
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
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
 let timer:ReturnType<typeof setTimeout>|undefined;
 // Delay the real rows only; metadata and every row still come from the actual fixture IndexedDB.
 vi.mocked(getRows).mockImplementationOnce(async id=>{const rows=await realDb.getRows(id);await gate;return rows;});
 try{
   const {el}=await panel(status,count,current=>{
     expect(gridCount(current)).toBe(t("home.rows",{count:0}));
     expect(hasRecipient(current)).toBe(false);
     timer=setTimeout(release,70);
   });
   expect(gridCount(el)).toBe(t("home.rows",{count:1}));
   expect(hasRecipient(el)).toBe(expected);
 }finally{clearTimeout(timer);await act(async()=>{release();});}
});
