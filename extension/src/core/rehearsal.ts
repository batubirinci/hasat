// Offline proof, not a remote run. Template contents never enter a document with a browsing context.
// Only intentionally imported bounded examples are read; neither URLs, recipe sinks nor schedules are used.
import type { Field, Recipe, SelectorSet } from "@hasat/shared";
import { deepItemsOf, itemsOf } from "./detect";
import { norm } from "./dom";
import { extractRow } from "./extract";
import { checkCss, cssFields } from "./fields";

export const MAX_SAMPLE_BYTES=256*1024;
export type Sample={kind:"hasat/rehearsal-sample";version:1;examples:{name:string; html:string; expected:Record<string,string>[]}[]};
export type Reason="unsupported"|"invalid-selector"|"missing-container"|"ambiguous-container"|"row-count"|"missing-field"|"ambiguous-field"|"wrong-value"|"incomplete-oracle"|"limit"|"missing-attribute";
export type Issue={code:Reason; example:number; row?:number; field?:string; expected?:string; actual?:string};
export type Outcome={status:"unsupported"|"pass"|"warning";examples:number;checked:number;issues:Issue[];totalIssues:number};
const obj=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==="object"&&!Array.isArray(x);
const goodKey=(k:string)=>k.length>0&&k.length<=100&&!["__proto__","constructor","prototype"].includes(k);
const small=(x:unknown,n:number):x is string=>typeof x==="string"&&x.length<=n;
export function parseSample(raw:string):Sample{
 if(new Blob([raw]).size>MAX_SAMPLE_BYTES)throw Error("limit");
 let s:unknown; try{s=JSON.parse(raw)}catch{throw Error("format")}
 if(!obj(s)||s.kind!=="hasat/rehearsal-sample"||s.version!==1||!Array.isArray(s.examples)||s.examples.length<1||s.examples.length>12)throw Error("format");
 for(const e of s.examples){
  if(!obj(e)||!small(e.name,100)||!e.name.trim()||!small(e.html,100000)||!e.html.trim()||!Array.isArray(e.expected)||!e.expected.length||e.expected.length>100)throw Error("format");
  for(const r of e.expected)if(!obj(r)||!Object.keys(r).length||Object.keys(r).length>24||!Object.entries(r).every(([k,v])=>goodKey(k)&&small(v,2000)))throw Error("format");
 }
 return s as Sample;
}
export function fieldsFor(r:Recipe):Field[]|null {
 if(r.preActions?.length||r.urlsFrom||r.join?.length||r.aggregate||r.requiresSession||r.options.maxItems!==undefined||r.pagination&&r.pagination.method!=="none"||r.cleaning&&Object.keys(r.cleaning).length)return null;
 let fields:Field[];
 if(r.mode==="list"&&r.list?.item&&Array.isArray(r.list.fields))fields=r.fields?.length?cssFields(r.fields):r.list.fields;
 else if(r.mode==="details"&&!r.details?.steps?.length&&r.fields?.length)fields=cssFields(r.fields);
 else if(r.mode==="details"&&!r.fields?.length&&r.details?.steps?.length&&r.details.steps.every(s=>s.kind==="elements"))
   fields=r.details.steps.flatMap(s=>s.kind==="elements"?s.fields:[]);
 else return null;
 if(!fields.length||fields.length>24||new Set(fields.map(f=>f.name)).size!==fields.length||fields.some(f=>!goodKey(f.name)||!f.attr))return null;
 return fields;
}
export type Draft=ReadonlyMap<string,string>;
const outcome=(status:Outcome["status"],n:number):Outcome=>({status,examples:n,checked:0,issues:[],totalIssues:0});
type Root=Element|DocumentFragment;
/** Select the same CSS fallback as the production resolver, but ambiguous is a finding, not first-match-wins.
 * An XPath or cross-row hop would need document context: do not silently ignore it. */
function single(root:Root,set:SelectorSet):Element|null|"ambiguous"|"invalid"|"unsupported"{
 let fallback:Element|null=null;
 for(const c of set.candidates){
  if(c.type!=="css"||c.value.startsWith("+")||c.value.length>512)return "unsupported";
  let els:NodeListOf<Element>;
  try{els=root.querySelectorAll(c.value)}catch{return "invalid"}
  if(!els.length)continue;
  if(els.length!==1)return "ambiguous";
  const el=els[0],ratio=set.byteSize?el.outerHTML.length/set.byteSize:1;
  if(ratio>=.75&&ratio<=1.25&&(set.text===undefined||norm(el.textContent)===set.text))return el;
  fallback??=el;
 }
 return fallback;
}
export function rehearse(r:Recipe,s:Sample,draft:Draft=new Map()):Outcome{
 const fs=fieldsFor(r), result=outcome("pass",s.examples.length);
 const add=(i:Issue)=>{result.totalIssues++;if(result.issues.length<40)result.issues.push(i);result.status=i.code==="unsupported"||i.code==="limit"||result.status==="unsupported"?"unsupported":"warning"};
 if(!fs||[...draft.keys()].some(k=>!fs.some(f=>f.name===k))){add({code:"unsupported",example:0});return result;}
 const fields=fs.map(f=>draft.has(f.name)?{...f,selector:draft.get(f.name)===":scope"?null:{candidates:[{type:"css" as const,value:draft.get(f.name)!}]}}:f);
 // The actual content script validates the complete fixed field definition before reading the first row.
 // With explicit top-level columns, resolveList first checks the picked set; jobColumns then uses the overrides.
 const checks=r.mode==="list"&&r.fields?.length&&r.list&&Array.isArray(r.list.fields)?[...r.list.fields,...fields]:fields;
 for(const f of checks){
  try{checkCss([f],r.mode==="list"?"list":"details")}
  catch{add({example:0,field:f.name,code:"invalid-selector"});return result;}
 }
 for(const [ix,e] of s.examples.entries()){
  const example=ix+1, base={example};
  // The user defines the oracle; absence or an unknown column may never become a vacuous pass.
  if(e.expected.some(row=>Object.keys(row).length!==fields.length||fields.some(f=>!Object.hasOwn(row,f.name)))){add({...base,code:"incomplete-oracle"});continue;}
  const template=document.createElement("template");template.innerHTML=e.html;
  const frag=template.content;
  if(frag.querySelectorAll("*").length>1500){add({...base,code:"limit"});continue;}
  if(/<!doctype\s+html|<\/?(?:html|head|body)(?:\s|>)/i.test(e.html)){add({...base,code:"unsupported"});continue;}
  let roots:Root[]=[frag];
  if(r.mode==="list"){
   // Production locate() walks container candidates in order, then takes the first with items.
   // Size and button text belong to field resolution; do not use them to prefer a later container.
   roots=[];let valid=false,stopped=false;
   for(const c of r.list!.container.candidates){
    if(c.type!=="css"||c.value.startsWith("+")||c.value.length>512){add({...base,code:"unsupported"});stopped=true;break;}
    try {
     const containers=frag.querySelectorAll(c.value);
     if(containers.length>1){add({...base,code:"ambiguous-container"});stopped=true;break;}
     if(!containers.length)continue;
     valid=true; roots=(r.list!.deep?deepItemsOf:itemsOf)(containers[0],r.list!.item!);
     if(roots.length)break;
    }catch{add({...base,code:"invalid-selector"});stopped=true;break;}
   }
   if(stopped)continue;
   if(!valid){add({...base,code:"missing-container"});continue;}
  }
  if(roots.length!==e.expected.length)add({...base,code:"row-count",expected:String(e.expected.length),actual:String(roots.length)});
  for(let index=0;index<Math.min(roots.length,e.expected.length);index++){
   const root=roots[index], expected=e.expected[index];
   for(const f of fields){
    const where={example,row:index+1,field:f.name};
    const el=f.selector?single(root,f.selector):root instanceof Element?root:null;
    if(!el||typeof el==="string"){add({...where,code:el==="ambiguous"?"ambiguous-field":el==="invalid"?"invalid-selector":el==="unsupported"?"unsupported":"missing-field",expected:expected[f.name]});continue;}
    // extractRow is the actual fixed-field extraction pipeline. Pass its exact resolved element; no selector re-evaluation.
    // Relative links would depend on the live page URL; without a base available, refuse rather than guess.
    const actual=String(extractRow(el,[{...f,selector:null}])[f.name]??"");
    if(["src","href"].includes(f.attr)&&actual&&!/^https?:\/\//i.test(actual)){add({...where,code:"unsupported"});continue;}
    if(!["text","title","src"].includes(f.attr)&&!el.hasAttribute(f.attr)||f.attr==="src"&&!actual){add({...where,code:"missing-attribute",expected:expected[f.name]});continue;}
    result.checked++;
    if(actual!==expected[f.name])add({...where,code:"wrong-value",expected:expected[f.name],actual});
   }
  }
 }
 return result;
}
