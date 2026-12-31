import "./workspace-stable-peer-fixture";
import "fake-indexeddb/auto";
import {act} from "react";import {beforeEach,expect,it,vi} from "vitest";
import {addRows,createTable,replaceRows,updateTable} from "../src/db";
import {RunView} from "../src/ui/masa/RunView";import {setLang} from "../src/ui/i18n";
import {profileStore} from "../src/core/recipientDelivery";import {render,click,byText} from "./render";import * as files from "../src/ui/shared";
const p={id:"00000001-0000-4000-a000-000000000001",name:"Customer",fields:["sku"]};
vi.stubGlobal("chrome",{runtime:{sendMessage:async()=>({status:"connected"})},storage:{local:{get:async()=>({daemonToken:"ab".repeat(32)})}}});
const wait=async(ok:()=>boolean)=>{for(let i=0;i<100&&!ok();i++)await act(()=>new Promise(r=>setTimeout(r,5)));expect(ok()).toBe(true);};
beforeEach(()=>{setLang("en");localStorage.clear();HTMLDialogElement.prototype.showModal=function(){this.setAttribute("open","")};HTMLDialogElement.prototype.close=function(){this.removeAttribute("open")};});
const menu=()=>byText(document,"button","Recipient CSV");
async function review(){await wait(()=>!!menu());click(menu());const sel=document.querySelector("dialog select") as HTMLSelectElement;
 act(()=>{sel.value=p.id;sel.dispatchEvent(new Event("change",{bubbles:true}));});click(byText(document,"button","Preview"));expect(document.querySelector("dialog td")?.textContent).toBe("A");}
async function save(){click(byText(document,"button","Download CSV"));await act(()=>new Promise(r=>setTimeout(r,35)));}
it.each(["field","schema","status","fresh"] as const)("reads persisted IndexedDB at delivery: %s",async(which)=>{
 const id=await createTable({name:"Test",url:"",kind:"list",createdAt:71,columns:["sku","note"],rowCount:1,status:"completed"});
 await addRows(id,0,[{sku:"A",note:"hidden"}]);localStorage.setItem(profileStore("panel:"+id),JSON.stringify([p]));
 const down=vi.spyOn(files,"download").mockImplementation(()=>{});try{
 render(<RunView route={{page:"run",source:"panel",id}}/>);await review();
 if(which==="field")await replaceRows(id,[{sku:"B",note:"hidden"}]);
 if(which==="schema")await updateTable(id,{columns:["oldSku","note"]});
 if(which==="status")await updateTable(id,{status:"partial"});
 await save();expect(down.mock.calls).toHaveLength(which==="fresh"?1:0);if(which!=="fresh")expect(document.querySelector("dialog [role=alert]")).not.toBeNull();
 }finally{down.mockRestore();}
});
it.each(["changed","identity","unavailable","fresh"] as const)("rechecks the same completed authenticated daemon pages at save: %s",async(which)=>{
 const id="00000001-0000-4000-a000-000000000008",now="2026-12-30T12:00:00Z";
 const rows=Array.from({length:501},(_,i)=>({sku:i?"SKU-"+i:"A",note:"hidden"})),req:number[]=[];
 let updated=false;
 const fetcher=vi.fn(async(u:string,opts:RequestInit)=>{
   if(u.endsWith("/list_runs"))return Response.json({runs:[]});
   const a=JSON.parse(String(opts.body));req.push(a.offset);if(updated&&which==="unavailable")return new Response("unavailable",{status:503});
   const tail=a.offset===500;
   return Response.json({run_id:updated&&which==="identity"?"other":id,started_at:now,finished_at:now,status:"completed",row_count:501,mode:"list",rows:tail?(updated&&which==="changed"?[{sku:"different final row",note:"hidden"}]:rows.slice(500)):rows.slice(0,500),next_offset:tail?null:500});
 });
 vi.stubGlobal("fetch",fetcher);localStorage.setItem(profileStore("daemon:"+id),JSON.stringify([p]));
 const down=vi.spyOn(files,"download").mockImplementation(()=>{});try{
  render(<RunView route={{page:"run",source:"daemon",id}}/>);await review();updated=true;await save();
  expect(down.mock.calls).toHaveLength(which==="fresh"?1:0);if(which==="fresh")expect(req).toEqual([0,500,0,500]);
 }finally{down.mockRestore();vi.unstubAllGlobals();vi.stubGlobal("chrome",{runtime:{sendMessage:async()=>({status:"connected"})},storage:{local:{get:async()=>({daemonToken:"ab".repeat(32)})}}});}
});

it("refuses the previously reviewed filtered subset when an unselected field now changes membership",async()=>{
 const tableRows=[{sku:"A",note:"include-key"},{sku:"B",note:"exclude-key"}];
 const id=await createTable({name:"Synthetic",url:"",kind:"list",createdAt:71,columns:["sku","note"],rowCount:2,status:"completed"});
 await addRows(id,0,tableRows);localStorage.setItem(profileStore("panel:"+id),JSON.stringify([p]));
 const down=vi.spyOn(files,"download").mockImplementation(()=>{});try{
 const ui=render(<RunView route={{page:"run",source:"panel",id}}/>);await wait(()=>!!menu());
 act(()=>{const e=ui.el.querySelector("input[type=search]") as HTMLInputElement;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(e,"include-key");e.dispatchEvent(new Event("input",{bubbles:true}));});
 await review();expect([...document.querySelectorAll("dialog tbody td")].map(x=>x.textContent)).toEqual(["A"]);
 await replaceRows(id,[tableRows[0],{sku:"B",note:"include-key"}]);await save();
 expect(down).not.toHaveBeenCalled();expect(byText(document,"button","Reload run")).not.toBeUndefined();
 }finally{down.mockRestore();}
});
