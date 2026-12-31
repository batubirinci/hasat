import assert from "node:assert/strict";import path from "node:path";
import {pdf} from "./pdf-fixture.mjs";import {executeWorker} from "./pdf-worker-run.mjs";
export async function verifyClauseLimit(worker=path.resolve("extension/dist/pdf-worker.js")){
 const make=n=>{const ps=[];for(let i=0;i<n;i++){if(i%30===0)ps.push([]);ps.at(-1).push("Article "+(i+1)+". Synthetic catalog clause.");}
 assert.equal(ps.length,67);return pdf(ps);};
 const ok=make(2000),over=make(2001),checks=[];
 for(const [name,a,b,expected] of [["2000 equality",ok,ok,"result"],["2001 equality",over,over,"error"],["2000 vs 2001",ok,over,"error"],["2001 vs 2000",over,ok,"error"]]){
  const r=await executeWorker(worker,a,b);
  if(expected==="result"){assert.equal(r.type,"result",name);assert.deepEqual(r.changes,[]);assert.equal(r.uncertain,0);assert.equal(r.before.length,67);assert.equal(r.after.length,67);}
  else assert.deepEqual({type:r.type,reason:r.reason},{type:"error",reason:"limit"},name);
  checks.push({name,expected,actual:r.type,reason:r.reason??null,physicalPagesEach:67});
 }return checks;
}
