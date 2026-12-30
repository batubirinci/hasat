/** Exact local column grants only. No implicit alias, sender, network sink or automatic PII detection. */
import { toCSV, type Row } from "@hasat/shared";

export type Profile = { id:string; name:string; fields:string[] };
export type Preview = { columns:string[]; cells:string[][]; csv:string };
const fail=():never=>{ throw Error("recipient_unavailable"); };
const canon=(s:string)=>s.normalize("NFKC").trim().toLowerCase();
const named=(s:unknown):s is string=>typeof s==="string"&&s.trim()===s&&s.length>0&&s.length<=80&&!/[\p{Cc}\p{Cf}]/u.test(s);
const allowKey=(s:unknown):s is string=>named(s)&&!/^[_=+@-]/.test(s.normalize("NFKC"))&&!["constructor","prototype","__proto__"].includes(canon(s));
const uuid=(s:unknown):s is string=>typeof s==="string"&&/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(s);
export function eligibleColumns(columns:string[]):string[]{
  const count=new Map<string,number>();
  for(const c of columns)if(typeof c==="string")count.set(canon(c),(count.get(canon(c))??0)+1);
  return columns.filter(c=>allowKey(c)&&count.get(canon(c))===1);
}
export function readProfiles(raw:string|null):Profile[]{
  if(raw===null)return [];
  try{
    const list:unknown=JSON.parse(raw);
    if(!Array.isArray(list)||list.length>100)return fail();
    const ids=new Set<string>(),names=new Set<string>();
    return list.map(p=>{
      if(!p||!uuid(p.id)||ids.has(p.id)||!named(p.name)||names.has(canon(p.name))||!Array.isArray(p.fields)||p.fields.length>512||
         !p.fields.every(allowKey)||new Set(p.fields.map(canon)).size!==p.fields.length)return fail();
      ids.add(p.id);names.add(canon(p.name));return {id:p.id,name:p.name,fields:[...p.fields]};
    });
  }catch{return fail();}
}
export function addProfile(profiles:Profile[],name:string,id:string):Profile[]{
  return readProfiles(JSON.stringify([...profiles,{id,name:name.trim(),fields:[]}]));
}
export function profileStore(scope:string):string{
  if(!/^(?:panel:[1-9]\d{0,15}|daemon:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i.test(scope))return fail();
  return "hasat:recipient:v1:"+scope;
}
export function commitProfiles(store:Storage,key:string,before:string|null,profiles:Profile[]):string{
  const value=JSON.stringify(readProfiles(JSON.stringify(profiles)));
  if(store.getItem(key)!==before)return fail();
  store.setItem(key,value);return value;
}
function cell(row:Row,key:string):string{
  if(row===null||typeof row!=="object"||Array.isArray(row))return fail();
  const d=Object.getOwnPropertyDescriptor(row,key);
  if(!d)return "";
  if(!d.enumerable||!("value" in d))return fail();
  const v:unknown=d.value;
  if(v===null||v===undefined)return "";
  if(typeof v!=="string"&&typeof v!=="boolean"&&!(typeof v==="number"&&Number.isFinite(v)))return fail();
  const s=String(v);
  if(typeof v==="string"&&/^\s*[[{]/u.test(s)){
    let parsed:unknown;try{parsed=JSON.parse(s);}catch{/* ordinary literal */}
    if(parsed!==null&&typeof parsed==="object")return fail();
  }
  if((/^[\s\uFEFF]*[=+@-]/u.test(s)||/^[\t\r\n]/.test(s))&&!/^-?\d+([.,]\d+)*$/.test(s))return "'"+s;
  return s;
}
export function projectDelivery(profile:Profile,columns:string[],rows:Row[]):Preview{
  const [p]=readProfiles(JSON.stringify([profile])),available=new Set(eligibleColumns(columns));
  if(!p?.fields.length||p.fields.some(k=>!available.has(k)))return fail();
  const cells=rows.map(r=>p.fields.map(k=>cell(r,k)));
  const clean=cells.map(v=>Object.fromEntries(p.fields.map((k,i)=>[k,v[i]])));
  return {columns:p.fields,cells,csv:toCSV(p.fields,clean)};
}
