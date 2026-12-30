import assert from "node:assert/strict";
import {assertMovingFilm} from "./site-budget-visual.mjs";
export const BASE="963fdd16a104c62e57b0a1acdfc584cbb88494f0",TREE="fdba9135fc66bb236f0c19dc53c4e1225d2b795e";
export const VIEWS=["tr","en"].flatMap(l=>[390,1280].flatMap(w=>["light","dark"].map(t=>[l,w,t].join("-"))));
export const ROSTER={base:["export-menu"],candidate:["export-menu","open-area","mouse-corner","keyboard-corner","undo","reset","coordinates","corner-1","corner-2","corner-3","corner-4","preview","next","previous","download","edit","preview-again","close"]};
export const FOCUS=["open-area","mouse-corner","keyboard-corner","preview","edit","preview-again","close"];
export const actionsFor=(v,k)=>k==="candidate"&&v==="en-1280-light"?[...ROSTER.candidate,"stale-denial"]:ROSTER[k];
export function verify(m,commit,tree){
 for(const s of [commit,tree,m.commit,m.tree])assert.match(s,/^[a-f0-9]{40}$/);assert.equal(m.commit,commit);assert.equal(m.tree,tree);assert.equal(m.base,BASE);assert.equal(m.baseTree,TREE);
 assert.equal(m.status,"complete");assert.deepEqual(m.views,VIEWS);let expected=[],frames=[],videos=[],exports=[],n=0;
 for(const v of VIEWS)for(const kind of ["base","candidate"]){const w=Number(v.split("-")[1]),h=w===390?844:840,key=v+"-"+kind,labels=actionsFor(v,kind);
 const check=m.checks[n++];assert.ok(check);assert.deepEqual([check.v,check.kind],[v,kind]);assert.equal(check.offline,true);assert.equal(check.canaryDenied,true);assert.deepEqual(check.unexpected,[]);assert.match(check.before,/^[a-f0-9]{64}$/);assert.equal(check.before,check.after);
 let i=0;for(const label of labels){const [before,after]=["before","after"].map(x=>key+"-"+String(++i).padStart(3,"0")+"-"+label+"-"+x+".png");expected.push({v,kind,label,before,after});frames.push(before,after);
 for(const [index,file] of [before,after].entries()){const f=m.frames[frames.length-2+index];assert.equal(f.file,file);assert.deepEqual([f.v,f.kind,f.label],[v,kind,label+(index?"-after":"-before")]);const g=f.geometry;assert.deepEqual([g.width,g.height],[w,h]);for(const a of [g.left,g.top,g.right,g.bottom,g.w,g.h,g.overflow,f.contrast])assert.ok(Number.isFinite(a));assert.ok(g.left>=-1&&g.top>=-1&&g.right<=w+1&&g.bottom<=h+1&&g.w>0&&g.h>0&&g.overflow<=2&&Math.abs(g.right-g.left-g.w)<1&&Math.abs(g.bottom-g.top-g.h)<1);assert.deepEqual(g.hits,Array(9).fill(true));assert.ok(f.contrast>=4.5);assert.equal(typeof g.focus,"boolean");if(kind==="candidate"&&index===1&&FOCUS.includes(label))assert.equal(g.focus,true);}
 }
 const vfile=key+".webm";videos.push(vfile);const rec=m.videos[videos.length-1];assert.deepEqual([rec.file,rec.v,rec.kind,rec.width,rec.height],[vfile,v,kind,w,h]);assertMovingFilm(rec);
 if(kind==="candidate"){exports.push(v+"-selected.csv");assert.deepEqual(check.downloads,["hasat-area.csv"]);assert.equal(check.rows,34);}else assert.deepEqual(check.downloads,[]);
 }assert.deepEqual(m.actions,expected);assert.deepEqual(m.frames.map(f=>f.file),frames);assert.deepEqual(m.videos.map(v=>v.file),videos);assert.deepEqual(m.exports,exports);assert.equal(m.checks.length,n);
 assert.deepEqual(m.stale,{view:"en-1280-light",denied:true,extraDownloads:0});const files=["source.json","expected.json","reference.csv",...frames,...videos,...exports];assert.equal(new Set(files).size,files.length);assert.deepEqual(m.files.map(f=>f.file).sort(),files.sort());
}
