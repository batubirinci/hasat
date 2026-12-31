import assert from "node:assert/strict";
import fs from "node:fs/promises";import path from "node:path";
import {manifestFor} from "./frame-evidence.mjs";
import {readActionFrame,assertChangedPixels,measureFilm,assertMovingFilm} from "./site-budget-visual.mjs";
import {effectivePaint,assertReadable} from "./ux-wave2-visibility.mjs";
export const BASE="851bc43aca46b692ecfb8c023e3ffe4162cef098",TREE="58993029322e95153db4f2f7a9a932a04b22d8a1";
export const VIEWS=["tr","en"].flatMap(l=>[390,1280].flatMap(w=>["light","dark"].map(t=>l+"-"+w+"-"+t)));
export const ACTIONS=["open","choose-before","choose-after","compare","change","source-before","return-before","source-after","return-after","reset","old-again","bad-file","deny","clear-denial","scan-before","scan-after","pause-ocr","reset-ocr","close"];
export const FOCUS=new Set(["open","compare","source-before","return-before","source-after","return-after","reset","deny","clear-denial","pause-ocr","reset-ocr","close"]);
const shot=(v,id,edge)=>[v,id,edge].join("-")+".png";
export {shot};
function checkShot(s,name,w,h){
 assert.equal(s.file,name);assert.equal(s.viewport.width,w);assert.equal(s.viewport.height,h);
 const g=s.geometry;for(const k of ["x","y","w","h","overflow"])assert.ok(Number.isFinite(g[k]));assert.ok(g.x>=-1&&g.y>=-1&&g.w>=2&&g.h>=2&&g.x+g.w<=w+1&&g.y+g.h<=h+1&&g.overflow<=1,JSON.stringify(g));assert.deepEqual(g.hits,Array(9).fill(true));assertReadable(effectivePaint(s.paint));
}
export async function verify(dir,manifest,head,tree){
 assert.equal(manifest.status,"complete");assert.equal(manifest.head,head);assert.equal(manifest.tree,tree);assert.equal(manifest.base,BASE);assert.equal(manifest.baseTree,TREE);
 assert.deepEqual(manifest.views.map(x=>x.view),VIEWS);const artifacts=[];
 for(const r of manifest.views){
  const [lang,width,theme]=r.view.split("-"),w=Number(width),h=w===390?844:840;
  assert.deepEqual(r.actions.map(a=>a.id),ACTIONS);assert.equal(r.network.length,0);assert.equal(r.downloads,0);
  for(const x of [r.initial,r.baseline])assert.ok(Number.isInteger(x.viewportWords)&&x.viewportWords>0&&x.visibleViewport.trim());assert.ok(r.baseline.mainWords>0);assert.equal(r.baseline.mainWords,r.initial.mainWords);
  assert.deepEqual(r.initial.navRoster,r.baseline.navRoster);assert.equal(r.initial.navText,r.baseline.navText);
  assert.equal(r.viewportDelta,r.initial.viewportWords-r.baseline.viewportWords);assert.equal(r.viewportDelta,1);
  const tokens=s=>s.trim().split(/\s+/u),before=tokens(r.baseline.visibleViewport),after=tokens(r.initial.visibleViewport);
  const idx=after.indexOf("PDF");assert.ok(idx>=0);after.splice(idx,1);assert.deepEqual(after,before,"visible runs content changed beyond the PDF utility");
  const shots=[r.baseline,r.initial];for(const [i,x] of shots.entries()){assert.equal(x.file,r.view+"-"+(i===0?"baseline":"candidate")+"-runs.png");readActionFrame(path.join(dir,x.file),w,h);artifacts.push(x.file);}
  assert.equal(r.baseline.mainText,r.initial.mainText);assert.equal(r.initial.navWords-r.baseline.navWords,0);assert.equal(r.initial.headerWords-r.baseline.headerWords,1);assert.equal(r.baseline.toolLinks,0);assert.equal(r.initial.toolLinks,1);
  assert.equal(r.selection.before,"edition-before.pdf");assert.equal(r.selection.after,"edition-after.pdf");assert.deepEqual(r.result,lang==="tr"?{count:"2 değişiklik",before:"Article 2. Notice within 12 days.",after:"Article 2. Notice within 18 days.",beforePage:"Eski PDF · Sayfa 1",afterPage:"Yeni PDF · Sayfa 2"}:{count:"2 changes",before:"Article 2. Notice within 12 days.",after:"Article 2. Notice within 18 days.",beforePage:"Previous PDF · Page 1",afterPage:"New PDF · Page 2"});
  assert.deepEqual(r.partial,lang==="tr"?{status:"Karşılaştırma durdu: her sayfada güvenilir metin yok.",pages:"Yeni PDF · Sayfalar 2",definite:0}:{status:"Comparison paused: not all pages have reliable text.",pages:"New PDF · Pages 2",definite:0});
  assert.equal(r.denial,lang==="tr"?"PDF okunamadı veya şifreli.":"PDF unreadable or password-protected.");assert.equal(r.unchanged,true);assert.equal(r.cancelCleared,true);
  for(const a of r.actions){
   checkShot(a.before,shot(r.view,a.id,"before"),w,h);checkShot(a.after,shot(r.view,a.id,"after"),w,h);
   if(FOCUS.has(a.id))assert.equal(a.after.focused,true,"missing keyboard focus: "+a.id);
   const x=readActionFrame(path.join(dir,a.before.file),w,h),y=readActionFrame(path.join(dir,a.after.file),w,h);
   assert.ok(assertChangedPixels(x,y,w*h)>=8);artifacts.push(a.before.file,a.after.file);
  }
  const video=r.view+".webm";assert.equal(r.video.file,video);const measured=measureFilm(path.join(dir,video),w,h);assertMovingFilm(measured);assert.deepEqual(measured,r.video.measure);artifacts.push(video);
 }
 const contract=JSON.parse(await fs.readFile(path.join(dir,"contract.json"),"utf8"));assert.equal(contract.cases.length,10);assert.ok(contract.correct>=18);assert.equal(contract.falsePositive,0);assert.ok(contract.cases.every(c=>c.shiftCount===0));assert.deepEqual(contract.clauseLimits.map(x=>[x.name,x.actual,x.reason,x.physicalPagesEach]),[["2000 equality","result",null,67],["2001 equality","error","limit",67],["2000 vs 2001","error","limit",67],["2001 vs 2000","error","limit",67]]);assert.equal(contract.controls.length,5);assert.equal(contract.extra.length,19);assert.equal(contract.extra.filter(x=>x.test==="scan-continuation").length,6);
 artifacts.push("contract.json","baseline-build.txt");for(let i=1;i<=10;i++)for(const n of ["old","new","shift"])artifacts.push("case-"+i+"-"+n+".pdf");
 assert.deepEqual(manifest.files,await manifestFor(dir,artifacts.sort()));return {views:manifest.views.length,pairs:VIEWS.length*ACTIONS.length,png:VIEWS.length*ACTIONS.length*2,films:VIEWS.length,frames:manifest.views.reduce((n,x)=>n+x.video.measure.decoded,0)};
}
