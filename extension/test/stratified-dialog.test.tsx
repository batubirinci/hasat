import {afterEach,beforeEach,expect,it,vi} from "vitest";import {act} from "react";import {SampleDialog} from "../src/ui/grid/SampleDialog";import {render} from "./render";import {setLang} from "../src/ui/i18n";import * as shared from "../src/ui/shared";
const rows=Array.from({length:10},(_,i)=>({g:i%2?"A":"B",n:i}));
const dlg=()=>document.querySelector("dialog")!,button=(name:string)=>Array.from(dlg().querySelectorAll("button")).find(b=>b.textContent===name)!;
const go=async(name:string)=>{await act(async()=>{button(name).click();await new Promise(r=>setTimeout(r,10));});};
function setup(verify:()=>Promise<boolean>){const props={verify,scope:"panel:1",rows,columns:["g","n"],onClose:()=>{}};const root=render(<SampleDialog {...props}/>);act(()=>{const el=dlg().querySelector("select")!;el.value="g";el.dispatchEvent(new Event("change",{bubbles:true}));});return {root,props};}
beforeEach(()=>{setLang("en");HTMLDialogElement.prototype.showModal=function(){this.setAttribute("open","");};HTMLDialogElement.prototype.close=function(){this.removeAttribute("open");};});
afterEach(()=>{vi.restoreAllMocks();});
it("never exports autonomously, aborts if a row changed after preview or the verification rejects",async()=>{
 const save=vi.spyOn(shared,"download").mockImplementation(()=>{});
 for(const kind of ["false","throws"]){
  const verify=vi.fn(async()=>true);const {root}=setup(verify);await go("Preview");expect(dlg().querySelectorAll("tbody tr")).toHaveLength(2);expect(save).not.toHaveBeenCalled();
  if(kind==="false")verify.mockResolvedValue(false);else verify.mockRejectedValue(Error("offline"));await go("Sample CSV");expect(dlg().querySelector("[role=alert]")).toBeTruthy();expect(button("Sample CSV")).toBeUndefined();expect(save).not.toHaveBeenCalled();root.unmount();
 }
});
it("uses the reviewed snapshot, not a same-length replacement passed by a parent",async()=>{
 const save=vi.spyOn(shared,"download").mockImplementation(()=>{}),verify=async()=>true;
 const {root,props}=setup(verify);await go("Preview");root.rerender(<SampleDialog {...props} rows={rows.map(r=>({...r,n:r.n+1}))}/>);
 await go("Count report");expect(save).not.toHaveBeenCalled();expect(dlg().querySelector("[role=alert]")).toBeTruthy();
});
it("closing while verifying cancels pending download; repeat button presses do not start twice",async()=>{
 const save=vi.spyOn(shared,"download").mockImplementation(()=>{}),verify=vi.fn(async()=>true);const {root}=setup(verify);
 await go("Preview");let release!:(n:boolean)=>void;verify.mockImplementation(()=>new Promise(ok=>release=ok));
 act(()=>{button("Sample CSV").click();button("Sample CSV").click();});expect(verify).toHaveBeenCalledTimes(2);root.unmount();
 await act(async()=>{release(true);await Promise.resolve();});expect(save).not.toHaveBeenCalled();
});
