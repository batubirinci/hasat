// Integration evidence uses two explicitly permitted loopback hostnames, a real temporary SQLite daemon,
// and counters at the HTTP server (not at a mocked fetch or an optimistic UI counter).
import {createServer} from "node:http";
import {setTimeout as sleep} from "node:timers/promises";
export async function budgetFixture(){
  const requests=[];let port=0;
  const server=createServer((req,res)=>{
    const host=req.headers.host?.split(":")[0],path=req.url;
    if(!["127.0.0.1","localhost"].includes(host)){res.writeHead(403);return res.end();}
    requests.push({host,path,at:Date.now()});
    if(path==="/robots.txt"){res.writeHead(200,{"content-type":"text/plain"});return res.end("User-agent: *\nDisallow: /denied\n");}
    if(path==="/cross"){res.writeHead(302,{location:"http://localhost:"+port+"/must-not-emit"});return res.end();}
    if(path==="/same"){res.writeHead(302,{location:"/redirect-target"});return res.end();}
    res.writeHead(200,{"content-type":"application/json"});res.end(JSON.stringify([{item:path,synthetic:true}]));
  });
  await new Promise((ok,fail)=>server.once("error",fail).listen(0,"127.0.0.1",ok));port=server.address().port;
  return {requests,port,url:(host,path)=>"http://"+host+":"+port+path,close:async()=>{server.closeAllConnections();await new Promise(ok=>server.close(ok));}};
}
export async function until(test,what,ms=20000){
  const end=Date.now()+ms;while(Date.now()<end){const x=await test();if(x)return x;await sleep(60);}
  throw Error("Timeout waiting for "+what);
}
export async function seedRecipes(api,f){
  const defs=[["r1","Alpha","127.0.0.1",34],["r2","Bravo","127.0.0.1",34],["r3","Charlie","127.0.0.1",34],["r4","Delta","localhost",1]];
  for(const [id,name,host,n] of defs)await api("save_recipe",{id,name,mode:"json",start:{urls:Array.from({length:n},(_,i)=>f.url(host,"/"+id+"/"+i))},json:{retries:0},options:{delayMs:0,jitterPct:0,concurrency:3},browser:"headless"});
}
