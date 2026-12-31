import {act} from "react";
import {beforeEach,expect,it,vi} from "vitest";
import {WorkspaceTransfer} from "../src/ui/masa/WorkspaceTransfer";
import * as bridge from "../src/ui/daemon";
import * as coord from "../src/workspace-coordinator";
import * as db from "../src/db";
import * as save from "../src/ui/shared";
import {setLang} from "../src/ui/i18n";
import {render,click} from "./render";
const flush=()=>act(()=>new Promise<void>(ok=>setTimeout(ok,0)));
function file(el:HTMLElement,s:string,size=s.length){const input=el.querySelector("#ws-input") as HTMLInputElement;Object.defineProperty(input,"files",{configurable:true,value:[{size,text:()=>Promise.resolve(s)}]});act(()=>{input.dispatchEvent(new Event("change",{bubbles:true}))});}
const generation="10000000-1111-4000-8000-111111111111";const summary={generation,recipes:5,runs:20,rows:40,newRecipes:5,newRuns:10,conflicts:0},pack=(label:string)=>JSON.stringify({label,data:{panels:[]}}),panel:coord.Panel={meta:{name:"Panel 1",kind:"list",url:"https://catalog.example.invalid/products",id:1,createdAt:1700000000000,columns:["sku"],rowCount:1,status:"completed"},rows:[{sku:"SKU-1"}]};
it("exports only explicit choices, and refuses unsupported rows before any daemon request",async()=>{
 setLang("en");vi.spyOn(db,"listTables").mockResolvedValue([panel.meta]);const read=vi.spyOn(coord,"readWorkspacePanels").mockResolvedValue([panel]);const call=vi.spyOn(bridge,"daemonCall").mockImplementation(async(_,x)=>x&&"action" in x&&x.action==="identity"?{generation}:{file:"data"}),download=vi.spyOn(save,"download").mockImplementation(()=>{});
 const {el}=render(<WorkspaceTransfer recipes={[{id:"catalog-1",name:"Catalog 1"},{id:"catalog-2",name:"Catalog 2"}]} onClose={()=>{}}/>);await flush();
 expect(document.activeElement?.id).toBe("ws-title");expect((el.querySelector("#ws-export") as HTMLButtonElement).disabled).toBe(true);expect(call.mock.calls.map(([,x])=>(x as any).action)).toEqual(["identity"]);
 click(el.querySelectorAll(".workspace-picks label input")[2]);click(el.querySelector("#ws-history"));click(el.querySelector("#ws-export"));await flush();
 expect(call).toHaveBeenCalledWith("workspace_transfer",{action:"export",if_generation:generation,recipe_ids:["catalog-2"],history:false});expect(download).toHaveBeenCalledWith("hasat.workspace.json","data","application/json");
 click(el.querySelector("#ws-panel-open"));click(el.querySelector("#ws-panel-all"));click(el.querySelector("#ws-export"));await flush();expect(call.mock.calls.at(-1)?.[1]).toEqual({action:"export",if_generation:generation,recipe_ids:["catalog-2"],history:false,panels:[panel]});
 const count=call.mock.calls.length;read.mockResolvedValue([{...panel,rows:[{password:"synthetic"}]}]);click(el.querySelector("#ws-export"));await flush();expect(call).toHaveBeenCalledTimes(count);expect(el.querySelector("#ws-result")?.getAttribute("role")).toBe("alert");
});
it("no write without preview + explicit commit; conflicts, repeats, oversize, malformed deny; uncertain outcomes are never reported as no-op",async()=>{
 setLang("tr");vi.spyOn(db,"listTables").mockResolvedValue([]);const call=vi.spyOn(bridge,"daemonCall").mockImplementation(async(_,args)=>{const a=args as any;if(a.action==="identity")return {generation};if(a.file==="bad")throw Error("must-not-echo");if(a.file===pack("conflict"))return {...summary,conflicts:1,conflictIds:["catalog-2"]};if(a.file===pack("repeat"))return {...summary,newRecipes:0,newRuns:0};return summary;});
 const commit=vi.spyOn(coord,"importWorkspace").mockResolvedValue({...summary,newPanels:10});const {el}=render(<WorkspaceTransfer recipes={[]} onClose={()=>{}}/>);await flush();
 for(const [s,size] of [[pack("conflict"),80],[pack("repeat"),60],["bad",3],["oversize",480001]] as const){file(el,s,size);await flush();expect(el.querySelector("#ws-import")).toBeNull();expect(el.textContent).not.toContain("must-not-echo");expect(document.activeElement?.id).toBe("ws-result");}
 expect(call.mock.calls.map(([,x])=>(x as any).action)).toEqual(["identity","preview","preview","preview"]);expect(commit).not.toHaveBeenCalled();file(el,pack("ok"));await flush();click(el.querySelector("#ws-import"));await flush();expect(commit).toHaveBeenCalledWith(pack("ok"),expect.any(Function),generation);expect(el.querySelector("#ws-import")).toBeNull();
 commit.mockRejectedValue(Error("workspace:pending"));file(el,pack("uncertain"));await flush();click(el.querySelector("#ws-import"));await flush();expect(el.querySelector("#ws-result")?.textContent).toMatch(/doğrulanamadı/);expect(el.querySelector("#ws-result")?.textContent).not.toMatch(/değişmedi/);
});

it("explicit public-content review is cancellable; source and target do not commit or download before their own acknowledgement",async()=>{
 setLang("en");vi.spyOn(db,"listTables").mockResolvedValue([]);let changed=false;
 const review={digest:"a".repeat(64),items:[{field:"note",value:"Seramik kupa vitrinde sunulur · 2 件"}]};
 const call=vi.spyOn(bridge,"daemonCall").mockImplementation(async(_,args)=>{const a=args as any;if(a.action==="identity")return {generation};if(a.action==="preview")return {...summary,review};if(a.action==="prepare")return {...summary};if(!a.review_digest)return {review,generation};if(changed)throw Error("workspace:changed");expect(a.review_digest).toBe(review.digest);return {file:"approved contents"};});
 const commit=vi.spyOn(coord,"importWorkspace").mockImplementation(async(f,t)=>{await t!({action:"prepare",file:f});return {...summary,newPanels:0};}),download=vi.spyOn(save,"download").mockImplementation(()=>{});
 const {el}=render(<WorkspaceTransfer recipes={[{id:"catalog-1",name:"Catalog 1"}]} onClose={()=>{}}/>);await flush();click(el.querySelector("#ws-all"));click(el.querySelector("#ws-export"));await flush();
 expect(el.querySelector(".workspace-value")?.textContent).toBe(review.items[0].value);expect((el.querySelector("#ws-confirm-export") as HTMLButtonElement).disabled).toBe(true);
 click(el.querySelector("#ws-cancel-review"));expect(download).not.toHaveBeenCalled();expect(el.querySelector("#ws-reviewed")).toBeNull();
 click(el.querySelector("#ws-export"));await flush();click(el.querySelector("#ws-reviewed"));changed=true;click(el.querySelector("#ws-confirm-export"));await flush();expect(download).not.toHaveBeenCalled();expect(el.querySelector("#ws-result")?.textContent).toContain("changed");expect(el.querySelector("#ws-reviewed")).toBeNull();
 changed=false;click(el.querySelector("#ws-export"));await flush();click(el.querySelector("#ws-reviewed"));click(el.querySelector("#ws-confirm-export"));await flush();expect(download).toHaveBeenCalledTimes(1);
 file(el,pack("candidate"));await flush();expect((el.querySelector("#ws-import") as HTMLButtonElement).disabled).toBe(true);expect(commit).not.toHaveBeenCalled();click(el.querySelector("#ws-cancel-review"));expect(commit).not.toHaveBeenCalled();
 file(el,pack("candidate"));await flush();click(el.querySelector("#ws-reviewed"));click(el.querySelector("#ws-import"));await flush();expect(commit).toHaveBeenCalledTimes(1);expect(call.mock.calls.at(-1)?.[1]).toEqual({action:"prepare",file:pack("candidate"),if_generation:generation,review_digest:review.digest});
});

beforeEach(()=>{vi.spyOn(bridge,"responsePeer").mockReturnValue(generation);});
it("repair after the first preview invalidates the rendered form and requires a fresh choice",async()=>{
 setLang("en");vi.spyOn(db,"listTables").mockResolvedValue([]);vi.spyOn(bridge,"daemonCall").mockImplementation(async(_,a)=>(a as any).action==="identity"?{generation}:summary);
 const commit=vi.spyOn(coord,"importWorkspace");const {el}=render(<WorkspaceTransfer recipes={[]} onClose={()=>{}}/>);await flush();file(el,pack("one"));await flush();expect(el.querySelector("#ws-import")).not.toBeNull();
 act(()=>window.dispatchEvent(new Event("hasat-pairing-changed")));expect(el.querySelector("#ws-import")).toBeNull();expect(commit).not.toHaveBeenCalled();expect((el.querySelector("#ws-choose") as HTMLButtonElement).disabled).toBe(true);expect(el.querySelector("#ws-result")?.textContent).toContain("Paired service changed");
});
