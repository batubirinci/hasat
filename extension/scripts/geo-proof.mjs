import assert from "node:assert/strict";
import {assertMovingFilm} from "./site-budget-visual.mjs";
export const BASE="963fdd16a104c62e57b0a1acdfc584cbb88494f0",TREE="fdba9135fc66bb236f0c19dc53c4e1225d2b795e";
export const VIEWS=["tr","en"].flatMap(l=>[390,1280].flatMap(w=>["light","dark"].map(t=>[l,w,t].join("-"))));
export const ROSTER={base:["export-menu"],candidate:["export-menu","open-area","mouse-corner","keyboard-corner","undo","reset","coordinates","corner-1","corner-2","corner-3","corner-4","preview","next","previous","download","edit","preview-again","close"]};
export const FOCUS=["open-area","mouse-corner","keyboard-corner","preview","edit","preview-again","close"];
export const actionsFor=(v,k)=>k==="candidate"&&v==="en-1280-light"?[...ROSTER.candidate,"stale-denial"]:ROSTER[k];
// The unchanged base really clips the left edge on these two actions. Keep these
// failures in the record; every other threshold remains mandatory, including for them.
export const LEGACY_RED=Object.freeze(["en-390-light-base-002-export-menu-after.png","en-390-dark-base-002-export-menu-after.png"]);
export function geometryFailures(g,w,h){
 const errors=[];
 for(const k of ["left","top","right","bottom","w","h","overflow"])if(!Number.isFinite(g[k]))errors.push("nonfinite:"+k);
 if(g.width!==w||g.height!==h)errors.push("viewport");
 if(g.left< -1)errors.push("left");
 if(g.top< -1)errors.push("top");
 if(g.right>w+1)errors.push("right");
 if(g.bottom>h+1)errors.push("bottom");
 if(!(g.w>0&&g.h>0))errors.push("size");
 if(g.overflow>2)errors.push("overflow");
 if(!(Math.abs(g.right-g.left-g.w)<1&&Math.abs(g.bottom-g.top-g.h)<1))errors.push("edges");
 return errors;
}
export function expectedFrameGeometry(f,w,h){
 const failures=geometryFailures(f.geometry,w,h);
 const expected=f.kind==="base"&&LEGACY_RED.includes(f.file)?["left"]:[];
 assert.deepEqual(failures,expected,"unaccepted geometry: "+f.file);
 return failures;
}
export function verifyMenuLayout(layout,w,h,legacy,kind){
 const errors=legacy?["left"]:[];
 assert.deepEqual(geometryFailures(layout.panel,w,h),errors,"popup geometry");
 assert.equal(layout.items.length,kind==="base"?7:8);
 assert.equal(new Set(layout.items.map(it=>it.text)).size,layout.items.length);
 for(const {geometry:g,contrast} of layout.items){
  assert.deepEqual(geometryFailures(g,w,h),errors,"menu item geometry");
  assert.ok(g.h>=32);assert.deepEqual(g.hits,Array(9).fill(true));assert.ok(Number.isFinite(contrast)&&contrast>=4.5);
 }
}
export function verify(m,commit,tree){
 for(const s of [commit,tree,m.commit,m.tree])assert.match(s,/^[a-f0-9]{40}$/);assert.equal(m.commit,commit);assert.equal(m.tree,tree);assert.equal(m.base,BASE);assert.equal(m.baseTree,TREE);
 assert.equal(m.status,"complete");assert.deepEqual(m.views,VIEWS);let expected=[],frames=[],videos=[],exports=[],n=0;
 for(const v of VIEWS)for(const kind of ["base","candidate"]){const w=Number(v.split("-")[1]),h=w===390?844:840,key=v+"-"+kind,labels=actionsFor(v,kind);
 const check=m.checks[n++];assert.ok(check);assert.deepEqual([check.v,check.kind],[v,kind]);assert.equal(check.offline,true);assert.equal(check.canaryDenied,true);assert.deepEqual(check.unexpected,[]);assert.match(check.before,/^[a-f0-9]{64}$/);assert.equal(check.before,check.after);
 verifyMenuLayout(check.menu,w,h,kind==="base"&&v.startsWith("en-390-"),kind);
 let i=0;for(const label of labels){const [before,after]=["before","after"].map(x=>key+"-"+String(++i).padStart(3,"0")+"-"+label+"-"+x+".png");expected.push({v,kind,label,before,after});frames.push(before,after);
 for(const [index,file] of [before,after].entries()){const f=m.frames[frames.length-2+index];assert.equal(f.file,file);assert.deepEqual([f.v,f.kind,f.label],[v,kind,label+(index?"-after":"-before")]);const g=f.geometry;const failures=expectedFrameGeometry(f,w,h);assert.deepEqual(f.geometryFailures,failures);assert.equal(f.geometryOutcome,failures.length?"known-baseline-red":"pass");assert.ok(Number.isFinite(f.contrast));assert.deepEqual(g.hits,Array(9).fill(true));assert.ok(f.contrast>=4.5);assert.equal(typeof g.focus,"boolean");if(kind==="candidate"&&index===1&&FOCUS.includes(label))assert.equal(g.focus,true);}
 }
 const vfile=key+".webm";videos.push(vfile);const rec=m.videos[videos.length-1];assert.deepEqual([rec.file,rec.v,rec.kind,rec.width,rec.height],[vfile,v,kind,w,h]);assertMovingFilm(rec);
 if(kind==="candidate"){exports.push(v+"-selected.csv");assert.deepEqual(check.downloads,["hasat-area.csv"]);assert.equal(check.rows,34);}else assert.deepEqual(check.downloads,[]);
 }assert.deepEqual(m.actions,expected);assert.deepEqual(m.frames.map(f=>f.file),frames);assert.deepEqual(m.videos.map(v=>v.file),videos);assert.deepEqual(m.exports,exports);assert.equal(m.checks.length,n);assert.deepEqual(m.baselineGeometryRed,LEGACY_RED);
 assert.deepEqual(m.stale,{view:"en-1280-light",denied:true,extraDownloads:0});const files=["source.json","expected.json","reference.csv",...frames,...videos,...exports];assert.equal(new Set(files).size,files.length);assert.deepEqual(m.files.map(f=>f.file).sort(),files.sort());
}
