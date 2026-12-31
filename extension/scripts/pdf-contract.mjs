import assert from "node:assert/strict";import fs from "node:fs/promises";import path from "node:path";import {createHash} from "node:crypto";
import {executeWorker} from "./pdf-worker-run.mjs";import {corpus,pdf,scores} from "./pdf-fixture.mjs";
const out=path.resolve(process.argv[2]||"artifacts/pdf-clauses");await fs.mkdir(out,{recursive:true});
const bin=path.resolve("extension/dist/pdf-worker.js"),hash=x=>createHash("sha256").update(x).digest("hex");
const run=(a,b)=>executeWorker(bin,a,b);let correct=0,falsePositive=0;const cases=[],controls=[];
for(const row of corpus){
 const old=hash(row.old),now=hash(row.now),shift=hash(row.shift),a=await run(row.old,row.now),b=await run(row.old,row.shift);
 assert.equal(a.type,"result",JSON.stringify(a));assert.equal(b.type,"result",JSON.stringify(b));assert.equal(a.uncertain,0);assert.equal(b.uncertain,0);assert.equal(b.changes.length,0);
 const score=scores(a.changes,row.expected);correct+=score.correct;falsePositive+=score.falsePositives.length;
 assert.deepEqual([hash(row.old),hash(row.now),hash(row.shift)],[old,now,shift]);
 for(const [name,bytes] of [["old",row.old],["new",row.now],["shift",row.shift]])await fs.writeFile(path.join(out,"case-"+row.id+"-"+name+".pdf"),bytes);
 cases.push({id:row.id,old,now,shift,expected:row.expected,actual:a.changes,shiftCount:b.changes.length,...score});
}
const a=corpus[0].old;
for(const [label,buf,reason] of [["malformed",Buffer.from("not a PDF"),"invalid"],["scan-only",pdf([{lines:[],image:true}]),"noText"],["empty",pdf([[]]),"noText"]]){
 const r=await run(a,buf);assert.deepEqual(r,{type:"error",reason});controls.push({label,...r});
}
const mixed=await run(a,pdf([{lines:["Article 1. Store all records locally."]},{lines:[],image:true}]));
assert.equal(mixed.type,"result");assert.ok(mixed.uncertain>0);assert.deepEqual(mixed.changes,[]);controls.push({label:"partial scan suppresses guessed removals",uncertain:mixed.uncertain});
const dup=await run(pdf([["Article 1. Copper.","Article 1. Bronze."]]),pdf([["Article 1. Tin.","Article 1. Steel."]]));
assert.equal(dup.type,"result");assert.deepEqual(dup.changes,[]);assert.ok(dup.uncertain>0);controls.push({label:"duplicate identity",uncertain:dup.uncertain});
await fs.writeFile(path.join(out,"contract.json"),JSON.stringify({correct,total:20,falsePositive,cases,controls},null,2));
assert.ok(correct>=18);assert.equal(falsePositive,0);console.log(JSON.stringify({correct,total:20,falsePositive,shiftOnly:10,controls:controls.length}));
