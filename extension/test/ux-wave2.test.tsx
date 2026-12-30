import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { setLang, t } from "../src/ui/i18n";
import { ListTool } from "../src/ui/sidepanel/ListTool";
import { byText, click, render } from "./render";

// Component-level RED/GREEN for duplicate guidance. Browser frames separately exercise the real MV3 picker.
describe.each(["tr", "en"] as const)("one live instruction: %s", (lang) => {
  it("swaps the introduction for one cancellable selection instruction and restores it on cancel", async () => {
    const listeners = new Set<(msg: unknown, sender: unknown) => void>();
    let pending = "";
    vi.stubGlobal("chrome", {
      tabs: { query: async () => [{id: 3, url: "http://127.0.0.1/catalog"}],
        sendMessage: async (_id: number, m: {id: string;cmd: string}) => {
          if (m.cmd === "pick") pending = m.id;
          if (m.cmd === "cancelPick") listeners.forEach(fn=>fn({type:"picked",id:pending,cancelled:true},{tab:{id:3}}));
        }},
      scripting: {executeScript:async()=>[]},
      runtime: {onMessage:{addListener:(l:never)=>listeners.add(l),removeListener:(l:never)=>listeners.delete(l)}}
    });
    setLang(lang);
    const {el}=render(<ListTool run={null} onStop={()=>{}} onRun={()=>{}} onHome={()=>{}} />);
    try {
      const start=byText(el,"button",t("list.pick")) as HTMLButtonElement;
      expect(el.textContent).toContain(t("list.intro"));
      await act(async()=>{click(start);});
      expect(pending).toBeTruthy();
      expect(el.querySelector('[role=status]')?.textContent).toBe(t("list.pickHint"));
      expect(el.querySelector('[role=status]')?.textContent).toMatch(lang === "tr" ? /sayfadaki/i : /on the page/i);
      expect(start.disabled).toBe(true);
      expect(el.textContent).not.toContain(t("list.intro"));
      const cancel=byText(el,"button",t("common.cancelPick"));
      await act(async()=>{click(cancel);});
      expect(el.querySelector('[role=alert]')?.textContent).toBe(t("err.pickCancelled"));
      expect(el.textContent).toContain(t("list.intro"));
      expect(el.querySelector('[role=status]')).toBeNull();
      expect(start.disabled).toBe(false);
    } finally {vi.unstubAllGlobals();}
  });
});

import {readFileSync} from "node:fs";
import path from "node:path";
import {clean} from "@hasat/shared";
import {pageLists} from "../src/core/autodetect";
import {readList} from "../src/core/extract";

it("fixture oracle: four source headers and three derived amount columns, all in order",()=>{
  document.body.innerHTML=readFileSync(path.join(process.cwd(),"extension/test/fixtures/ux-wave2-catalog.html"),"utf8");
  const selected=pageLists(document).lists[0].list;
  expect(selected.fields.map(f=>f.name)).toEqual(["current_price","old_price","member_price","other"]);
  const result=clean(readList(document,selected).rows);
  expect(result.columns).toEqual(["current_price","current_price_amount","old_price","old_price_amount","member_price","member_price_amount","other"]);
  expect(result.rows).toHaveLength(10);
  expect(result.columns.map(k=>String(result.rows[0][k]))).toEqual(["21 TL","21","41 TL","41","11 TL","11","Unlabelled 1"]);
});
