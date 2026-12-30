import {expect,it,vi} from "vitest";
import {ExportMenu} from "../src/ui/grid/ExportMenu";import {setLang} from "../src/ui/i18n";import {render} from "./render";
it("offers local area selection in existing export menu only on a complete unfiltered source",()=>{
 setLang("en");const all=[{latitude:0,longitude:0},{latitude:2,longitude:1}];
 for(const [scope,rows,want] of [["panel:1",all,true],["daemon:1",all,true],[undefined,all,false],["panel:1",all.slice(1),false]] as const){
 const x=render(<ExportMenu recipientScope={scope} columns={["latitude","longitude"]} name="run" rows={rows} sampleSource={all} verifyRecipient={vi.fn(async()=>true)}/>);
 expect(x.el.querySelector("details")?.textContent?.includes("Select by area")).toBe(want);x.unmount();}
});
