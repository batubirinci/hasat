import {act} from "react";import {beforeEach,afterEach,it,expect,vi} from "vitest";import {GeoDialog} from "../src/ui/grid/GeoDialog";import {setLang} from "../src/ui/i18n";import * as files from "../src/ui/shared";import {render} from "./render";
const data=[{id:1,longitude:0,latitude:0},{id:2,longitude:2,latitude:2},{id:3,longitude:-2,latitude:-2}];const cols=["id","latitude","longitude"];
beforeEach(()=>{setLang("en");HTMLDialogElement.prototype.showModal=function(){this.setAttribute("open","");};HTMLDialogElement.prototype.close=function(){this.removeAttribute("open");};});afterEach(()=>vi.restoreAllMocks());
const dlg=()=>document.querySelector("dialog")!,btn=(s:string)=>[...dlg().querySelectorAll("button")].find(b=>b.textContent===s)!;
const go=async(s:string)=>{await act(async()=>btn(s).click());};
function enter(n:number,k:number){const input=dlg().querySelectorAll("input")[n];act(()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,String(k));input.dispatchEvent(new Event("input",{bubbles:true}));});}
async function corners(){for(const [lat,lon] of [[-1,-1],[-1,1],[1,1],[1,-1]]){enter(0,lat);enter(1,lon);await go("Add corner");}await go("Show selected");}
it("blocks fresh-check rejection, exceptions and changed source separately from no results",async()=>{
 const down=vi.spyOn(files,"download").mockImplementation(()=>{});for(const mode of ["stale","error","replaced"]){const verify=vi.fn(async()=>true),props={rows:data,columns:cols,verify,onClose:()=>{}};const root=render(<GeoDialog {...props}/>);await corners();expect(dlg().querySelectorAll("tbody tr")).toHaveLength(1);expect(down).not.toHaveBeenCalled();
 if(mode==="replaced")root.rerender(<GeoDialog {...props} rows={data.map(r=>({...r,id:r.id*2}))}/>);else{mode==="stale"?verify.mockResolvedValue(false):verify.mockRejectedValue(Error("unreachable"));await go("Export selected CSV");}
 expect(dlg().querySelector("[role=alert]")).toBeTruthy();expect(btn("Export selected CSV")).toBeUndefined();expect(down).not.toHaveBeenCalled();root.unmount();}
});
it("does not dispatch a late export after cancel/unmount",async()=>{const down=vi.spyOn(files,"download").mockImplementation(()=>{}),verify=vi.fn(async()=>true);
 const root=render(<GeoDialog rows={data} columns={cols} verify={verify} onClose={()=>root.unmount()}/>);await corners();let release!:(x:boolean)=>void;verify.mockImplementation(()=>new Promise(r=>{release=r;}));act(()=>btn("Export selected CSV").click());await go("Cancel");await act(async()=>release(true));expect(down).not.toHaveBeenCalled();
});
