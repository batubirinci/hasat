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
type StoreName = "tables" | "rows";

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

/** One transaction; fn issues its requests synchronously; resolves with the returned request's result on commit. */
async function run<T>(name: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const t = (await db()).transaction(name, mode);
  const req = fn(t.objectStore(name));
  return new Promise((resolve, reject) => {
    t.oncomplete = () => resolve(req ? req.result : (undefined as T));
    t.onerror = t.onabort = () => reject(t.error);
  });
}

const range = (tableId: number) => IDBKeyRange.bound([tableId, -Infinity], [tableId, Infinity]);

export const createTable = async (meta: Omit<TableMeta, "id">) => Number(await run("tables", "readwrite", (s) => s.add(meta)));
export const getTable = (id: number) => run<TableMeta | undefined>("tables", "readonly", (s) => s.get(id));
export const listTables = () => run<TableMeta[]>("tables", "readonly", (s) => s.getAll());

export function updateTable(id: number, patch: Partial<TableMeta>): Promise<void> {
  return run<void>("tables", "readwrite", (s) => {
    const g = s.get(id);
    g.onsuccess = () => {
      if (g.result) s.put({ ...g.result, ...patch, id });
    };
  });
}

export async function deleteTable(id: number): Promise<void> {
  await run("tables", "readwrite", (s) => s.delete(id));
  await run("rows", "readwrite", (s) => s.delete(range(id)));
}

/** Writes rows only while the table record exists, so a deleted table can't be refilled with orphan rows. */
async function writeRows(tableId: number, rows: Row[], startIdx: number, clear: boolean): Promise<void> {
  const t = (await db()).transaction(["tables", "rows"], "readwrite");
  const done = new Promise<void>((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = t.onabort = () => reject(t.error);
  });
  const g = t.objectStore("tables").get(tableId);
  g.onsuccess = () => {
    if (!g.result) return;
    const s = t.objectStore("rows");
    if (clear) s.delete(range(tableId));
    rows.forEach((data, k) => { const source=rowProof(data); s.put({ tableId, idx:startIdx+k, data, ...(source ? {source} : {}) }); });
  };
  return done;
}

export const addRows = (tableId: number, startIdx: number, rows: Row[]) => writeRows(tableId, rows, startIdx, false);

export async function getRows(tableId: number): Promise<Row[]> {
  const all = await run<{ data: Row; source?: RowProof }[]>("rows", "readonly", (s) => s.getAll(range(tableId)));
  return all.map(({data,source})=>{ bindProof(data,source); return data; });
}

export const replaceRows = (tableId: number, rows: Row[]) => writeRows(tableId, rows, 0, true);

/** A bounded, read-only snapshot: metadata and rows share the same IndexedDB transaction. */
export async function readCatalogSnapshot(id:number,expected:number,limit:number):Promise<Row[]>{
 if(!Number.isSafeInteger(expected)||expected<0||expected>limit)throw new RangeError("catalog-limit");
 const tx=(await db()).transaction(["tables","rows"],"readonly");
 const m=tx.objectStore("tables").get(id), r=tx.objectStore("rows").getAll(range(id),expected+1);
 return new Promise((resolve,reject)=>{
   tx.oncomplete=()=>m.result?.status==="completed"&&m.result.rowCount===expected&&r.result.length===expected
     ?resolve(r.result.map((x:{data:Row})=>x.data)):reject(new Error("incomplete"));
   tx.onabort=tx.onerror=()=>reject(tx.error??new Error("incomplete"));
 });
}

/** Last-moment delivery witness: schema, identity, status and rows from ONE readonly IDB transaction. */
export async function readRecipientSnapshot(id:number,count:number):Promise<{meta:TableMeta;rows:Row[]}|null>{
 if(!Number.isSafeInteger(count)||count<0||count>=0xffffffff)return null;
 const tx=(await db()).transaction(["tables","rows"],"readonly"),m=tx.objectStore("tables").get(id),
   r=tx.objectStore("rows").getAll(range(id),count+1);
 return new Promise((resolve,reject)=>{
   tx.oncomplete=()=>resolve(m.result?.status==="completed"&&m.result.rowCount===count&&r.result.length===count
      ? {meta:m.result,rows:r.result.map((x:{data:Row})=>x.data)}:null);
   tx.onabort=tx.onerror=()=>reject(Error("recipient_unavailable"));
 });
}
