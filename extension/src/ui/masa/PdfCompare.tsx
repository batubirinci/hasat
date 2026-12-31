import {useEffect,useRef,useState} from "react";
import type {Change,Clause,Part,PdfPage} from "../../pdf-clauses";
import {t} from "../i18n";
type Side="before"|"after";type Result={before:PdfPage[];after:PdfPage[];changes:Change[];uncertain:number};
type Source={side:Side;part:Part;trigger:string};
const MAX=12*1024*1024;
export function PdfCompare(){
 const [files,setFiles]=useState<[File|null,File|null]>([null,null]),[result,setResult]=useState<Result|null>(null),
  [error,setError]=useState<"invalid"|"noText"|"limit"|"timeout"|null>(null),[busy,setBusy]=useState(false),
  [selected,setSelected]=useState<number|null>(null),[source,setSource]=useState<Source|null>(null),[reset,setReset]=useState(0);
 const [deniedPages,setDeniedPages]=useState<{side:Side;pages:number[]}|null>(null);
 const token=useRef(0),worker=useRef<Worker|null>(null),timer=useRef<ReturnType<typeof setTimeout>>(),focus=useRef<string>();
 const requestFocus=(id:string)=>{focus.current=id;};
 const stop=()=>{token.current++;worker.current?.terminate();worker.current=null;clearTimeout(timer.current);};
 useEffect(()=>()=>{stop();},[]);
 useEffect(()=>{if(focus.current){const el=document.getElementById(focus.current);if(el){el.focus();focus.current=undefined;}}});
 function clear(){stop();setDeniedPages(null);setBusy(false);setError(null);setResult(null);setSelected(null);setSource(null);}
 function pick(i:number,f:File|null){if(!f)return;clear();const fs:[File|null,File|null]=[...files];fs[i]=f;setFiles(fs);
  if(!f.size||f.size>MAX)setError("limit");}
 function cancel(){clear();setFiles([null,null]);setReset(v=>v+1);requestFocus("pdf-before");}
 async function compare(){
  const [a,b]=files;if(!a||!b||busy)return;clear();if([a,b].some(f=>!f.size||f.size>MAX)){setError("limit");return;}
  const seq=token.current;setBusy(true);requestFocus("pdf-status");
  const fail=(why:"invalid"|"noText"|"limit"|"timeout")=>{if(seq!==token.current)return;stop();setBusy(false);setError(why);requestFocus("pdf-status");};
  timer.current=setTimeout(()=>fail("timeout"),25000);
  try{
   const [before,after]=await Promise.all([a.arrayBuffer(),b.arrayBuffer()]);if(seq!==token.current)return;
   const w=new Worker(chrome.runtime.getURL("pdf-worker.js"),{type:"module"});worker.current=w;
   w.onerror=()=>fail("invalid");w.onmessage=({data})=>{
    if(seq!==token.current)return;
    if(data?.type==="error"){if(data.reason==="noText")setDeniedPages({side:data.side,pages:data.pages});fail(data.reason);return;}if(data?.type!=="result")return;
    stop();setBusy(false);setResult(data);requestFocus("pdf-status");
   };w.postMessage({type:"compare",before,after},[before,after]);
  }catch{fail("invalid");}
 }
 function returnFromSource(){if(source)requestFocus(source.trigger);setSource(null);}
 const selectedChange=result&&selected!==null?result.changes[selected]:null;
 function evidence(side:Side,clause:Clause|null){return <section className="pdf-evidence" key={side} aria-label={t(`pdf.${side}`)}>
   <h3>{t(`pdf.${side}`)}</h3>
   {clause?clause.parts.map((p,i)=>{const id="pdf-src-"+side+"-"+i;return <div key={i}><blockquote>{p.text}</blockquote>
    <button className="btn" id={id} onClick={()=>{setSource({side,part:p,trigger:id});requestFocus("pdf-source-title");}}>{t("pdf.page",{n:p.page})} · {t("pdf.source")}</button></div>}):<p>{t("pdf.absent")}</p>}
  </section>;}
 const missing:Partial<Record<Side,number[]>>={};
 if(result)for(const side of ["before","after"] as const){const ns=result[side].filter(p=>p.uncertain).map(p=>p.number);if(ns.length)missing[side]=ns;}
 if(deniedPages)missing[deniedPages.side]=deniedPages.pages;
 const incomplete=!!(missing.before?.length||missing.after?.length);
 const sourcePage=source&&result?.[source.side].find(p=>p.number===source.part.page);
 return <section className="page pdf-tool" onKeyDown={e=>{if(e.key==="Escape"&&source){e.preventDefault();returnFromSource();}}}>
  <header className="pdf-head"><h1 tabIndex={-1} id="pdf-title">{t("pdf.title")}</h1>
   <a className="btn" id="pdf-close" href="#/runs">{t("pdf.close")}</a></header>
  {source&&sourcePage?<section className="card pdf-card" aria-labelledby="pdf-source-title">
   <h2 id="pdf-source-title" tabIndex={-1}>{t(`pdf.${source.side}`)} · {t("pdf.page",{n:source.part.page})}</h2>
   <p className="pdf-filename">{files[source.side==="before"?0:1]?.name}</p>
   <button className="btn" id="pdf-source-back" onClick={returnFromSource}>{t("pdf.back")}</button>
   <div id="pdf-page-text">{sourcePage.lines.map((l,i)=><div key={i} data-line={i}>{i>=source.part.start&&i<source.part.end?<mark>{l.text}</mark>:l.text}</div>)}</div>
  </section>:<>
   <div className="pdf-files">{(["before","after"] as const).map((s,i)=><div key={s+"-"+reset}>
    <button className="btn" id={"pdf-"+s} type="button" aria-describedby={files[i]?"pdf-name-"+s:undefined}
      onClick={()=>document.getElementById("pdf-input-"+s)?.click()}>{t(`pdf.${s}`)}</button>
    <input hidden id={"pdf-input-"+s} type="file" accept="application/pdf,.pdf" aria-label={t(`pdf.${s}`)} onChange={e=>pick(i,e.currentTarget.files?.[0]??null)}/>
    {files[i]&&<span id={"pdf-name-"+s} className="pdf-filename">{files[i]!.name}</span>}
   </div>)}</div>
   <div className="pdf-actions"><button className="btn btn-primary" id="pdf-compare" disabled={busy||!files[0]||!files[1]} onClick={compare}>{t("pdf.compare")}</button>
   {(files[0]||files[1]||busy)&&<button className="btn" id="pdf-cancel" onClick={cancel}>{t("pdf.clear")}</button>}</div>
   {(busy||error||result)&&<p id="pdf-status" tabIndex={-1} role={error?"alert":"status"}>{busy?t("pdf.reading"):error?t(`pdf.${error}`):incomplete?t("pdf.incomplete"):result!.changes.length?t("pdf.count",{n:result!.changes.length}):result!.uncertain?t("pdf.notVerified"):t("pdf.none")}</p>}
   {incomplete&&<div id="pdf-unreadable">{(["before","after"] as const).map(side=>missing[side]?.length?<p key={side}>{t(`pdf.${side}`)} · {t("pdf.pages",{ns:missing[side]!.join(", ")})}</p>:null)}</div>}
   {!incomplete&&!!result?.uncertain&&<p id="pdf-uncertain">{t("pdf.review",{n:result.uncertain})}</p>}
   {!!result?.changes.length&&<ol className="pdf-list">{result.changes.map((d,i)=><li key={i}><button className="btn" id={"pdf-change-"+i}
     aria-expanded={selected===i} onClick={()=>setSelected(selected===i?null:i)}>{t(`pdf.${d.kind}`)} · {(d.after??d.before)?.parts[0].text.slice(0,64)}</button></li>)}</ol>}
   {selectedChange&&<div className="pdf-pair">{evidence("before",selectedChange.before)}{evidence("after",selectedChange.after)}</div>}
  </>}
 </section>;
}
