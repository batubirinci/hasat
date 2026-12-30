import assert from "node:assert/strict";import {VIEWS,geometryFailures} from "./geo-proof.mjs";import {assertMovingFilm} from "./site-budget-visual.mjs";import {reference} from "./stock-fixture.mjs";
export {VIEWS};export const BASE="a5878c777c3bbc9d4639f2c51f511a73c5544042",TREE="0e91175daf3008fc14b3faa2f0eb43576d5841b4";
export const actions={base:["open-recipe"],candidate:["open-recipe","open-history","select-product","open-timeline","inspect-unknown","show-summary","return-timeline","close"]};
export const frameName=(v,k,n,label,edge)=>v+"-"+k+"-"+String(n).padStart(3,"0")+"-"+label+"-"+edge+".png";
export function verify(m,c,t){
 for(const x of [c,t])assert.match(x,/^[a-f0-9]{40}$/);assert.equal(m.commit,c);assert.equal(m.tree,t);assert.notEqual(c,BASE);assert.deepEqual([m.base,m.baseTree,m.status],[BASE,TREE,"complete"]);assert.deepEqual(m.views,VIEWS);
 const frames=[],pairs=[],videos=[],checks=[];
 for(const v of VIEWS){const width=Number(v.split("-")[1]),height=width===390?844:840;for(const kind of ["base","candidate"]){
 const q=m.checks[checks.length];checks.push(q);assert.deepEqual([q.v,q.kind,q.canaryDenied,q.unexpected],[v,kind,true,[]]);assert.match(q.before,/^[a-f0-9]{64}$/);assert.equal(q.after,q.before);
 if(kind==="candidate"){assert.deepEqual(q.apiDays,reference(m.first));assert.deepEqual(q.uiDays,reference(m.first));assert.equal(q.unknownReason,"no-run");assert.deepEqual(q.counts,{in:16,out:9,unknown:5,observed:25});assert.equal(q.requests,2);assert.equal(q.rate,64);}else assert.equal(q.absent,true);
 let n=0;for(const label of actions[kind]){const pair={v,kind,label};for(const edge of ["before","after"]){const file=frameName(v,kind,++n,label,edge),f=m.frames[frames.length];frames.push(file);pair[edge]=file;
 assert.deepEqual([f.v,f.kind,f.label,f.edge,f.file],[v,kind,label,edge,file]);assert.deepEqual(geometryFailures(f.geometry,width,height),[]);assert.deepEqual(f.geometry.hits,Array(9).fill(true));assert.ok(Number.isFinite(f.contrast)&&f.contrast>=4.5);assert.equal(typeof f.geometry.focus,"boolean");if(kind==="candidate"&&edge==="after"&&label!=="open-recipe")assert.equal(f.geometry.focus,true);
 }pairs.push(pair);}
 const file=v+"-"+kind+".webm",film=m.videos[videos.length];videos.push(file);assert.deepEqual([film.v,film.kind,film.width,film.height,film.file],[v,kind,width,height,file]);assertMovingFilm(film);
 }}
 assert.equal(m.checks.length,checks.length);assert.deepEqual(m.actions,pairs);assert.deepEqual(m.frames.map(x=>x.file),frames);assert.deepEqual(m.videos.map(x=>x.file),videos);const files=[...frames,...videos];assert.equal(new Set(files).size,files.length);assert.deepEqual(m.files.map(x=>x.file).sort(),files.sort());for(const f of m.files){assert.ok(Number.isSafeInteger(f.bytes)&&f.bytes>0);assert.match(f.sha256,/^[a-f0-9]{64}$/);}
}
