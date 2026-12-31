// @vitest-environment node
import {expect,it} from "vitest";
import {compareClauses, type PdfPage} from "../src/pdf-clauses";
const p=(number:number,lines:string[],uncertain=false):PdfPage=>({number,lines:lines.map((text,i)=>({text,newBlock:i===0})),uncertain});
it("identifies an amount edit despite a physical-page shift; keeps literal evidence",()=>{
 const old=[p(1,["Article 1. Price is EUR 10.","Article 2. Free returns."])];
 const next=[p(1,[]),p(2,["Article 1. Price is EUR 12.","Article 2. Free returns."])];
 const r=compareClauses(old,next);
 expect(r.changes).toHaveLength(1);expect(r.changes[0].kind).toBe("edited");
 expect(r.changes[0].before?.parts[0]).toEqual({page:1,start:0,end:1,text:"Article 1. Price is EUR 10."});
 expect(r.changes[0].after?.parts[0]).toEqual({page:2,start:0,end:1,text:"Article 1. Price is EUR 12."});
});
it("does not infer absence from an image-only page",()=>{
 const r=compareClauses([p(1,["Madde 1. Terms apply."])],[p(1,[],true)]);
 expect(r.changes).toEqual([]);expect(r.uncertain).toBeGreaterThan(0);
});
it("does not invent which duplicate article changed",()=>{
 const r=compareClauses([p(1,["1. Copper blue.","1. Copper green."])],[p(1,["1. Copper pink.","1. Copper gold."])]);
 expect(r.changes).toEqual([]);expect(r.uncertain).toBeGreaterThan(0);
});

it("a paragraph split across physical pages remains the same entire passage, even beside a separate edit",()=>{
 const one="Read the complete catalog carefully before placing any orders.",two="Keep it near.";
 for(const changed of [false,true]){
  const old=[p(1,[one+" "+two,"Article 8. Fees: 20."])];
  const next=[p(1,[one]),p(2,[two,"Article 8. Fees: "+(changed?"21.":"20.")])];
  const r=compareClauses(old,next);
  expect(r.uncertain).toBe(0);expect(r.changes.map(c=>c.kind)).toEqual(changed?["edited"]:[]);
  if(changed)expect(r.changes[0].before?.key).toBe("8");
  const reverse=compareClauses(next,old);expect(reverse.uncertain).toBe(0);expect(reverse.changes.length).toBe(r.changes.length);
 }
});

it("never compares fragments when a scanned page interrupts or may change the scope (all positions, either direction)",()=>{
 const full=[p(1,["Article 1. Scope begins."]),p(2,["Conditions apply to all items."]),p(3,["Article 2. Store locally."])];
 for(const index of [0,1,2]){
  const cut=full.map((v,i)=>i===index?p(v.number,[],true):v);
  for(const [old,next] of [[full,cut],[cut,full]]){
   const r=compareClauses(old,next);expect(r.changes).toEqual([]);expect(r.uncertain).toBeGreaterThan(0);
  }
 }
});
