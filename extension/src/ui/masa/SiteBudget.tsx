import { useEffect, useRef, useState } from "react";
import { daemonCall } from "../daemon";
import { dateTime, t } from "../i18n";
import { errMsg } from "../shared";
import type { RecipeSummary } from "./Recipes";

type Policy={host:string;limit:number;used:number;hours:24;waiting:number;retryAt:number|null;runIds:string[];clockBlocked:boolean};
type Batch={id:string;name:string};
type PollSession={
  action:boolean; refresh:boolean; reading?:AbortController; timer?:ReturnType<typeof setTimeout>; poll:()=>Promise<void>;
};
export function SiteBudget({recipes,onClose,onPolicyPresenceChange}:{recipes:RecipeSummary[];onClose:()=>void;onPolicyPresenceChange?:(present:boolean)=>void}){
  const [host,setHost]=useState(""),[limit,setLimit]=useState("100"),[policies,setPolicies]=useState<Policy[]>([]),[selected,setSelected]=useState<string[]>([]);
  const [busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
  const [readState,setReadState]=useState<"loading"|"ready"|"unavailable">("loading");
  const [started,setStarted]=useState<Batch[]>([]);const h=useRef<HTMLHeadingElement>(null),session=useRef<PollSession|null>(null);
  const unavailable=readState==="unavailable",disabled=busy||readState!=="ready";
  useEffect(()=>{
    h.current?.focus();
    const state:PollSession={action:false,refresh:false,poll:async()=>{
      if(session.current!==state||state.action||state.reading)return;
      const ctrl=new AbortController();state.reading=ctrl;
      try{
        const {policies:next}=await daemonCall<{policies:Policy[]}>("site_budget_status",{},ctrl.signal);
        if(!Array.isArray(next))throw new Error("Invalid budget status");
        if(session.current===state&&!ctrl.signal.aborted&&!state.action){setPolicies(next);setReadState("ready");onPolicyPresenceChange?.(next.length>0);}
      }catch{if(session.current===state&&!ctrl.signal.aborted&&!state.action)setReadState("unavailable");}
      finally{
        state.reading=undefined;
        if(session.current===state&&!state.action){
          // A canceled pre-mutation read is never used. Start the post-mutation
          // read only after that read has settled, even if a transport ignored abort.
          if(ctrl.signal.aborted)void state.poll();
          else{
            if(state.refresh){state.refresh=false;setBusy(false);}
            state.timer=setTimeout(()=>{state.timer=undefined;void state.poll();},1000);
          }
        }
      }
    }};
    session.current=state;void state.poll();
    return()=>{session.current=null;clearTimeout(state.timer);state.reading?.abort();};
  },[onPolicyPresenceChange]);
  const once=async(action:(live:()=>boolean)=>Promise<void>)=>{
    const state=session.current;if(!state||state.action||state.refresh||readState!=="ready")return;
    const live=()=>session.current===state;
    state.action=true;state.refresh=true;clearTimeout(state.timer);state.timer=undefined;state.reading?.abort();
    setBusy(true);setError("");setNotice("");
    try{await action(live);}catch(e){if(live())setError(errMsg(e));}
    finally{state.action=false;if(live())void state.poll();}
  };
  const save=()=>once(async live=>{await daemonCall("set_site_budget",{host:host.trim(),limit:Number(limit),hours:24});if(live())setNotice(t("traffic.saved"));});
  const start=()=>once(async live=>{
    const successes:Batch[]=[],failures:string[]=[];
    await Promise.all(selected.map(async id=>{
      const name=recipes.find(r=>r.id===id)?.name??id;
      try{const x=await daemonCall<{run_id:string}>("run_budgeted_recipe",{id});successes.push({id:x.run_id,name});}
      catch(e){failures.push(name+": "+errMsg(e));}
    }));
    if(live()){setStarted(s=>[...s,...successes]);setSelected([]);setNotice(t("traffic.started",{count:successes.length}));if(failures.length)setError(failures.join(" · "));}
  });
  const runningNames=new Map(started.map(x=>[x.id,x.name]));
  return <section className="page" id="site-budget" aria-labelledby="site-budget-title">
    <header className="page-head"><h1 id="site-budget-title" tabIndex={-1} ref={h}>{t("traffic.title")}</h1>
      <button type="button" className="btn btn-ghost" onClick={onClose}>{t("nav.recipes")}</button></header>
    <div className="recipe-cards site-budget-cards">
    <section className="card"><p className="muted" id="budget-mode-limit">{t("traffic.modes")}</p><form className="site-budget-form" aria-describedby="budget-mode-limit" onSubmit={e=>{e.preventDefault();void save();}}>
      <label>{t("traffic.host")} <input className="input" required maxLength={253} value={host} onChange={e=>setHost(e.target.value)} autoCapitalize="none" spellCheck={false}/></label>{" "}
      <label>{t("traffic.quota")} <input className="input" required type="number" min={1} max={100000} step={1} value={limit} onChange={e=>setLimit(e.target.value)}/></label>{" "}
      <button className="btn" disabled={disabled}>{t("traffic.save")}</button>
    </form><details><summary>{t("traffic.scope")}</summary><p>{t("traffic.scopeHelp")}</p></details></section>
    {unavailable?<p role="alert">{t("traffic.unavailable")}</p>:policies.map(p=><section className="card" key={p.host} aria-label={p.host}>
      <h2>{p.host}</h2><p>{t("traffic.usage",{used:p.used,limit:p.limit})}</p>
      {p.used===0&&!p.clockBlocked&&<button className="btn btn-ghost" disabled={disabled} onClick={()=>void once(async live=>{await daemonCall("remove_site_budget",{host:p.host});if(live())setNotice(t("traffic.removed"));})}>{t("traffic.remove")}</button>}
      {p.clockBlocked && <p role="alert">{t("traffic.clock")}</p>}
      {p.retryAt!==null && <details><summary>{t("traffic.why")}</summary><p>{t("traffic.next",{time:dateTime(p.retryAt)})}</p></details>}
      {p.waiting>0&&<div><p role="status">{t("traffic.waiting",{count:p.waiting})}</p>{p.runIds.map(id=><button className="btn" key={id} disabled={disabled} onClick={()=>void once(async live=>{await daemonCall("cancel_run",{run_id:id});if(live()){setNotice(t("traffic.cancelled"));h.current?.focus();}})}>{t("traffic.cancel",{name:runningNames.get(id)??id.slice(0,8)})}</button>)}</div>}
    </section>)}
    {Boolean(policies.length)&&<fieldset className="card" disabled={disabled}><legend>{t("traffic.pick")}</legend>
      {recipes.filter(r=>r.mode==="json"||r.mode==="text").map(r=><label key={r.id} className="site-budget-choice"><input type="checkbox" checked={selected.includes(r.id)} onChange={e=>setSelected(v=>e.target.checked?[...v,r.id]:v.filter(id=>id!==r.id))}/> {r.name}</label>)}
      <button type="button" className="btn btn-primary" disabled={!selected.length} onClick={()=>void start()}>{t("traffic.start")}</button>
    </fieldset>}
    </div>
    {notice&&<p role="status">{notice}</p>}{error&&<p role="alert" className="error">{error}</p>}
  </section>;
}
