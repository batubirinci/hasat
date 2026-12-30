import {expect,it} from "vitest";
import type {Row} from "@hasat/shared";
import {allSampleColumns,drawSample, sampleCSV, sampleReport} from "../src/core/stratifiedSample";
const rows:Row[]=Array.from({length:2000},(_,i)=>({group:"ABCDE"[i%5],id:i+1,note:i===1999?'a,"b"':'x'}));
const opts={group:"group",requested:100,seed:"pilot",mode:"equal" as const};
it("uses every row and gives each of five groups twenty distinct source positions",async()=>{
 const original=JSON.stringify(rows),d=drawSample(rows,opts);
 expect(d.groups.map(g=>[g.total,g.target,g.selected])).toEqual(Array(5).fill([400,20,20]));
 expect(new Set(d.indices).size).toBe(100);expect(Math.max(...d.indices)).toBeGreaterThan(1800);
 expect(d.indices).toEqual(drawSample(rows,opts).indices);expect(d.indices).not.toEqual(drawSample(rows,{...opts,seed:"next"}).indices);
 const cols=["group","id","note"],r=await sampleReport("panel:1",cols,rows,d);
 expect(r.positions).toEqual(d.indices.map(i=>i+1));expect(r.sourceRows).toBe(2000);
 expect(sampleCSV(cols,rows,d).split("\r\n")).toHaveLength(101);expect(JSON.stringify(rows)).toBe(original);
});
it("does not redistribute unfilled equal quotas; separates missing values from literal strings and preserves duplicate rows",()=>{
 const r:Row[]=[{}, {g:null}, {g:""}, {g:"null"},{g:"null"},{g:"null"}, {g:"B"}];
 const d=drawSample(r,{...opts,group:"g",requested:6});
 expect(d.groups.find(x=>x.value===null)).toMatchObject({total:3,selected:2});expect(d.shortfall).toBe(1);expect(d.indices).toHaveLength(5);
 expect(new Set(drawSample(r,{...opts,group:"g",requested:30}).indices).size).toBe(7);
});
it("distributes proportionally by largest remainder; breaks ties by stable typed group key",()=>{
 const r=[..."AAABBC"].map(g=>({g}));
 const d=drawSample(r,{...opts,group:"g",mode:"proportional",requested:4});
 expect(d.groups.map(x=>[x.value,x.target,x.selected])).toEqual([["A",2,2],["B",1,1],["C",1,1]]);
 const t=drawSample([..."CBA"].map(g=>({g})),{...opts,group:"g",mode:"proportional",requested:2});
 expect(t.groups.map(x=>x.selected)).toEqual([1,1,0]);
 const clip=drawSample(r,{...opts,group:"g",mode:"proportional",requested:9});
 expect(clip.indices).toHaveLength(6);expect(clip.shortfall).toBe(3);
});
it("keeps mixed-type group values and duplicate content distinct; rejects invalid inputs",()=>{
 const r:Row[]=[{g:1},{g:"1"},{g:false},{g:"false"},{g:"x"},{g:"x"}];
 const d=drawSample(r,{...opts,group:"g",requested:15});expect(d.groups).toHaveLength(5);expect(d.indices).toEqual([0,1,2,3,4,5]);
 for(const requested of [0,-2,Infinity,0.2,NaN])expect(()=>drawSample(rows,{...opts,requested})).toThrow();
 expect(()=>drawSample(rows,{...opts,seed:" "})).toThrow();expect(()=>drawSample(rows,{...opts,group:"missing"})).toThrow();
});
it("does not include raw row values in provenance, fingerprints source data and escapes CSV formulas",async()=>{
 const r=[{g:"ok",cell:"=HYPERLINK(1)",'=FAKE':'hidden,secret'}],c=Object.keys(r[0]);
 const d=drawSample(r,{...opts,group:"g",requested:1});
 const report=await sampleReport("daemon:demo",c,r,d);
 expect(report.sourceSHA256).toMatch(/^[a-f0-9]{64}$/);expect(JSON.stringify(report)).not.toContain('hidden,secret');
 expect(sampleCSV(c,r,d)).toBe('\ufeffg,cell,\'=FAKE\r\nok,\'=HYPERLINK(1),"hidden,secret"');
 expect((await sampleReport("daemon:demo",c,[{...r[0],cell:"other"}],d)).sourceSHA256).not.toBe(report.sourceSHA256);
});

it("keeps even last-page-only source fields and does not export inherited members or disguised formulas",()=>{
 const r:Row[]=[{g:"A",v:"   =SUM(1)"},{g:"B",extra:"last"}];const cols=allSampleColumns(["g","v","constructor"],r);
 expect(cols).toEqual(["g","v","constructor","extra"]);
 const d=drawSample(r,{...opts,group:"g",requested:2});
 expect(sampleCSV(cols,r,d)).toBe("\ufeffg,v,constructor,extra\r\nA,'   =SUM(1),,\r\nB,,,last");
});
it("validates allocation, quotas, occurrence identity and reproducibility across 500 deterministic fixtures",()=>{
 for(let k=1;k<=500;k++){const n=1+(k*71)%219,groups=1+k%18,req=1+(k*13)%263;
  const r:Row[]=Array.from({length:n},(_,i)=>({g:String(((i*i+k*13)%43)%groups),x:i%3})),mode=k%2?"equal":"proportional";
  const o={...opts,group:"g",requested:req,mode} as const,d=drawSample(r,o);
  expect(d.indices).toEqual([...new Set(d.indices)].sort((a,b)=>a-b));expect(d.indices.every(i=>i>=0&&i<n)).toBe(true);
  expect(d.groups.reduce((n,g)=>n+g.total,0)).toBe(n);expect(d.groups.reduce((n,g)=>n+g.selected,0)).toBe(d.indices.length);
  expect(d.shortfall).toBe(req-d.indices.length);
  for(const g of d.groups){expect(g.selected).toBe(Math.min(g.target,g.total));expect(g.selected).toBe(d.indices.filter(i=>r[i].g===g.value).length);}
  if(mode==="proportional")expect(d.indices.length).toBe(Math.min(n,req));
  expect(drawSample(r.map(x=>({...x})),o).indices).toEqual(d.indices);
 }
});
