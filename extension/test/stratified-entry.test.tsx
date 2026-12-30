import {act} from "react";import {expect,it,vi} from "vitest";
import {ExportMenu} from "../src/ui/grid/ExportMenu";import {setLang} from "../src/ui/i18n";import {render} from "./render";
it("places a full-source sample inside the existing menu only for complete unfiltered nonempty runs",async()=>{
 setLang("en");const rows=[{g:"a"},{g:"b"}],verifyRecipient=vi.fn(async()=>true);
 for(const [complete,shown,full,want] of [[true,rows,rows,true],[false,rows,rows,false],[true,[],[],false],[true,rows.slice(1),rows,false]] as const){
  const {el,unmount}=render(<ExportMenu name="demo" columns={["g"]} rows={[...shown]} sampleSource={[...full]} recipientScope={complete?"panel:1":undefined} verifyRecipient={verifyRecipient}/>);
  const m=el.querySelector("details")!;expect(m.open).toBe(false);expect(m.textContent?.includes("Sample rows")).toBe(want);unmount();
 }
 expect(verifyRecipient).not.toHaveBeenCalled();
});
