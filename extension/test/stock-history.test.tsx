import "./workspace-stable-peer-fixture";
import {settleWorkspace} from "./settle-workspace";
import "fake-indexeddb/auto";
import {act} from "react";
import {expect,it,vi} from "vitest";
import {RecipePage} from "../src/ui/masa/RecipePage";
import * as bridge from "../src/ui/daemon";
import {setLang} from "../src/ui/i18n";
import {render,byText,click} from "./render";
const flush=settleWorkspace;
it("opens history for a keyed recipe and distinguishes a read failure from missing observations",async()=>{
 setLang("en");vi.spyOn(bridge,"useBridgeStatus").mockReturnValue("connected");vi.spyOn(bridge,"daemonCall").mockImplementation(async(name)=>{
 if(name==="get_recipe")return {recipe:{id:"a",name:"A",key:"sku",start:{urls:[]},mode:"list"}};
 if(name==="list_runs")return {runs:[]};throw Error("unavailable");
 });
 const x=render(<RecipePage id="a"/>);await flush();let b=byText(x.el,"button","Stock history");expect(b).toBeTruthy();click(b);await flush();expect(x.el.querySelector("[role=alert]")).toBeTruthy();expect(x.el.querySelectorAll("[data-stock-day]")).toHaveLength(0);
});
it("selects a product without exposing stale history; five unknown days are excluded and keyboard focus is restored",async()=>{
 setLang("en");const days=Array.from({length:30},(_,i)=>({date:"2026-12-"+String(i+1).padStart(2,"0"),state:i<16?"in":i<25?"out":"unknown",reason:i<25?"observed":"no-run"}));vi.spyOn(bridge,"useBridgeStatus").mockReturnValue("connected");
 const call=vi.spyOn(bridge,"daemonCall").mockImplementation(async(name,args)=>{
 if(name==="get_recipe")return {recipe:{id:"a",name:"A",key:"sku",start:{urls:[]},mode:"list"}};if(name==="list_runs")return {runs:[]};
 if(name==="stock_history")return {products:["A"],days:"product" in (args??{})?days:[],summary:{in:16,out:9,unknown:5,observed:25}};throw Error("unexpected");
 });
 const x=render(<RecipePage id="a"/>);await flush();const btn=(s:string)=>byText(x.el,"button",s);click(btn("Stock history"));await flush();const pick=x.el.querySelector("select")!;act(()=>{pick.value='"A"';pick.dispatchEvent(new Event("change",{bubbles:true}));});click(btn("30-day timeline"));await flush();
 expect(x.el.querySelectorAll("[data-stock-day]")).toHaveLength(30);click(x.el.querySelector("#stock-day-26"));expect(x.el.querySelector("#stock-reason")?.textContent).toEqual("No completed scheduled observation.");
 click(btn("Data summary"));expect(x.el.querySelector("#stock-ratio")?.textContent).toEqual("In stock on 64% of 25 observed days.");click(btn("30-day timeline"));expect(document.activeElement?.id).toBe("stock-day-26");click(btn("Back to recipe"));expect(document.activeElement?.id).toBe("open-stock");expect(call.mock.calls.filter(([t])=>t==="stock_history").map(([,a])=>a)).toEqual([{id:"a"},{id:"a",product:"A"}]);
});
