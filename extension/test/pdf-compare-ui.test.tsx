import {act} from "react";import {beforeEach,expect,it,vi} from "vitest";
import {PdfCompare} from "../src/ui/masa/PdfCompare";import {render,click} from "./render";import {setLang} from "../src/ui/i18n";
class LocalWorker{
 static seen:LocalWorker[]=[];terminated=false;last:any;onmessage:((x:{data:any})=>void)|null=null;onerror:()=>void=()=>{};
 constructor(readonly url:string,readonly options:unknown){LocalWorker.seen.push(this);}postMessage(m:any){this.last=m;}terminate(){this.terminated=true;}
}
beforeEach(()=>{LocalWorker.seen=[];vi.stubGlobal("Worker",LocalWorker);vi.stubGlobal("chrome",{runtime:{getURL:(s:string)=>"chrome-extension://local/"+s}});setLang("en");});
const bytes=new Uint8Array([37,80,68,70]).buffer,choose=(e:HTMLElement,s:string,name:string,fn=async()=>bytes,size=bytes.byteLength)=>{const input=e.querySelector("#pdf-input-"+s)!;
 Object.defineProperty(input,"files",{configurable:true,value:[{name,size,arrayBuffer:fn}]});act(()=>input.dispatchEvent(new Event("change",{bubbles:true})));};
const flush=()=>act(()=>new Promise<void>(r=>setTimeout(r,0)));
it("does not read either file until requested, clears previous source on reselection, and returns from the physical source to its trigger",async()=>{
 const {el}=render(<PdfCompare/>),r=vi.fn(async()=>bytes);
 choose(el,"before","old.pdf",r);choose(el,"after","new.pdf",r);expect(r).not.toHaveBeenCalled();
 click(el.querySelector("#pdf-compare"));await flush();expect(r).toHaveBeenCalledTimes(2);
 const w=LocalWorker.seen[0];expect(w.url).toBe("chrome-extension://local/pdf-worker.js");
 const part={page:2,start:0,end:1,text:"Article 2. OLD."},nov={...part,text:"Article 2. NEW."};
 act(()=>w.onmessage?.({data:{type:"result",before:[{number:2,lines:[{text:part.text},{text:"Neighbor text"}]}],after:[{number:2,lines:[{text:nov.text}]}],changes:[{kind:"edited",before:{parts:[part]},after:{parts:[nov]}}],uncertain:0}}));
 click(el.querySelector("#pdf-change-0"));click(el.querySelector("#pdf-src-before-0"));expect(el.querySelector("#pdf-page-text mark")?.textContent).toBe(part.text);
 expect(el.querySelector("#pdf-page-text")?.textContent).toContain("Neighbor text");expect(el.querySelector(".pdf-card .pdf-filename")?.textContent).toBe("old.pdf");
 click(el.querySelector("#pdf-source-back"));expect(document.activeElement?.id).toBe("pdf-src-before-0");expect(el.querySelector("#pdf-name-before")?.textContent).toBe("old.pdf");
 choose(el,"after","replacement.pdf");expect(el.querySelector("#pdf-status")).toBeNull();expect(el.querySelector(".pdf-pair")).toBeNull();
});
it("cancel or close invalidates slow file reads and stale worker messages",async()=>{
 const {el,unmount}=render(<PdfCompare/>);let finish!:()=>void;
 choose(el,"before","slow.pdf",()=>new Promise<ArrayBuffer>(r=>{finish=()=>r(bytes)}));choose(el,"after","after.pdf");click(el.querySelector("#pdf-compare"));
 click(el.querySelector("#pdf-cancel"));finish();await flush();expect(LocalWorker.seen).toHaveLength(0);expect(el.querySelector("#pdf-status")).toBeNull();
 choose(el,"before","old.pdf");choose(el,"after","after.pdf");click(el.querySelector("#pdf-compare"));await flush();const w=LocalWorker.seen[0];
 click(el.querySelector("#pdf-cancel"));expect(w.terminated).toBe(true);act(()=>w.onmessage?.({data:{type:"error",reason:"invalid"}}));expect(el.querySelector('[role=alert]')).toBeNull();
 choose(el,"before","old.pdf");choose(el,"after","after.pdf");click(el.querySelector("#pdf-compare"));await flush();const later=LocalWorker.seen[1];unmount();expect(later.terminated).toBe(true);
});
it("rejects over-limit input before byte reading or worker creation",()=>{
 const {el}=render(<PdfCompare/>),read=vi.fn(async()=>bytes);choose(el,"after","big.pdf",read,12*1024*1024+1);choose(el,"before","old.pdf",read);click(el.querySelector("#pdf-compare"));expect(el.querySelector("#pdf-status")?.textContent).toMatch(/limits/);expect(read).not.toHaveBeenCalled();expect(LocalWorker.seen).toHaveLength(0);
});

it("names the physical pages when a scan prevents comparison; never says no text changes",async()=>{
 const {el}=render(<PdfCompare/>);
 choose(el,"before","old.pdf");choose(el,"after","new.pdf");click(el.querySelector("#pdf-compare"));await flush();
 const req=LocalWorker.seen[0];act(()=>req.onmessage?.({data:{type:"result",before:[{number:2,lines:[],uncertain:true}],after:[{number:4,lines:[],uncertain:true}],changes:[],uncertain:2}}));
 expect(el.querySelector("#pdf-status")?.textContent).toContain("paused");
 expect(el.querySelector("#pdf-unreadable")?.textContent).toContain("Previous PDF · Pages 2");expect(el.querySelector("#pdf-unreadable")?.textContent).toContain("New PDF · Pages 4");
 expect(el.querySelector(".pdf-list")).toBeNull();expect(el.textContent).not.toContain("No text changes");
 choose(el,"after","scan.pdf");click(el.querySelector("#pdf-compare"));await flush();
 act(()=>LocalWorker.seen[1].onmessage?.({data:{type:"error",reason:"noText",side:"after",pages:[1,2]}}));
 expect(el.querySelector('[role="alert"]')?.textContent).toContain("OCR");expect(el.querySelector("#pdf-unreadable")?.textContent).toBe("New PDF · Pages 1, 2");
 click(el.querySelector("#pdf-cancel"));expect(el.querySelector("#pdf-unreadable")).toBeNull();expect(el.querySelector("#pdf-status")).toBeNull();
});
