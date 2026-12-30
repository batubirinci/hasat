import {expect,it} from "vitest";import {execFileSync} from "node:child_process";import {mkdtempSync,readFileSync,rmSync} from "node:fs";import {tmpdir} from "node:os";import path from "node:path";
import {drawSample,sampleCSV,sampleReport} from "../src/core/stratifiedSample";
it("matches independent Python rows, CSV bytes and complete typed distribution for the fixed 2,000-row catalogue",async()=>{
 const tmp=mkdtempSync(path.join(tmpdir(),"h06-python-"));
 try{execFileSync("python3",["extension/scripts/stratified-oracle.py",tmp]);
  const file=(name:string)=>readFileSync(path.join(tmp,name)),rows=JSON.parse(file("source.json").toString()),cols=Object.keys(rows[0]);
  const d=drawSample(rows,{group:"group",seed:"pilot",mode:"equal",requested:100});
  expect(Buffer.from(sampleCSV(cols,rows,d)).equals(file("reference.csv"))).toBe(true);
  expect(await sampleReport("daemon:11111111-2222-4333-8444-555555555555",cols,rows,d)).toEqual(JSON.parse(file("reference-report.json").toString()));
 }finally{rmSync(tmp,{recursive:true,force:true});}
});
