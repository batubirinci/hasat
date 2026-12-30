import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { finishRecordings, manifestFor } from "./frame-evidence.mjs";

// Simulate only the Playwright recorder's observed disposal boundary; these tiny files
// are deliberately not claimed as browser footage. Real H01 video is checked separately.
const sample=Buffer.from("1a45dfa301020304","hex");
async function fixture(t){
 const root=await mkdtemp(path.join(tmpdir(),"hasat-frame-contract-"));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const dir=path.join(root,"record"), out=path.join(root,"out");
 await mkdir(dir);await mkdir(out);
 let closed=false;
 const inputs=[["capture-actions.webm","panel.webm"],["masa-actions.webm","masa.webm"]];
 const pages=inputs.map(([name,file])=>[name,{video(){return {
  async path(){assert.ok(!closed,"path must be captured before close");return path.join(dir,file)},
  async saveAs(){assert.ok(!closed,"video.saveAs: Target page, context or browser has been closed")}
 }}}]);
 const context={async close(){closed=true;for(const [,file] of inputs)await writeFile(path.join(dir,file),sample)}};
 return {dir,out,context,pages,closed:()=>closed};
}
test("resolve recorder paths before persistent context close; copy finalized bytes afterwards",async t=>{
 const f=await fixture(t);
 const files=await finishRecordings(f.context,f.pages,f.dir,f.out);
 assert.ok(f.closed());assert.deepEqual(files,["capture-actions.webm","masa-actions.webm"]);
 for(const file of files)assert.deepEqual(await readFile(path.join(f.out,file)),sample);
 const manifest=await manifestFor(f.out,files);
 assert.deepEqual(manifest,files.map(file=>({file,bytes:sample.length,sha256:createHash("sha256").update(sample).digest("hex")})));
});
test("a missing, zero-length or non-WebM recording fails the gate",async t=>{
 for(const data of [null,Buffer.alloc(0),Buffer.from("not WebM")]){
  const f=await fixture(t);
  f.context.close=async()=>{if(data!==null)await writeFile(path.join(f.dir,"panel.webm"),data)};
  await assert.rejects(finishRecordings(f.context,f.pages.slice(0,1),f.dir,f.out));
 }
});
test("two aliases to the same recording cannot pass as two independent action videos",async t=>{
 const f=await fixture(t);f.pages[1][1]=f.pages[0][1];
 await assert.rejects(finishRecordings(f.context,f.pages,f.dir,f.out),/distinct/);
 assert.ok(f.closed());
});
