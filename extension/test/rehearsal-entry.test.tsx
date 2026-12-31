import "./workspace-stable-peer-fixture";
import {settleWorkspace} from "./settle-workspace";
import "fake-indexeddb/auto";
import { act } from "react";
import { expect, it, vi } from "vitest";
import { setLang } from "../src/ui/i18n";
import { RecipePage } from "../src/ui/masa/RecipePage";
import { render } from "./render";
// @ts-expect-error shared JS oracle
import { scenario } from "./fixtures/rehearsal-oracle.mjs";
it("offers an offline rehearsal on the selected actual recipe without running it",async()=>{
 setLang("tr");
 vi.stubGlobal("chrome",{runtime:{sendMessage:async()=>({status:"connected"})},storage:{local:{get:async()=>({daemonToken:"fixture"})}}});
 const api=vi.fn(async(url:string)=>new Response(JSON.stringify(url.endsWith("/get_recipe")?{recipe:scenario(0).recipe}:{runs:[]})));
 vi.stubGlobal("fetch",api);
 try {const {el,unmount}=render(<RecipePage id="r01"/>);
 await settleWorkspace();
 expect(el.querySelector("h1")?.textContent).toBe("Katalog 01");
 expect([...el.querySelectorAll("button")].some(b=>b.textContent==="Prova")).toBe(true);
 expect(api.mock.calls.some(([u])=>u.endsWith("/run_recipe"))).toBe(false);
 unmount();
 }finally{vi.unstubAllGlobals()}
});
