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
    if(out.length>=2000)throw Error("limit");
    at={key,parts:[]};out.push(at);
   }
   const part=at.parts.at(-1);
   if(part?.page===page.number&&part.end===i){part.end++;part.text+="\n"+l.text;}
   else at.parts.push({page:page.number,start:i,end:i+1,text:l.text});
  }
 }
 return out;
}
function groups(a:Clause[],key:(c:Clause)=>string|null){
 const m=new Map<string,number[]>();
 a.forEach((c,i)=>{const k=key(c);if(k!==null){const xs=m.get(k);if(xs)xs.push(i);else m.set(k,[i]);}});return m;
}
// Exact text can be split over several physical paragraphs/pages by a new layout.
// Only one-to-many / many-to-one *unique* consecutive unnumbered passages qualify;
// no edit, order or character-based fuzzy join is inferred from physical adjacency.
function cancelReflow(single:Clause[],pieces:Clause[],usedSingle:Set<number>,usedPieces:Set<number>){
 const counts=groups(single,quote),texts=pieces.map(quote),starts=new Map<string,number[]>();
 for(let j=0;j<pieces.length;j++)if(!pieces[j].key&&!usedPieces.has(j)){
  const first=texts[j].split(" ",1)[0],found=starts.get(first);if(found)found.push(j);else starts.set(first,[j]);
 }
 let checked=0;
 for(let i=0;i<single.length;i++){
  if(usedSingle.has(i)||single[i].key)continue;
  const target=quote(single[i]);if(counts.get(target)?.length!==1)continue;
  const matches:{start:number;end:number}[]=[];
  for(const j of starts.get(target.split(" ",1)[0])??[]){
   let chars=0;
   for(let k=j;k<pieces.length&&k<j+32;k++){
    if(++checked>200000)throw Error("limit");
    if(pieces[k].key||usedPieces.has(k))break;
    if(k>j){if(target[chars]!==" ")break;chars++;}
    const part=texts[k];if(!target.startsWith(part,chars))break;chars+=part.length;
    if(chars===target.length){if(k>j)matches.push({start:j,end:k});break;}
   }
   if(matches.length>1)break;
  }
  if(matches.length===1){usedSingle.add(i);for(let k=matches[0].start;k<=matches[0].end;k++)usedPieces.add(k);}
 }
}
const words=(s:string)=>new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu)??[]);
const similarity=(a:Set<string>,b:Set<string>)=>{let n=0;for(const w of a)if(b.has(w))n++;return 2*n/(a.size+b.size||1);};
export function compareClauses(before:PdfPage[],after:PdfPage[]):Comparison{
 // Validate both documents before an equal-text or unreadable-page shortcut.
 const a=clauses(before),b=clauses(after);
 // A missing page can continue a clause on either side, so its scope cannot be recovered safely.
 const unreadable=before.concat(after).filter(p=>p.uncertain).length;
 if(unreadable)return {changes:[],uncertain:unreadable};
 const stream=(pages:PdfPage[])=>trimSpace(pages.flatMap(p=>p.lines.filter(l=>!l.folio).map(l=>l.text)).join(" "));
 if(stream(before)===stream(after))return {changes:[],uncertain:0};
 const usedA=new Set<number>(),usedB=new Set<number>();
 const changes:Change[]=[];let uncertain=0;
 const ga=groups(a,quote),gb=groups(b,quote);
 for(const [q,ai] of ga){const bi=gb.get(q)??[];for(let k=0;k<Math.min(ai.length,bi.length);k++){usedA.add(ai[k]);usedB.add(bi[k]);}}
 cancelReflow(a,b,usedA,usedB);cancelReflow(b,a,usedB,usedA);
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
 const danglingA=ai.some(i=>!usedA.has(i)),danglingB=bi.some(j=>!usedB.has(j));
 a.forEach((c,i)=>{if(usedA.has(i))return;if(!c.key&&danglingB)uncertain++;else changes.push({kind:"removed",before:c,after:null});});
 b.forEach((c,j)=>{if(usedB.has(j))return;if(!c.key&&danglingA)uncertain++;else changes.push({kind:"added",before:null,after:c});});
 return {changes,uncertain};
}
