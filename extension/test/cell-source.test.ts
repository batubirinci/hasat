import { pageLists } from "../src/core/autodetect";
import { describe, expect, it } from "vitest";
import { readList, type ConcreteList } from "../src/core/extract";
import type { Field } from "@hasat/shared";

const sel = (value:string) => ({ candidates:[{type:"css" as const, value}] });
const spec: ConcreteList = {container:sel("main"), item:"article", fields:["a","b","c"].map(name=>({name,attr:"text",selector:sel("."+name),type:"text"} as Field))};
const page = (rows:string[]) => new DOMParser().parseFromString("<main>"+rows.map(x=>"<article>"+x+"</article>").join("")+"</main>","text/html");
const f = (col:string,label:string,v:string) => `<dl><dt>${label}</dt><dd class="${col}">${v}</dd></dl>`;
describe("captured cell provenance",()=>{
 it("binds each of 30 cells to its own exact visible label; changes neither exported row nor ordinary callers",()=>{
   const doc=page(Array.from({length:10},(_,i)=>f("a","Current price",(21+i)+" TL")+f("b","Old price",(41+i)+" TL")+f("c","Member price",(11+i)+" TL")));
   const result=readList(doc,spec,false,true);
   expect(result.rows).toEqual(readList(doc,spec,false).rows);
   expect(readList(doc,spec,false)).not.toHaveProperty("source");
   for(let i=0;i<10;i++)expect(result.source?.[i]).toEqual([
    [0,"Current price","definition"],[1,"Old price","definition"],[2,"Member price","definition"]]);
 });
 it("rejects a positional column contradicted by headers, strike and line-through styles",()=>{
  for(const markup of ['<span style="text-decoration: line-through" class="a" aria-label="Current price">12 TL</span>','<strike><span class="a" aria-label="Current price">12 TL</span></strike>'])expect(readList(page([markup]),spec,false,true).source).toEqual([[]]);
  const doc=new DOMParser().parseFromString('<table><thead><tr><th>Old price</th><th id="new">Current price</th></tr></thead><tbody><tr><td class="a" headers="new">12 TL</td></tr></tbody></table>',"text/html");
  expect(readList(doc,{...spec,container:sel("tbody"),item:"tr"},false,true).source).toEqual([[]]);
 });
 it("auto-detects the real visual runner's catalog and finds all 30 price source cells",()=>{
  document.body.innerHTML="<table><thead><tr><th>Current price</th><th>Old price</th><th>Member price</th><th>Other</th></tr></thead><tbody>"+Array.from({length:10},(_,i)=>"<tr><td>"+(21+i)+" TL</td><td>"+(41+i)+" TL</td><td>"+(11+i)+" TL</td><td>Unlabelled "+(i+1)+"</td></tr>").join("")+"</tbody></table>";
  const best=pageLists(document).lists[0];expect(best.count).toBe(10);
  const captured=readList(document,best.list,false,true);
  for(const [i,r] of captured.rows.entries()) {
    const pairs=(captured.source?.[i]??[]).map(([p,l])=>[Object.values(r)[p],l]);
    expect(pairs).toEqual(expect.arrayContaining([[(21+i)+" TL","Current price"],[(41+i)+" TL","Old price"],[(11+i)+" TL","Member price"]]));
  }
 });
 const edges=[
  ["Güncel fiyat","84 TL",true],["Eski fiyat","95 TL",true],["Üye fiyatı","72 TL",true],
  ["Old price","$25.00",true],["Member price","€18",true],
  ["Current price","",false],["Unknown","42 TL",false],["Old price","42 TL / 80 TL",false],
  ["Member price","secret@example.test",false],["Current price","https://test.invalid/?auth=fixture_secret",false]
 ] as const;
 for(const [label,value,ok] of edges)it(label+" / "+value,()=>{
  const {source}=readList(page([f("a",label,value)]),spec,false,true);
  expect(source?.[0]??[]).toEqual(ok?[[0,label,"definition"]]:[]);
  expect(JSON.stringify(source??[])).not.toMatch(/secret|https|example|<dd/);
 });
 it("refuses cross-row labels, hidden nodes, conflicting or overbroad labels",()=>{
  const rows=[`<dl><dt hidden>Old price</dt><dd class="a">12 TL</dd></dl>`,`<dl><dt>Old price</dt><dd class="a" aria-label="Member price">12 TL</dd></dl>`,`<div aria-hidden="true">${f("a","Old price","12 TL")}</div>`,`<dl><dt>Member price</dt><dd class="a"><input value="x">12 TL</dd></dl>`];
  expect(readList(page(rows),spec,false,true).source??[]).not.toEqual(expect.arrayContaining([expect.arrayContaining([expect.any(Array)])]));
 });
});
