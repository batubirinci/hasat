import {useEffect,useRef,useState} from "react";
import {catalogPanel} from "@hasat/shared";
import {listTables,type TableMeta} from "../../db";
import {readWorkspacePanels,previewWorkspacePanels,importWorkspace,type Panel} from "../../workspace-coordinator";
import {daemonCall} from "../daemon";
import {onPairingChange} from "../../workspace-events";
import {requestWorkspacePeer} from "../workspace-peer-source";
import {download} from "../shared";
import {t} from "../i18n";
import {Button} from "../kit";
type Review={digest:string,items:{field:string,value:string}[]};
type Summary={generation:string,review?:Review,recipes:number,runs:number,rows:number,newRecipes:number,newRuns:number,conflicts:number,conflictIds?:string[],newPanels?:number};
/** A local file picker only. A second explicit click commits a previewed, collision-free package. */
const validPeer=(x:unknown):x is string=>typeof x==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
export function WorkspaceTransfer({recipes,onClose,recipeState="ready"}:{recipes:{id:string,name:string}[];onClose:()=>void;recipeState?:"ready"|"loading"|"unavailable"}){
 const [selected,setSelected]=useState<string[]>([]),[history,setHistory]=useState(true);
 const [panelList,setPanelList]=useState<TableMeta[]>([]),[panelIds,setPanelIds]=useState<number[]>([]),[panelUnavailable,setPanelUnavailable]=useState(false);
 useEffect(()=>{let live=true;listTables().then(rows=>{if(live)setPanelList(rows.filter(m=>m.status==="completed"&&typeof m.id==="number"));},()=>{if(live)setPanelUnavailable(true)});return()=>{live=false}},[]);
 const [peer,setPeer]=useState<string|null>(null),peerRef=useRef<string|null>(null);

 const [file,setFile]=useState<string|null>(null),[preview,setPreview]=useState<Summary|null>(null);
 const [review,setReview]=useState<(Review&{mode:"export"|"import"})|null>(null),[accepted,setAccepted]=useState(false);
 const [busy,setBusy]=useState(false),[msg,setMsg]=useState(""),[err,setErr]=useState(false);
 const head=useRef<HTMLHeadingElement>(null),result=useRef<HTMLParagraphElement>(null),pick=useRef<HTMLInputElement>(null),version=useRef(0),locked=useRef(false);
 const committingRef=useRef(false);
 useEffect(()=>{let live=true;
  const invalidate=()=>{live=false;peerRef.current=null;setPeer(null);version.current++;locked.current=false;setBusy(false);reset();setSelected([]);setPanelIds([]);setErr(true);setMsg(t(committingRef.current?"workspace.pending":"workspace.peerChanged"));};
  const off=onPairingChange(invalidate);
  requestWorkspacePeer().then(x=>{if(!live)return;if(!validPeer(x?.generation))return invalidate();peerRef.current=x.generation;setPeer(x.generation);},()=>{if(live)invalidate();});
  return()=>{live=false;off();peerRef.current=null;};
 },[]);
 useEffect(()=>{head.current?.focus();return()=>{version.current++;};},[]);
 useEffect(()=>{if(msg)result.current?.focus();},[msg,preview]);
 function reset(){setReview(null);setAccepted(false);setMsg("");setErr(false);setPreview(null);setFile(null);}
 async function action(fn:(current:()=>boolean)=>Promise<void>,committing=false){
  if(locked.current)return;committingRef.current=committing;locked.current=true;const n=++version.current,isCurrent=()=>version.current===n;
  setBusy(true);setErr(false);setMsg("");try{await fn(isCurrent);}catch(e){if(isCurrent()){setFile(null);setPreview(null);setReview(null);setAccepted(false);setErr(true);const code=e instanceof Error?e.message:"";setMsg(t(code==="workspace:conflict"?"workspace.collision":code==="workspace:changed"?"workspace.changed":committing||code==="workspace:pending"?"workspace.pending":code==="workspace:unsupported"?"workspace.unsupported":code==="workspace:incomplete"?"workspace.incomplete":code==="workspace:limit"?"workspace.limit":code==="workspace:changed"?"workspace.changed":"workspace.rejected"));}}finally{if(isCurrent()){locked.current=false;committingRef.current=false;setBusy(false);}}
 }
 function inspect(f:File){reset();void action(async live=>{
  if(!peer||peerRef.current!==peer)throw Error("workspace:changed");if(f.size>480000||f.size<1)throw Error();const text=await f.text();
  const d=await daemonCall<Summary>("workspace_transfer",{action:"preview",file:text,if_generation:peer});if(d.generation!==peer)throw Error("workspace:changed");
  const panels:Panel[]=JSON.parse(text).data.panels;if(!Array.isArray(panels)||!panels.every(catalogPanel))throw Error();
  const local=panels.length?await previewWorkspacePanels(panels):{newPanels:0,conflicts:0,conflictIds:[]};const s={...d,newPanels:local.newPanels,conflicts:d.conflicts+local.conflicts,conflictIds:[...(d.conflictIds??[]),...local.conflictIds].slice(0,5)};
  if(!live())return;setFile(text);setPreview(s);if(!s.conflicts&&(s.newRecipes||s.newRuns||s.newPanels)&&d.review)setReview({...d.review,mode:"import"});setMsg(t(s.conflicts?"workspace.collision":"workspace.preview",{r:s.recipes,n:s.runs,v:s.rows}));
 });}
 function save(confirmed?:string){void action(async live=>{reset();if(!peer||peerRef.current!==peer)throw Error("workspace:changed");const panels=panelIds.length?await readWorkspacePanels(panelIds):[];if(!panels.every(catalogPanel))throw Error("workspace:unsupported");
 const reply=await daemonCall<{generation?:string,file?:string,review?:Review}>("workspace_transfer",{action:"export",if_generation:peer,recipe_ids:selected,history,...(panels.length?{panels}:{}),...(confirmed?{review_digest:confirmed}:{})});if(panelIds.length&&JSON.stringify(await readWorkspacePanels(panelIds))!==JSON.stringify(panels))throw Error("workspace:changed");if(!live())return;if(reply.review){if(reply.generation!==peer)throw Error("workspace:changed");setReview({...reply.review,mode:"export"});setMsg(t("workspace.reviewTitle"));return;}if(!reply.file)throw Error();download("hasat.workspace.json",reply.file,"application/json");setMsg(t("workspace.exported"));});}
 return <section className="page" aria-labelledby="ws-title">
  <header className="page-head"><h1 id="ws-title" ref={head} tabIndex={-1}>{t("workspace.title")}</h1></header>
  <p>{t("workspace.scope")}</p>
  {recipeState!=="ready"&&<p role={recipeState==="unavailable"?"alert":"status"}>{t(recipeState==="unavailable"?"workspace.recipeError":"common.loading")}</p>}
  {recipes.length>0&&<fieldset disabled={busy} className="workspace-picks"><legend>{t("nav.recipes")}</legend>
    <label><input id="ws-all" type="checkbox" checked={selected.length===recipes.length&&recipes.length<=50} disabled={recipes.length>50} onChange={e=>{reset();setSelected(e.target.checked?recipes.map(r=>r.id):[]);}}/>{t("workspace.all")}</label>
    {recipes.map(r=><label key={r.id}><input type="checkbox" checked={selected.includes(r.id)} disabled={!selected.includes(r.id)&&selected.length>=50} onChange={e=>{reset();setSelected(e.target.checked?[...selected,r.id]:selected.filter(i=>i!==r.id));}}/>{r.name}</label>)}
    <label><input id="ws-history" type="checkbox" checked={history} onChange={e=>{reset();setHistory(e.target.checked);}}/>{t("workspace.history")}</label>
  </fieldset>}
  {panelList.length>0&&<details className="workspace-panel"><summary id="ws-panel-open">{t("workspace.panels",{n:panelList.length})}</summary>
    <fieldset disabled={busy}><legend className="sr-only">{t("workspace.panels",{n:panelList.length})}</legend>
    <label><input id="ws-panel-all" type="checkbox" checked={panelIds.length===panelList.length&&panelList.length<=400} disabled={panelList.length>400} onChange={e=>{reset();setPanelIds(e.target.checked?panelList.map(p=>p.id!):[]);}}/>{t("workspace.all")}</label>
    {panelList.map(p=><label key={p.id}><input type="checkbox" checked={panelIds.includes(p.id!)} disabled={!panelIds.includes(p.id!)&&panelIds.length>=400} onChange={e=>{reset();setPanelIds(e.target.checked?[...panelIds,p.id!]:panelIds.filter(id=>id!==p.id));}}/>{p.name} · #{p.id}</label>)}</fieldset></details>}
  {panelUnavailable&&<p role="alert">{t("workspace.panelError")}</p>}
  {(recipes.length>0||panelList.length>0)&&<Button id="ws-export" disabled={busy||!peer||!selected.length&&!panelIds.length} onClick={()=>save()}>{t("workspace.export")}</Button>}
  {review&&<section aria-label={t("workspace.reviewTitle")} className="workspace-review">
    <h2>{t("workspace.reviewTitle")}</h2><ul>{review.items.map(x=><li key={x.field+"\\u0000"+x.value}><span className="muted">{x.field}</span> <span className="workspace-value">{x.value}</span></li>)}</ul>
    <label><input id="ws-reviewed" disabled={busy} type="checkbox" checked={accepted} onChange={e=>setAccepted(e.target.checked)}/>{t("workspace.publicOnly",{n:review.items.length})}</label>
    <div className="actions">{review.mode==="export"&&<Button id="ws-confirm-export" variant="primary" disabled={busy||!accepted} onClick={()=>save(review.digest)}>{t("workspace.approveExport")}</Button>}
    <Button id="ws-cancel-review" disabled={busy} onClick={reset}>{t("workspace.cancel")}</Button></div>
  </section>}
  <input id="ws-input" ref={pick} type="file" accept=".json" hidden onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f)inspect(f);}}/>
  <div className="actions"><Button id="ws-choose" disabled={busy||!peer} onClick={()=>pick.current?.click()}>{t("workspace.choose")}</Button>
  {preview&&!preview.conflicts&&(preview.newRecipes>0||preview.newRuns>0||Boolean(preview.newPanels))&&<Button variant="primary" id="ws-import" disabled={busy||!file||Boolean(review&&!accepted)} onClick={()=>void action(async live=>{if(!file)throw Error();if(!peer||peerRef.current!==peer||preview.generation!==peer)throw Error("workspace:changed");const s=await importWorkspace(file,args=>daemonCall("workspace_transfer",{...args,...(args.action==="prepare"?{if_generation:preview.generation,...(review?{review_digest:review.digest}:{})}:{})}),preview.generation);if(!live())return;setFile(null);setPreview(null);setReview(null);setAccepted(false);setMsg(t("workspace.done",{r:s.newRecipes,n:s.newRuns+s.newPanels}));},true)}>{t("workspace.import")}</Button>}
  <Button id="ws-close" disabled={busy} onClick={onClose}>{t("workspace.back")}</Button></div>
  {msg&&<p ref={result} id="ws-result" role={err||preview?.conflicts?"alert":"status"} tabIndex={-1}>{msg}{preview&&!preview.conflicts&&preview.newRecipes===0&&preview.newRuns===0&&!preview.newPanels?" · "+t("workspace.existing"):""}</p>}
  {preview?.conflicts? <p className="mono">{(preview.conflictIds??[]).join(", ")}</p>:null}
 </section>;
}
