import {act} from "react";import {beforeEach,expect,it,vi} from "vitest";import "fake-indexeddb/auto";
import {createTable,addRows,getRows} from "../src/db";import {RunView} from "../src/ui/masa/RunView";
import {setLang} from "../src/ui/i18n";import {render} from "./render";
vi.stubGlobal("chrome",{runtime:{sendMessage:async()=>({status:"disconnected"})},storage:{local:{get:async()=>({})}}});
beforeEach(()=>setLang("en"));
async function panel(status:"completed"|"running",count:number){
 const id=await createTable({name:"Synthetic inventory",url:"",kind:"list",createdAt:12,columns:["sku","internal"],rowCount:count,status});
 await addRows(id,0,[{sku:"P-1",internal:"SYNTHETIC"}]);const {el}=render(<RunView route={{page:"run",source:"panel",id}}/>);
 for(let n=0;n<50&&!el.querySelector("summary");n++)await act(()=>new Promise(r=>setTimeout(r,10)));
 return {id,el};}
it("complete run includes a recipient-specific local file path",async()=>{
 const {id,el}=await panel("completed",1);expect([...el.querySelectorAll("details.menu button")].map(b=>b.textContent)).toContain("Recipient CSV");
 expect(await getRows(id)).toEqual([{sku:"P-1",internal:"SYNTHETIC"}]);});
it("incomplete/running run has no recipient delivery path",async()=>{
 for(const [s,count] of [["completed",2],["running",1]] as const){const {el}=await panel(s,count);expect(el.querySelector("details.menu")?.textContent).not.toContain("Recipient CSV");}});
