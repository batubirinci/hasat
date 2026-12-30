import assert from "node:assert/strict";

// Executed in the real browser. Element.getClientRects() on <q> includes
// CSS-generated open/close glyphs that are not DOM text and need not hit-test
// to the q itself. Check the element's entire bounding box, and separately
// each actual non-whitespace text node (all wrapped fragments, all samples).
export function measureInspectorGeometry(el,hasSource){
 const targets=["strong",".muted","p","button",...(hasSource?["[data-source-label]","[data-source-quote]"]:["[data-source-unavailable]"])];
 const rect=r=>({left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height});
 const samples=[.2,.5,.8];
 const nodes=targets.map(selector=>{
  const node=el.querySelector(selector);
  if(!node)return {selector,box:null,texts:[]};
  const texts=[], walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT);
  for(let text=walker.nextNode();text;text=walker.nextNode()){
   if(!text.data.trim())continue;
   const range=document.createRange();
   range.setStart(text,text.data.length-text.data.trimStart().length);
   range.setEnd(text,text.data.trimEnd().length);
   const owner=text.parentElement;
   texts.push({rects:[...range.getClientRects()].map(r=>({...rect(r),uncovered:samples.flatMap(y=>samples.map(x=>
    owner.contains(document.elementFromPoint(r.left+r.width*x,r.top+r.height*y))
   ))}))});
  }
  return {selector,box:rect(node.getBoundingClientRect()),rects:[...node.getClientRects()].map(r=>({...rect(r),uncovered:node.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))})),texts};
 });
 const table=document.querySelector(".tbl"), root=document.scrollingElement;
 return {viewport:{width:innerWidth,height:innerHeight},box:rect(el.getBoundingClientRect()),nodes,documentScrollX:scrollX,documentWidth:root.scrollWidth,tableWidth:table.clientWidth,tableScrollWidth:table.scrollWidth,tableScrollX:table.scrollLeft};
}

export function assertInspectorGeometry(geometry,mobile){
 const inView=r=>!!r&&r.width>0&&r.height>0&&r.left>=-1&&r.top>=-1&&r.right<=geometry.viewport.width+1&&r.bottom<=geometry.viewport.height+1;
 assert.ok(inView(geometry.box),"inspector clipped: "+JSON.stringify(geometry));
 for(const node of geometry.nodes){
  assert.ok(inView(node.box)&&node.rects.length&&node.rects.every(r=>inView(r)&&(node.selector==="[data-source-quote]"||r.uncovered===true)),"inspector element clipped or occluded: "+JSON.stringify({node,geometry}));
  assert.ok(node.texts.length&&node.texts.every(t=>t.rects.length&&t.rects.every(r=>inView(r)&&r.uncovered.length===9&&r.uncovered.every(v=>v===true))),
   "inspector text clipped or occluded: "+JSON.stringify({node,geometry}));
 }
 if(mobile){
  assert.ok(Math.abs(geometry.documentScrollX)<=1 && geometry.documentWidth<=geometry.viewport.width+1,"mobile document scrolls horizontally: "+JSON.stringify(geometry));
  assert.ok(geometry.tableScrollWidth>geometry.tableWidth,"wide table must scroll inside itself, not the page");
 }
}
