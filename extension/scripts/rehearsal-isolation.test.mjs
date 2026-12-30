import assert from "node:assert/strict";import test from "node:test";
import { routeKind,assertIsolation } from "./rehearsal-isolation.mjs";
test("only the paired loopback origin/protocol is authorized",()=>{
 for(const [u,ok] of [["http://127.0.0.1:1234/api/get_recipe",true],["ws://127.0.0.1:1234/ext",true],["http://127.0.0.1:1235/x",false],["https://h03-tripwire.invalid/x",false],["wss://h03-tripwire.invalid/z",false],["http://localhost:1234/x",false],["https://127.0.0.1:1234/x",false]])assert.equal(routeKind(u,"http://127.0.0.1:1234")==="paired",ok,u);
});
const base=()=>({views:[{name:"v"}],externalAttempts:[],duringRehearsal:[],negativeControls:[
 {kind:"low-contrast-rejected",ratio:1},{kind:"blocked-loopback-request-detected",observed:1,blocked:1,scope:"paired"},
 {kind:"blocked-external-http-detected",observed:1,blocked:1,scope:"external"},{kind:"blocked-external-websocket-detected",observed:1,blocked:1,scope:"external"}],
 sourceChecks:["before","saved","cancelled"].map(stage=>({stage,view:stage==="before"?null:"v",snapshot:{recipes:21,recipeDigest:"a".repeat(64),runs:0,runDigest:"b".repeat(64),scheduled:0,disabledSchedules:1,fixtureSchedule:"0 4 * * *",fixtureCsvSink:true,deliveryFiles:1,deliveryDigest:"c".repeat(64)}})),
 tripwires:["image","srcset","iframe","stylesheet","css-import","css-image","video-poster","reserved-invalid-link"],canary:{tcp:0,http:0,upgrades:0}});
test("complete proof accepts; no-origin controls, missed WS block, incomplete snapshots and delivery drift fail",()=>{
 assert.doesNotThrow(()=>assertIsolation(base()));
 for(const mutate of [s=>s.negativeControls.pop(),s=>s.negativeControls[2].scope="paired",s=>s.negativeControls[2].blocked=0,s=>s.negativeControls[3].observed=0,s=>s.duringRehearsal.push({scope:"paired"}),s=>s.externalAttempts.push({}),s=>s.sourceChecks.pop(),s=>s.sourceChecks[2].snapshot.deliveryDigest="d".repeat(64),s=>s.sourceChecks[0].snapshot.disabledSchedules=0,s=>s.tripwires.pop(),s=>s.canary.tcp++]){const s=base();mutate(s);assert.throws(()=>assertIsolation(s));}
});
test("the stand-alone loopback canary truly counts an intentional local calibration request (not a rehearsal or a real site)",async()=>{
 const {startCanary}=await import("./rehearsal-isolation.mjs");const c=await startCanary();
 try{const r=await fetch(c.origin+"/synthetic-calibration");assert.equal(r.status,204);assert.equal(c.counts.http,1);assert.ok(c.counts.tcp>=1);assert.equal(c.counts.upgrades,0);}
 finally{await c.close()}
});
test("rejects a report with missing/wrong *observed* values even when labels are intact",async()=>{
 const {assertOracleObservations}=await import("./rehearsal-isolation.mjs"),tr={"rehearsal.status.warning":"Fark var","rehearsal.reason.row-count":"Satır sayısı değişti."};
 const c=[{id:"X",expectedStatus:"warning",reason:"row-count"}],r={view:"tr-390-light",id:"X",expected:"warning",reason:"row-count",observed:"Fark var",observedIssue:"#1: Satır sayısı değişti."};
 assert.doesNotThrow(()=>assertOracleObservations([r],c,tr));
 for(const patch of [{observed:"Eşleşti"},{observed:undefined},{observedIssue:null},{observedIssue:"Alan bulunamadı."}]){
  assert.throws(()=>assertOracleObservations([{...r,...patch}],c,tr));
 }
});
