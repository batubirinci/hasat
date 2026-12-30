import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Row } from "@hasat/shared";
import { addProfile, commitProfiles, eligibleColumns, profileStore, projectDelivery, readProfiles, type Preview, type Profile } from "../../core/recipientDelivery";
import { t } from "../i18n";
import { download } from "../shared";

const pageSize=10;
export function RecipientDialog({scope,columns,rows,verifySource,onClose}:{scope:string;columns:string[];rows:Row[];verifySource:()=>Promise<boolean>;onClose:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null),heading=useRef<HTMLHeadingElement>(null);
  const [initial]=useState(()=>{
    try{const key=profileStore(scope),raw=localStorage.getItem(key);return {key,raw,profiles:readProfiles(raw),blocked:false};}
    catch{return {key:"",raw:null,profiles:[] as Profile[],blocked:true};}
  });
  const raw=useRef(initial.raw),ticket=useRef(0),busy=useRef(false);
  const [checking,setChecking]=useState(false),[stale,setStale]=useState(false);
  const latest=useRef({columns,rows});useLayoutEffect(()=>{latest.current={columns,rows};},[columns,rows]);
  const [profiles,setProfiles]=useState(initial.profiles),[id,setId]=useState(""),[name,setName]=useState("");
  const [fields,setFields]=useState<string[]>([]),[view,setView]=useState<Preview|null>(null),[page,setPage]=useState(0);
  const [note,setNote]=useState<"invalid"|"changed"|"prepared"|"blocked"|null>(initial.blocked?"blocked":null);
  const profile=profiles.find(p=>p.id===id),choices=eligibleColumns(columns);
  const canReview=!!profile&&fields.length>0&&fields.every(k=>choices.includes(k))&&!initial.blocked;
  useLayoutEffect(()=>{const d=dialog.current!;d.showModal();return ()=>{ticket.current++;d.close();};},[]);
  useLayoutEffect(()=>{heading.current?.focus();},[view]);
  function dismiss(){ticket.current++;dialog.current?.close();onClose();}
  function choose(next:string){const p=profiles.find(x=>x.id===next);setId(p?.id??"");setFields(p?.fields??[]);setView(null);setName("");setNote(null);}
  function create(){
    try{const next=addProfile(profiles,name,crypto.randomUUID());raw.current=commitProfiles(localStorage,initial.key,raw.current,next);
      setProfiles(next);setId(next[next.length-1].id);setFields([]);setName("");setNote(null);
    }catch{setNote("invalid");}
  }
  function preview(){
    try{if(!canReview||!profile)throw Error();setView(projectDelivery({...profile,fields},columns,rows));setPage(0);setNote(null);}
    catch{setNote("invalid");setView(null);}
  }
  async function save(){
    if(busy.current||stale)return;busy.current=true;setChecking(true);const version=++ticket.current;
    const refresh=()=>{setView(null);setStale(true);setNote("changed");};
    try{
      if(!view||!profile||!canReview)throw Error();
      let verified=false;
      try{verified=await verifySource();}catch{/* unavailable, deleted or access denied: do not export */}
      if(version!==ticket.current)return;
      if(!verified){refresh();return;}
      const checked=projectDelivery({...profile,fields},latest.current.columns,latest.current.rows);
      if(checked.csv!==view.csv||localStorage.getItem(initial.key)!==raw.current){refresh();return;}
      const next=profiles.map(p=>p.id===id?{...p,fields:[...fields]}:p);
      raw.current=commitProfiles(localStorage,initial.key,raw.current,next);setProfiles(next);
      download("hasat-recipient.csv",view.csv,"text/csv;charset=utf-8");setNote("prepared");
    }catch{if(version===ticket.current){setView(null);setStale(true);setNote("blocked");}}
    finally{if(version===ticket.current){busy.current=false;setChecking(false);}}
  }
  return createPortal(<dialog className="recipient-dialog" ref={dialog} aria-labelledby="recipient-title" onCancel={e=>{e.preventDefault();dismiss();}}>
    <div className="recipient-body">
      <h2 id="recipient-title" ref={heading} tabIndex={-1}>{t(view?"recipient.previewTitle":"recipient.title")}</h2>
      {!view&&!initial.blocked&&!stale&&<>
        <label><span>{t("recipient.profile")}</span><select className="input" value={id} onChange={e=>choose(e.target.value)}>
          <option value="">{t("recipient.new")}</option>{profiles.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
        </select></label>
        {!profile?<form className="recipient-create" onSubmit={e=>{e.preventDefault();create();}}>
          <label>{t("recipient.name")}<input className="input" value={name} maxLength={80} onChange={e=>{setName(e.target.value);setNote(null);}}/></label>
          <button type="submit" className="btn btn-secondary" disabled={!name.trim()}>{t("recipient.add")}</button>
        </form>:<fieldset><legend>{t("recipient.fields")}</legend>
          {choices.map(key=><label className="recipient-choice" key={key}><input type="checkbox" checked={fields.includes(key)}
            onChange={e=>{const on=e.target.checked;setNote(null);setFields(old=>on?[...old,key]:old.filter(s=>s!==key));}}/>{key}</label>)}
          {fields.some(key=>!choices.includes(key))&&<button className="btn btn-secondary" onClick={()=>{setFields([]);setNote(null);}}>{t("recipient.reselect")}</button>}
        </fieldset>}
      </>}
      {view&&profile&&<>
        <p>{profile.name} · {t("home.rows",{count:view.cells.length})}</p>
        <div className="recipient-scroll" tabIndex={0} aria-label={t("recipient.previewTitle")}>
          <table><thead><tr>{view.columns.map(c=><th key={c} scope="col">{c}</th>)}</tr></thead>
          <tbody>{view.cells.slice(page*pageSize,(page+1)*pageSize).map((r,i)=><tr key={i}>{r.map((v,j)=><td key={j}>{v}</td>)}</tr>)}</tbody></table>
        </div>
        {view.cells.length>pageSize&&<div className="recipient-pager">
          <button className="btn btn-secondary" aria-label={t("recipient.prev")} disabled={page===0} onClick={()=>setPage(p=>p-1)}>‹</button>
          <span>{page+1} / {Math.ceil(view.cells.length/pageSize)}</span>
          <button className="btn btn-secondary" aria-label={t("recipient.next")} disabled={(page+1)*pageSize>=view.cells.length} onClick={()=>setPage(p=>p+1)}>›</button>
        </div>}
      </>}
      {note&&<p role={note==="prepared"?"status":"alert"}>{t(NOTE_KEYS[note])}</p>}
      <div className="actions">
        <button className="btn btn-secondary" type="button" onClick={dismiss}>{t("common.cancel")}</button>
        {stale?<button className="btn btn-primary" type="button" onClick={()=>location.reload()}>{t("recipient.refresh")}</button>:view?<><button disabled={checking} className="btn btn-secondary" type="button" onClick={()=>{setView(null);setNote(null);}}>{t("recipient.edit")}</button>
          <button className="btn btn-primary" type="button" disabled={checking} onClick={()=>void save()}>{t("recipient.file")}</button></>:
          profile&&<button className="btn btn-primary" type="button" disabled={!canReview} onClick={preview}>{t("recipient.preview")}</button>}
      </div>
    </div>
  </dialog>,document.body);
}
const NOTE_KEYS={invalid:"recipient.invalid",changed:"recipient.changed",prepared:"recipient.prepared",blocked:"recipient.blocked"} as const;
