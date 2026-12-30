import {act} from "react";import {expect,it,vi} from "vitest";import {ExportMenu} from "../src/ui/grid/ExportMenu";import {render,key} from "./render";
function rect(x:number,w:number){return new DOMRect(x,100,w,32);}
it("clamps the real menu's right-aligned panel on narrow screens, then reanchors when the viewport grows",()=>{
 const outer=render(<ExportMenu name="x" rows={[{id:1}]} columns={["id"]}/>);
 const menu=outer.el.querySelector("details")!,list=outer.el.querySelector<HTMLElement>(".menu-list")!,summary=menu.querySelector("summary")!;
 let width=390,right=177.921875,panel=190;
 const root=vi.spyOn(document.documentElement,"clientWidth","get").mockImplementation(()=>width);
 vi.spyOn(menu,"getBoundingClientRect").mockImplementation(()=>rect(right-100,100));vi.spyOn(list,"getBoundingClientRect").mockImplementation(()=>rect(right-panel,panel));
 try{
  act(()=>{menu.open=true;menu.dispatchEvent(new Event("toggle"));});
  expect(right-panel-(parseFloat(list.style.right)||0)).toBeCloseTo(8);
  width=1280;right=900;act(()=>window.dispatchEvent(new Event("resize")));expect(parseFloat(list.style.right)).toBe(0);
  width=390;right=380;act(()=>window.dispatchEvent(new Event("resize")));expect(right-(parseFloat(list.style.right)||0)).toBeCloseTo(380);
  right=387;act(()=>window.dispatchEvent(new Event("resize")));expect(right-(parseFloat(list.style.right)||0)).toBeCloseTo(382);
  key(summary,"Escape");expect(menu.open).toBe(false);expect(document.activeElement).toBe(summary);
 }finally{outer.unmount();root.mockRestore();vi.restoreAllMocks();}
});
