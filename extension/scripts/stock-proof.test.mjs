import {test} from "node:test";import assert from "node:assert/strict";import {BASE,TREE,VIEWS,actions,frameName,verify} from "./stock-proof.mjs";import {reference} from "./stock-fixture.mjs";
const c="1".repeat(40),t="2".repeat(40),hash="a".repeat(64),first=Date.UTC(2026,11,1);
function sample(){
 const m={status:"complete",commit:c,tree:t,base:BASE,baseTree:TREE,first,views:VIEWS,checks:[],actions:[],frames:[],videos:[],files:[]};
 for(const v of VIEWS){const w=Number(v.split("-")[1]),h=w===390?844:840;for(const kind of ["base","candidate"]){
 m.checks.push({v,kind,before:hash,after:hash,canaryDenied:true,unexpected:[],...(kind==="base"?{absent:true}:{apiDays:reference(first),uiDays:reference(first),unknownReason:"no-run",counts:{in:16,out:9,unknown:5,observed:25},rate:64,requests:2})});let n=0;
 for(const label of actions[kind]){const pair={v,kind,label};for(const edge of ["before","after"]){const file=frameName(v,kind,++n,label,edge);pair[edge]=file;m.frames.push({v,kind,label,edge,file,geometry:{left:4,top:4,right:84,bottom:44,w:80,h:40,width:w,height:h,overflow:0,focus:true,hits:Array(9).fill(true)},contrast:8});}m.actions.push(pair);}
 m.videos.push({v,kind,width:w,height:h,file:v+"-"+kind+".webm",decoded:40,maxChangedPixels:65,significantFrames:2});}}
 m.files=[...m.frames,...m.videos].map(x=>({file:x.file,bytes:100,sha256:hash}));return m;}
test("synthetic metadata contract and negative controls; not a real-browser acceptance result",()=>{
 const m=sample();verify(m,c,t);for(const f of [
 x=>x.views.pop(),x=>x.frames.pop(),x=>x.actions.splice(2,1),x=>x.checks.pop(),x=>x.videos.pop(),x=>x.checks[1].rate=53,x=>x.checks[1].counts.observed=30,x=>x.checks[1].uiDays[27].state="out",x=>x.checks[1].apiDays[27].date="bad",x=>x.checks[1].requests=0,x=>x.checks[1].unknownReason="observed",x=>x.checks[0].after="b".repeat(64),x=>x.checks[0].canaryDenied=false,x=>x.checks[0].unexpected.push("foreign"),x=>x.checks[0].absent=false,x=>x.tree=c,x=>x.frames[1].geometry.left=-4,x=>x.frames[0].geometry.hits[0]=false,x=>x.frames[0].contrast=3,x=>x.frames.find(i=>i.label==="open-timeline"&&i.edge==="after").geometry.focus=false,x=>x.files[1].file=x.files[0].file,x=>x.files[0].sha256="",x=>x.videos[0].decoded=1]){
 const b=structuredClone(m);f(b);assert.throws(()=>verify(b,c,t));}
});
