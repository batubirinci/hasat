import test from "node:test";
import assert from "node:assert/strict";
import { assertInspectorGeometry } from "./inspector-geometry.mjs";
const rect=(left,top,right,bottom)=>({left,top,right,bottom,width:right-left,height:bottom-top});
const samples=Array(9).fill(true);
const range=(r,s=samples)=>({...r,uncovered:s});
// Exact first official failure: Chrome reports generated quote rects as non-hit-testable
// siblings of the genuine text rect. It is not a clipped amount.
function measured(){
 const title=rect(259,199.1875,396.03125,210.1875), text=rect(415.84375,217.203125,440.1875,228.203125);
 return {
  viewport:{width:1280,height:820},box:rect(244,187.1875,1252,241.328125),
  nodes:[
   {selector:"strong",box:title,rects:[{...title,uncovered:true}],texts:[{rects:[range(title)]}]},
   {selector:"[data-source-quote]",box:rect(410.78125,217.203125,445.25,228.203125),rects:[
    {...rect(410.78125,217.203125,415.84375,228.203125),uncovered:false},
    {...text,uncovered:true},
    {...rect(440.1875,217.203125,445.25,228.203125),uncovered:false}
   ],texts:[{rects:[range(text)]}]}
  ],
  documentScrollX:0,documentWidth:1280,tableWidth:1006,tableScrollWidth:1644,tableScrollX:0
 };
}
test("the actual amount is accepted when decorative generated quote glyphs do not hit-test as the q element",()=>{
 assert.doesNotThrow(()=>assertInspectorGeometry(measured(),false));
});
test("a real visible text node partly obstructed at its left edge fails even when its center is unobstructed",()=>{
 const g=measured();g.nodes[1].texts[0].rects[0].uncovered=[false,true,true,false,true,true,false,true,true];
 assert.throws(()=>assertInspectorGeometry(g,false),/text clipped or occluded/);
});
test("a real amount outside the viewport fails, even if the generated decoration and all hit samples are otherwise okay",()=>{
 const g=measured();const node=g.nodes[1];node.box=rect(1250,217,1290,228);
 node.texts[0].rects[0]=range(rect(1255,217,1285,228));
 assert.throws(()=>assertInspectorGeometry(g,false),/clipped or occluded/);
});
test("every real text node and line is required, including a clipped second line and text with no rect",()=>{
 const g=measured();g.nodes[1].texts.push({rects:[range(rect(430,821,450,831))]});
 assert.throws(()=>assertInspectorGeometry(g,false),/text clipped or occluded/);
 const h=measured();h.nodes[1].texts.push({rects:[]});
 assert.throws(()=>assertInspectorGeometry(h,false),/text clipped or occluded/);
});
test("a mobile document that scrolls horizontally still fails despite fully visible source text",()=>{
 const g=measured();g.documentWidth=1340;g.documentScrollX=60;
 assert.throws(()=>assertInspectorGeometry(g,true),/mobile document scrolls horizontally/);
});
