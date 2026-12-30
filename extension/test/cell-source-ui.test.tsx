import { act } from "react";
import { beforeAll, expect, it, vi } from "vitest";
import { DataGrid } from "../src/ui/grid/DataGrid";
import { bindProof } from "../src/core/cellSource";
import { setLang } from "../src/ui/i18n";
import { click, key, render } from "./render";

beforeAll(()=>{setLang("en");vi.spyOn(Element.prototype,"clientHeight","get").mockReturnValue(600);vi.spyOn(Element.prototype,"clientWidth","get").mockReturnValue(900);});
it("opens the clicked row's true evidence, restores focus, shows a clear empty state for a same-valued legacy row",()=>{
 const first={price:"45 TL"},second={price:"45 TL"};
 bindProof(first,[[0,"Old price","definition"]]);
 const {el}=render(<DataGrid columns={["price"]} rows={[first,second]}/>);
 const buttons=el.querySelectorAll<HTMLButtonElement>('button[aria-label="Inspect cell source"]');
 expect(buttons).toHaveLength(2);
 click(buttons[0]);expect(el.querySelector("[data-source-label]")?.textContent).toBe("Old price");
 expect(el.querySelector("[data-source-quote]")?.textContent).toBe("45 TL");
 const close=el.querySelector<HTMLButtonElement>(".source-inspector button")!;
 expect(document.activeElement).toBe(close);key(close,"Escape");expect(document.activeElement).toBe(buttons[0]);expect(el.querySelector(".source-inspector")).toBeNull();
 click(buttons[1]);expect(el.querySelector("[data-source-unavailable]")?.textContent).toBe("No source evidence was captured for this cell.");
 expect(el.querySelector("[data-source-quote]")).toBeNull();
 act(()=>void el.querySelector<HTMLButtonElement>(".source-inspector button")!.click());expect(el.querySelector(".source-inspector")).toBeNull();
});
