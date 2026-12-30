import { useEffect, useRef, useState } from "react";
import type { Recipe } from "@hasat/shared";
import { fieldsFor, MAX_SAMPLE_BYTES, parseSample, rehearse, type Outcome, type Sample } from "../../core/rehearsal";
import { Button, Card, Field, FileButton, Select } from "../kit";
import { t } from "../i18n";
import { download } from "../shared";

/** All sample text/drafts live only in this mounted component. Reports download only on explicit click. */
export function Rehearsal({recipe,close}:{recipe:Recipe;close:()=>void}){
 const [sample,setSample]=useState<Sample|null>(null), [filename,setFilename]=useState(""), [error,setError]=useState(""),
 [fragment,setFragment]=useState<{name:string;html:string}|null>(null),
 [changes,setChanges]=useState<Map<string,string>>(new Map()), [result,setResult]=useState<{saved:Outcome;draft?:Outcome}|null>(null),[saved,setSaved]=useState(false);
 const epoch=useRef(0), title=useRef<HTMLHeadingElement>(null);
 useEffect(()=>{title.current?.focus();return()=>{epoch.current++}},[]);
 const fs=fieldsFor(recipe),[field,setField]=useState(fs?.[0]?.name??"");
 async function load(f:File){
  const n=++epoch.current;setSample(null);setResult(null);setSaved(false);setError("");setFilename("");setFragment(null);
  try{
   if(f.size>MAX_SAMPLE_BYTES)throw Error("limit");
   const raw=await f.text();
   if(/\.html?$/i.test(f.name)){if(n===epoch.current)setFragment({name:f.name,html:raw});return;}
   const s=parseSample(raw);
   if(n===epoch.current){setSample(s);setFilename(f.name)}
  }catch(e){if(n===epoch.current)setError(t(e instanceof Error&&e.message==="limit"?"rehearsal.tooLarge":"rehearsal.invalid"))}
 }
 async function pairExpected(f:File){
  if(!fragment)return; const n=++epoch.current;setSample(null);setResult(null);setSaved(false);setError("");setFilename("");
  try{
   if(f.size>MAX_SAMPLE_BYTES)throw Error("limit");
   const raw=await f.text(),s=parseSample(JSON.stringify({kind:"hasat/rehearsal-sample",version:1,examples:[{...fragment,expected:JSON.parse(raw)}]}));
   if(n===epoch.current){setSample(s);setFilename(fragment.name+" + "+f.name);setFragment(null)}
  }catch(e){if(n===epoch.current)setError(t(e instanceof Error&&e.message==="limit"?"rehearsal.tooLarge":"rehearsal.invalid"))}
 }
 const current=fs?.find(f=>f.name===field);
 function update(v:string){const next=new Map(changes);if(v.trim())next.set(field,v);else next.delete(field);setChanges(next);setResult(null);setSaved(false)}
 const outcome=result?.draft??result?.saved;
 const save=()=>{
  if(!result)return;
  download("hasat-rehearsal-report.json",JSON.stringify({kind:"hasat/rehearsal-report",version:1,recipeId:recipe.id,
   sampleNames:sample?.examples.map(e=>e.name),draftSelectors:Object.fromEntries(changes),...result},null,2),"application/json");
  setSaved(true);
 };
 return <section className="page rehearsal" aria-labelledby="rehearsal-title">
 <h2 id="rehearsal-title" tabIndex={-1} ref={title}>{t("rehearsal.title")}</h2>
 <p className="muted">{t("rehearsal.scope",{name:recipe.name})}</p>
 {!fs?<p role="status">{t("rehearsal.unsupportedMode")}</p>:<>
 <div className="actions"><FileButton accept=".html,.htm,.json,text/html,application/json" onFile={f=>void load(f)}>{t("rehearsal.attach")}</FileButton>
 <details><summary>{t("rehearsal.format")}</summary>
 <p>{t("rehearsal.help")}</p><code>{JSON.stringify({kind:"hasat/rehearsal-sample",version:1,examples:[{name:"A",html:"<article>…</article>",expected:[Object.fromEntries(fs.map(f=>[f.name,"…"]))]}]})}</code></details></div>
 {fragment&&<div className="actions"><span>{fragment.name}</span><FileButton accept=".json,application/json" onFile={f=>void pairExpected(f)}>{t("rehearsal.attachExpected")}</FileButton></div>}
 {filename&&<p role="status">{filename} · {t("rehearsal.count",{n:sample!.examples.length})}</p>}
 {error&&<p role="alert" className="error">{error}</p>}
 {sample&&<details><summary>{t("rehearsal.edit")}</summary>
 <Field label={t("rehearsal.field")}><Select value={field} options={fs.map(f=>({value:f.name,label:f.name}))} onChange={setField}/></Field>
 <Field label={t("rehearsal.selector")}><input className="input mono" maxLength={512} value={changes.get(field)??""} placeholder={current?.selector?.candidates[0]?.value??":scope"} onChange={e=>update(e.target.value)}/></Field>
 </details>}
 <div className="actions"><Button variant="primary" disabled={!sample} onClick={()=>{if(sample){setResult({saved:rehearse(recipe,sample),...(changes.size?{draft:rehearse(recipe,sample,changes)}:{})});setSaved(false)}}}>{t("rehearsal.check")}</Button></div>
 {outcome&&result&&<Card title={t("rehearsal.result")}>
 <p role="status">{result.draft&&<>{t("rehearsal.original")}: {t(`rehearsal.status.${result.saved.status}`)} → {t("rehearsal.draft")}: </>}
 <strong>{t(`rehearsal.status.${outcome.status}`)}</strong> · {t("rehearsal.cells",{n:outcome.checked})}</p>
 {result.draft&&result.saved.totalIssues>0&&<details><summary>{t("rehearsal.original")} ({result.saved.totalIssues})</summary><Issues report={result.saved} sample={sample!}/></details>}
 <Issues report={outcome} sample={sample!}/>
 <Button onClick={save}>{t("rehearsal.save")}</Button>
 {saved&&<span role="status">{t("rehearsal.downloaded")}</span>}
 </Card>}</>}
 <div><Button variant="ghost" onClick={close}>{t("common.cancel")}</Button></div>
 </section>;
}
function Issues({report,sample}:{report:Outcome;sample:Sample}){
 if(!report.totalIssues)return null;
 return <><p>{t("rehearsal.shown",{shown:report.issues.length,n:report.totalIssues})}</p>
 <ol>{report.issues.map((i,k)=><li key={k}>{sample.examples[i.example-1]?.name??"—"}{i.row!==undefined?` · #${i.row}`:""}{i.field?` · ${i.field}`:""}: {t(`rehearsal.reason.${i.code}`)}
 {i.expected!==undefined&&<div>{t("rehearsal.expected")}: <code>{i.expected||"∅"}</code></div>}
 {i.actual!==undefined&&<div>{t("rehearsal.actual")}: <code>{i.actual||"∅"}</code></div>}</li>)}</ol></>
}
