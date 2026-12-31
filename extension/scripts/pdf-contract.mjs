import assert from "node:assert/strict";import fs from "node:fs/promises";import path from "node:path";import {createHash} from "node:crypto";
import {verifyClauseLimit} from "./pdf-clause-limit.mjs";import {executeWorker} from "./pdf-worker-run.mjs";import {corpus,pdf,scores} from "./pdf-fixture.mjs";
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
 const r=await run(a,buf);assert.deepEqual(r,{type:"error",reason,...(reason==="noText"?{side:"after",pages:[1]}:{})});controls.push({label,...r});
}
const mixed=await run(a,pdf([{lines:["Article 1. Store all records locally."]},{lines:[],image:true}]));
assert.equal(mixed.type,"result");assert.ok(mixed.uncertain>0);assert.deepEqual(mixed.changes,[]);controls.push({label:"partial scan suppresses guessed removals",uncertain:mixed.uncertain});
const dup=await run(pdf([["Article 1. Copper.","Article 1. Bronze."]]),pdf([["Article 1. Tin.","Article 1. Steel."]]));
assert.equal(dup.type,"result");assert.deepEqual(dup.changes,[]);assert.ok(dup.uncertain>0);controls.push({label:"duplicate identity",uncertain:dup.uncertain});
const extra=[];
for(const i of [0,1,2]){
 const source=[{lines:["Article 1. Scope begins."]},{lines:["Conditions apply to the shipment."]},{lines:["Article 2. Store locally."]}];
 const scan=source.map((p,j)=>i===j?{lines:[],image:true}:p);
 for(const reversed of [false,true]){
  const l=pdf(reversed?scan:source),r=pdf(reversed?source:scan),outcome=await run(l,r);
  assert.equal(outcome.type,"result");assert.deepEqual(outcome.changes,[]);assert.ok(outcome.uncertain>0);
  const side=reversed?"before":"after";assert.deepEqual(outcome[side].filter(p=>p.uncertain).map(p=>p.number),[i+1]);
  extra.push({test:"scan-continuation",page:i+1,side,changes:outcome.changes,uncertain:outcome.uncertain});
 }
}
for(const split of [1,2,3]){
 const sentences=["Read the complete catalog carefully before placing any orders.","Keep it near.","Remember the delivery address.","Ask before an exchange."];
 for(const edited of [false,true]){
  const flat=pdf([{width:950,lines:[sentences.join(" "),"Article 8. Fee: 20."]}]),moved=pdf([{width:950,lines:[sentences.slice(0,split).join(" ")]},{width:950,lines:[sentences.slice(split).join(" "),"Article 8. Fee: "+(edited?"21.":"20.")]}]);
  for(const reversed of [false,true]){
   const r=await run(reversed?moved:flat,reversed?flat:moved);assert.equal(r.type,"result");assert.equal(r.uncertain,0);assert.deepEqual(r.changes.map(c=>c.kind),edited?["edited"]:[]);if(edited)assert.equal(r.changes[0].before.key,"8");
   extra.push({test:"paragraph-reflow",split,edited,reversed,changes:r.changes.length});
  }
 }
}
// The originally drafted narrow flat PDF clips its long line at the physical crop box.
 // Independent pdftotext confirmed missing visible words: this is a *real* change, not a pagination control.
const long="Read the complete catalog carefully before placing any orders. Keep it near. Remember the delivery address. Ask before an exchange.";
const cropped=await run(pdf([[long]]),pdf([{width:950,lines:[long]}]));assert.equal(cropped.type,"result");assert.notEqual(cropped.before[0].lines[0].text,cropped.after[0].lines[0].text);assert.ok(cropped.changes.length>0);extra.push({test:"physical-crop-is-not-reflow",changes:cropped.changes.length});
const clauseLimits=await verifyClauseLimit(bin);
await fs.writeFile(path.join(out,"contract.json"),JSON.stringify({correct,total:20,falsePositive,cases,controls,extra,clauseLimits},null,2));
assert.ok(correct>=18);assert.equal(falsePositive,0);console.log(JSON.stringify({correct,total:20,falsePositive,shiftOnly:10,controls:controls.length}));
