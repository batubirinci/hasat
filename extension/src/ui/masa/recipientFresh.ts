import type { Row } from "@hasat/shared";
import { readRecipientSnapshot, type TableMeta } from "../../db";
import { daemonCall } from "../daemon";
import type { DaemonRunPage } from "./RunView";

/** Compare own data from the same row/column order. Unknown types or a deep/cyclic structure fail closed.
 * Never stringify, log, export or transmit these private source values. */
function same(a:unknown,b:unknown,depth=0):boolean{
  if(a===null||typeof a!=="object")return Object.is(a,b);
  if(b===null||typeof b!=="object"||depth>32||Array.isArray(a)!==Array.isArray(b))return false;
  for(const x of [a,b])if(!Array.isArray(x)&&Object.getPrototypeOf(x)!==Object.prototype&&Object.getPrototypeOf(x)!==null)return false;
  if(Array.isArray(a)&&a.length!==(b as unknown[]).length)return false;
  const ka=Object.keys(a),kb=Object.keys(b);if(ka.length!==kb.length)return false;
  return ka.every((k,i)=>{if(k!==kb[i])return false;const x=Object.getOwnPropertyDescriptor(a,k),y=Object.getOwnPropertyDescriptor(b,k);
    return !!(x&&y&&"value" in x&&"value" in y&&same(x.value,y.value,depth+1));});
}
export async function currentPanel(id:number,original:TableMeta,rows:Row[]):Promise<boolean>{
  const live=await readRecipientSnapshot(id,original.rowCount);
  return !!live&&live.meta.id===id&&live.meta.createdAt===original.createdAt&&live.meta.status==="completed"&&
    same(live.meta.columns,original.columns)&&same(live.rows,rows);
}
export async function currentDaemon(id:string,original:DaemonRunPage,rows:Row[],read=daemonCall):Promise<boolean>{
  // A completed daemon run has immutable rows through its public API. Validate the full paged read;
  // in particular don't trust page one's count or use field/filter values as request parameters.
  if(original.status!=="completed"||original.run_id!==id||original.row_count!==rows.length)return false;
  for(let offset=0;;){
    const p=await read<DaemonRunPage>("get_run",{run_id:id,offset,limit:500,max_cell_chars:0,max_response_chars:0});
    if(p.run_id!==id||p.status!=="completed"||p.started_at!==original.started_at||p.finished_at!==original.finished_at||
      p.mode!==original.mode||p.source!==original.source||p.recipe_id!==original.recipe_id||p.row_count!==rows.length||
      !Array.isArray(p.rows)||p.rows.length>500||offset+p.rows.length>rows.length)return false;
    for(let i=0;i<p.rows.length;i++)if(!same(p.rows[i],rows[offset+i]))return false;
    offset+=p.rows.length;if(p.next_offset===null)return offset===rows.length;
    if(!p.rows.length||p.next_offset!==offset||offset>=rows.length)return false;
  }
}
