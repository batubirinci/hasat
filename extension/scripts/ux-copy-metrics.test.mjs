import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {words,assertTextGeometry,compare,dictionary,verifyDictionaries} from "./ux-copy-metrics.mjs";
const c=JSON.parse(await fs.readFile(new URL("./ux-copy-contract.json",import.meta.url),"utf8"));
const rect={left:10,top:10,right:40,bottom:20,width:30,height:10,hit:Array(9).fill(true)};
const good={viewport:{width:390,height:844},scrollX:0,documentWidth:390,texts:[{rects:[rect]}]};
test("frozen word count matches both locales including arrow gesture",()=>{
 for(const r of c.items){assert.equal(words(r.before),r.oldWords);assert.equal(words(r.after),r.newWords)}
 assert.equal(words("←/→ · çift-tık · don't"),3);
});
test("geometry rejects partial clipping, an occluded edge, an extra clipped line, empty text and document overflow",()=>{
 assert.equal(assertTextGeometry(good),1);
 for(const g of [{...good,texts:[{rects:[{...rect,left:-3}]}]},{...good,texts:[{rects:[{...rect,hit:[false,...Array(8).fill(true)]}]}]},{...good,texts:[{rects:[rect,{...rect,top:840,bottom:850}]}]},{...good,texts:[{rects:[]}]},{...good,documentWidth:391.5}])assert.throws(()=>assertTextGeometry(g));
});
function samples(){
 const steps=[],recordings=[];
 for(const rev of ["before","after"])for(const lang of ["tr","en"])for(const v of c.viewports){
  const video=[rev,lang,v.theme].join("/")+".webm";recordings.push(video);
  for(const stage of c.stages){
   steps.push({rev,lang,...v,stage,primary:"frame.png",checksOk:true,video,helpers:c.items.filter(x=>x.locale===lang&&x.screen===stage).map(x=>({key:x.key,text:x[rev],words:words(x[rev]),lines:rev==="before"?2:1,geometryOk:true,detailFrame:x.key+".png"}))});
  }
 }
 return {steps,recordings};
}
test("the comparison gate rejects missing/duplicate frames, missing videos, a lost helper, excess lines and weakened text",()=>{
 const ok=samples();assert.equal(compare(c,ok.steps,ok.recordings).length,12);
 for(const mutate of [x=>x.steps.pop(),x=>x.recordings.pop(),x=>x.steps[0].helpers.pop(),x=>x.steps.at(-1).helpers[0].lines=3,x=>x.steps.at(-1).helpers[0].text="",x=>x.steps[0].primary=null,x=>x.steps[0].helpers[0].geometryOk=false,x=>x.steps[0].video=null,x=>x.recordings[0]=x.recordings[1]]){
  const s=samples();mutate(s);assert.throws(()=>compare(c,s.steps,s.recordings));
 }
});
test("the exact 8 candidate strings and protected copy are present in both dictionaries",async()=>{
 for(const lang of ["tr","en"]){
  const newer=await dictionary(".",lang),old={...newer};
  for(const x of c.items.filter(x=>x.locale===lang))old[x.key]=x.before;
  verifyDictionaries(c,old,newer,lang);
  assert.throws(()=>verifyDictionaries(c,old,{...newer,"preActions.destructiveBlocked":"No"},lang));
 }
});
