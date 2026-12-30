import { act } from "react";
import { expect,it,vi } from "vitest";
import { setLang } from "../src/ui/i18n";
import { Rehearsal } from "../src/ui/masa/Rehearsal";
import { byText,click,render } from "./render";
// @ts-expect-error shared frozen JS fixtures
import { scenario } from "./fixtures/rehearsal-oracle.mjs";
// @ts-expect-error harness module, actual product rendered below
import { waitForAttachedSample } from "../scripts/rehearsal-ready.mjs";

it("waits for the actual selected file before sending Enter during an asynchronous File.text()",async()=>{
 setLang("tr");
 const {recipe,sample}=scenario(1,true),{el}=render(<Rehearsal recipe={recipe} close={()=>{}}/>);
 const btn=()=>byText(el,"button","Prova et")! as HTMLButtonElement;
 const filename="B02[probe].json";
 let resolve!:(raw:string)=>void;
 const slow=new Promise<string>(ok=>resolve=ok), raw=JSON.stringify(sample);
 const input=el.querySelector<HTMLInputElement>("input[type=file]")!;
 Object.defineProperty(input,"files",{value:[{name:filename,size:raw.length,text:()=>slow}],configurable:true});
 // Native setFiles can finish before File.text() resolves. Reproduce that ordering exactly.
 await act(async()=>{input.dispatchEvent(new Event("change",{bubbles:true}));});
 expect(btn().disabled).toBe(true);expect(el.querySelector(".rehearsal strong")).toBeNull();
 const enabledLocator={query:"button:enabled"};
 const observed: string[]=[];
 // Playwright locator-wait adapter backed by the actual React UI, no mocked product behavior.
 // Release File.text only at the observable readiness boundary instead of relying on a timer.
 const statusWait=vi.fn(async(pattern:RegExp)=>{
  expect(pattern.test("obsolete.json · 1 örnek")).toBe(false);
  expect(pattern.test("B02probe.json · 1 örnek")).toBe(false);
  await act(async()=>{resolve(raw);await slow;});
  const status=[...el.querySelectorAll('.rehearsal [role="status"]')].find(s=>pattern.test(s.textContent??""));
  expect(status?.textContent).toBe(filename+" · 1 örnek");
  observed.push("current-file");
 });
 const enabledWait=vi.fn(async()=>{expect(btn().disabled).toBe(false);observed.push("enabled");});
 const panel={
  getByRole(role:string){expect(role).toBe("status");return {filter({hasText}:{hasText:RegExp}){return {waitFor:()=>statusWait(hasText)}}}},
  locator(query:string){expect(query).toBe("button:enabled");return enabledLocator}
 };
 const check={and(other:typeof enabledLocator){expect(other).toBe(enabledLocator);return {waitFor:enabledWait}}};
 try{
  await waitForAttachedSample(panel,check,filename);
  // A native click on a disabled button has no effect, just like the CI Enter.
  click(btn());
  expect(el.querySelector(".rehearsal strong")?.textContent).toBe("Fark var");
  expect(observed).toEqual(["current-file","enabled"]);
  expect(statusWait).toHaveBeenCalledOnce();expect(enabledWait).toHaveBeenCalledOnce();
 }finally{await act(async()=>{resolve(raw);await slow;});}
});
