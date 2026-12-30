// Independent file and transport assertions for the CI gate. Missing pairs/videos, extra requests or
// a genuinely empty after frame are a failure, not "validated locally".
import {assertBudgetGeometry,measureFilm,assertMovingFilm,readActionFrame,assertChangedPixels} from "./site-budget-visual.mjs";
import {execFileSync} from "node:child_process";
import assert from "node:assert/strict";import {readFile} from "node:fs/promises";import path from "node:path";import {createHash} from "node:crypto";
const out=path.resolve(process.argv[2]||"artifacts/site-budget"),json=async file=>JSON.parse(await readFile(path.join(out,file),"utf8"));
const [m,b,w,rules]=await Promise.all(["frames.json","before-wire.json","wire.json","rules.json"].map(json));
assert.equal(rules.status,"passed");assert.deepEqual(rules.hits.slice(0,3),["/robots.txt","/positive","/redirect"]);assert.ok(rules.hits.includes("/article"));assert.equal(rules.deniedPathsEmitted,0);
const contention=await json("contention.json");assert.equal(contention.totalGranted,100);assert.equal(contention.attempts,400);
const wall=await json("real-clock.json");assert.equal(wall.total,2000);assert.equal(wall.stored,2000);assert.equal(wall.rows.length,4);assert.ok(wall.rows.every(r=>r.allowed===500&&r.denied===0&&Object.keys(r.errors).length===0));
const negative=await json("visual-negative-controls.json");assert.deepEqual(negative.map(x=>x.name),["readable","low-contrast","covered","clipped","outside","disabled"]);for(const row of negative){if(["readable","disabled"].includes(row.name))assertBudgetGeometry(row.geometry);else assert.throws(()=>assertBudgetGeometry(row.geometry));}
assert.equal(b.status,"expected-baseline-failure");assert.equal(b.requests.length,103);assert.equal(w.status,"passed");
assert.deepEqual(w.steps.map(s=>[s.target,s.other]),[[0,0],[100,0],[100,0],[100,2]]);
assert.equal(m.status,"complete");assert.equal(new Set(m.views).size,8);assert.deepEqual(m.unexpected,[]);
const expectedViews=["tr","en"].flatMap(lang=>[390,1280].flatMap(w=>["dark","light"].map(t=>[lang,w,t].join("-"))));
assert.deepEqual(m.views,expectedViews);assert.equal(m.actions.length,120);assert.equal(m.frames.length,288);assert.equal(m.videos.length,24);assert.equal(m.wire.length,8);
const rev=arg=>execFileSync("git",["rev-parse",arg],{encoding:"utf8"}).trim();
assert.equal(m.tree,rev("HEAD^{tree}"));assert.equal(m.baseline,"cb1875798d8503750457219a7c8c6bd208f73ecd");
if(process.env.GITHUB_SHA)assert.equal(m.commit,process.env.GITHUB_SHA);else assert.match(m.commit,/^[a-f0-9]{40}$/);
const names=new Set();for(const {file,bytes,sha256} of m.files){
 assert.equal(path.basename(file),file);assert.ok(!names.has(file));names.add(file);
 const data=await readFile(path.join(out,file));assert.equal(data.length,bytes);assert.equal(createHash("sha256").update(data).digest("hex"),sha256);
}
assert.deepEqual(names,new Set([...m.frames.map(r=>r.file),...m.videos.map(r=>r.file)]));assert.equal(names.size,312);
for(const view of m.views){
 const rows=m.frames.filter(x=>x.view===view),actions=m.actions.filter(x=>x.view===view),videos=m.videos.filter(x=>x.view===view);
 assert.deepEqual(videos.map(v=>v.part),["base","candidate","restart"]);for(const v of videos){assert.ok(v.decoded>0);assert.ok(names.has(v.file));const [,w]=view.split("-"),width=Number(w),height=width===390?844:840;const measured=measureFilm(path.join(out,v.file),width,height);assertMovingFilm(measured);assert.deepEqual(measured,{decoded:v.decoded,width:v.width,height:v.height,maxChangedPixels:v.maxChangedPixels,significantFrames:v.significantFrames});}
 assert.ok(rows.some(x=>x.label==="unmodified-main-no-budget"));assert.ok(rows.some(x=>x.label==="persisted-after-restart"));
 assert.deepEqual(actions.map(x=>x.name),["open","enter-host","save","choose-Alpha","choose-Bravo","choose-Charlie","launch","explain","cancel","open","choose-again","restart-wait","other-recipe","other-origin","return"]);
 for(const a of actions){assert.ok(rows.some(x=>x.file===a.before));assert.ok(rows.some(x=>x.file===a.after));assert.notEqual(a.before,a.after);}
 const [,w]=view.split("-"),width=Number(w),height=width===390?844:840;
 const supplemental=["visible-mode-warning","waiting-policy","disabled-unselected-launch","legacy-recipe-detail-readonly"];
 for(const label of supplemental)assert.equal(rows.filter(x=>x.label===label).length,1,"missing "+label);
 const focus=m.focusChecks.filter(x=>x.view===view);assert.deepEqual(focus.map(x=>x.label),["open-candidate","choose-Alpha","choose-Bravo","choose-Charlie","cancel","open-restart","choose-again","choose-other","return"]);assert.ok(focus.every(x=>x.focused===true));
 for(const r of rows){assert.ok(names.has(r.file));assert.ok(r.geometry.w>0&&r.geometry.h>0);if(r.geometry.inside)assert.ok(r.geometry.scrollWidth<=r.geometry.clientWidth+2);
   assert.deepEqual(assertBudgetGeometry(r.visibility),r.readability);assert.equal(r.visibility.viewport.width,width);assert.equal(r.visibility.viewport.height,height);
   const data=await readFile(path.join(out,r.file));assert.equal(data.readUInt32BE(16),width);assert.equal(data.readUInt32BE(20),height);
 }
 assert.ok(rows.find(x=>x.label==="disabled-unselected-launch").readability.disabled>0);
 assert.ok(rows.find(x=>x.label==="visible-mode-warning").readability.minContrast>=4.5);
 for(const a of actions)assertChangedPixels(readActionFrame(path.join(out,a.before),width,height),readActionFrame(path.join(out,a.after),width,height),width*height);
 for(const a of actions.filter(a=>["open","save","launch","explain","return"].includes(a.name))){
   const sha=file=>m.files.find(f=>f.file===file).sha256;assert.notEqual(sha(a.before),sha(a.after),"unchanged pixels for "+view+" "+a.name);
 }
 const wire=m.wire.find(x=>x.view===view).requests;
 assert.equal(wire.filter(r=>r.host==="127.0.0.1").length,100);assert.equal(wire.filter(r=>r.host==="localhost").length,2);
 assert.ok(wire.every(r=>["127.0.0.1","localhost"].includes(r.host)));
}
console.log("H05: actual legacy 103 vs 100; 8 views, 120 non-identical rendered action pairs, 24 fully decoded moving videos; contrast, visibility, focus, independent domain and restart verified.");
