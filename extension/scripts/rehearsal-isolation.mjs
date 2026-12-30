// Acceptance-only: proof of isolation without a live site. The only permitted transport is the fixture daemon.
import assert from "node:assert/strict";
import fs from "node:fs/promises";import path from "node:path";import {createHash} from "node:crypto";import {createServer} from "node:http";
export const tripwires=["image","srcset","iframe","stylesheet","css-import","css-image","video-poster","reserved-invalid-link"];
export const routeKind=(url,origin)=>{
 const q=new URL(url),allowed=new URL(origin);
 return q.hostname===allowed.hostname&&q.port===allowed.port&&(q.protocol==="http:"||q.protocol==="ws:")?"paired":"external";
};
export async function startCanary(){
 const counts={tcp:0,http:0,upgrades:0};
 const s=createServer((_,res)=>{counts.http++;res.writeHead(204);res.end()});s.on("connection",()=>counts.tcp++);s.on("upgrade",(_,sock)=>{counts.upgrades++;sock.destroy()});
 await new Promise((ok,no)=>s.once("error",no).listen(0,"127.0.0.1",ok));
 return {origin:"http://127.0.0.1:"+s.address().port,counts,close:()=>new Promise(ok=>{s.close(ok);s.closeAllConnections()})};
}
const digest=x=>createHash("sha256").update(x).digest("hex");
export async function sourceSnapshot(service,home){
 const all=(await service.api("list_recipes")).recipes.sort((a,b)=>a.id.localeCompare(b.id));
 const rr=await Promise.all(all.map(({id})=>service.api("get_recipe",{id}))),runs=await service.api("list_runs");
 const ex=path.join(home,"exports"),files=[];
 const visit=async(dir,base="")=>{for(const ent of (await fs.readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
  const id=base+ent.name;if(ent.isDirectory())await visit(path.join(dir,ent.name),id+"/");
  else {assert.ok(ent.isFile(),"unexpected non-file in delivery directory");const b=await fs.readFile(path.join(dir,ent.name));files.push([id,b.length,digest(b)]);}
 }};await visit(ex);
 const first=rr.find(x=>x.recipe.id==="r01")?.recipe;
 return {recipes:all.length,recipeDigest:digest(JSON.stringify(rr)),runs:runs.total,runDigest:digest(JSON.stringify(runs)),scheduled:rr.filter(x=>x.recipe.schedule?.enabled).length,disabledSchedules:rr.filter(x=>x.recipe.schedule?.enabled===false).length,fixtureSchedule:first?.schedule?.cron,fixtureCsvSink:first?.sinks?.some(s=>s?.type==="csv")===true,deliveryFiles:files.length,deliveryDigest:digest(JSON.stringify(files))};
}
export function assertIsolation(s){
 assert.deepEqual(s.externalAttempts,[]);assert.deepEqual(s.duringRehearsal,[]);assert.deepEqual(s.tripwires,tripwires);
 assert.deepEqual(s.canary,{tcp:0,http:0,upgrades:0},"an unapproved connection reached the local tripwire origin");
 const [visual,...network]=s.negativeControls;assert.equal(visual?.kind,"low-contrast-rejected");assert.ok(visual.ratio<4.5);
 assert.deepEqual(network.map(c=>[c.kind,c.scope,c.observed,c.blocked]),[
 ["blocked-loopback-request-detected","paired",1,1],["blocked-external-http-detected","external",1,1],["blocked-external-websocket-detected","external",1,1]]);
 const base=s.sourceChecks[0];assert.equal(base.stage,"before");assert.equal(base.view,null);
 const src=base.snapshot;assert.equal(src.recipes,21);assert.equal(src.runs,0);assert.equal(src.scheduled,0);assert.equal(src.disabledSchedules,1);assert.equal(src.fixtureSchedule,"0 4 * * *");assert.equal(src.fixtureCsvSink,true);assert.equal(src.deliveryFiles,1);
 for(const k of ["recipeDigest","runDigest","deliveryDigest"])assert.match(src[k],/^[a-f0-9]{64}$/);
 assert.equal(s.sourceChecks.length,1+2*s.views.length);
 for(const v of s.views){const rows=s.sourceChecks.filter(c=>c.view===v.name);assert.deepEqual(rows.map(c=>c.stage),["saved","cancelled"]);for(const c of rows)assert.deepEqual(c.snapshot,src);}
}

export function assertOracleObservations(rows,cases,tr){
 assert.equal(rows.length,cases.length);
 for(const [i,c] of cases.entries()){
  const r=rows[i];assert.equal(r.view,"tr-390-light");assert.equal(r.id,c.id);
  assert.equal(r.expected,c.expectedStatus);assert.equal(r.reason,c.reason);
  assert.equal(r.observed,tr["rehearsal.status."+c.expectedStatus],"actual status absent or differs: "+c.id);
  if(c.reason)assert.ok(typeof r.observedIssue==="string"&&r.observedIssue.includes(tr["rehearsal.reason."+c.reason]),"wrong observed finding: "+c.id);else assert.equal(r.observedIssue,null);
 }
}
