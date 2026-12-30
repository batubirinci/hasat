import { act } from "react";
import { expect,it,vi } from "vitest";
import { setLang } from "../src/ui/i18n";
import { Rehearsal } from "../src/ui/masa/Rehearsal";
import { byText,click,render } from "./render";
// @ts-expect-error identical fixture as compiled browser gate
import { scenario } from "./fixtures/rehearsal-oracle.mjs";
const attach=async(input:HTMLInputElement,file:{name:string;size:number;text:()=>Promise<string>})=>{
 Object.defineProperty(input,"files",{value:[file],configurable:true});
 await act(async()=>{input.dispatchEvent(new Event("change",{bubbles:true}));await new Promise(res=>setTimeout(res,0))});
};
const file=(name:string,s:string)=>({name,size:s.length,text:async()=>s});
it("can attach regular HTML then expected JSON, review missing value, clear old result on bad upload and cancel without touching source",async()=>{
 setLang("tr");const {sample,recipe}=scenario(0),orig=JSON.stringify(recipe),close=vi.fn();
 const net=vi.spyOn(globalThis,"fetch").mockImplementation(()=>{throw Error("unexpected network attempt")});
 try{const {el}=render(<Rehearsal recipe={recipe} close={close}/>);
 const check=()=>byText(el,"button","Prova et")! as HTMLButtonElement;expect(check().disabled).toBe(true);
 const e=sample.examples[0];
 await attach(el.querySelector("input[type=file]")!,file("örnek.html",e.html.replaceAll('class="amount"','class="discount"')));
 expect(check().disabled).toBe(true);
 await attach(el.querySelectorAll<HTMLInputElement>("input[type=file]")[1],file("rows.json",JSON.stringify(e.expected)));
 expect(check().disabled).toBe(false);click(check());
 expect(el.textContent).toContain("Fark var");expect(el.textContent).toContain("Beklenen: 24,50 ₺");expect(el.textContent).toContain("Alan bulunamadı.");
 await attach(el.querySelector("input[type=file]")!,file("x.json","not JSON"));expect(check().disabled).toBe(true);
 expect(el.querySelector('[role="alert"]')?.textContent).toContain("JSON");expect(byText(el,"button","Raporu indir")).toBeUndefined();
 click(byText(el,"button","Vazgeç")??byText(el,"button","İptal"));expect(close).toHaveBeenCalledOnce();
 expect(net).not.toHaveBeenCalled();expect(JSON.stringify(recipe)).toBe(orig);
 }finally{net.mockRestore()}
});
it("a slow older file cannot overwrite a newer selection, and unsupported recipes offer no execution control",async()=>{
 setLang("en");const {sample,recipe}=scenario(0),{el,rerender}=render(<Rehearsal recipe={recipe} close={()=>{}}/>);
 const input=el.querySelector<HTMLInputElement>("input[type=file]")!;let done!:(s:string)=>void;const slow=new Promise<string>(ok=>done=ok);
 await attach(input,{name:"old.json",size:200,text:()=>slow});
 await attach(input,file("new.json",JSON.stringify(sample)));await act(async()=>{done("invalid");await slow});
 expect(el.textContent).toContain("new.json");expect(el.querySelector('[role="alert"]')).toBeNull();
 rerender(<Rehearsal key="other" recipe={{...recipe,requiresSession:true}} close={()=>{}}/>);
 expect(el.textContent).toContain("It was not run.");expect(el.querySelector("input[type=file]")).toBeNull();expect(byText(el,"button","Run rehearsal")).toBeUndefined();
});
