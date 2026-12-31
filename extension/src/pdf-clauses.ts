/** Evidence offsets always refer to untouched physical-page text lines, not normalized matching text. */
export type PdfLine={text:string;newBlock:boolean;folio?:boolean};
export type PdfPage={number:number;lines:PdfLine[];uncertain:boolean};
export type Part={page:number;start:number;end:number;text:string};
export type Clause={key:string|null;parts:Part[]};
export type Change={kind:"edited"|"added"|"removed";before:Clause|null;after:Clause|null};
export type Comparison={changes:Change[];uncertain:number};
const trimSpace=(s:string)=>s.normalize("NFC").replace(/\u00ad/g,"").replace(/\s+/gu," ").trim();
const quote=(c:Clause)=>trimSpace(c.parts.map(p=>p.text).join(" "));
const anchor=(s:string)=>/^(?:(?:madde|article|clause|section|bölüm|§)\s*(\d+(?:[.-]\d+)*[a-z]?)\b|(\d+(?:\.\d+)*)(?:[.)\s]*[):.-]|\s+(?=\p{Lu}))(?=\s|$))/iu.exec(s);
function clauses(pages:PdfPage[]):Clause[]{
 const out:Clause[]=[];let at:Clause|undefined;
 for(const page of pages){
  if(page.uncertain){at=undefined;continue;}
  for(let i=0;i<page.lines.length;i++){
   const l=page.lines[i];if(l.folio||!l.text.trim())continue;
   const m=anchor(l.text.trim()), key=m?(m[1]??m[2]).toLowerCase():null;
   // An explicit section spans line wraps and physical page boundaries.
   // Without a number a clear paragraph break, not a page break, starts a unit.
   if(!at||key||(!at.key&&l.newBlock&&(i>0||/[.!?;:]\s*$/u.test(at.parts.at(-1)?.text??"")))){
    at={key,parts:[]};out.push(at);
   }
   const part=at.parts.at(-1);
   if(part?.page===page.number&&part.end===i){part.end++;part.text+="\n"+l.text;}
   else at.parts.push({page:page.number,start:i,end:i+1,text:l.text});
  }
 }
 if(out.length>2000)throw Error("limit");return out;
}
function groups(a:Clause[],key:(c:Clause)=>string|null){
 const m=new Map<string,number[]>();
 a.forEach((c,i)=>{const k=key(c);if(k!==null){const xs=m.get(k);if(xs)xs.push(i);else m.set(k,[i]);}});return m;
}
const words=(s:string)=>new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu)??[]);
const similarity=(a:Set<string>,b:Set<string>)=>{let n=0;for(const w of a)if(b.has(w))n++;return 2*n/(a.size+b.size||1);};
export function compareClauses(before:PdfPage[],after:PdfPage[]):Comparison{
 const a=clauses(before),b=clauses(after),usedA=new Set<number>(),usedB=new Set<number>();
 const changes:Change[]=[];let uncertain=before.concat(after).filter(p=>p.uncertain).length;
 const ga=groups(a,quote),gb=groups(b,quote);
 for(const [q,ai] of ga){const bi=gb.get(q)??[];for(let k=0;k<Math.min(ai.length,bi.length);k++){usedA.add(ai[k]);usedB.add(bi[k]);}}
 const ak=groups(a,c=>c.key),bk=groups(b,c=>c.key);
 for(const k of new Set([...ak.keys(),...bk.keys()])){
  const ix=ak.get(k)??[],jx=bk.get(k)??[];
  const left=ix.filter(i=>!usedA.has(i)),right=jx.filter(j=>!usedB.has(j));
  if(!left.length&&!right.length)continue;
  if(ix.length>1||jx.length>1){uncertain+=left.length+right.length;left.forEach(i=>usedA.add(i));right.forEach(j=>usedB.add(j));continue;}
  if(left.length&&right.length){changes.push({kind:"edited",before:a[left[0]],after:b[right[0]]});usedA.add(left[0]);usedB.add(right[0]);}
 }
 const ai=a.flatMap((v,i)=>!v.key&&!usedA.has(i)?[i]:[]),bi=b.flatMap((v,j)=>!v.key&&!usedB.has(j)?[j]:[]);
 // Only mutual, clearly separated best matches may pair unnumbered edits.
 if(ai.length*bi.length>30000)throw Error("limit");
 const aw=ai.map(i=>words(quote(a[i]))),bw=bi.map(j=>words(quote(b[j])));
 const scores=aw.map(x=>bw.map(y=>similarity(x,y)));
 const rank=(s:number[])=>s.map((score,index)=>({score,index})).sort((x,y)=>y.score-x.score);
 const ba=scores.map(rank),bb=bi.map((_,j)=>rank(scores.map(row=>row[j])));
 for(let x=0;x<ai.length;x++){const best=ba[x][0];if(!best||best.score<.54)continue;
  const y=best.index;if(bb[y][0]?.index!==x||best.score-(ba[x][1]?.score??0)<.12||best.score-(bb[y][1]?.score??0)<.12)continue;
  usedA.add(ai[x]);usedB.add(bi[y]);changes.push({kind:"edited",before:a[ai[x]],after:b[bi[y]]});
 }
 const unknownA=before.some(p=>p.uncertain),unknownB=after.some(p=>p.uncertain);
 const danglingA=ai.some(i=>!usedA.has(i)),danglingB=bi.some(j=>!usedB.has(j));
 a.forEach((c,i)=>{if(usedA.has(i))return;if(unknownB||(!c.key&&danglingB))uncertain++;else changes.push({kind:"removed",before:c,after:null});});
 b.forEach((c,j)=>{if(usedB.has(j))return;if(unknownA||(!c.key&&danglingA))uncertain++;else changes.push({kind:"added",before:null,after:c});});
 return {changes,uncertain};
}
