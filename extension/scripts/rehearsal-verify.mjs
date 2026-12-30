import {dictionary} from "./ux-copy-metrics.mjs";
import { assertIsolation,assertOracleObservations } from "./rehearsal-isolation.mjs";
import assert from "node:assert/strict";
import fs from "node:fs/promises";import path from "node:path";
import {execFileSync}from"node:child_process";import{createHash}from"node:crypto";
import{suite}from"../test/fixtures/rehearsal-oracle.mjs";
const dir=process.argv[2]||"artifacts/recipe-rehearsal";const x=JSON.parse(await fs.readFile(path.join(dir,"manifest.json")));
assert.equal(x.status,"complete");assert.equal(x.commit,execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim());assert.equal(x.tree,execFileSync("git",["rev-parse","HEAD^{tree}"],{encoding:"utf8"}).trim());
assert.deepEqual(x.externalAttempts,[]);assert.deepEqual(x.duringRehearsal,[]);
assert.deepEqual(x.oracle.map(({id,expected,reason})=>({id,expected,reason})),suite().map(c=>({id:c.id,expected:c.expectedStatus,reason:c.reason})));
const actions=["open-recipe","open-rehearsal","attach-html","attach-expectations","rehearse-difference","open-draft","recheck-edited-selector","view-original-difference","save-report","reject-malformed","cancel","back","unsupported"];
const names=new Set();
for(const l of ["tr","en"])for(const w of [390,1280])for(const t of ["light","dark"]){
 const view=[l,w,t].join("-");names.add(view);
 const vs=x.views.filter(v=>v.name===view);assert.equal(vs.length,1);const a=x.actions.filter(i=>i.view===view);assert.deepEqual(a.map(j=>j.label),actions);
 for(const j of a)for(const f of [j.before,j.after])assert.ok(x.frames.some(frame=>frame.file===f&&frame.view===view&&frame.contrast>=4.5&&frame.lines>0));
 const videos=x.recordings.filter(j=>j.view===view);assert.equal(videos.length,1);assert.ok(videos[0].decoded>8);
}
assert.equal(x.views.length,8);assert.equal(x.actions.length,104);assert.equal(x.frames.length,208);assert.equal(x.recordings.length,8);
assertIsolation(x);assertOracleObservations(x.oracle,suite(),await dictionary(process.cwd(),"tr"));
const fileNames=new Set();for(const f of x.files){assert.equal(path.basename(f.file),f.file);assert.ok(!fileNames.has(f.file));fileNames.add(f.file);const b=await fs.readFile(path.join(dir,f.file));assert.ok(b.length>0);assert.equal(b.length,f.bytes);assert.equal(createHash("sha256").update(b).digest("hex"),f.sha256);}
assert.deepEqual(fileNames,new Set([...x.frames.map(r=>r.file),...x.recordings.map(r=>r.file),...[...names].map(n=>n+"-report.json")]));
console.log(JSON.stringify({status:"verified",actions:x.actions.length,frames:x.frames.length,videos:x.recordings.length,oracle:x.oracle.length,hashes:fileNames.size}));
