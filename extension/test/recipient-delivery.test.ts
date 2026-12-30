import {describe,it,expect,vi} from "vitest";
import type {Row} from "@hasat/shared";
import {addProfile,commitProfiles,eligibleColumns,profileStore,projectDelivery,readProfiles} from "../src/core/recipientDelivery";
// @ts-expect-error The same independent JS oracle runs in the browser acceptance script.
import {cols,expected,forbidden,given,oracleValue,plans} from "./fixtures/recipient-oracle.mjs";
const [buyer,ops,press]=plans, rows=given(), ix=(n:number)=>Array.from({length:n},(_,i)=>i);
describe("local recipient files",()=>{
 for(const p of [buyer,ops,press])it(p.name+" — 100 independently specified rows",()=>{
  const original=structuredClone(rows),out=projectDelivery(p,cols,rows);
  expect(out.columns).toEqual(p.fields);expect(out.cells).toEqual(ix(100).map(i=>p.fields.map((k:string)=>oracleValue(k,i))));
  expect(out.csv).toBe(expected(p.fields,ix(100)));for(const s of forbidden)expect(out.csv).not.toContain(s);
  expect(rows).toEqual(original);
 });
 it("new, unknown, missing, aliased and future columns never widen the profile",()=>{
  const p=addProfile([],"Buyer",buyer.id)[0];expect(p.fields).toEqual([]);
  for(const fields of [[],["sku"],["*"],["SKU","missing"],["Price"],["_source_url"],["nested"]])
    expect(()=>projectDelivery({...p,fields},cols,rows)).toThrow("recipient_unavailable");
  const result=projectDelivery(buyer,[...cols,"NEW"],rows.map((r:Row)=>({...r,NEW:"NO-NEW"})));
  expect(result.csv).not.toContain("NEW");
 });
 it("no object, nested serialized data, non-finite, inherited value or accessor evaluation",()=>{
  const p={...buyer,fields:["X"]},getter=vi.fn(()=>"hidden");
  for(const v of [{a:"hidden"},["hidden"],'{"a":"hidden"}','["hidden"]',Infinity,NaN])expect(()=>projectDelivery(p,["X"],[{X:v} as Row])).toThrow();
  const record=Object.create({X:"hidden"});expect(projectDelivery(p,["X"],[record]).cells).toEqual([[""]]);
  Object.defineProperty(record,"X",{get:getter,enumerable:true});expect(()=>projectDelivery(p,["X"],[record])).toThrow();expect(getter).not.toHaveBeenCalled();
 });
 it("Unicode collisions, aliases, reserved/dangerous headers and literal dotted names",()=>{
  expect(eligibleColumns(["Kód","Ko\u0301d","$€","ＳＫＵ","SKU","Amount"," amount ","","Kayıt","Ş","_meta","=header","\tformula","__proto__","constructor","İç\u200bra"])).toEqual(["$€","Kayıt","Ş"]);
  expect(projectDelivery({...buyer,fields:["a.b"]},["a.b"],[{"a.b":"yes",a:{b:"no"}} as unknown as Row,{}]).cells).toEqual([["yes"],[""]]);
 });
 it("literal spreadsheet formula prefixes and correct negative numeric values",()=>{
  const vs=["=SUM(1)"," +formula","\tX","\nX","-42","@f","ç,ö\r\nß"];
  expect(projectDelivery({...buyer,fields:["X"]},["X"],vs.map(X=>({X}))).cells.flat()).toEqual(["'=SUM(1)","' +formula","'\tX","'\nX","-42","'@f","ç,ö\r\nß"]);
 });
 it("empty, filtered, ordered and 501 complete rows",()=>{
  const all=given(501);for(const ordered of [[],[500],[500,1],ix(501)])
    expect(projectDelivery(ops,cols,ordered.map(i=>all[i])).csv).toBe(expected(ops.fields,ordered));
 });
 it("malformed state and conflicting/stale saves fail without logging values",()=>{
  for(const s of ["","{}",JSON.stringify([{...buyer,fields:["_source_url"]}]),JSON.stringify([ops,ops])])expect(()=>readProfiles(s)).toThrow();
  const k=profileStore("panel:72");localStorage.removeItem(k);commitProfiles(localStorage,k,null,[buyer,ops]);
  expect(readProfiles(localStorage.getItem(k))).toEqual([buyer,ops]);expect(()=>commitProfiles(localStorage,k,null,[press])).toThrow();
  expect(()=>profileStore("unknown")).toThrow();expect(()=>addProfile([ops],ops.name,press.id)).toThrow();
 });
});
