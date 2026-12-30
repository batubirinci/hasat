/** H06 record contract. Inputs are provenance supplied by the checkout/reviewer, never from the media manifest itself. */
import assert from "node:assert/strict";
import {assertMovingFilm} from "./site-budget-visual.mjs";
const gitSHA=/^[a-f0-9]{40}$/,digest=/^[a-f0-9]{64}$/;
export const FOCUS_ACTIONS=Object.freeze(["open-sampling","group","sample-size","confirm-100","seed","preview","edit","repeat","close"]);
const exactViews=["tr","en"].flatMap(l=>[390,1280].flatMap(w=>["light","dark"].map(t=>[l,w,t].join("-"))));
const baseline="90bb1d4a7ce578af471fcd79dc22aae9d54cd59b";
const files=[
 ["download-csv","hasat-sample.csv",".csv"],
 ["download-counts","hasat-sample-report.json",".json"],
 ["repeat-csv","hasat-sample.csv",".csv"]
];
export function verifyRoster(m,expectedCommit,expectedTree){
 assert.match(expectedCommit??"",gitSHA,"independent candidate commit required");
 assert.match(expectedTree??"",gitSHA,"independent candidate tree required");
 assert.equal(m.commit,expectedCommit);assert.equal(m.tree,expectedTree);
 assert.equal(m.status,"complete");assert.deepEqual(m.views,exactViews);assert.equal(m.baseline,baseline);
 assert.equal(m.actions.length,130);assert.equal(m.frames.length,260);assert.equal(m.videos.length,16);assert.equal(m.checks.length,16);assert.equal(m.exports.length,24);
 assert.deepEqual(m.network,[]);assert.deepEqual(m.stale,{view:"en-1280-light",denied:true,downloads:0,shortfall:97});
 const seenFiles=new Set();
 function unique(file){assert.ok(!seenFiles.has(file),"duplicate evidence file: "+file);seenFiles.add(file);}
 for(const v of exactViews){
  const exports=m.exports.filter(f=>f.v===v);
  assert.equal(exports.length,files.length);assert.deepEqual(exports.map(f=>f.label),files.map(f=>f[0]));
  for(let i=0;i<files.length;i++){
   const [label,filename,ext]=files[i],f=exports[i];
   assert.equal(f.file,v+"-"+label+ext);assert.equal(f.filename,filename);assert.equal(f.count,100);assert.match(f.sha256,digest);unique(f.file);
  }
  const width=Number(v.split("-")[1]),height=width===390?844:840;
  for(const kind of ["base","candidate"]){
   const actions=kind==="base"?["select-table","legacy-export-options"]:["select-table","open-export","open-sampling","group","sample-size","confirm-100","seed","preview","download-csv","download-counts","edit","repeat","repeat-csv","close"];
   if(kind==="candidate"&&v==="en-1280-light")actions.push("small-group","reject-stale");
   const observedActions=m.actions.filter(a=>a.kind===kind&&a.v===v);
   assert.deepEqual(observedActions.map(a=>a.label),actions);
   const frame=m.frames.filter(f=>f.kind===kind&&f.v===v);assert.equal(frame.length,2*actions.length);
   for(const [i,a] of observedActions.entries())for(const [n,key] of ["before","after"].entries()){
     const expectedName=v+"-"+kind+"-"+String(i*2+n+1).padStart(3,"0")+"-"+a.label+"-"+key+".png";
     assert.equal(a[key],expectedName,"action does not name its own frame");
     const matches=frame.filter(f=>f.file===expectedName);
     assert.equal(matches.length,1);const f=matches[0];
     assert.equal(f.label,a.label+"-"+key);unique(f.file);
     const g=f.metrics;
     assert.equal(g.width,width);assert.equal(g.height,height);
     assert.ok([g.x,g.y,g.w,g.h,g.right,g.bottom,g.overflow].every(Number.isFinite));
     assert.ok(g.x>=-1&&g.y>=-1&&g.w>0&&g.h>0&&g.right<=width+1&&g.bottom<=height+1&&g.overflow<=2);
     assert.ok(Math.abs(g.x+g.w-g.right)<1&&Math.abs(g.y+g.h-g.bottom)<1);
     assert.ok(Number.isFinite(f.contrast)&&f.contrast>=4.5&&g.hits.length===9&&g.hits.every(x=>x===true));
     assert.equal(typeof g.focus,"boolean");
     if(kind==="candidate"&&key==="after"&&FOCUS_ACTIONS.includes(a.label))assert.equal(g.focus,true,"required focus missing: "+v+" "+a.label);
   }
   const videos=m.videos.filter(f=>f.v===v&&f.kind===kind);assert.equal(videos.length,1);const video=videos[0];
   assert.equal(video.file,v+"-"+kind+".webm");assert.equal(video.width,width);assert.equal(video.height,height);unique(video.file);assertMovingFilm(video);
   const checks=m.checks.filter(f=>f.v===v&&f.kind===kind);assert.equal(checks.length,1);const check=checks[0];assert.match(check.initial,digest);assert.equal(check.initial,check.final);
   const reads=kind==="base"?1:6;
   assert.deepEqual(check.offsets,Array.from({length:reads},()=>[0,500,1000,1500]).flat());
   assert.deepEqual(check.downloads,kind==="base"?[]:files.map(f=>f[1]));
  }
 }
 assert.equal(seenFiles.size,300);
}
