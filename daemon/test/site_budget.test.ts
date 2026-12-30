import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { openStore } from "../src/store";
import { fastHttpFetch } from "../src/fast_http";
import { withRecipeBudget } from "../src/site_budget";

const homes: string[] = [];
const DAY = 24*60*60*1000;
function path() { const d=mkdtempSync(join(tmpdir(),"hasat-h05-")); homes.push(d); return join(d,"test.sqlite"); }
afterEach(()=>{for(const d of homes.splice(0)) rmSync(d,{recursive:true,force:true});});
describe("H05 shared recipe traffic budget: frozen acceptance",()=>{
  it("100 requests per rolling 24 hours; shared across connections, restarts, host case and ports",()=>{
    const file=path(), t=2*DAY;
    let store=openStore(file); store.traffic.configure("shop.example",100,24,t);
    const other=openStore(file);
    for(let n=0;n<100;n++) expect((n%2?other:store).traffic.reserve(new URL("https://SHOP.Example.:8080/items"),t+n)).toMatchObject({allowed:true});
    store.close();other.close();store=openStore(file);
    expect(store.traffic.reserve(new URL("http://shop.example:80/again"),t+100)).toMatchObject({allowed:false,retryAt:t+DAY});
    expect(store.traffic.reserve(new URL("https://elsewhere.example/allowed"),t+100)).toMatchObject({allowed:true});
    expect(store.traffic.reserve(new URL("https://shop.example/before"),t+DAY-1)).toMatchObject({allowed:false});
    expect(store.traffic.reserve(new URL("https://shop.example/on-the-boundary"),t+DAY)).toMatchObject({allowed:true});
    expect(store.traffic.reserve(new URL("https://shop.example/same-instant"),t+DAY)).toMatchObject({allowed:false,retryAt:t+DAY+1});
    store.close();
  });
  it("rejects invalid limits/time, backward clocks, malformed host and no reset by save",()=>{
    const s=openStore(path()),t=2*DAY,url=new URL("http://example.test");
    for(const host of ["","*.example.test","user@example.test","https://example.test/a","example.test:42"]) expect(()=>s.traffic.configure(host,2,24,t)).toThrow();
    for(const v of [0,-1,1.1,Infinity,NaN]) expect(()=>s.traffic.configure("example.test",v,24,t)).toThrow();
    for(const h of [0,-1,0.5,NaN,Infinity,23]) expect(()=>s.traffic.configure("example.test",2,h,t)).toThrow();
    s.traffic.configure("example.test",1,24,t);
    expect(s.traffic.reserve(url,t)).toMatchObject({allowed:true});
    s.traffic.configure("example.test",1,24,t);
    expect(s.traffic.reserve(url,t)).toMatchObject({allowed:false});
    expect(()=>s.traffic.reserve(url,t-1)).toThrow();
    expect(()=>s.traffic.reserve(url,NaN)).toThrow();
    s.close();expect(()=>s.traffic.reserve(url,t)).toThrow();
  });
  it("wire counter: 3 concurrent recipe contexts, no 101st after reopen; unrelated loopback site works; explicit cancellation",async()=>{
    const file=path();let s=openStore(file);s.traffic.configure("127.0.0.1",100,24);
    const seen: Record<string,number>={};const srv=createServer((req,res)=>{const h=req.headers.host!.split(":")[0];seen[h]=(seen[h]??0)+1;res.end("ok");});
    await new Promise<void>((ok,err)=>srv.once("error",err).listen(0,"127.0.0.1",ok));
    const addr=srv.address() as {port:number};const url="http://127.0.0.1:"+addr.port;
    const ctr=new AbortController();
    const run=(id:string,u:string)=>withRecipeBudget({traffic:s.traffic,runId:id,signal:ctr.signal},()=>fastHttpFetch(u,{disableProtocolNative:true,browserTls:"off"}));
    try{
      await Promise.all(Array.from({length:100},(_,i)=>run("recipe-"+(i%3),url+"/"+i)));
      expect(seen["127.0.0.1"]).toBe(100);s.close();s=openStore(file);
      const blocked=run("recipe-3",url+"/101").then(()=>false,()=>true);
      await new Promise(r=>setTimeout(r,80));
      expect(s.traffic.status()[0]).toMatchObject({host:"127.0.0.1",used:100,waiting:1});
      expect(seen["127.0.0.1"]).toBe(100);
      await run("recipe-independent","http://localhost:"+addr.port+"/okay");
      expect(seen.localhost).toBe(1);ctr.abort();expect(await blocked).toBe(true);
      expect(seen["127.0.0.1"]).toBe(100);expect(s.traffic.status()[0].waiting).toBe(0);
    }finally{ctr.abort();srv.closeAllConnections();await new Promise<void>(ok=>srv.close(()=>ok()));s.close();}
  });
});
