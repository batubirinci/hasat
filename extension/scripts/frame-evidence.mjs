import assert from "node:assert/strict";
import { copyFile, readFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

// The persistent browser closes its protocol channel when context.close() finishes.
// Resolve each local recording path while the channel is live; await encoder
// finalization on context close, then copy the actual local files by filesystem.
export async function finishRecordings(context,pages,dir,out){
 const recordings=[];
 try{
  for(const [name,page] of pages){
   const video=page.video();assert.ok(video,"recording not started: "+name);
   const source=path.resolve(await video.path());
   assert.equal(path.dirname(source),path.resolve(dir),"unexpected recording directory");
   assert.ok(!recordings.some(r=>r.source===source||r.name===name),"recordings must be distinct");
   recordings.push({name,source});
  }
 }finally{await context?.close()}
 for(const {name,source} of recordings){
  const bytes=await readFile(source);
  assert.ok(bytes.length>4&&bytes.subarray(0,4).equals(Buffer.from("1a45dfa3","hex")),"missing or invalid WebM: "+name);
  await copyFile(source,path.join(out,name));
 }
 return recordings.map(r=>r.name);
}
export async function manifestFor(out,files){
 return Promise.all(files.map(async file=>{
  const data=await readFile(path.join(out,file));
  assert.ok(data.length>0,"empty frame evidence: "+file);
  return {file,bytes:data.length,sha256:createHash("sha256").update(data).digest("hex")};
 }));
}
