// Local transfer of explicitly selected structured catalogs. A package is untrusted input,
// not an authenticated backup. No profile files, downloader, scheduler or connector are invoked.
import {createHash,randomUUID} from "node:crypto";
import type {DatabaseSync} from "node:sqlite";
import {z} from "zod";
import {catalogWords,catalogPublicText,catalogNoteField,legacyCatalogId,catalogId,catalogUrl,catalogPath,catalogRow,publicField,catalogPanel} from "@hasat/shared";
import {recipeSchema} from "./recipe";
// Opaque and non-secret: a different live database must never commit another preview.
const scopes=new WeakMap<DatabaseSync,string>();
export const generationFor=(db:DatabaseSync)=>{let g=scopes.get(db);if(!g){g=randomUUID();scopes.set(db,g);}return g;};
const LIMIT=480000,MAX_ROWS=5000,MAX_RUNS=400;
function need(ok:unknown,reason="unsupported"):asserts ok{if(!ok)throw Error("workspace:"+reason)}
const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
const id=z.string().refine(catalogId),name=z.string().max(120).refine(v=>catalogPublicText(v)),url=z.string().refine(catalogUrl),field=z.string().refine(publicField);
const n=z.number().int().nonnegative().safe(),ts=n.min(946684800000).max(4102444800000);
const opts=z.object({concurrency:n.min(1).max(10),delayMs:n.max(60000),jitterPct:n.max(100),timeoutMs:n.min(1).max(120000),maxItems:n.min(1).max(1e6)}).partial().strict();
const ref=z.object({recipeId:id}).strict(),join=z.object({recipeId:id,on:z.record(field,field).refine(x=>Object.keys(x).length>0&&Object.keys(x).length<=3),columns:z.array(field).min(1).max(60).optional(),prefix:z.string().refine(v=>catalogWords(v)).optional(),pick:z.union([z.object({max:field}).strict(),z.object({min:field}).strict()]).optional()}).strict();
const recipe=z.object({kind:z.literal("hasat/recipe"),schemaVersion:z.literal(1),id,name,mode:z.enum(["json","list","shopify","join"]),start:z.object({urls:z.array(url).min(1).max(20).optional()}).strict(),options:opts,key:field.optional(),browser:z.enum(["auto","chrome","headless"]).optional(),candidate:n.max(50).optional(),pagination:z.object({method:z.enum(["none","scroll","auto"]),maxPages:n.min(1).max(200).optional()}).strict().optional(),json:z.object({itemsPath:z.string().refine(catalogPath).optional(),retries:n.max(5).optional()}).strict().optional(),urlsFrom:z.object({recipeId:id,column:z.enum(["url","link","product_url","_source_url"]).optional()}).strict().optional(),base:ref.optional(),join:z.array(join).min(1).max(10).optional(),requiresSession:z.literal(false).optional(),respectRobots:z.literal(true).optional(),cleaning:z.union([z.literal(false),z.object({removeEmptyRows:z.boolean(),removeEmptyColumns:z.boolean(),removeDuplicateColumns:z.boolean(),removeSparseColumns:z.boolean(),removeRepeatingColumns:z.boolean(),removeEchoColumns:z.boolean(),sortColumnsByDensity:z.boolean(),addAmountColumns:z.boolean(),addDestinationColumns:z.boolean(),sparseThreshold:z.number().min(0).max(1),repeatingThreshold:z.number().min(0).max(1)}).partial().strict()]).optional()}).strict();
function row(x:unknown){need(catalogRow(x))}
const run=z.object({id,recipe_id:id,started_at:ts,finished_at:ts,rows:z.array(z.unknown()).max(MAX_ROWS)}).strict();
type Panel={meta:{id:number;recipe?:{urlsFrom?:{recipeId:string},base?:{recipeId:string},join?:{recipeId:string}[]}};rows:unknown[]};
const alias=z.object({kind:z.enum(["recipe","daemon-run"]),target:id,fingerprint:z.string().regex(/^[a-f0-9]{64}$/)}).strict();type Alias=z.infer<typeof alias>;
const panel=z.custom<Panel>(catalogPanel),data=z.object({recipes:z.array(recipe).max(50),runs:z.array(run).max(MAX_RUNS),panels:z.array(panel).max(MAX_RUNS),aliases:z.array(alias).max(MAX_RUNS+50).optional()}).strict();
type Data=z.infer<typeof data>;
const parseJson=(s:string)=>{try{return JSON.parse(s)}catch{throw Error("workspace:invalid")}};
const pack=(d:Data)=>JSON.stringify({kind:"hasat/workspace",version:2,data:d,digest:sha(JSON.stringify(d))});
const refs=(r:{urlsFrom?:{recipeId:string},base?:{recipeId:string},join?:{recipeId:string}[]})=>[r.urlsFrom?.recipeId,r.base?.recipeId,...(r.join??[]).map(j=>j.recipeId)].filter((s):s is string=>typeof s==="string");
function validate(x:unknown):Data{
 need(data.safeParse(x).success);const d=x as Data,ids=new Set(d.recipes.map(r=>r.id));
 need(d.recipes.length+d.panels.length>0);
 need(ids.size===d.recipes.length&&new Set(d.runs.map(r=>r.id)).size===d.runs.length&&new Set(d.panels.map(p=>p.meta.id)).size===d.panels.length,"duplicate");need(d.runs.length+d.panels.length<=MAX_RUNS,"limit");
 const byId=new Map(d.recipes.map(r=>[r.id,r])),visiting=new Set<string>(),seen=new Set<string>();
 function walk(k:string){if(seen.has(k))return;need(!visiting.has(k));const r=byId.get(k);need(r&&recipeSchema.safeParse(r).success&&(!r.json||r.mode==="json"));visiting.add(k);for(const p of refs(r))walk(p);seen.add(k);visiting.delete(k);}
 for(const k of ids)walk(k);
 const aliasKeys=new Set<string>(),runIds=new Set(d.runs.map(r=>r.id));for(const a of d.aliases??[]){const k=a.kind+":"+a.target;need(!aliasKeys.has(k)&&a.target===aliasFor(a.kind,a.fingerprint)&&(a.kind==="recipe"?ids:runIds).has(a.target),"invalid");aliasKeys.add(k);}
 let total=0;for(const p of d.panels){if(p.meta.recipe)for(const k of refs(p.meta.recipe))need(ids.has(k));total+=p.rows.length;}
 for(const r of d.runs){need(ids.has(r.recipe_id)&&r.finished_at>=r.started_at);total+=r.rows.length;r.rows.forEach(row)}need(total<=MAX_ROWS,"limit");return d;
}
function unpack(s:string){need(Buffer.byteLength(s)<=LIMIT,"limit");const x=parseJson(s);need(x&&typeof x==="object"&&x.kind==="hasat/workspace"&&x.version===2,"invalid");const d=validate(x.data);need(pack(d)===s,"invalid");return d;}
const file=z.string().max(LIMIT),ticket=z.string().uuid(),digest=z.string().regex(/^[a-f0-9]{64}$/);
const args=z.discriminatedUnion("action",[
 z.object({action:z.literal("identity")}).strict(),z.object({action:z.literal("export"),if_generation:ticket.optional(),recipe_ids:z.array(z.string().refine(legacyCatalogId)).max(50),history:z.boolean(),run_ids:z.array(z.string().refine(legacyCatalogId)).max(MAX_RUNS).optional(),panels:z.array(panel).max(MAX_RUNS).optional(),review_digest:digest.optional()}).strict(),
 z.object({action:z.literal("preview"),file,if_generation:ticket.optional()}).strict(),z.object({action:z.literal("import"),file,if_generation:ticket,review_digest:digest.optional()}).strict(),z.object({action:z.literal("prepare"),file,if_generation:ticket,review_digest:digest.optional()}).strict(),z.object({action:z.literal("commit"),file,ticket}).strict(),z.object({action:z.literal("status"),ticket,digest}).strict()
]);
const uuid=/^[a-f\d]{8}-[a-f\d]{4}-[1-5][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
/** Legacy ids are not always UUIDs. Preserve source_id in passive metadata, and route via a deterministic id. */
function targetId(id:string){if(uuid.test(id))return id.toLowerCase();const h=sha("hasat/workspace/daemon-run/v2:"+id);return h.slice(0,8)+"-"+h.slice(8,12)+"-4"+h.slice(13,16)+"-8"+h.slice(17,20)+"-"+h.slice(20,32)}
const importedSpec=(id:string)=>JSON.stringify(targetId(id)===id?{imported_workspace:true}:{imported_workspace:true,source_id:id});
const fingerprint=(kind:Alias["kind"],id:string)=>sha("hasat/workspace:id:v2:"+kind+String.fromCharCode(0)+id);
function aliasFor(kind:Alias["kind"],h:string){return (kind==="recipe"?"rcp_":"")+h.slice(0,8)+"-"+h.slice(8,12)+"-4"+h.slice(13,16)+"-8"+h.slice(17,20)+"-"+h.slice(20,32)}
const hasAliases=(db:DatabaseSync)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_aliases'").get();
type Review={digest:string,items:{field:string,value:string}[]};
/** Review applies to these exact selected bytes. Values are checked by the public-catalog policy BEFORE they are shown. */
function reviewOf(d:Data):Review|null{
 const unique=new Map<string,{field:string,value:string}>();
 function add(field:string,v:unknown){if(typeof v!=="string"||catalogWords(v,true))return;need(catalogPublicText(v,false,field==="recipe.name"||field==="panel.name"?"title":"note"));unique.set(field+String.fromCharCode(0)+v,{field,value:v});need(unique.size<=120,"limit");}
 function values(r:unknown){for(const [field,v] of Object.entries(r as Record<string,unknown>))if(catalogNoteField(field))add(field,v)}
 for(const r of d.recipes)add("recipe.name",r.name);for(const r of d.runs)r.rows.forEach(values);for(const p of d.panels){add("panel.name",(p.meta as {name?:unknown}).name);p.rows.forEach(values)}
 if(!unique.size)return null;return {digest:sha("hasat/workspace:review:v2:"+pack(d)),items:[...unique.values()].sort((a,b)=>a.field<b.field?-1:a.field>b.field?1:a.value<b.value?-1:a.value>b.value?1:0)};
}
function rewriteEdges<T extends {urlsFrom?:{recipeId:string},base?:{recipeId:string},join?:{recipeId:string}[]}>(r:T,project:(id:string)=>string){for(const x of [r.urlsFrom,r.base,...(Array.isArray(r.join)?r.join:[])])if(x&&typeof x==="object"&&typeof x.recipeId==="string")x.recipeId=project(x.recipeId);}
function select(db:DatabaseSync,selection:string[],history:boolean,runIds?:string[],panels:Panel[]=[]):Data{
 const ids=new Set(selection),picked=runIds?new Set(runIds):null;need(ids.size===selection.length&&(!picked||(history&&picked.size===runIds!.length)),"duplicate");
 const d:Data={recipes:[],runs:[],panels:structuredClone(panels)},existing=hasAliases(db),aliases=new Map<string,Alias>();let total=0,bytes=0;
 function project(kind:Alias["kind"],original:string):string{
  need(legacyCatalogId(original));const x=existing?db.prepare("SELECT fingerprint FROM workspace_aliases WHERE kind=? AND target=?").get(kind,original):null;
  if(!x&&catalogId(original))return original;
  const fp=x?String(x.fingerprint):fingerprint(kind,original),target=aliasFor(kind,fp);if(x)need(target===original);
  const a={kind,target,fingerprint:fp};const previous=aliases.get(kind+":"+target);need(!previous||previous.fingerprint===fp,"conflict");aliases.set(kind+":"+target,a);return target;
 }
 const refFor=(id:string)=>{need(ids.has(id),"incomplete");return project("recipe",id)};
 for(const p of d.panels)if(p.meta.recipe)rewriteEdges(p.meta.recipe,refFor);
 const getRecipe=db.prepare("SELECT CASE WHEN length(CAST(data AS BLOB))<=8192 THEN data END AS data FROM recipes WHERE id=?");
 const runs=db.prepare("SELECT id,recipe_id,status,started_at,finished_at,row_count,browser,CASE WHEN browser='imported' AND length(spec)<512 THEN spec END spec FROM runs WHERE recipe_id=? AND (? IS NULL OR id IN (SELECT value FROM json_each(?))) ORDER BY started_at,id LIMIT ?");
 const getRows=db.prepare("SELECT idx,CASE WHEN length(CAST(data AS BLOB))<=4096 THEN data END AS data FROM rows WHERE run_id=? ORDER BY idx LIMIT ?");
 const found=new Set<string>(),pickedJson=picked?JSON.stringify([...new Set([...picked].flatMap(x=>[x,targetId(x)]))]):null;
 for(const id of [...ids].sort()){const raw=getRecipe.get(id)?.data;need(typeof raw==="string","unavailable");const r=parseJson(raw);need(r&&typeof r==="object"&&!Array.isArray(r)&&r.id===id);
 // These top-level references have no effect on extraction. Never serialize or activate them.
 delete r.schedule;delete r.sinks;r.id=refFor(id);rewriteEdges(r,refFor);need(recipe.safeParse(r).success&&recipeSchema.safeParse(r).success);d.recipes.push(r);
 if(!history)continue;for(const a of runs.all(id,pickedJson,pickedJson,MAX_RUNS-d.runs.length+1)){need(d.runs.length<MAX_RUNS&&typeof a.row_count==="number"&&a.row_count>=0&&a.row_count<=MAX_ROWS-total,"limit");need(a.status==="completed"&&typeof a.finished_at==="number","incomplete");
 let logical=String(a.id);if(a.browser==="imported"&&typeof a.spec==="string"){const s=parseJson(a.spec);if(s?.imported_workspace===true&&typeof s.source_id==="string"&&targetId(s.source_id)===a.id)logical=s.source_id;}
 if(picked){const matches=[logical,String(a.id)].filter(x=>picked.has(x));need(matches.length>0,"unavailable");for(const k of matches)found.add(k);}
 const rows:unknown[]=[];for(const item of getRows.iterate(a.id,a.row_count+1)){need(item.idx===rows.length&&rows.length<a.row_count&&typeof item.data==="string","incomplete");bytes+=Buffer.byteLength(item.data);need(bytes<=LIMIT,"limit");const x=parseJson(item.data);row(x);rows.push(x)}
 need(rows.length===a.row_count,"incomplete");total+=rows.length;d.runs.push({id:project("daemon-run",logical),recipe_id:r.id,started_at:Number(a.started_at),finished_at:a.finished_at,rows});
 }}if(picked)need(found.size===picked.size,"unavailable");if(aliases.size)d.aliases=[...aliases.values()].sort((a,b)=>a.kind===b.kind?(a.target<b.target?-1:1):a.kind<b.kind?-1:1);d.recipes.sort((a,b)=>a.id<b.id?-1:1);d.runs.sort((a,b)=>a.recipe_id===b.recipe_id?(a.started_at-b.started_at||(a.id<b.id?-1:1)):a.recipe_id<b.recipe_id?-1:1);d.panels.sort((a,b)=>a.meta.id-b.meta.id);return validate(d);
}
function inspect(db:DatabaseSync,d:Data,write:boolean){
 const map=new Map(d.recipes.map(r=>[r.id,r])),rs:Data["recipes"]=[],hs:Data["runs"]=[],collisions:string[]=[];let count=0;
 const wanted=new Map((d.aliases??[]).map(a=>[a.kind+":"+a.target,a])),has=hasAliases(db);
 // An aliased incoming record must not duplicate an existing native logical id or adopt another origin.
 // On a large unindexed destination fail closed rather than guess whether an original id is present.
 for(const kind of ["recipe","daemon-run"] as const){const wantedByFp=new Map((d.aliases??[]).filter(a=>a.kind===kind).map(a=>[a.fingerprint,a.target]));if(!wantedByFp.size)continue;
  const rows=db.prepare(kind==="recipe"?"SELECT id FROM recipes LIMIT 25001":"SELECT id FROM runs LIMIT 25001").all();need(rows.length<=25000,"limit");
  for(const x of rows){const sourceId=String(x.id),target=wantedByFp.get(fingerprint(kind,sourceId));if(target&&target!==sourceId)collisions.push(target)}
 }
 function compatible(kind:Alias["kind"],id:string,present:boolean){const a=wanted.get(kind+":"+id),x=has?db.prepare("SELECT fingerprint FROM workspace_aliases WHERE kind=? AND target=?").get(kind,id):null;
  if(x)return !!a&&x.fingerprint===a.fingerprint&&present;return !a||!present;
 }
 const getR=db.prepare("SELECT data=? AS same FROM recipes WHERE id=?");
 const getH=db.prepare("SELECT status='completed' AND browser='imported' AND recipe_id=? AND started_at=? AND finished_at=? AND row_count=? AND spec=? AND error IS NULL AND sink_errors IS NULL AND join_stats IS NULL AND columns_changed IS NULL AND data_columns IS NULL AND rare_later IS NULL AND stop_reason IS NULL AND cleaning_dropped IS NULL AS same FROM runs WHERE id=?");
 const hadRow=db.prepare("SELECT 1 FROM rows WHERE run_id=? LIMIT 1"),allRows=db.prepare("SELECT idx,CASE WHEN length(CAST(data AS BLOB))<=4096 THEN data END AS data FROM rows WHERE run_id=? ORDER BY idx LIMIT ?");
 for(const r of d.recipes){const x=getR.get(JSON.stringify(r),r.id);if(!compatible("recipe",r.id,Boolean(x)))collisions.push(r.id);else if(!x)rs.push(r);else if(x.same!==1)collisions.push(r.id)}
 const targetIds=new Set<string>();for(const h of d.runs){const destId=targetId(h.id);need(!targetIds.has(destId),"duplicate");targetIds.add(destId);count+=h.rows.length;
 if(destId!==h.id&&(db.prepare("SELECT 1 FROM runs WHERE id=?").get(h.id)||hadRow.get(h.id))){collisions.push(h.id);continue;}const x=getH.get(h.recipe_id,h.started_at,h.finished_at,h.rows.length,importedSpec(h.id),destId);if(!compatible("daemon-run",h.id,Boolean(x))){collisions.push(h.id);continue;}if(!x){if(hadRow.get(destId))collisions.push(h.id);else hs.push(h);continue;}if(x.same!==1){collisions.push(h.id);continue;}
 let i=0,ok=true;for(const p of allRows.iterate(destId,h.rows.length+1)){if(p.idx!==i||i>=h.rows.length||p.data!==JSON.stringify(h.rows[i++])){ok=false;break;}}
 if(!ok||i!==h.rows.length)collisions.push(h.id);}
 if(write){need(!collisions.length,"conflict");const now=Date.now(),ir=db.prepare("INSERT INTO recipes(id,data,updated_at,list_changed_at) VALUES(?,?,?,?)"),ih=db.prepare("INSERT INTO runs(id,status,browser,recipe_id,started_at,finished_at,row_count,spec) VALUES(?,'completed','imported',?,?,?,?,?)"),iw=db.prepare("INSERT INTO rows(run_id,idx,data) VALUES(?,?,?)");
 if(d.aliases?.length){db.exec("CREATE TABLE IF NOT EXISTS workspace_aliases(kind TEXT NOT NULL,target TEXT NOT NULL,fingerprint TEXT NOT NULL,PRIMARY KEY(kind,target),UNIQUE(kind,fingerprint))");const record=db.prepare("INSERT INTO workspace_aliases(kind,target,fingerprint) VALUES(?,?,?) ON CONFLICT(kind,target) DO NOTHING");for(const a of d.aliases)record.run(a.kind,a.target,a.fingerprint);}
 for(const r of rs)ir.run(r.id,JSON.stringify(r),now,now);for(const h of hs){ih.run(targetId(h.id),h.recipe_id,h.started_at,h.finished_at,h.rows.length,importedSpec(h.id));h.rows.forEach((v,i)=>iw.run(targetId(h.id),i,JSON.stringify(v)))}}
 return {summary:{recipes:map.size,runs:d.runs.length+d.panels.length,rows:count+d.panels.reduce((sum,p)=>sum+p.rows.length,0),newRecipes:rs.length,newRuns:hs.length,conflicts:collisions.length,...(collisions.length?{conflictIds:collisions.slice(0,5)}:{})},added:write?hs.map(h=>targetId(h.id)):[]};
}
// Receipts persist only a digest, outcome and counts. Never keep package bytes or profile configuration here.
export function workspaceTransfer(db:DatabaseSync,input:unknown,onNew:(id:string)=>void){
 const a=args.safeParse(input);need(a.success,"invalid");const v=a.data,generation=generationFor(db);if(v.action==="identity")return {generation};if("if_generation" in v&&v.if_generation!==undefined)need(v.if_generation===generation,"changed");
 const mutation=v.action==="import"||v.action==="prepare"||v.action==="commit";
 db.exec(mutation?"BEGIN IMMEDIATE":"BEGIN");
 try{
  if(v.action==="export"){const selected=select(db,v.recipe_ids,v.history,v.run_ids,v.panels),f=pack(selected);need(Buffer.byteLength(f)<=LIMIT,"limit");const review=reviewOf(selected);if(v.review_digest)need(review?.digest===v.review_digest,"changed");db.exec("COMMIT");return review&&!v.review_digest?{review,generation}:{file:f};}
  if(v.action==="status"||v.action==="commit"){
   const digest=v.action==="status"?v.digest:sha(v.file),ticket=v.ticket;
   const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_receipts'").get();
   const receipt=exists&&db.prepare("SELECT state,summary FROM workspace_receipts WHERE ticket=? AND digest=?").get(ticket,digest);
   if(!receipt||v.action==="status"||receipt.state!=="prepared"){const result={...(receipt?parseJson(String(receipt.summary)):{}),state:receipt?String(receipt.state):"unknown",ticket,digest};db.exec("COMMIT");return result;}
   const d=unpack(v.file),pre=inspect(db,d,false),state=pre.summary.conflicts?"aborted":"committed",result=state==="committed"?inspect(db,d,true):pre;
   db.prepare("UPDATE workspace_receipts SET state=?,summary=? WHERE ticket=? AND digest=?").run(state,JSON.stringify(result.summary),ticket,digest);db.exec("COMMIT");result.added.forEach(onNew);return {...result.summary,state,ticket,digest};
  }
  const d=unpack(v.file),review=reviewOf(d);if(v.action!=="preview"&&(review||v.review_digest))need(review&&v.review_digest===review.digest,"review");if(v.action==="import")need(d.panels.length===0,"invalid");
  const {summary,added}=inspect(db,d,v.action==="import");
  if(v.action==="prepare"){
   const ticket=randomUUID(),digest=sha(v.file);need(summary.conflicts===0,"conflict");
   db.exec("CREATE TABLE IF NOT EXISTS workspace_receipts(ticket TEXT PRIMARY KEY,digest TEXT NOT NULL,state TEXT NOT NULL,summary TEXT NOT NULL)");
   db.prepare("INSERT INTO workspace_receipts(ticket,digest,state,summary) VALUES(?,?,'prepared',?)").run(ticket,digest,JSON.stringify(summary));
   db.exec("COMMIT");return {...summary,state:"prepared",ticket,digest};
  }
  db.exec("COMMIT");added.forEach(onNew);return {...summary,...(v.action==="preview"?{generation}:{}),...(v.action==="preview"&&review&&!summary.conflicts?{review}:{})};
 }catch(e){if(db.isTransaction)db.exec("ROLLBACK");if(e instanceof Error&&/^workspace:(invalid|unsupported|conflict|limit|duplicate|unavailable|incomplete|changed|review)$/.test(e.message))throw e;throw Error("workspace:invalid")}
}
