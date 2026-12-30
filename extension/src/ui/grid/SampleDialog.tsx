import {useLayoutEffect,useRef,useState} from "react";
import {createPortal} from "react-dom";
import type {Row} from "@hasat/shared";
import {drawSample,sampleCSV,sampleReport,type Sample,type Options} from "../../core/stratifiedSample";
import {t} from "../i18n";
import {download} from "../shared";
type Source={columns:string[];rows:Row[];verify:()=>Promise<boolean>};
export function SampleDialog({scope,columns,rows,verify,onClose}:Source&{scope:string;onClose:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null),title=useRef<HTMLHeadingElement>(null),epoch=useRef(0),busy=useRef(false);
 const live=useRef<Source>({columns,rows,verify});useLayoutEffect(()=>{live.current={columns,rows,verify};},[columns,rows,verify]);
 const [group,setGroup]=useState(""),[mode,setMode]=useState<Options["mode"]>("equal"),[size,setSize]=useState("100"),[seed,setSeed]=useState("1");
 const [view,setView]=useState<{sample:Sample;src:Source}|null>(null),[busyUI,setBusyUI]=useState(false),[stale,setStale]=useState(false);
 const [note,setNote]=useState<"sample.csvSaved"|"sample.reportSaved"|"sample.invalid"|null>(null),[page,setPage]=useState(0);
 const valid=!!group&&!!seed.trim()&&Number.isSafeInteger(Number(size))&&Number(size)>0;
 useLayoutEffect(()=>{const d=dialog.current!;d.showModal();return()=>{epoch.current++;d.close();};},[]);
 useLayoutEffect(()=>{title.current?.focus();},[view,stale]);
 function close(){epoch.current++;dialog.current?.close();onClose();}
 async function act(kind:"preview"|"csv"|"report"){
  if(busy.current||stale||!valid)return;busy.current=true;setBusyUI(true);setNote(null);const ticket=++epoch.current;
  try{
   const snap=kind==="preview"?live.current:view?.src;if(!snap)throw Error();
   const {rows,columns,verify}=snap;
   const report=kind==="report"&&view?await sampleReport(scope,columns,rows,view.sample):null;
   let ok=false;try{ok=await verify();}catch{/* unavailable source: fail closed */}
   if(epoch.current!==ticket)return;
   const current=live.current;
   if(!ok||current.rows!==rows||current.columns.length!==columns.length||current.columns.some((v,i)=>v!==columns[i])){setView(null);setStale(true);return;}
   if(kind==="preview"){setView({sample:drawSample(rows,{group,seed,mode,requested:Number(size)}),src:snap});setPage(0);}
   else if(view){if(report)download("hasat-sample-report.json",JSON.stringify(report,null,2),"application/json");
    else download("hasat-sample.csv",sampleCSV(columns,rows,view.sample),"text/csv;charset=utf-8");setNote(report?"sample.reportSaved":"sample.csvSaved");}
  }catch{if(epoch.current===ticket){setView(null);setNote("sample.invalid");}}
  finally{if(epoch.current===ticket){busy.current=false;setBusyUI(false);}}
 }
 const d=view?.sample;
 return createPortal(<dialog ref={dialog} className="recipient-dialog" aria-labelledby="sample-title" onCancel={e=>{e.preventDefault();close();}}>
 <div className="recipient-body"><h2 id="sample-title" tabIndex={-1} ref={title}>{t(d?"sample.distribution":"sample.open")}</h2>
 {stale?<p role="alert">{t("recipient.changed")}</p>:!d?<>
  <label>{t("sample.group")}<select disabled={busyUI} className="input" value={group} onChange={e=>setGroup(e.target.value)}><option value="">{t("sample.choose")}</option>{columns.map(c=><option key={c} value={c}>{c}</option>)}</select></label>
  <label>{t("sample.mode")}<select disabled={busyUI} className="input" value={mode} onChange={e=>setMode(e.target.value as Options["mode"])}><option value="equal">{t("sample.equal")}</option><option value="proportional">{t("sample.proportional")}</option></select></label>
  <label>{t("sample.size")}<input disabled={busyUI} className="input" type="number" min={1} step={1} value={size} onChange={e=>setSize(e.target.value)}/></label>
  <label>{t("sample.seed")}<input disabled={busyUI} className="input" maxLength={128} value={seed} onChange={e=>setSeed(e.target.value)}/></label>
 </>:<>
  <p>{t("sample.count",{n:d.indices.length,total:view!.src.rows.length})}</p>
  {d.shortfall>0&&<p role="status">{t("sample.short",{n:d.shortfall})}</p>}
  <div className="recipient-scroll" tabIndex={0} aria-label={t("sample.distribution")}><table><thead><tr>
   {[t("sample.group"),t("sample.available"),t("sample.target"),t("sample.selected")].map(s=><th key={s} scope="col">{s}</th>)}
   </tr></thead><tbody>{d.groups.slice(page*20,(page+1)*20).map(g=><tr key={JSON.stringify(g.value)}><th scope="row">
    {g.value===null?t("sample.missing"):typeof g.value==="string"?JSON.stringify(g.value):String(g.value)}</th><td>{g.total}</td><td>{g.target}</td><td>{g.selected}</td></tr>)}</tbody></table></div>
  {d.groups.length>20&&<div className="recipient-pager"><button className="btn btn-secondary" aria-label={t("recipient.prev")} disabled={!page} onClick={()=>setPage(page-1)}>‹</button>
   <span>{page+1} / {Math.ceil(d.groups.length/20)}</span><button className="btn btn-secondary" aria-label={t("recipient.next")} disabled={(page+1)*20>=d.groups.length} onClick={()=>setPage(page+1)}>›</button></div>}
 </>}
 {note&&<p role={note==="sample.invalid"?"alert":"status"}>{t(note)}</p>}
 <div className="actions"><button type="button" className="btn btn-secondary" onClick={close}>{t("common.cancel")}</button>
 {stale?<button type="button" className="btn btn-primary" onClick={()=>location.reload()}>{t("recipient.refresh")}</button>:d?<>
  <button type="button" className="btn btn-secondary" disabled={busyUI} onClick={()=>{setView(null);setNote(null);}}>{t("recipient.edit")}</button>
  <button type="button" className="btn btn-secondary" disabled={busyUI} onClick={()=>void act("report")}>{t("sample.report")}</button>
  <button type="button" className="btn btn-primary" disabled={busyUI} onClick={()=>void act("csv")}>{t("sample.csv")}</button></>
  :<button type="button" className="btn btn-primary" disabled={!valid||busyUI} onClick={()=>void act("preview")}>{t("sample.preview")}</button>}</div></div>
 </dialog>,document.body);
}
