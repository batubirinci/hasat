import { expect,it } from "vitest";
import { parseSample,rehearse } from "../src/core/rehearsal";
import { checkCss,cssFields } from "../src/core/fields";
import { extractRow } from "../src/core/extract";
// @ts-expect-error frozen JS test data shared with Chromium acceptance
import { scenario } from "./fixtures/rehearsal-oracle.mjs";
it("uses top-level named fields rather than the originally picked set when the recipe supplies both",()=>{
 const {recipe,sample}=scenario(0);recipe.fields=[{name:"name",css:".amount"}];
 const taken=sample.examples[0],root=document.createElement("div");root.innerHTML=taken.html;
 // jobColumns() applies its top-level CSS fields to the found list; derive the exact independent row in production.
 const original=extractRow(root.querySelector(".product")!,cssFields(recipe.fields));
 expect(original).toEqual({name:"24,50 ₺"});
 expect(rehearse(recipe,parseSample(JSON.stringify(sample))).status).not.toBe("pass");
 taken.expected=taken.expected.map((r:any)=>({name:r.amount}));
 expect(rehearse(recipe,parseSample(JSON.stringify(sample)))).toMatchObject({status:"pass",checked:2});
});
it("an invalid later fallback cannot pass because the actual list checks every CSS before the first row",()=>{
 const {recipe,sample}=scenario(0);
 recipe.list.fields[1].selector.candidates.push({type:"css",value:"["});
 expect(()=>checkCss(recipe.list.fields)).toThrow();
 const s=parseSample(JSON.stringify(sample));
 expect(rehearse(recipe,s)).toMatchObject({status:"warning",checked:0,issues:[{field:"name",code:"invalid-selector"}]});
 // Replacing that saved field's selector in a local draft replaces the invalid fallback as well.
 expect(rehearse(recipe,s,new Map([["name",".title"]])).status).toBe("pass");
});
it("when there are top-level overrides, invalid picked fields still fail in the production resolveList step",()=>{
 const {recipe,sample}=scenario(0);
 recipe.list.fields[2].selector.candidates.push({type:"css",value:"["});
 recipe.fields=[{name:"name",css:".title"}];sample.examples[0].expected=sample.examples[0].expected.map((r:any)=>({name:r.name}));
 expect(()=>checkCss(recipe.list.fields)).toThrow();
 expect(rehearse(recipe,parseSample(JSON.stringify(sample)))).toMatchObject({status:"warning",checked:0,issues:[{field:"amount",code:"invalid-selector"}]});
});
