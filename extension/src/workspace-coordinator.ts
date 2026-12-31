// SQLite is the decision authority; IndexedDB stages the entire panel write durably before
// SQL commit. No shared transaction manager: the application fence and recovery are essential.
import { catalogPanel, type Row } from "@hasat/shared";
import { workspaceChanged } from "./workspace-events";
import { revisionKey, guardedPanelTx, markerKey, panelRowRange, reqResult, workspaceMarker, workspaceTx, type TableMeta } from "./db";
export type Panel={meta:TableMeta & {id:number;status:"completed"},rows:Row[]};
export type WorkspaceTransport=(args:{action:"identity"|"prepare"|"commit"|"status";if_generation?:string;file?:string;ticket?:string;digest?:string})=>Promise<unknown>;
export type WorkspaceResult={recipes:number;runs:number;rows:number;newRecipes:number;newRuns:number;conflicts:number;newPanels:number};
const defaultTransport:WorkspaceTransport=async a=>(await import("./ui/daemon")).daemonCall("workspace_transfer",a);
const LIMIT=480000, MAX_PANELS=400, MAX_ROWS=5000;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function requireThat(x:unknown,reason="invalid"):asserts x {if(!x)throw Error("workspace:"+reason);}
const validId=(id:unknown):id is number=>typeof id==="number" && Number.isSafeInteger(id)&&id>0&&id<=0x7fffffff;
const bytes=(s:string)=>new TextEncoder().encode(s);
async function digest(s:string){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes(s))),v=>v.toString(16).padStart(2,"0")).join("");}
function validateIds(ids:number[]){requireThat(ids.length<=MAX_PANELS&&ids.every(validId)&&new Set(ids).size===ids.length);}
function validatePanels(p:Panel[]){
 requireThat(Array.isArray(p)&&p.length<=MAX_PANELS&&p.every(catalogPanel));validateIds(p.map(x=>x?.meta?.id));
 let count=0;for(const x of p){const m=x.meta;requireThat(m.status==="completed"&&Array.isArray(x.rows)&&m.rowCount===x.rows.length&&Array.isArray(m.columns));count+=m.rowCount;requireThat(count<=MAX_ROWS,"limit");}
}
type Receipt={state:"prepared"|"committed"|"aborted"|"unknown";ticket:string;digest:string}&Omit<WorkspaceResult,"newPanels">;
function receipt(raw:unknown,expectedDigest:string,expectedTicket?:string):Receipt{
 requireThat(raw&&typeof raw==="object","pending");
 const x=raw as Receipt;requireThat(x.digest===expectedDigest&&typeof x.ticket==="string"&&uuid.test(x.ticket)&&(!expectedTicket||x.ticket===expectedTicket)&&["prepared","committed","aborted","unknown"].includes(x.state),"pending");
 return x;
}
// Object key order isn't identity. In particular panel row column order is explicit in
// meta.columns. Typed numeric/string cell values and the order of rows/columns must match.
function same(a:unknown,b:unknown):boolean{
 if(Object.is(a,b))return true;if(!a||!b||typeof a!=="object"||typeof b!=="object"||Array.isArray(a)!==Array.isArray(b))return false;
 if(Object.prototype.toString.call(a)!==Object.prototype.toString.call(b))return false;
 const ka=Object.keys(a),kb=Object.keys(b);return ka.length===kb.length&&ka.every(k=>Object.hasOwn(b,k)&&same((a as Record<string,unknown>)[k],(b as Record<string,unknown>)[k]));
}
type Stored={tableId:number;idx:number;data:Row};
async function rowsFor(tx:IDBTransaction,id:number,limit:number):Promise<Stored[]>{
 return reqResult(tx.objectStore("rows").getAll(panelRowRange(id),limit));
}
const ordered=(r:Stored[],id:number,n:number)=>r.length===n&&r.every((x,i)=>x.tableId===id&&x.idx===i);
export async function readWorkspacePanels(ids:number[]):Promise<Panel[]>{
 validateIds(ids);return guardedPanelTx("readonly",ids,async tx=>{
   const out:Panel[]=[];let count=0,size=0;
   for(const id of ids){
     const m=await reqResult<TableMeta|undefined>(tx.objectStore("tables").get(id));
     requireThat(m&&m.id===id&&m.status==="completed"&&Number.isSafeInteger(m.rowCount)&&m.rowCount>=0&&m.rowCount<=MAX_ROWS-count,"incomplete");
     const rows=await rowsFor(tx,id,m.rowCount+1);requireThat(ordered(rows,id,m.rowCount),"incomplete");
     const panel={meta:m as Panel["meta"],rows:rows.map(x=>x.data)};
     requireThat(catalogPanel(panel),"unsupported");
     count+=m.rowCount;size+=bytes(JSON.stringify(panel)).length;requireThat(size<=LIMIT,"limit");out.push(panel);
   }
   return out;
 });
}
async function inspectPanels(tx:IDBTransaction,panels:Panel[]){
 const add:Panel[]=[],conflictIds:string[]=[];
 for(const p of panels){
   const id=p.meta.id,m=await reqResult(tx.objectStore("tables").get(id));
   if(!m){if(!(await reqResult(tx.objectStore("rows").count(panelRowRange(id)))))add.push(p);else conflictIds.push("panel:"+id);continue;}
   if(!same(m,p.meta)){conflictIds.push("panel:"+id);continue;}
   const r=await rowsFor(tx,id,p.rows.length+1);
   if(!ordered(r,id,p.rows.length)||!r.every((x,i)=>same(x.data,p.rows[i])))conflictIds.push("panel:"+id);
 }
 return {add,conflictIds};
}
export async function previewWorkspacePanels(panels:Panel[],transport?:WorkspaceTransport):Promise<{newPanels:number;conflicts:number;conflictIds:string[]}>{
 validatePanels(panels);return guardedPanelTx("readonly",panels.map(p=>p.meta.id),async tx=>{
   const {add,conflictIds}=await inspectPanels(tx,panels);return {newPanels:add.length,conflicts:conflictIds.length,conflictIds:conflictIds.slice(0,5)};
 },transport?()=>recoverWorkspace(transport):undefined);
}
type Intent={ticket:string;digest:string;file:string;held:number[];inserted:number[]};
const peek=(tx:IDBTransaction):Promise<Intent|undefined>=>reqResult(tx.objectStore("rows").get(markerKey));
function summary(x:Receipt,newPanels:number):WorkspaceResult {
 const {recipes,runs,rows,newRecipes,newRuns,conflicts}=x;
 requireThat([recipes,runs,rows,newRecipes,newRuns,conflicts].every(n=>Number.isSafeInteger(n)&&n>=0)&&conflicts===0,"pending");
 return {recipes,runs,rows,newRecipes,newRuns,conflicts,newPanels};
}
async function finish(j:Intent,terminal:Receipt){
 requireThat(terminal.state==="committed"||terminal.state==="aborted","pending");
 const changed=await workspaceTx("readwrite",async tx=>{
   const current=await peek(tx);
   // Another tab can reconcile and then start a different import while this tab is
   // in flight. Never clear its fence or its rows; the old transaction is already done.
   if(!current||current.ticket!==j.ticket)return;
   requireThat(current.digest===j.digest,"pending");
   const data=tx.objectStore("rows"),meta=tx.objectStore("tables");
   if(terminal.state==="aborted")for(const id of current.inserted){requireThat(validId(id),"pending");meta.delete(id);data.delete(panelRowRange(id));}
   if(terminal.state==="committed")data.put({tableId:revisionKey[0],idx:revisionKey[1],ticket:j.ticket});
   await reqResult(data.delete(markerKey));return true;
 },true);
 if(changed)workspaceChanged();
}
async function decide(j:Intent,transport:WorkspaceTransport,checkStatus:boolean):Promise<Receipt>{
 let x:Receipt|undefined;
 if(checkStatus)x=receipt(await transport({action:"status",ticket:j.ticket,digest:j.digest}),j.digest,j.ticket);
 if(x?.state==="unknown")throw Error("workspace:pending");
 if(!x||x.state==="prepared")x=receipt(await transport({action:"commit",ticket:j.ticket,file:j.file}),j.digest,j.ticket);
 requireThat(x.state==="committed"||x.state==="aborted","pending");
 if(x.state==="committed")summary(x,j.inserted.length);
 await finish(j,x);return x;
}
/** A failed or unknown peer is not evidence of an abort. Leave the fenced data intact
 * until the issuing SQLite store supplies a terminal decision. */
export async function recoverWorkspace(transport:WorkspaceTransport=defaultTransport):Promise<void>{
 const j=await workspaceTx("readonly",peek);
 if(j)try{await decide(j,transport,true);}catch{throw Error("workspace:pending");}
}
export async function importWorkspace(file:string,transport:WorkspaceTransport=defaultTransport,expectedGeneration?:string):Promise<WorkspaceResult>{
 requireThat(typeof file==="string"&&file.length<=LIMIT&&bytes(file).length<=LIMIT,"limit");
 const envelope=JSON.parse(file);
 requireThat(envelope?.kind==="hasat/workspace"&&envelope.version===2&&Array.isArray(envelope.data?.recipes)&&envelope.data.recipes.length<=50&&Array.isArray(envelope.data.runs)&&envelope.data.runs.length<=400);
 requireThat(envelope.digest===await digest(JSON.stringify(envelope.data)));
 const panels:Panel[]=envelope.data.panels;validatePanels(panels);
 await recoverWorkspace(transport);
 requireThat(!(await previewWorkspacePanels(panels,transport)).conflicts,"conflict");
 const generation=expectedGeneration??(await transport({action:"identity"}) as {generation?:unknown})?.generation;
 requireThat(typeof generation==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(generation),"changed");
 const fingerprint=await digest(file),p=receipt(await transport({action:"prepare",file,if_generation:generation}),fingerprint);
 requireThat(p.state==="prepared","pending");
 // Authenticated paired daemon validated its strict allowlist for THESE exact UTF-8 bytes.
 // The preflight is only advisory: the readwrite transaction repeats all identity comparisons.
 const encode=async(tx:IDBTransaction):Promise<Intent|null>=>{
   if(await peek(tx))return null;
   const {add,conflictIds}=await inspectPanels(tx,panels);requireThat(!conflictIds.length,"conflict");
   const meta=tx.objectStore("tables"),data=tx.objectStore("rows");
   const j:Intent={ticket:p.ticket,digest:fingerprint,file,held:panels.map(x=>x.meta.id),inserted:add.map(x=>x.meta.id)};
   for(const x of add){meta.add(x.meta);x.rows.forEach((r,idx)=>data.add({tableId:x.meta.id,idx,data:r}));}
   await reqResult(data.add({...workspaceMarker,...j}));return j;
 };
 for(let i=0;i<3;i++){
   const j=await workspaceTx("readwrite",encode,true);
   if(!j){await recoverWorkspace(transport);continue;}
   workspaceChanged();
   let result:Receipt;
   try{result=await decide(j,transport,false);}catch{throw Error("workspace:pending");}
   requireThat(result.state==="committed","conflict");
   return summary(result,j.inserted.length);
 }
 throw Error("workspace:pending");
}
