import fs from "node:fs/promises";import path from "node:path";import assert from "node:assert/strict";import {createHash} from "node:crypto";import {execFileSync} from "node:child_process";import {tmpdir} from "node:os";
import {measureFilm,assertMovingFilm,readActionFrame,assertChangedPixels} from "./site-budget-visual.mjs";
const out=path.resolve(process.argv[2]),manifest=JSON.parse(await fs.readFile(path.join(out,"manifest.json"),"utf8"));
import {verifyRoster} from "./stratified-proof.mjs";
const [expectedCommit,expectedTree]=process.argv.slice(3);
// Explicit arguments: the caller must obtain these from the trusted checkout or commit API.

verifyRoster(manifest,expectedCommit,expectedTree);
for(const mutation of [m=>m.videos.pop(),m=>m.actions.splice(2,1),m=>m.frames[0].metrics.hits[0]=false,m=>m.checks[0].offsets.pop(),m=>m.frames[0].contrast=1,m=>m.stale.downloads=1,m=>m.tree="0".repeat(40),m=>m.commit="0".repeat(40),m=>m.exports.forEach(f=>f.v=m.views[0]),m=>m.frames.forEach(f=>f.metrics.focus=false),m=>delete m.frames.find(f=>f.metrics.focus).metrics.focus]){
 const bad=structuredClone(manifest);mutation(bad);assert.throws(()=>verifyRoster(bad,expectedCommit,expectedTree));
}
const listed=new Set(manifest.files.map(x=>x.file)),required=new Set(["reference.csv","source.json","reference-report.json",...manifest.frames.map(x=>x.file),...manifest.videos.map(x=>x.file),...manifest.exports.map(x=>x.file)]);
assert.deepEqual(listed,required);assert.equal(manifest.files.length,listed.size);const hash=x=>createHash("sha256").update(x).digest("hex");
for(const f of manifest.files){assert.equal(f.file,path.basename(f.file));const b=await fs.readFile(path.join(out,f.file));assert.equal(b.length,f.bytes);assert.equal(hash(b),f.sha256);}
const tmp=await fs.mkdtemp(path.join(tmpdir(),"h06-independent-"));try{
 execFileSync("python3",["extension/scripts/stratified-oracle.py",tmp]);
 const csv=await fs.readFile(path.join(tmp,"reference.csv")),json=await fs.readFile(path.join(tmp,"reference-report.json")),ref=JSON.parse(json);
 for(const name of ["source.json","reference.csv","reference-report.json"])assert.deepEqual(await fs.readFile(path.join(out,name)),await fs.readFile(path.join(tmp,name)));
 for(const f of manifest.exports){const b=await fs.readFile(path.join(out,f.file));assert.equal(hash(b),f.sha256);if(f.label==="download-counts"){assert.deepEqual(JSON.parse(b),ref);assert.deepEqual(b,json);}else assert.deepEqual(b,csv);}
}finally{await fs.rm(tmp,{recursive:true,force:true});}
for(const f of manifest.videos){const w=Number(f.v.split("-")[1]),h=w===390?844:840;const film=measureFilm(path.join(out,f.file),w,h);assertMovingFilm(film);assert.equal(film.decoded,f.decoded);assert.equal(film.maxChangedPixels,f.maxChangedPixels);assert.equal(film.significantFrames,f.significantFrames);}
for(const a of manifest.actions){const w=Number(a.v.split("-")[1]),h=w===390?844:840;const from=readActionFrame(path.join(out,a.before),w,h),to=readActionFrame(path.join(out,a.after),w,h);assertChangedPixels(from,to,w*h);}
console.log(JSON.stringify({verified:true,views:8,actions:manifest.actions.length,frames:manifest.frames.length,videos:16,exports:24,mutationsRejected:11}));
