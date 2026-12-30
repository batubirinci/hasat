import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { clean } from "@hasat/shared";
import { addRows, createTable, deleteTable, getRows, replaceRows } from "../src/db";
import { bindProof, cellProof, rowProof, transferProof } from "../src/core/cellSource";
import { readList, type ConcreteList } from "../src/core/extract";
import { toCSV } from "../src/core/export";

const css=(value:string)=>({candidates:[{type:"css" as const,value}]});
const spec:ConcreteList={container:css("main"),item:"article",fields:["amount","qty","color"].map(name=>({name,attr:"text",selector:css("."+name),type:"text"}))};
describe("source evidence survives local persistence without becoming data",()=>{
 it("preserves supported exact-source fields over row cleaning, reload, sort and edit; nothing is invented after a rewrite",async()=>{
  const rows=Array.from({length:10},(_,i)=>`<article><p><span>Üye fiyatı</span><b class="amount">${i+30} TL</b></p><b class="qty" aria-label="Quantity">${i+1}</b><dl><dt>Renk</dt><dd class="color">mavi</dd></dl><span>fixture-person@sample.invalid</span></article>`);
  const doc=new DOMParser().parseFromString("<main>"+rows.join("")+"</main>","text/html");
  const captured=readList(doc,spec,false,true);
  expect(captured.source).toHaveLength(10);
  captured.rows.forEach((r,i)=>{expect(captured.source![i]).toEqual([[0,"Üye fiyatı","adjacent"],[1,"Quantity","aria"],[2,"Renk","definition"]]);bindProof(r,captured.source![i]);});
  const id=await createTable({name:"sample",url:"",kind:"list",createdAt:1,columns:[],rowCount:0,status:"running"});
  await addRows(id,0,captured.rows);
  const from=await getRows(id);
  expect(from).toEqual(captured.rows);
  const out=clean(from,{...clean.defaults,keep:new Set(["amount","qty","color"])},transferProof);
  await replaceRows(id,out.rows);
  const saved=await getRows(id);
  expect(cellProof(saved[3],"amount")?.slice(1)).toEqual(["Üye fiyatı","adjacent"]);
  expect(cellProof(saved[3],"amount_amount")).toBeUndefined(); // derived numeric column
  expect(JSON.stringify(saved.map(rowProof))).not.toMatch(/@|mavi|fixture|\/|TL/);
  expect(toCSV(out.columns,saved)).toBe(toCSV(out.columns,out.rows.map(r=>({...r}))));
  const original=saved[0]; await replaceRows(id,[saved[9],{...original,amount:"80 TL"},saved[1]]);
  const edited=await getRows(id);
  expect(rowProof(edited[0])).toEqual(rowProof(saved[9]));
  expect(rowProof(edited[1])).toBeUndefined();
  expect(rowProof(edited[2])).toEqual(rowProof(saved[1]));
  await deleteTable(id);
  expect(await getRows(id)).toEqual([]);
 });
 it("does not reconstruct legacy or sensitive evidence and ignores unsupported attributes",()=>{
  const doc=new DOMParser().parseFromString('<main><article><a class="amount" href="https://test.invalid/?key=synthetic" aria-label="Member price">90 TL</a></article></main>',"text/html");
  const raw=readList(doc,{...spec,fields:[{name:"href",attr:"href",type:"link",selector:css("a")}]},false,true);
  expect(raw.source).toEqual([[]]);expect(cellProof(raw.rows[0],"href")).toBeUndefined();
  bindProof(raw.rows[0],[[0,"Member price","aria"]]);expect(rowProof(raw.rows[0])).toBeUndefined();
  const legacy={qty:"99"};expect(cellProof(legacy,"qty")).toBeUndefined();
  bindProof(legacy,[[0,"Quantity","aria"]]);legacy.qty="34";expect(cellProof(legacy,"qty")).toBeUndefined();
 });
});
