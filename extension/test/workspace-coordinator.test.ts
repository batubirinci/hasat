import "fake-indexeddb/auto";
import { webcrypto, createHash } from "node:crypto";
import { expect, test, vi } from "vitest";
import { addRows, createTable, deleteTable, getRows, getTable, listTables, replaceRows, updateTable } from "../src/db";
import { importWorkspace, previewWorkspacePanels, readWorkspacePanels, recoverWorkspace, type Panel, type WorkspaceTransport } from "../src/workspace-coordinator";
vi.stubGlobal("crypto", webcrypto);
const mock=vi.hoisted(()=>({call:vi.fn()}));
vi.mock("../src/ui/daemon",()=>({daemonCall:(_n:string,args:object)=>mock.call(args)}));

let next=10000;
function panel():Panel {return {meta:{id:++next,name:"Katalog",url:"https://example.org/catalog",kind:"list",status:"completed",createdAt:1700000000000,columns:["sku","price"],rowCount:2},rows:[{sku:"ÜRÜN-1",price:20},{sku:1,price:null}]};}
const file=(ps:Panel[])=>{const data={recipes:[],runs:[],panels:ps};return JSON.stringify({kind:"hasat/workspace",version:2,data,digest:sha(JSON.stringify(data))});};
const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
function server(p:Panel[]){
 const raw=file(p),ticket=webcrypto.randomUUID(),digest=sha(raw);
 let state="prepared",offline=false,unknown=false,abort=false,loseReply=false,commits=0;
 const transport:WorkspaceTransport=async (a)=>{
   if(offline)throw Error("offline");
   if(a.action==="identity")return {generation:ticket};
   if(a.action==="prepare")expect(a.file).toEqual(raw);
   else expect(a.ticket).toEqual(ticket);
   if(a.action==="status"&&unknown)return {ticket,digest,state:"unknown"};
   if(a.action==="commit"){
     if(state==="prepared"){commits++;state=abort?"aborted":"committed";}
     if(loseReply){loseReply=false;offline=true;throw Error("lost");}
   }
   return {ticket,digest,state,recipes:1,runs:1,rows:2,newRecipes:1,newRuns:1,conflicts:0};
 };
 return {transport,raw,get commits(){return commits},set offline(v:boolean){offline=v},set unknown(v:boolean){unknown=v},set abort(v:boolean){abort=v},set loseReply(v:boolean){loseReply=v}};
}
test("exact rows and identities survive repeat, distinct same-name panels and empty panels",async()=>{
 const p=panel(),q=panel(),empty=panel();empty.rows=[];empty.meta.rowCount=0;
 const svc=server([p,q,empty]);
 const once=await importWorkspace(svc.raw,svc.transport);expect(once.newPanels).toBe(3);
 expect(await readWorkspacePanels([q.meta.id,p.meta.id,empty.meta.id])).toEqual([q,p,empty]);
 const twice=await importWorkspace(svc.raw,server([p,q,empty]).transport);expect(twice.newPanels).toBe(0);
 expect(await previewWorkspacePanels([p,q,empty])).toMatchObject({newPanels:0,conflicts:0});
});
test("local conflict after preview prevents SQL commit, leaves both unrelated and colliding panels",async()=>{
 const p=panel(),q=panel(),svc=server([p,q]);
 expect(await previewWorkspacePanels([p,q])).toMatchObject({newPanels:2,conflicts:0});
 await importWorkspace(file([q]),server([q]).transport);
 await replaceRows(q.meta.id,[{sku:"DIFFERENT"}]);
 expect(await previewWorkspacePanels([p,q])).toMatchObject({conflicts:1,newPanels:1});
 const witness=vi.fn(svc.transport);await expect(importWorkspace(svc.raw,witness)).rejects.toThrow("conflict");expect(witness).not.toHaveBeenCalled();expect(svc.commits).toBe(0);
 expect(await getTable(p.meta.id)).toBeUndefined();expect(await getRows(q.meta.id)).toEqual([{sku:"DIFFERENT"}]);
});
test("lost SQL ack after decision: ordinary UI reads/writes do not expose or mutate staged data; recovery idempotent",async()=>{
 const p=panel(),svc=server([p]);svc.loseReply=true;mock.call.mockImplementation(svc.transport);
 await expect(importWorkspace(svc.raw,svc.transport)).rejects.toThrow();expect(svc.commits).toBe(1);
 for(const read of [()=>listTables(),()=>getTable(p.meta.id),()=>getRows(p.meta.id),()=>deleteTable(p.meta.id),()=>updateTable(p.meta.id,{name:"xx"}),()=>addRows(p.meta.id,0,[{sku:"x"}])]){
   await expect(read()).rejects.toThrow();
 }
 svc.offline=false;svc.unknown=true;
 await expect(recoverWorkspace(svc.transport)).rejects.toThrow();await expect(listTables()).rejects.toThrow();
 svc.unknown=false; await Promise.all([recoverWorkspace(svc.transport),recoverWorkspace(svc.transport)]);
 expect(await readWorkspacePanels([p.meta.id])).toEqual([p]);expect(svc.commits).toBe(1);
});
test("lost peer before SQL commit: recover prepared and publish ONCE, without duplicate rows",async()=>{
 const p=panel(),svc=server([p]); const beforeCommit:WorkspaceTransport=async a=>{if(a.action==="commit")throw Error("restart");return svc.transport(a)};
 await expect(importWorkspace(svc.raw,beforeCommit)).rejects.toThrow();expect(svc.commits).toBe(0);
 await recoverWorkspace(svc.transport);expect(svc.commits).toBe(1);expect(await readWorkspacePanels([p.meta.id])).toEqual([p]);
});
test("terminal aborted decision removes only newly added IDs (including rows), never existing records",async()=>{
 const pre=panel(),p=panel();await importWorkspace(file([pre]),server([pre]).transport);
 const svc=server([pre,p]);svc.abort=true;await expect(importWorkspace(svc.raw,svc.transport)).rejects.toThrow("conflict");
 expect(await getTable(p.meta.id)).toBeUndefined();expect(await getRows(p.meta.id)).toEqual([]);
 expect(await readWorkspacePanels([pre.meta.id])).toEqual([pre]);
});
test("reject mismatched prepare receipt before staging, scoped IDB reads reject holes and missing IDs",async()=>{
 const p=panel(),svc=server([p]);await expect(importWorkspace(svc.raw,async a=>({...(await svc.transport(a) as object),digest:"a".repeat(64)}))).rejects.toThrow();
 expect(svc.commits).toBe(0);expect(await getTable(p.meta.id)).toBeUndefined();
 const {id:_,...meta}=p.meta,id=await createTable(meta);await addRows(id,1,p.rows);
 await expect(readWorkspacePanels([id])).rejects.toThrow();await expect(readWorkspacePanels([9999999])).rejects.toThrow();
});
test("IDB stage transaction abort rolls back every row; SQLite never sees commit",async()=>{
 const p=panel(),s=server([p]);
 const add=IDBObjectStore.prototype.add;
 const spy=vi.spyOn(IDBObjectStore.prototype,"add").mockImplementation(function(this:IDBObjectStore,value:unknown,key?:IDBValidKey){
    const result=add.call(this,value,key);
    if(this.name==="rows"&&(value as {tableId:unknown}).tableId==="hasat/workspace-intent/v1")this.transaction.abort();
    return result;
 });
 try{await expect(importWorkspace(s.raw,s.transport)).rejects.toThrow();}finally{spy.mockRestore();}
 expect(s.commits).toBe(0);expect(await getTable(p.meta.id)).toBeUndefined();expect(await getRows(p.meta.id)).toEqual([]);
});
test("failed IDB finalize after SQLite commit never acknowledges; restart keeps data",async()=>{
 const p=panel(),s=server([p]);const del=IDBObjectStore.prototype.delete;
 const spy=vi.spyOn(IDBObjectStore.prototype,"delete").mockImplementation(function(this:IDBObjectStore,key:IDBValidKey|IDBKeyRange){
    const result=del.call(this,key);if(Array.isArray(key)&&key[0]==="hasat/workspace-intent/v1")this.transaction.abort(); return result;
 });
 try{await expect(importWorkspace(s.raw,s.transport)).rejects.toThrow();}finally{spy.mockRestore();}
 expect(s.commits).toBe(1);await recoverWorkspace(s.transport);expect(await readWorkspacePanels([p.meta.id])).toEqual([p]);
});
test("one failed SQLite decision then a second explicit retry preserves unrelated data and can succeed",async()=>{
 const p=panel(),q=panel(),existing=panel();await importWorkspace(file([existing]),server([existing]).transport);
 const s=server([p,q]);s.abort=true;await expect(importWorkspace(s.raw,s.transport)).rejects.toThrow("conflict");
 expect(await readWorkspacePanels([existing.meta.id])).toEqual([existing]);expect(await getTable(p.meta.id)).toBeUndefined();
 expect((await importWorkspace(s.raw,server([p,q]).transport)).newPanels).toBe(2);
});
test("concurrent repeated import tabs, stable duplicate, and independent preexisting table remain intact",async()=>{
 const p=panel(),raw=file([p]);const peers=new Map<string,ReturnType<typeof server>>();
 const multi:WorkspaceTransport=async a=>{if(a.action==="identity")return {generation:"ab000000-1000-4000-8000-000000000001"};if(a.action==="prepare"){const peer=server([p]),r=await peer.transport(a) as {ticket:string};peers.set(r.ticket,peer);return r;}
 return peers.get(a.ticket!)!.transport(a);};
 const both=await Promise.all([importWorkspace(raw,multi),importWorkspace(raw,multi)]);
 expect(both.map(x=>x.newPanels).sort()).toEqual([0,1]);expect(await readWorkspacePanels([p.meta.id])).toEqual([p]);
});

test("public policy and envelope checks occur before sending any bytes to the daemon",async()=>{
 const p=panel(),s=server([p]),w=vi.fn(s.transport);
 const privatePanel=structuredClone(p);privatePanel.meta.url="https://example.org/catalog?unapproved=true";
 for(const input of [file([privatePanel]),s.raw.replace("hasat/workspace","other"),s.raw.replace('"price":20','"price":21'),file([{...p,meta:{...p.meta,id:Number.MAX_SAFE_INTEGER-2}}])]){
   await expect(importWorkspace(input,w)).rejects.toThrow();
 }
 expect(w).not.toHaveBeenCalled();
});
