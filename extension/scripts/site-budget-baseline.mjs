// Must be passed an unmodified base build: genuine pre-feature behavior, not a disabled quota switch.
import assert from "node:assert/strict";import fs from "node:fs/promises";import {tmpdir} from "node:os";import path from "node:path";
import {execFileSync} from "node:child_process";import {budgetFixture,seedRecipes,until} from "./site-budget-fixture.mjs";
import {startFixtureService} from "./rehearsal-daemon.mjs";
const repo=path.resolve(process.argv[2]), out=path.resolve(process.env.H05_EVIDENCE||"artifacts/site-budget");
assert.equal(execFileSync("git",["-C",repo,"rev-parse","HEAD^{tree}"],{encoding:"utf8"}).trim(),"b6dda498141daf404a534118eb84d4a197211afb");
const root=await fs.mkdtemp(path.join(tmpdir(),"h05-before-")),f=await budgetFixture();let d;
try{d=await startFixtureService(path.join(root,"home"),repo);await seedRecipes(d.api,f);
await assert.rejects(d.api("set_site_budget",{host:"127.0.0.1",limit:100,hours:24}),/404/);
const jobs=await Promise.all(["r1","r2","r3"].map(id=>d.api("run_recipe",{id,browser:"headless",wait_seconds:0})));
await until(async()=>(await Promise.all(jobs.map(j=>d.api("get_run",{run_id:j.run_id})))).every(r=>r.status==="completed"),"three baseline jobs complete");
assert.equal(f.requests.length,103);await fs.mkdir(out,{recursive:true});await fs.writeFile(path.join(out,"before-wire.json"),JSON.stringify({status:"expected-baseline-failure",count:f.requests.length,requests:f.requests},null,2));
}finally{await d?.close();await f.close();await fs.rm(root,{recursive:true,force:true});}
