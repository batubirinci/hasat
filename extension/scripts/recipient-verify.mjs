import assert from "node:assert/strict";import {execFileSync} from "node:child_process";import {createHash}from"node:crypto";import fs from "node:fs/promises";import path from "node:path";
import {expected,forbidden,plans,oracleValue}from"../test/fixtures/recipient-oracle.mjs";
const dir=process.argv[2]||"artifacts/recipient-delivery",m=JSON.parse(await fs.readFile(path.join(dir,"manifest.json")));
const h=b=>createHash("sha256").update(b).digest("hex"),rev=x=>execFileSync("git",["rev-parse",x],{encoding:"utf8"}).trim();
assert.equal(m.status,"complete");assert.equal(m.commit,rev("HEAD"));assert.equal(m.tree,rev("HEAD^{tree}"));assert.deepEqual(m.network,[]);assert.deepEqual(m.leaks,[]);
const seen=new Set();for(const e of m.files){assert.equal(path.basename(e.file),e.file);assert.ok(!seen.has(e.file));seen.add(e.file);const b=await fs.readFile(path.join(dir,e.file));assert.equal(b.length,e.bytes);assert.equal(h(b),e.sha256);}
const expectedActions=["menu","open","choose","hide","preview","next","previous","download","edit","select-nested","deny","cancel"],views=[];
for(const lang of ["tr","en"])for(const w of [390,1280])for(const theme of ["light","dark"]){
 const v=[lang,w,theme].join("-");views.push(v);const a=m.actions.filter(x=>x.v===v);assert.deepEqual(a.map(x=>x.label),v==="en-1280-light"?[...expectedActions,"race-preview-old","race-edit-other-tab","race-deny-old","race-reload","race-preview-new","race-file-new"]:expectedActions);
 for(const x of a)for(const file of [x.before,x.after]){assert.ok(seen.has(file));const f=m.frames.filter(y=>y.v===v&&y.file===file);assert.equal(f.length,1);assert.ok(f[0].lines>0&&f[0].contrast>=4.5);const b=await fs.readFile(path.join(dir,file));assert.equal(b.readUInt32BE(16),w);assert.equal(b.readUInt32BE(20),w===390?844:840);}
 const mo=m.videos.filter(x=>x.v===v);assert.deepEqual(mo.map(x=>x.file),v==="en-1280-light"?[v+".webm",v+"-editor.webm"]:[v+".webm"]);for(const film of mo){assert.ok(seen.has(film.file));const n=Number(execFileSync("ffprobe",["-v","error","-count_frames","-select_streams","v:0","-show_entries","stream=nb_read_frames","-of","default=nk=1:nw=1",path.join(dir,film.file)],{encoding:"utf8"}).trim());assert.ok(n>8);assert.equal(n,film.decoded);}
 const s=m.beforeAfter.filter(x=>x.v===v);assert.equal(s.length,1);assert.equal(s[0].rows,100);assert.match(s[0].before,/^[0-9a-f]{64}$/);assert.equal(s[0].before,s[0].after);
 const cs=m.checks.filter(x=>x.v===v);assert.equal(cs.length,1);assert.ok(cs[0].deniedNoFile&&cs[0].cancelRestoredFocus);
 const ds=m.exports.filter(x=>x.v===v);assert.equal(ds.length,cs[0].downloads);
 if(v==="tr-390-light")assert.deepEqual(new Set(ds.map(x=>x.profile)),new Set(plans.map(x=>x.name)));else assert.equal(ds.length,1);
 for(const d of ds){const p=plans.find(x=>x.name===d.profile);assert.ok(p);assert.deepEqual(d.fields,p.fields);assert.equal(d.rows,100);assert.equal(d.filename,"hasat-recipient.csv");assert.ok(seen.has(d.csv));
 const b=await fs.readFile(path.join(dir,d.csv)),ix=Array.from({length:100},(_,i)=>i);assert.ok(b.equals(Buffer.from(expected(p.fields,ix))));assert.equal(d.digest,h(b));assert.equal(d.previewDigest,h(JSON.stringify(ix.map(i=>p.fields.map(k=>oracleValue(k,i))))));for(const tok of forbidden)assert.ok(!b.includes(tok));}
}
const race=m.freshness;assert.equal(race.v,"en-1280-light");assert.equal(race.oldDownloads,0);assert.equal(race.newDownloads,1);assert.equal(race.primaryUnchanged,true);assert.ok(seen.has(race.csv));const rr=await fs.readFile(path.join(dir,race.csv));const rw=expected(plans[0].fields,Array.from({length:100},(_,i)=>i)).replace("SKU-0001","SKU-UPDATED");assert.ok(rr.equals(Buffer.from(rw)));assert.equal(h(rr),race.sha256);
assert.deepEqual(m.views,views);assert.equal(m.actions.length,102);assert.equal(m.frames.length,204);assert.equal(m.videos.length,9);assert.equal(m.exports.length,10);
assert.equal(seen.size,224);assert.deepEqual(seen,new Set([...m.frames.map(x=>x.file),...m.videos.map(x=>x.file),...m.exports.map(x=>x.csv),race.csv]));console.log(JSON.stringify({status:"verified",actions:102,frames:204,videos:9,files:11,profiles:3,rowsPerProfile:100}));
