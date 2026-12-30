// Synthetic manifest metadata only. No fake media or visual-passes claim.
import {test} from "node:test";
import assert from "node:assert/strict";
import {verifyRoster} from "./stratified-proof.mjs";
const head="a".repeat(40),tree="b".repeat(40),hash="d".repeat(64);
const views=["tr","en"].flatMap(l=>[390,1280].flatMap(w=>["light","dark"].map(t=>[l,w,t].join("-"))));
const focused=new Set(["open-sampling","group","sample-size","confirm-100","seed","preview","edit","repeat","close"]);
function fixture(){
 const m={status:"complete",commit:head,tree,baseline:"90bb1d4a7ce578af471fcd79dc22aae9d54cd59b",views,actions:[],frames:[],exports:[],videos:[],checks:[],network:[],stale:{view:"en-1280-light",denied:true,downloads:0,shortfall:97}};
 for(const v of views)for(const kind of ["base","candidate"]){
  const actions=kind==="base"?["select-table","legacy-export-options"]:["select-table","open-export","open-sampling","group","sample-size","confirm-100","seed","preview","download-csv","download-counts","edit","repeat","repeat-csv","close"];
  if(kind==="candidate"&&v==="en-1280-light")actions.push("small-group","reject-stale");
  const width=Number(v.split("-")[1]),height=width===390?844:840;
  for(const [i,label] of actions.entries()){
   const name=n=>v+"-"+kind+"-"+String(i*2+n+1).padStart(3,"0")+"-"+label+(n===0?"-before":"-after")+".png";
   m.actions.push({v,kind,label,before:name(0),after:name(1)});
   for(let n=0;n<2;n++)m.frames.push({v,kind,label:label+(n===0?"-before":"-after"),file:name(n),metrics:{x:1,y:1,w:100,h:40,right:101,bottom:41,width,height,hits:Array(9).fill(true),focus:n===1&&kind==="candidate"&&focused.has(label),overflow:0},contrast:6});
  }
  m.videos.push({v,kind,file:v+"-"+kind+".webm",decoded:10,width,height,maxChangedPixels:50,significantFrames:2});
  const base=kind==="base";m.checks.push({v,kind,initial:hash,final:hash,offsets:Array.from({length:base?1:6},()=>[0,500,1000,1500]).flat(),downloads:base?[]:["hasat-sample.csv","hasat-sample-report.json","hasat-sample.csv"]});
  if(!base)for(const label of ["download-csv","download-counts","repeat-csv"]){
   const report=label==="download-counts";m.exports.push({v,label,file:v+"-"+label+(report?".json":".csv"),filename:report?"hasat-sample-report.json":"hasat-sample.csv",sha256:hash,count:100});
  }
 }
 return m;
}
test("valid exact provenance, 260 mapped frames and 16 unique videos",()=>assert.doesNotThrow(()=>verifyRoster(fixture(),head,tree)));
for(const [name,mutation] of [
 ["wrong candidate tree",m=>m.tree="f".repeat(40)],["wrong candidate commit",m=>m.commit="c".repeat(40)],
 ["same view repeats all downloads",m=>{m.exports.forEach(e=>e.v=views[0]);}],["one view duplicates another report",m=>{m.exports[4].v=m.exports[1].v;}],
 ["wrong download filename",m=>m.exports[0].filename="report.json"],["false count",m=>m.exports[1].count=99],
 ["all focus marks false",m=>m.frames.forEach(f=>f.metrics.focus=false)],["required focus flag absent",m=>delete m.frames.find(f=>f.metrics.focus).metrics.focus],
 ["missing focused frame",m=>m.frames.splice(m.frames.findIndex(f=>f.metrics.focus),1)],["single focus false",m=>m.frames.find(f=>f.metrics.focus).metrics.focus=false],
 ["paired frame name points elsewhere",m=>m.actions[1].before=m.actions[0].before],["frame has mismatched dimensions",m=>m.frames[0].metrics.width=3900],
 ["duplicate action frame filename",m=>m.frames[0].file=m.frames[1].file],["extra unassigned frame",m=>m.frames.push({...m.frames[0],v:"bad"})],
 ["duplicate video name",m=>m.videos[1].file=m.videos[0].file],["zero video motion",m=>m.videos[1].significantFrames=0],["unassigned extra action",m=>m.actions.push({...m.actions[0],v:"oops"})],
 ["hidden hit",m=>m.frames[0].metrics.hits[1]=false],["low contrast",m=>m.frames[0].contrast=1],["stale export",m=>m.stale.downloads=1],
 ["missing page",m=>m.checks[0].offsets.pop()],["changed source",m=>m.checks[0].final="e".repeat(64)]
])test("rejects "+name,()=>{const m=fixture();mutation(m);assert.throws(()=>verifyRoster(m,head,tree));});
test("no provenance defaults or permissive empty expectation",()=>{for(const args of [[],["",tree],[head],[head,""],["not-a-hash",tree]])assert.throws(()=>verifyRoster(fixture(),...args));});
