import { bindProof, rowProof, type RowProof } from "./core/cellSource";
import type { Recipe, Row } from "@hasat/shared";

export type TableStatus = "running" | "completed" | "partial" | "failed" | "cancelled";
/** What a panel tool contributes to a recipe; name, key, schedule and id are filled in when it is saved. */
export type RecipeDraft = Omit<Recipe, "kind" | "schemaVersion" | "id" | "name" | "key" | "schedule">;
export type TableMeta = {
  id?: number;
  name: string;
  url: string;
  /** list, details or the mode of a Phase-4 tool */
  kind: string;
  createdAt: number;
  columns: string[];
  rowCount: number;
  status: TableStatus;
  ms?: number;
  /** what the run was made of, written by the panel when it ends: the masa's "Tarif yap" saves it as a recipe */
  recipe?: RecipeDraft;
};


let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  return (dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open("scraper61", 1); // the pre-Hasat name, kept: a new name would orphan the stored panel runs
    r.onupgradeneeded = () => {
      r.result.createObjectStore("tables", { keyPath: "id", autoIncrement: true });
      r.result.createObjectStore("rows", { keyPath: ["tableId", "idx"] });
    };
    r.onsuccess = () => {
      const d = r.result;
      d.onversionchange = () => {
        d.close();
        dbp = null;
      };
      resolve(d);
    };
    r.onerror = () => {
      dbp = null;
      reject(r.error);
    };
  }));
}

// Never merge the marker with ordinary rows: normal table ids are positive numbers;
// the single intent and the committed revision use separate keys in a reserved string namespace.
export const workspaceMarker = { tableId: "hasat/workspace-intent/v1", idx: 0 } as const;
export const markerKey = [workspaceMarker.tableId, workspaceMarker.idx];
export const reqResult = <T>(r:IDBRequest<T>):Promise<T> => new Promise((resolve,reject)=>{
  r.onsuccess=()=>resolve(r.result); r.onerror=()=>reject(r.error);
});
export const panelRowRange = (id:number) => IDBKeyRange.bound([id], [id+1], false, true);
const range = (id:number) => IDBKeyRange.bound([id,-Infinity], [id,Infinity]);

/** Internal coordinator primitive. The callback may await IDB requests only. Strict durability
 * for the transfer acknowledgement and journal; no HTTP requests inside this transaction. */
export async function workspaceTx<T>(mode:IDBTransactionMode, body:(tx:IDBTransaction)=>Promise<T>,strict=false):Promise<T>{
  const tx=(await db()).transaction(["tables","rows"],mode,strict?{durability:"strict"}:undefined);
  const done=new Promise<void>((resolve,reject)=>{
    tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error??Error("workspace:transaction-aborted"));
  });
  const work=Promise.resolve().then(()=>body(tx)).catch(e=>{try{tx.abort();}catch{/* already rejected */}throw e;});
  const [value]=await Promise.all([work,done]);
  return value;
}
const busy = Symbol("workspace-pending");
/** Check the fence inside the same transaction as each application operation, including
 * reads. An unrelated point lookup can still succeed when a daemon goes offline.
 * Listing sees an explicit error rather than a convincing-looking partial workspace. */
export async function guardedPanelTx<T>(mode:IDBTransactionMode,ids:number[]|null,body:(tx:IDBTransaction)=>Promise<T>,recover?:()=>Promise<void>):Promise<T>{
  if(ids && !ids.every(id=>typeof id==="number"&&Number.isSafeInteger(id)))throw Error("workspace:invalid-panel-id");
  for(let attempt=0;attempt<3;attempt++){
    const result=await workspaceTx(mode,async tx=>{
      const pending=await reqResult(tx.objectStore("rows").get(markerKey));
      if(pending && (ids===null || !Array.isArray(pending.held) || ids.some(id=>pending.held.includes(id))))return busy;
      return body(tx);
    });
    if(result!==busy)return result as T;
    if(recover)await recover();
    else await (await import("./workspace-coordinator")).recoverWorkspace();
  }
  throw Error("workspace:pending");
}
export const createTable = (meta:Omit<TableMeta,"id">) =>
  guardedPanelTx("readwrite",null,async tx=>Number(await reqResult(tx.objectStore("tables").add(meta))));
export const getTable = (id:number) =>
  guardedPanelTx("readonly",[id],tx=>reqResult<TableMeta|undefined>(tx.objectStore("tables").get(id)));
export const listTables = () =>
  guardedPanelTx("readonly",null,tx=>reqResult<TableMeta[]>(tx.objectStore("tables").getAll()));
export const updateTable = (id:number,patch:Partial<TableMeta>) => guardedPanelTx("readwrite",[id],async tx=>{
  const s=tx.objectStore("tables"),m=await reqResult(s.get(id));if(m)await reqResult(s.put({...m,...patch,id}));
});
export const deleteTable = (id:number) => guardedPanelTx("readwrite",[id],async tx=>{
  await Promise.all([reqResult(tx.objectStore("tables").delete(id)),reqResult(tx.objectStore("rows").delete(range(id)))]);
});
async function writeRows(tableId:number,rows:Row[],startIdx:number,clear:boolean):Promise<void>{
  return guardedPanelTx("readwrite",[tableId],async tx=>{
    if(!await reqResult(tx.objectStore("tables").get(tableId)))return;
    const s=tx.objectStore("rows");if(clear)await reqResult(s.delete(range(tableId)));
    for(const [k,data] of rows.entries()){const source=rowProof(data);s.put({tableId,idx:startIdx+k,data,...(source?{source}:{})});}
  });
}
export const addRows=(id:number,startIdx:number,rows:Row[])=>writeRows(id,rows,startIdx,false);
export const replaceRows=(id:number,rows:Row[])=>writeRows(id,rows,0,true);
export const getRows=(id:number):Promise<Row[]>=>guardedPanelTx("readonly",[id],async tx=>{
  const all=await reqResult<{data:Row;source?:RowProof}[]>(tx.objectStore("rows").getAll(range(id)));
  return all.map(({data,source})=>{bindProof(data,source);return data;});
});
export async function readCatalogSnapshot(id:number,expected:number,limit:number):Promise<Row[]>{
  if(!Number.isSafeInteger(expected)||expected<0||expected>limit)throw new RangeError("catalog-limit");
  const x=await readRecipientSnapshot(id,expected);if(!x)throw Error("incomplete");return x.rows;
}
export async function readRecipientSnapshot(id:number,count:number):Promise<{meta:TableMeta;rows:Row[]}|null>{
  if(!Number.isSafeInteger(count)||count<0||count>=0xffffffff)return null;
  return guardedPanelTx("readonly",[id],async tx=>{
    const [m,r]=await Promise.all([reqResult(tx.objectStore("tables").get(id)),reqResult(tx.objectStore("rows").getAll(range(id),count+1))]);
    return m?.status==="completed"&&m.rowCount===count&&r.length===count?{meta:m,rows:r.map(x=>x.data)}:null;
  });
}

/** Mixed SQL/panel views bracket their reads with this durable publication revision. */
export const revisionKey = [workspaceMarker.tableId,1];
export const workspaceRevision=async():Promise<string>=>{
 try{return await guardedPanelTx("readonly",null,async tx=>(await reqResult(tx.objectStore("rows").get(revisionKey)))?.ticket??"");}
 catch{throw Error("workspace:pending");}
};
export async function coherentWorkspaceRead<T>(load:(revision:string)=>Promise<T>):Promise<{revision:string;value:T}>{
 for(let i=0;i<2;i++){
   const revision=await workspaceRevision(),value=await load(revision);
   if(revision===await workspaceRevision())return {revision,value};
 }
 throw Error("workspace:pending");
}

/** UI detail view: metadata and rows from one read, including existing local source witnesses. */
export const readPanelView=(id:number)=>guardedPanelTx("readonly",[id],async tx=>{
 const [meta,items]=await Promise.all([reqResult<TableMeta|undefined>(tx.objectStore("tables").get(id)),
   reqResult<{data:Row;source?:RowProof}[]>(tx.objectStore("rows").getAll(range(id)))]);
 return {meta,rows:items.map(({data,source})=>{bindProof(data,source);return data;})};
});
