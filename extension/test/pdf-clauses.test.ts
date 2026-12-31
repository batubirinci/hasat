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
