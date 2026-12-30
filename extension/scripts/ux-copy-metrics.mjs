import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
export const words=s=>(s.match(/[←→↑↓]+(?:\/[←→↑↓]+)*|[\p{L}\p{N}]+(?:[-’'][\p{L}\p{N}]+)*/gu)||[]).length;
export async function dictionary(repo,locale){
 const s=await fs.readFile(path.join(repo,"extension/src/ui/i18n",locale+".ts"),"utf8");
 return Object.fromEntries([...s.matchAll(/^  "([^"]+)": ("(?:[^"\\]|\\.)*"),$/gm)].map(m=>[m[1],JSON.parse(m[2])]));
}
export function verifyDictionaries(c,old,newer,lang){
 for(const r of c.items.filter(x=>x.locale===lang)){
  assert.equal(old[r.key],r.before,lang+" before "+r.key);
  assert.equal(newer[r.key],r.after,lang+" after "+r.key);
  assert.equal(words(r.before),r.oldWords);assert.equal(words(r.after),r.newWords);
 }
 for(const [key,value] of Object.entries(c.locked[lang])){
  assert.equal(old[key],value,lang+" locked "+key+" before");
  assert.equal(newer[key],value,lang+" locked "+key+" after");
 }
 const hint=newer["preActions.hint"];
 assert.ok(hint.includes(lang==="tr"?"Yıkıcı aksiyonlar engellenir.":"Destructive actions are blocked."));
}
export function measureText(el){
 const rect=r=>({left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height});
 const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT), texts=[], samples=[.2,.5,.8];
 for(let n=walker.nextNode();n;n=walker.nextNode()){
  if(!n.data.trim())continue;
  const rg=document.createRange();rg.setStart(n,n.data.length-n.data.trimStart().length);rg.setEnd(n,n.data.trimEnd().length);
  texts.push({text:n.data.trim(),rects:[...rg.getClientRects()].map(r=>({...rect(r),hit:samples.flatMap(y=>samples.map(x=>n.parentElement.contains(document.elementFromPoint(r.left+r.width*x,r.top+r.height*y))))}))});
 }
 return {text:el.innerText,texts,viewport:{width:innerWidth,height:innerHeight},scrollX,scrollY,documentWidth:document.scrollingElement.scrollWidth};
}
export function assertTextGeometry(g){
 const ok=r=>r.width>0&&r.height>0&&r.left>=-1&&r.top>=-1&&r.right<=g.viewport.width+1&&r.bottom<=g.viewport.height+1&&r.hit?.length===9&&r.hit.every(Boolean);
 assert.ok(g.texts.length>0 && g.texts.every(x=>x.rects.length>0&&x.rects.every(ok)),"clipped or hidden text: "+JSON.stringify(g));
 assert.ok(Math.abs(g.scrollX)<=1&&g.documentWidth<=g.viewport.width+1,"document overflows horizontally: "+JSON.stringify(g));
 return new Set(g.texts.flatMap(x=>x.rects.map(r=>Math.round(r.top)))).size;
}
export function compare(c,steps,recordings){
 const sums=[];
 assert.equal(recordings.length,2*c.gate.recordingsPerRevision);
 assert.equal(new Set(recordings).size,recordings.length);
 const expected=c.stages.length*c.viewports.length*2*2;
 assert.equal(steps.length,expected);
 const find=(rev,lang,v,stage)=>{
  const matches=steps.filter(x=>x.rev===rev&&x.lang===lang&&x.width===v.width&&x.theme===v.theme&&x.stage===stage);
  assert.equal(matches.length,1,"missing or duplicate state");
  const row=matches[0], items=c.items.filter(x=>x.locale===lang&&x.screen===stage);
  assert.ok(row.primary&&row.checksOk&&row.video,"missing required action evidence");
  assert.equal(row.helpers.length,items.length);
  for(const item of items){
   const h=row.helpers.filter(x=>x.key===item.key);
   assert.equal(h.length,1);assert.equal(h[0].text,item[rev]);assert.equal(h[0].words,words(item[rev]));
   assert.ok(h[0].lines>0&&h[0].geometryOk&&h[0].detailFrame,"missing helper measurement");
  }
  return row;
 };
 for(const lang of ["tr","en"])for(const v of c.viewports)for(const stage of c.stages){
  const a=find("before",lang,v,stage),b=find("after",lang,v,stage);
  const total=(r,k)=>r.helpers.reduce((n,x)=>n+x[k],0);
  const wa=total(a,"words"),wb=total(b,"words"),la=total(a,"lines"),lb=total(b,"lines");
  assert.ok(wb<wa,"no word reduction");assert.ok(lb<=la,"more wrapped lines");if(stage==="03-preview")assert.ok(wb<=wa*c.gate.maxSetupRatio,"setup word target missed");
  sums.push({lang,width:v.width,theme:v.theme,stage,words:[wa,wb],lines:[la,lb]});
 }
 return sums;
}
