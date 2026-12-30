// Independent transport smoke: do not confuse this local daemon+HTTP check with actual Chromium acceptance.
import assert from "node:assert/strict";import {DatabaseSync} from "node:sqlite";import fs from "node:fs/promises";import {tmpdir} from "node:os";import path from "node:path";import {execFileSync} from "node:child_process";
import {startFixtureService} from "./rehearsal-daemon.mjs";
const dir=await fs.mkdtemp(path.join(tmpdir(),"h06-wire-")),id="11111111-2222-4333-8444-555555555555";let d,db;
try{
 execFileSync("python3",["extension/scripts/stratified-oracle.py",dir]);const rows=JSON.parse(await fs.readFile(path.join(dir,"source.json"),"utf8"));
 d=await startFixtureService(dir,process.cwd());db=new DatabaseSync(path.join(dir,"hasat.db"));
 db.prepare("INSERT INTO runs(id,status,browser,started_at,finished_at,row_count,spec) VALUES(?,?,?,?,?,?,?)").run(id,"completed","chrome",1730000000000,1730000000001,rows.length,'{"mode":"json","url":"http://127.0.0.1/fixture"}');
 db.exec("BEGIN");const q=db.prepare("INSERT INTO rows(run_id,idx,data) VALUES(?,?,?)");rows.forEach((r,i)=>q.run(id,i,JSON.stringify(r)));db.exec("COMMIT");
 const offsets=[],received=[];let offset=0;
 do{const p=await d.api("get_run",{run_id:id,offset,limit:500,max_cell_chars:0,max_response_chars:0});assert.equal(p.status,"completed");assert.equal(p.row_count,2000);assert.equal(p.rows.length,500);offsets.push(offset);received.push(...p.rows);offset=p.next_offset;}while(offset!==null);
 assert.deepEqual(offsets,[0,500,1000,1500]);assert.deepEqual(received,rows);console.log(JSON.stringify({path:"temporary SQLite → production get_run HTTP",rows:received.length,offsets,equalToFixture:true}));
}finally{db?.close();await d?.close();await fs.rm(dir,{recursive:true,force:true});}
