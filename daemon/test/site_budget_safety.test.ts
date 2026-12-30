import { afterEach, expect, it } from "vitest";
import {mkdtempSync,rmSync} from "node:fs";import {join} from "node:path";import {tmpdir} from "node:os";import {createServer} from "node:http";
import {openStore} from "../src/store";import {withRecipeBudget} from "../src/site_budget";import {fastHttpFetch} from "../src/fast_http";
const DAY=86400_000,dirs:string[]=[];const file=()=>{const d=mkdtempSync(join(tmpdir(),"h05-safety-"));dirs.push(d);return join(d,"db");};
afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
it("lower quota does not release held allowance: announce actual first available instant, no early retirement",()=>{
 const s=openStore(file());try{
 const u=new URL("https://shop.example");s.traffic.configure("shop.example",3,24,1);
 for(const t of [1,3,9])s.traffic.reserve(u,t);s.traffic.configure("shop.example",1,24,10);
 expect(s.traffic.reserve(u,10)).toMatchObject({allowed:false,retryAt:9+DAY});
 expect(s.traffic.status(10)[0].retryAt).toBe(9+DAY);
 expect(()=>s.traffic.retire("shop.example",9+DAY-1)).toThrow();
 expect(()=>s.traffic.configure("shop.example",4,24,20)).toThrow();
 s.traffic.retire("shop.example",9+DAY);expect(s.traffic.active()).toBe(false);
 }finally{s.close();}
});
it("real transport: unlisted origins, cross-origin redirect and failed persistence cannot emit a downstream request",async()=>{
 const s=openStore(file()),ac=new AbortController();const hits:string[]=[];let port=0;
 const srv=createServer((req,res)=>{hits.push(req.url!);if(req.url==="/same"){res.writeHead(302,{location:"/end"});res.end();}
 else if(req.url==="/cross"){res.writeHead(302,{location:"http://localhost:"+port+"/must-not-emit"});res.end();}else res.end("ok");});
 await new Promise<void>((y,n)=>srv.once("error",n).listen(0,"127.0.0.1",y));port=(srv.address() as {port:number}).port;
 const origin="http://127.0.0.1:"+port;s.traffic.configure("127.0.0.1",10,24);
 const request=(u:string)=>withRecipeBudget({traffic:s.traffic,runId:"local",signal:ac.signal,origins:new Set([origin])},()=>fastHttpFetch(u));
 try{
 await request(origin+"/same");expect(hits).toEqual(["/same","/end"]);
 await expect(request(origin+"/cross")).rejects.toThrow(/cross-origin/);
 await expect(request("http://localhost:"+port+"/other")).rejects.toThrow(/origin/i);
 expect(hits).toEqual(["/same","/end","/cross"]);
 expect(s.traffic.status()[0].used).toBe(3);
 s.close();await expect(request(origin+"/must-not-emit")).rejects.toThrow();
 expect(hits).toEqual(["/same","/end","/cross"]);
 }finally{ac.abort();srv.closeAllConnections();await new Promise<void>(ok=>srv.close(()=>ok()));}
});
it("a genuinely queued socket wakes at the rolling boundary (one synthetic aged receipt; real clock and HTTP)",async()=>{
 const s=openStore(file()),ctr=new AbortController(),times:number[]=[];
 const server=createServer((_req,res)=>{times.push(Date.now());res.end("ok");});
 await new Promise<void>((ok,fail)=>server.once("error",fail).listen(0,"127.0.0.1",ok));
 const u=new URL("http://127.0.0.1:"+(server.address() as {port:number}).port);
 const boundary=Date.now()+500,seed=boundary-DAY;
 try{
   s.traffic.configure("127.0.0.1",1,24,seed);s.traffic.reserve(u,seed);
   const result=withRecipeBudget({traffic:s.traffic,runId:"r",signal:ctr.signal},()=>fastHttpFetch(u.href,{timeoutMs:250}));
   await expect.poll(()=>s.traffic.status()[0].waiting,{timeout:400,interval:10}).toBe(1);
   expect(times).toEqual([]);expect((await result).status).toBe(200);
   expect(times).toHaveLength(1);expect(times[0]).toBeGreaterThanOrEqual(boundary);
   expect(s.traffic.status()[0]).toMatchObject({used:1,waiting:0});
 }finally{ctr.abort();s.close();server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()));}
});
