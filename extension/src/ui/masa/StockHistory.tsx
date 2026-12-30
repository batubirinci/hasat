import {useEffect,useRef,useState} from "react";
import type {StockHistory as Snapshot} from "@hasat/shared";
import {daemonCall} from "../daemon";
import {t} from "../i18n";
import {Button, Field} from "../kit";

/** All data stays in the paired local daemon. Never derive an out-of-stock day from product absence. */
export function StockHistory({id,close}:{id:string;close:()=>void}){
  const [requested,setRequested]=useState<string|null>(null),[picked,setPicked]=useState(""),[result,setResult]=useState<{id:string,requested:string|null,data:Snapshot}|null>(null);
  const snap=result?.id===id&&result.requested===requested?result.data:null;
  const [failed,setFailed]=useState(false),[attempt,retry]=useState(0),[detail,setDetail]=useState<number|null>(null),[summary,setSummary]=useState(false);
  const head=useRef<HTMLHeadingElement>(null),backTarget=useRef<string|null>(null);
  useEffect(()=>{
    const c=new AbortController();
    setFailed(false);setResult(null);setDetail(null);setSummary(false);
    daemonCall<Snapshot>("stock_history",{id,...(requested===null?{}:{product:JSON.parse(requested)})},c.signal)
      .then(data=>{if(!c.signal.aborted)setResult({id,requested,data});},()=>{if(!c.signal.aborted)setFailed(true);});
    return ()=>c.abort();
  },[id,requested,attempt]);
  useEffect(()=>{if(snap||failed)head.current?.focus();},[snap,failed]);
  useEffect(()=>{if(summary||detail!==null)head.current?.focus();else if(backTarget.current)document.getElementById(backTarget.current)?.focus();},[summary,detail]);
  const timeline=snap&&requested!==null;
  const title=summary?t("stock.summary"):detail!==null?t("stock.day"):timeline?t("stock.timeline"):t("stock.open");
  return <section className="page stock-history" aria-labelledby="stock-title">
    <h1 id="stock-title" tabIndex={-1} ref={head}>{title}</h1>
    {failed?<><p role="alert">{t("stock.error")}</p><Button onClick={()=>retry(n=>n+1)}>{t("stock.retry")}</Button></>:!snap?<p role="status">{t("common.loading")}</p>:
      !timeline?<>{snap.products.length?<><Field label={t("stock.product")}><select id="stock-product" className="input" value={picked} onChange={e=>setPicked(e.target.value)}>
        <option value="">{t("stock.select")}</option>{snap.products.map(pk=><option key={JSON.stringify(pk)} value={JSON.stringify(pk)}>{typeof pk==="number"?t("stock.number",{n:pk}):pk}</option>)}
      </select></Field><Button disabled={!picked} onClick={()=>setRequested(picked)}>{t("stock.timeline")}</Button></>:<p>{t("stock.empty")}</p>}</>:
      summary?<><p id="stock-totals">{t("stock.totals",{i:snap.summary.in,o:snap.summary.out,u:snap.summary.unknown})}</p>
        <p id="stock-ratio">{snap.summary.observed?t("stock.rate",{p:Math.round(100*snap.summary.in/snap.summary.observed),n:snap.summary.observed}):t("stock.noRate")}</p><p>{t("stock.basis")}</p>
        <Button onClick={()=>setSummary(false)}>{t("stock.timeline")}</Button></>:
      detail!==null?<><p id="stock-detail">{snap.days[detail].date} · {t(`stock.${snap.days[detail].state}`)}</p><p id="stock-reason">{t(`stock.${snap.days[detail].reason}`)}</p>
        <Button onClick={()=>setDetail(null)}>{t("stock.timeline")}</Button><Button onClick={()=>{setDetail(null);setSummary(true)}}>{t("stock.summary")}</Button></>:
      <><p>{String(JSON.parse(requested!))} · {snap.days[0].date} / {snap.days[29].date} UTC</p>
        <p>{t("stock.legend")}</p><div className="stock-calendar">{snap.days.map((d,i)=><button type="button" className="btn btn-secondary" key={d.date} id={"stock-day-"+i} data-stock-day={i} data-state={d.state} aria-label={d.date+" · "+t(`stock.${d.state}`)} onClick={()=>{backTarget.current="stock-day-"+i;setDetail(i);}}>
        {d.date.slice(-2)} {d.state==="in"?"✓":d.state==="out"?"−":"?"}</button>)}</div>
        <Button id="stock-summary" onClick={()=>{backTarget.current="stock-summary";setSummary(true);}}>{t("stock.summary")}</Button><Button onClick={()=>setRequested(null)}>{t("stock.change")}</Button></>}
    <div><Button onClick={close}>{t("stock.close")}</Button></div>
  </section>;
}
