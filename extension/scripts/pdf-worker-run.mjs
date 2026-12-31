// Exercise the compiled browser worker protocol on a fresh Node worker thread, not a UI or browser result.
import {Worker,isMainThread,parentPort,workerData} from "node:worker_threads";
import {pathToFileURL} from "node:url";
if(!isMainThread){
 globalThis.self=globalThis;
 globalThis.postMessage=d=>parentPort.postMessage(d);
 parentPort.on("message",d=>globalThis.onmessage({data:d}));
 await import(pathToFileURL(workerData).href);
 parentPort.postMessage({type:"test-ready"});
}
export async function executeWorker(file,before,after){
 return await new Promise((resolve,reject)=>{
 const w=new Worker(new URL(import.meta.url),{workerData:file});const timer=setTimeout(()=>end(new Error("worker timeout")),20000);
 const end=(e,r)=>{clearTimeout(timer);void w.terminate();e?reject(e):resolve(r);};
 w.on("error",e=>end(e));w.on("message",m=>{if(m.type==="test-ready"){const a=Uint8Array.from(before),b=Uint8Array.from(after);w.postMessage({type:"compare",before:a.buffer,after:b.buffer},[a.buffer,b.buffer]);}
 else if(m.type==="result"||m.type==="error")end(null,m);});
 });}
