import {test} from "node:test";import assert from "node:assert/strict";
import {expectedFrameGeometry,geometryFailures,verifyMenuLayout,LEGACY_RED} from "./geo-proof.mjs";
// Measured, not manufactured: exact specimen from official artifact 18266067961.
const red={w:180,h:32,left:-7.078125,right:172.921875,top:418.1875,bottom:450.1875,width:390,height:844,overflow:0,focus:false,hits:Array(9).fill(true)};
test("only the two measured baseline frames are typed RED; the candidate uses the same bounds",()=>{
 assert.deepEqual(geometryFailures(red,390,844),["left"]);
 for(const file of LEGACY_RED)assert.deepEqual(expectedFrameGeometry({file,kind:"base",geometry:red},390,844),["left"]);
 assert.throws(()=>expectedFrameGeometry({file:"en-390-light-candidate-002-export-menu-after.png",kind:"candidate",geometry:red},390,844));
 assert.throws(()=>expectedFrameGeometry({file:"tr-390-light-base-002-export-menu-after.png",kind:"base",geometry:red},390,844));
 assert.throws(()=>expectedFrameGeometry({file:LEGACY_RED[0],kind:"base",geometry:{...red,top:-2,bottom:30}},390,844));
 // A hypothetical corrected rectangle is a verifier negative control only, not browser evidence.
 const corrected={...red,left:13,right:193};assert.deepEqual(geometryFailures(corrected,390,844),[]);
 assert.throws(()=>expectedFrameGeometry({file:LEGACY_RED[0],kind:"base",geometry:corrected},390,844));
 assert.deepEqual(expectedFrameGeometry({file:"en-390-light-candidate-002-export-menu-after.png",kind:"candidate",geometry:corrected},390,844),[]);
});
test("all popup items must keep original hit size, visibility, contrast and unique labels",()=>{
 const geometry={...red,left:13,right:193};
 const layout={panel:{...geometry,w:190,right:203},items:Array.from({length:8},(_,i)=>({text:String(i),geometry:{...geometry},contrast:6}))};
 verifyMenuLayout(layout,390,844,false,"candidate");
 for(const mutate of [x=>x.items.pop(),x=>x.items[0].geometry.hits=[false],x=>x.items[3].geometry.h=31,x=>x.items[2].contrast=1,x=>x.items[4].geometry={...red},x=>x.items[4].text=x.items[0].text]){
  const bad=structuredClone(layout);mutate(bad);assert.throws(()=>verifyMenuLayout(bad,390,844,false,"candidate"));
 }
});
