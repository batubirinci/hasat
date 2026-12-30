// Existing robots and explicit route constraints remain stricter than the quota. All endpoints here are synthetic loopback.
import assert from "node:assert/strict";import {createServer} from "node:http";import fs from "node:fs/promises";import path from "node:path";import {tmpdir} from "node:os";
import {startFixtureService} from "./rehearsal-daemon.mjs";import {until} from "./site-budget-fixture.mjs";
const out=path.resolve(process.env.H05_EVIDENCE||"artifacts/site-budget"),home=await fs.mkdtemp(path.join(tmpdir(),"h05-rules-"));
const hits=[];const s=createServer((req,res)=>{const url=req.url;hits.push(url);
 if(url==="/robots.txt"){res.writeHead(200,{"content-type":"text/plain"});return res.end("User-agent: *\nDisallow: /denied\n");}
 if(url==="/article"){res.writeHead(200,{"content-type":"text/plain; charset=utf-8"});return res.end("Synthetic local article with its own independent record. ".repeat(80));}
 if(url==="/redirect"){res.writeHead(302,{location:"/denied"});return res.end();}
 res.writeHead(200,{"content-type":"application/json"});res.end('[{"ok":true}]');});
let d;
try{
 await new Promise((y,n)=>s.once("error",n).listen(0,"127.0.0.1",y));const site="http://127.0.0.1:"+s.address().port;
 d=await startFixtureService(path.join(home,"db"),process.cwd());
 const save=(id,name,p,more={})=>d.api("save_recipe",{id,name,mode:"json",start:{urls:[site+p]},json:{retries:0},...more});
 await save("safe","Allowed","/positive");await save("denied","Denied","/denied");await save("redir","Redirect","/redirect");
 await save("explicit","Requires Chrome","/must-not-emit",{browser:"chrome"});
 await d.api("save_recipe",{id:"text1",name:"Synthetic text",mode:"text",browser:"headless",start:{urls:[site+"/article"]}});
 await d.api("set_site_budget",{host:"127.0.0.1",limit:12,hours:24});
 const last=async id=>{const x=await d.api("run_budgeted_recipe",{id});return until(async()=>{const r=await d.api("get_run",{run_id:x.run_id});return r.status!=="running"&&r;},id);};
 assert.equal((await last("safe")).status,"completed");await last("denied");await last("redir");
 await assert.rejects(d.api("run_budgeted_recipe",{id:"explicit"}),/400/);
 await assert.rejects(d.api("run_recipe",{id:"safe",browser:"chrome",wait_seconds:0}),/400/);
 assert.deepEqual(hits,["/robots.txt","/positive","/redirect"]);
 await assert.rejects(d.api("set_site_budget",{host:"127.0.0.1",limit:13,hours:24}),/400/);
 await assert.rejects(d.api("remove_site_budget",{host:"127.0.0.1"}),/400/);
 assert.equal((await d.api("site_budget_status")).policies[0].used,3);
 const text=await last("text1");assert.equal(text.status,"completed");assert.equal(text.row_count,1);assert.ok(hits.includes("/article"));
 assert.ok(!hits.includes("/denied")&&!hits.includes("/must-not-emit"));
 await fs.mkdir(out,{recursive:true});await fs.writeFile(path.join(out,"rules.json"),JSON.stringify({status:"passed",hits,deniedPathsEmitted:0}));
}finally{await d?.close();s.closeAllConnections();await new Promise(y=>s.close(y));await fs.rm(home,{recursive:true,force:true});}
