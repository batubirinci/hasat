import { expect,it } from "vitest";
import { parseSample,rehearse } from "../src/core/rehearsal";
// @ts-expect-error shared frozen JS input
import { scenario } from "./fixtures/rehearsal-oracle.mjs";
const original=(i=0)=>scenario(i);
it("compares an edited selector against the identical original evidence without mutating stored settings",()=>{
 const {sample,recipe}=original();
 sample.examples[0].html=sample.examples[0].html.replaceAll('class="amount"','class="special"');
 const before=JSON.stringify({recipe,sample}), s=parseSample(JSON.stringify(sample));
 expect(rehearse(recipe,s).issues.map(i=>i.code)).toContain("missing-field");
 expect(rehearse(recipe,s,new Map([["amount",".special"]]))).toMatchObject({status:"pass",checked:6,issues:[]});
 expect(JSON.stringify({recipe,sample})).toBe(before);
});
it("multiple fixtures count independently; don't stop after the first match",()=>{
 const {sample,recipe}=original(), e=structuredClone(sample.examples[0]);e.name="Second";e.expected[1].name="Different";
 sample.examples.push(e);
 expect(rehearse(recipe,parseSample(JSON.stringify(sample)))).toMatchObject({status:"warning",examples:2,checked:12,issues:[{example:2,row:2,field:"name",code:"wrong-value"}]});
});
it("will not use expected values that say nothing, are incomplete, use another field name, or ignore positional order",()=>{
 const {sample,recipe}=original();
 for(const bad of [[],[{}],[{"bad":100}]]){
  const input=structuredClone(sample);input.examples[0].expected=bad;expect(()=>parseSample(JSON.stringify(input))).toThrow();
 }
 for(const mutate of [(r:any)=>delete r.amount,(r:any)=>r.other="new"]){
  const s=structuredClone(sample);mutate(s.examples[0].expected[0]);expect(rehearse(recipe,parseSample(JSON.stringify(s))).issues[0].code).toBe("incomplete-oracle");
 }
 sample.examples[0].expected.reverse();expect(rehearse(recipe,parseSample(JSON.stringify(sample))).status).toBe("warning");
});
it("does not pretend to exercise network, multi-step, auto-column, cleaning or runtime-dependent recipes",()=>{
 const {sample,recipe}=original(),s=parseSample(JSON.stringify(sample));
 for(const r of [{...recipe,mode:"shopify"},{...recipe,list:{...recipe.list,fields:"auto"}},{...recipe,preActions:[{kind:"wait_for",css:".loaded"}]},
  {...recipe,requiresSession:true},{...recipe,cleaning:{removeEmptyRows:true}},{...recipe,pagination:{method:"auto"}},{...recipe,options:{...recipe.options,maxItems:1}}])
 expect(rehearse(r,s)).toMatchObject({status:"unsupported",checked:0});
 expect(rehearse(recipe,s,new Map([["undeclared",".x"]])).status).toBe("unsupported");
});
it("applies same exact typed text normalization, attributes and ambiguity rules in details mode",()=>{
 const {sample,recipe}=original();const s=structuredClone(sample);s.examples[0]={name:"Details",html:'<article><h2>  Nil   taş </h2><b data-p="0">free</b></article>',expected:[{name:"Nil taş",amount:"0"}]};
 const r={...recipe,mode:"details",list:undefined,fields:[{name:"name",css:"h2"},{name:"amount",css:"b",attr:"data-p"}]};
 expect(rehearse(r,parseSample(JSON.stringify(s))).status).toBe("pass");
 s.examples[0].html=s.examples[0].html.replace('data-p="0"',"");
 expect(rehearse(r,parseSample(JSON.stringify(s))).issues[0].code).toBe("missing-attribute");
 expect(rehearse(r,parseSample(JSON.stringify(s)),new Map([["amount","["]])).issues[0].code).toBe("invalid-selector");
});
it("rejects relative references, unsupported fallbacks and over-limit structures without guessing",()=>{
 const {sample,recipe}=original();
 sample.examples[0].html='<a href="/detail">text</a>';sample.examples[0].expected=[{url:"/detail"}];
 const r={...recipe,mode:"details",list:undefined,fields:[{name:"url",css:"a",attr:"href"}]};
 expect(rehearse(r,parseSample(JSON.stringify(sample))).status).toBe("unsupported");
 sample.examples[0].html='<i></i>'.repeat(1501);expect(rehearse(r,parseSample(JSON.stringify(sample))).issues[0].code).toBe("limit");
 expect(()=>parseSample(" ".repeat(262145))).toThrow("limit");
});
