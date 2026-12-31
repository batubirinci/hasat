import "./workspace-stable-peer-fixture";
import {settleWorkspace} from "./settle-workspace";
import "fake-indexeddb/auto";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLang, t } from "../src/ui/i18n";
import { Recipes } from "../src/ui/masa/Recipes";
import { click, render, byText } from "./render";

beforeEach(()=>{vi.useFakeTimers({toFake:["setTimeout","clearTimeout","setInterval","clearInterval","Date"]});});
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
const tick=async(ms=1)=>{await act(async()=>{await vi.advanceTimersByTimeAsync(ms);});await settleWorkspace();};
const entry=(el:HTMLElement)=>el.querySelector("#open-site-budget");
const importButton=(el:HTMLElement)=>byText(el,"button",t("recipes.import"));
function fixture(options:{hasBudget?:boolean;recipes?:boolean;statusFail?:boolean;legacy?:boolean}={}){
  let hasBudget=Boolean(options.hasBudget),recipes=Boolean(options.recipes),listFail=false,bridge="connected";
  const tools:{tool:string;args:object}[]=[];
  vi.stubGlobal("chrome",{runtime:{sendMessage:async()=>({status:bridge})},storage:{local:{get:async()=>({daemonToken:"fixture-local"})}}});
  vi.stubGlobal("fetch",async(u:string,init:RequestInit)=>{
    const tool=u.split("/").pop()!,args=JSON.parse(String(init.body));
    tools.push({tool,args});
    if(tool==="list_recipes"){
      if(listFail)return new Response(JSON.stringify({error:"fixture unavailable"}),{status:500});
      return new Response(JSON.stringify({recipes:recipes?[{id:"r",name:"Alpha",mode:"json"}]:[],
        ...(!options.legacy&&args.include_site_budget===true?{site_budget_active:hasBudget}:{})}));
    }
    if(tool==="site_budget_status"){
      if(options.statusFail)return new Response(JSON.stringify({error:"fixture unavailable"}),{status:500});
      return new Response(JSON.stringify({policies:hasBudget?[{host:"fixture.test",limit:100,used:0,hours:24,waiting:0,retryAt:null,runIds:[],clockBlocked:false}]:[]}));
    }
    if(tool==="remove_site_budget"){hasBudget=false;return new Response(JSON.stringify({removed:true}));}
    throw Error("Unexpected API "+tool);
  });
  return {tools,setBridge:(s:string)=>{bridge=s;},failList:()=>{listFail=true;},setRecipes:(v:boolean)=>{recipes=v;}};
}
it.each(["tr","en"] as const)("a fresh unconfigured empty catalog preserves the prior import-only controls (%s)",async lang=>{
  setLang(lang);const f=fixture(),{el,unmount}=render(<Recipes/>);
  try{
    await tick();expect(el.textContent).toContain(t("recipes.empty"));
    expect(entry(el)).toBeNull();expect(importButton(el)).toBeTruthy();
    expect([...el.querySelectorAll(".page-head button")].map(b=>b.textContent)).toEqual([t("recipes.import")]);
    expect(f.tools).toContainEqual({tool:"list_recipes",args:{include_site_budget:true}});
  }finally{unmount();}
});
it("old daemon response without optional budget metadata does not change the empty screen",async()=>{
  setLang("en");fixture({legacy:true});const {el,unmount}=render(<Recipes/>);
  try {await tick();expect(entry(el)).toBeNull();expect(importButton(el)).toBeTruthy();}finally{unmount();}
});
it("a persisted budget is manageable with no recipes; retiring the last unused rule returns to empty and restores safe keyboard focus",async()=>{
  setLang("en");const f=fixture({hasBudget:true}),{el,unmount}=render(<Recipes/>);
  try{
    await tick();expect(entry(el)).not.toBeNull();click(entry(el));await tick();
    const remove=byText(el,"button",t("traffic.remove"));expect(remove).toBeTruthy();click(remove);await tick();
    expect(f.tools).toContainEqual({tool:"remove_site_budget",args:{host:"fixture.test"}});
    click(byText(el,"button",t("nav.recipes")));await tick();
    expect(entry(el)).toBeNull();expect(el.textContent).toContain(t("recipes.empty"));
    expect(document.activeElement).toBe(importButton(el));
  }finally{unmount();}
});
it("a known budget remains reachable when detail/status and subsequent list reads fail",async()=>{
  setLang("en");const f=fixture({hasBudget:true,statusFail:true}),{el,unmount}=render(<Recipes/>);
  try{
    await tick();expect(entry(el)).not.toBeNull();click(entry(el));await tick();
    expect(el.textContent).toContain(t("traffic.unavailable"));
    f.failList();click(byText(el,"button",t("nav.recipes")));await tick();
    expect(el.textContent).toContain("fixture unavailable");
    expect(entry(el)).not.toBeNull();expect(document.activeElement).toBe(entry(el));
  }finally{unmount();}
});
it("a non-empty recipe roster retains budget setup without an existing rule",async()=>{
  setLang("en");fixture({recipes:true});const {el,unmount}=render(<Recipes/>);
  try{await tick();expect(entry(el)).not.toBeNull();expect(el.querySelector("tbody a")?.textContent).toBe("Alpha");}finally{unmount();}
});
