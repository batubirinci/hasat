import {act} from "react";import {beforeEach,expect,it,vi} from "vitest";import type {Row} from "@hasat/shared";
import * as files from "../src/ui/shared";import {RecipientDialog} from "../src/ui/grid/RecipientDialog";
import {profileStore} from "../src/core/recipientDelivery";import {setLang} from "../src/ui/i18n";import {click,render} from "./render";
// @ts-expect-error The same independent JS oracle runs in compiled MV3 checks.
import {given,cols,plans,expected} from "./fixtures/recipient-oracle.mjs";
beforeEach(()=>{localStorage.clear();document.body.replaceChildren();setLang("en");
 HTMLDialogElement.prototype.showModal=function(){this.setAttribute("open","");};
 HTMLDialogElement.prototype.close=function(){this.removeAttribute("open");};});
const dlg=()=>document.querySelector("dialog")!,button=(s:string)=>Array.from(dlg().querySelectorAll("button")).find(b=>b.textContent===s);
const select=(v:string)=>act(()=>{let e=dlg().querySelector("select")!;e.value=v;e.dispatchEvent(new Event("change",{bubbles:true}));});
const choice=(s:string)=>Array.from(dlg().querySelectorAll("label")).find(l=>l.textContent===s)?.querySelector("input");
it("chooses a recipient, hides a field and delivers the reviewed bytes, leaving source unchanged",async()=>{
 const rs=given(),orig=structuredClone(rs),down=vi.spyOn(files,"download").mockImplementation(()=>{});
 localStorage.setItem(profileStore("panel:1"),JSON.stringify(plans));render(<RecipientDialog verifySource={async()=>true} scope="panel:1" columns={cols} rows={rs} onClose={()=>{}}/>);
 expect(button("Download CSV")).toBeUndefined();select(plans[0].id);expect(choice("SKU")?.checked).toBe(true);click(choice("Stock"));click(choice("Stock"));
 click(button("Preview"));expect(dlg().querySelectorAll("th")).toHaveLength(3);expect(dlg().textContent).not.toContain("secretNote");
 await act(async()=>{click(button("Download CSV"));});expect(down).toHaveBeenCalledWith("hasat-recipient.csv",expected(plans[0].fields,Array.from({length:100},(_,i)=>i)),"text/csv;charset=utf-8");expect(rs).toEqual(orig);down.mockRestore();
});
it("switching drops unsaved permissions; changed rows cannot be saved against stale preview",async()=>{
 const rs=given(),changed=[...rs.slice(0,-1),{...rs.at(-1),SKU:"changed"}],scope="panel:2",cb=()=>{},down=vi.spyOn(files,"download").mockImplementation(()=>{});
 localStorage.setItem(profileStore(scope),JSON.stringify(plans));const ui=render(<RecipientDialog verifySource={async()=>true} scope={scope} columns={cols} rows={rs} onClose={cb}/>);
 select(plans[0].id);click(choice("secretNote"));select(plans[1].id);expect(choice("secretNote")?.checked).toBe(false);
 click(button("Preview"));ui.rerender(<RecipientDialog verifySource={async()=>true} scope={scope} columns={cols} rows={changed} onClose={cb}/>);
 await act(async()=>{click(button("Download CSV"));});expect(down).not.toHaveBeenCalled();expect(button("Download CSV")).toBeUndefined();expect(dlg().querySelector("[role=alert]")?.textContent).toContain("changed");down.mockRestore();
});
it("nested selection denied, cancel and corrupt state emit no file or leaked error values",()=>{
 const scope="panel:3",key=profileStore(scope),close=vi.fn(),down=vi.spyOn(files,"download").mockImplementation(()=>{});
 localStorage.setItem(key,JSON.stringify([{...plans[0],fields:["one"]}]));
 const ui=render(<RecipientDialog verifySource={async()=>true} scope={scope} columns={["one"]} rows={[{one:{private:"SYNTHETIC_PRIVATE"}} as unknown as Row]} onClose={close}/>);
 select(plans[0].id);click(button("Preview"));expect(dlg().textContent).not.toContain("SYNTHETIC_PRIVATE");expect(button("Download CSV")).toBeUndefined();click(button("Cancel"));expect(close).toHaveBeenCalled();ui.unmount();
 localStorage.setItem(key,"[{}]");render(<RecipientDialog verifySource={async()=>true} scope={scope} columns={cols} rows={given()} onClose={close}/>);expect(dlg().querySelector("[role=alert]")?.textContent).toContain("unavailable");expect(button("Download CSV")).toBeUndefined();expect(down).not.toHaveBeenCalled();down.mockRestore();
});

it.each(["cancel","unmount","profile changed","unchanged"] as const)("pending source read (%s) cannot send a revoked or duplicate file",async(kind)=>{
 let release!:(val:boolean)=>void;const check=vi.fn(()=>new Promise<boolean>(resolve=>{release=resolve;}));
 const scope="panel:4",key=profileStore(scope),raw=JSON.stringify(plans),down=vi.spyOn(files,"download").mockImplementation(()=>{});localStorage.setItem(key,raw);
 try{
 const ui=render(<RecipientDialog verifySource={check} scope={scope} columns={cols} rows={given()} onClose={()=>{}}/>);
 select(plans[0].id);click(button("Preview"));click(button("Download CSV"));click(button("Download CSV"));
 expect(check).toHaveBeenCalledTimes(1);expect(down).not.toHaveBeenCalled();
 if(kind==="cancel")click(button("Cancel"));else if(kind==="unmount")ui.unmount();else if(kind==="profile changed")localStorage.setItem(key,"[]");
 await act(async()=>release(true));expect(down).toHaveBeenCalledTimes(kind==="unchanged"?1:0);
 if(kind==="profile changed"){expect(button("Reload run")).toBeDefined();expect(localStorage.getItem(key)).toBe("[]");}
 if(kind==="cancel"||kind==="unmount")expect(localStorage.getItem(key)).toBe(raw);
 }finally{down.mockRestore();}
});
