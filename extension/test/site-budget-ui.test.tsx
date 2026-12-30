import {act} from "react";import {afterEach,expect,it,vi} from "vitest";import {setLang} from "../src/ui/i18n";
import {SiteBudget} from "../src/ui/masa/SiteBudget";import {render,byText,click} from "./render";
afterEach(()=>vi.unstubAllGlobals());
function setup(offline=false){
 setLang("tr");const tools:string[]=[];
 vi.stubGlobal("chrome",{runtime:{sendMessage:async()=>({status:"connected"})},storage:{local:{get:async()=>({daemonToken:"fixture-local"})}}});
 vi.stubGlobal("fetch",async(u:string)=>{
  const name=u.split("/").pop()!;tools.push(name);
  if(offline)throw Error("offline");
  const body=name==="site_budget_status"?{policies:[{host:"shop.test",limit:100,used:100,hours:24,waiting:1,retryAt:1700000000000,runIds:["example"],clockBlocked:false}]}:{};
  return new Response(JSON.stringify(body),{status:200});
 });
 return {tools,...render(<SiteBudget recipes={[{id:"x",name:"Example",mode:"json"},{id:"y",name:"Other",mode:"maps"}]} onClose={()=>{}}/>)};
}
const settle=()=>act(()=>new Promise(r=>setTimeout(r,20)));
it("shows live constraints upfront, wait explanation on demand, no run from viewing",async()=>{
 const {el,tools}=setup();await settle();
 expect(el.querySelector("h1")?.textContent).toBe("Site trafik bütçesi");
 expect(el.textContent).toContain("yalnızca tarayıcısız JSON ve metin tarifleri");
 expect(byText(el,"p","1 iş bekliyor")).toBeTruthy();expect(byText(el,"summary","Neden limitte?")).toBeTruthy();
 expect(el.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
 expect(tools).toEqual(["site_budget_status"]);
 click(byText(el,"button","İptal et: example"));await settle();
 expect(tools).toContain("cancel_run");
});
it("read failure cannot look like zero usage or enable starting a job",async()=>{
 const {el,tools}=setup(true);await settle();expect(el.querySelector('[role="alert"]')?.textContent).toMatch(/Bütçe okunamadı/);
 expect(el.querySelector('form button:disabled')).not.toBeNull();expect(el.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);expect(tools).toEqual(["site_budget_status"]);
});
