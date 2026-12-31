import {NoText,readPdf} from "./pdf-read";
import {compareClauses} from "./pdf-clauses";
// Local bytes only. A future decoder must not silently fetch missing assets or document URLs.
globalThis.fetch=async()=>{throw Error("local PDF worker: network disabled");};
self.onmessage=async ({data})=>{
 if(data?.type!=="compare")return;
 let side:"before"|"after"="before";
 try{
  const before=await readPdf(new Uint8Array(data.before));side="after";
  const after=await readPdf(new Uint8Array(data.after));
  self.postMessage({type:"result",before,after,...compareClauses(before,after)});
 }catch(e){
  const m=e instanceof Error?e.message:"";
  self.postMessage({type:"error",reason:["limit","noText"].includes(m)?m:"invalid",...(e instanceof NoText?{side,pages:e.pages}:{})});
 }
};
