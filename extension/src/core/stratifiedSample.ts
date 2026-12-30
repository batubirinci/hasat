import {toCSV,type Row} from "@hasat/shared";
// Positions identify occurrences, including identical rows, within one ordered source snapshot.
type Value=string|number|boolean|null;
export type Options={group:string;seed:string;requested:number;mode:"equal"|"proportional"};
export type Sample={options:Options;groups:{value:Value;total:number;target:number;selected:number}[];indices:number[];shortfall:number};
const lexical=(a:string,b:string)=>a<b?-1:a>b?1:0;
function rng(seed:string,key:string){
 // FNV-1a over UTF-8 seeds Mulberry32. Rejection removes modulo bias; not a security primitive.
 let s=2166136261;for(const b of new TextEncoder().encode(JSON.stringify([seed,key])))s=Math.imul(s^b,16777619)>>>0;
 function next(){s=(s+0x6d2b79f5)>>>0;let x=Math.imul(s^(s>>>15),s|1);x^=x+Math.imul(x^(x>>>7),x|61);return (x^(x>>>14))>>>0;}
 return (bound:number)=>{const end=0x100000000-(0x100000000%bound);let v;do{v=next();}while(v>=end);return v%bound;};
}
export function drawSample(rows:Row[],opts:Options):Sample{
 const {group,requested,mode,seed}=opts;
 if(!rows.length||!group||!seed.trim()||seed.length>128||!Number.isSafeInteger(requested)||requested<1||
    (mode!=="equal"&&mode!=="proportional")||!rows.some(r=>Object.hasOwn(r,group)))throw Error("invalid_sample");
 const buckets=new Map<string,{value:Value;positions:number[]}>();
 rows.forEach((row,i)=>{const raw=Object.hasOwn(row,group)?row[group]:null,value=raw==null||raw===""?null:raw;
    if(value!==null&&typeof value!=="string"&&typeof value!=="boolean"&&!(typeof value==="number"&&Number.isFinite(value)))throw Error("unsupported_group");
    const key=JSON.stringify(value),bucket=buckets.get(key)??{value,positions:[]};bucket.positions.push(i);buckets.set(key,bucket);});
 const entries=Array.from(buckets).sort(([a],[b])=>lexical(a,b)),n=entries.length,m=Math.min(requested,rows.length);
 const targets=entries.map(([,g],i)=>mode==="equal"?Math.floor(requested/n)+Number(i<requested%n):
   Number(BigInt(m)*BigInt(g.positions.length)/BigInt(rows.length)));
 if(mode==="proportional"){
  const rem=entries.map(([,g],i)=>({i,r:Number(BigInt(m)*BigInt(g.positions.length)%BigInt(rows.length))}));
  rem.sort((a,b)=>b.r-a.r||a.i-b.i);const extra=m-targets.reduce((a,b)=>a+b,0);for(let i=0;i<extra;i++)targets[rem[i].i]++;
 }
 const indices:number[]=[];
 const groups=entries.map(([key,{value,positions}],i)=>{
   const total=positions.length,target=targets[i],selected=Math.min(total,target),random=rng(seed,key);
   for(let j=0;j<selected;j++){const k=j+random(total-j);[positions[j],positions[k]]=[positions[k],positions[j]];indices.push(positions[j]);}
   return {value,total,target,selected};
 });
 return {options:{...opts},indices:indices.sort((a,b)=>a-b),groups,shortfall:requested-indices.length};
}
export function allSampleColumns(declared:string[],rows:Row[]):string[]{
 const keys=new Set(declared);for(const r of rows)for(const k of Object.keys(r))keys.add(k);return [...keys];
}
export function sampleCSV(cols:string[],rows:Row[],d:Pick<Sample,"indices">){
 // The common CSV writer already protects values; dynamic source headers also need guarding.
 const guard=(s:string)=>/^(?:[\t\r]|\s*[=+@-])/.test(s)?"'"+s:s;
 const protect=(v:Row[string])=>typeof v==="string"&&!/^-?\d+(?:[.,]\d+)?$/.test(v)?guard(v):v;
 const safe=d.indices.map(i=>Object.fromEntries(cols.map(k=>[k,Object.hasOwn(rows[i],k)?protect(rows[i][k]):null])));
 return toCSV(cols.map(guard),[])+toCSV(cols,safe).slice(toCSV(cols,[]).length);
}
export async function sampleReport(scope:string,cols:string[],rows:Row[],d:Sample){
 const snapshot=JSON.stringify([cols,rows.map(r=>Object.keys(r).sort(lexical).map(k=>[k,r[k]]))]);
 const sourceSHA256=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(snapshot))),b=>b.toString(16).padStart(2,"0")).join("");
 return {schema:"hasat.sample.v1",algorithm:"utf8-fnv1a-mulberry32-partial-fisher-yates-v1",source:scope,sourceSHA256,sourceRows:rows.length,
 columns:[...cols],...d.options,selected:d.indices.length,shortfall:d.shortfall,groups:d.groups,positions:d.indices.map(i=>i+1),positionBase:1};
}
