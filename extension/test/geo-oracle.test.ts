import {readFileSync,mkdtempSync,rmSync} from "node:fs";import {tmpdir} from "node:os";import {join} from "node:path";import {execFileSync} from "node:child_process";import {test,expect} from "vitest";import {type Row} from "@hasat/shared";import {locate,selectArea,selectionCSV} from "../src/core/geoSelection";
test("all 50 reference classifications + missing/invalid; exact byte-checked independent CSV",()=>{
 const dir=mkdtempSync(join(tmpdir(),"local-area-oracle-"));try{execFileSync("python3",["extension/scripts/geo-oracle.py",dir]);const rs:Row[]=JSON.parse(readFileSync(join(dir,"source.json"),"utf8")),ex=JSON.parse(readFileSync(join(dir,"expected.json"),"utf8"));const m=locate(rs,"latitude","longitude"),s=selectArea(m,[[-2,-1],[2,-1],[2,1],[-2,1]]);
 expect([m.points.length,m.missing,m.invalid]).toEqual([50,2,2]);expect([s.inside,s.boundary,s.outside]).toEqual([24,10,16]);expect(s.indices.map(i=>rs[i].id)).toEqual(ex.selected);expect(s.boundaryIndices.map(i=>rs[i].id)).toEqual(ex.boundary);
 expect(Buffer.from(selectionCSV(Object.keys(rs[0]),rs,s))).toEqual(readFileSync(join(dir,"reference.csv")));
 }finally{rmSync(dir,{recursive:true,force:true});}
});
