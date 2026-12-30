import {it,expect,afterEach} from "vitest";
import {createRequire} from "node:module";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {stockSource} from "../src/stock_source";
import {openStore} from "../src/store";
import {PAGE_TOOLS,TOOLS,type Deps} from "../src/api";
const {DatabaseSync}=createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const DAY=86400000,anchor=Date.UTC(2026,11,30,18),start=Date.UTC(2026,11,1);
const clean:(()=>void)[]=[];afterEach(()=>{while(clean.length)clean.pop()!()});
function fixture(){
 const dir=mkdtempSync(join(tmpdir(),"h08-")),file=join(dir,"x.db"),s=openStore(file),db=new DatabaseSync(file);clean.push(()=>{db.close();s.close();rmSync(dir,{recursive:true,force:true})});
 db.prepare("INSERT INTO recipes(id,data,updated_at) VALUES(?,?,?)").run("a",JSON.stringify({id:"a",key:"sku",mode:"json",start:{urls:["https://example.invalid/list"]}}),1);
 let seq=0;
 function add(day:number,rows:Record<string,unknown>[],status="completed",scheduled=true,recipe="a",delta=0){
 const id="r"+ ++seq;db.prepare("INSERT INTO runs(id,status,browser,started_at,finished_at,spec,recipe_id,row_count) VALUES(?,?,?,?,?,?,?,?)").run(id,status,"none",start+day*DAY+1000+delta,start+day*DAY+2000+delta,JSON.stringify({scheduled,stock_source:stockSource(JSON.parse(String(db.prepare("SELECT data FROM recipes WHERE id=?").get("a")!.data)))}),recipe,rows.length);
 rows.forEach((row,i)=>db.prepare("INSERT INTO rows VALUES(?,?,?)").run(id,i,JSON.stringify(row)));return id}
 const read=(product:string|null=null)=>s.stockHistory("a",product,anchor);
 return {s,db,add,read};
}
it("frozen 30-day oracle: gaps not out of stock or in denominator; skips unrelated sources",()=>{
 const {add,read,db}=fixture(); for(let i=24;i>=0;i--)add(i,[{sku:"A",availability:i<16?"In stock":"Out of stock"}]);for(const [st,sc,rc,dy] of [["partial",true,"a",25],["completed",false,"a",26],["completed",true,"b",27],["completed",true,"a",-1],["completed",true,"a",30]] as const)add(dy,[{sku:"A",availability:true}],st,sc,rc);
 const snapshot=()=>JSON.stringify(db.prepare("SELECT * FROM rows ORDER BY run_id,idx").all());
 const before=snapshot();expect(read().products).toEqual(["A"]);const x=read("A");expect(x.days.map(d=>d.state)).toEqual([...Array(16).fill("in"),...Array(9).fill("out"),...Array(5).fill("unknown")]);expect(x.summary).toEqual({in:16,out:9,unknown:5,observed:25});expect(x.days[0].date).toBe("2026-12-01");expect(x.days[29].date).toBe("2026-12-30");expect(snapshot()).toBe(before);
});
it("different same-day observations conflict; does not infer missing products, durations or free-form text",()=>{
 const {add,read}=fixture();add(0,[{sku:"A",availability:true}]);add(0,[{sku:"A",availability:false}]);add(1,[{sku:"B",availability:false}]);add(2,[{sku:"A",availability:"expected next week"}]);add(3,[{sku:"A",availability:"stokta yok"}]);add(4,[{sku:"A",inventory_quantity:0}]);add(5,[{sku:"A",inventory_quantity:"4",stock_status:"out of stock"}]);add(6,[{sku:"A",in_stock:true,_status:"partial"}]);
 const x=read("A");expect(x.days.slice(0,7).map(d=>[d.state,d.reason])).toEqual([["unknown","conflict"],["unknown","missing"],["unknown","unreadable"],["out","observed"],["out","observed"],["unknown","conflict"],["unknown","unreadable"]]);expect(x.days[29].reason).toBe("no-run");expect(x.summary.observed).toBe(2);
});
it("reject incomplete persisted row set; counts unknown-only observations honestly",()=>{
 const {db,add,read}=fixture();let id=add(3,[{sku:"a",in_stock:"unknown"}]);expect(read("a").summary.observed).toBe(0);db.prepare("UPDATE runs SET row_count=2 WHERE id=?").run(id);expect(()=>read("a")).toThrow();
});
it("page only: reject arbitrary clock, key override or unknown recipe; no MCP tool",()=>{
 const {s}=fixture(),handler=PAGE_TOOLS.stock_history;expect(typeof handler).toBe("function");expect(TOOLS.stock_history).toBeUndefined();for(const args of [{id:"a",now:1},{id:"a",key:"name"},{id:"wrong"},{id:"a",product:""}])expect(()=>handler({store:s} as Deps,args)).toThrow();
});
it("missing provenance or a different source for the same key never becomes current-stock evidence",()=>{
 const {db,add,read}=fixture();const old=add(0,[{sku:"A",in_stock:true}]),legacy=add(1,[{sku:"A",in_stock:true}]);add(2,[{sku:"A",in_stock:false}]);
 db.prepare("UPDATE runs SET spec=? WHERE id=?").run('{"scheduled":true,"stock_source":"mismatched"}',old);db.prepare("UPDATE runs SET spec=? WHERE id=?").run('{"scheduled":true}',legacy);
 expect(read("A").days.slice(0,3).map(d=>d.state)).toEqual(["unknown","unknown","out"]);expect(read("A").summary.observed).toBe(1);
});
it("typed keys, 0% not missing, breadth fail-closed and stale selection rejection",()=>{
 const {s,add,read}=fixture();add(1,[{sku:17,availability:"https://schema.org/InStock"},{sku:"17",availability:false},{sku:17,in_stock:true}]);expect(s.stockHistory("a",null,anchor).products).toEqual([17,"17"]);expect(s.stockHistory("a",17,anchor).summary.observed).toBe(1);expect(read("17").summary.out).toBe(1);expect(()=>read("missing")).toThrow();
 add(2,Array.from({length:1001},(_,i)=>({sku:"K"+i,in_stock:true})));expect(()=>read("17")).toThrow();
});
it("does not mix edits or login-wall observations into a new six-hour-in-flight source, even for a shared key",()=>{
 const {db,add,read}=fixture();const old=add(0,[{sku:"A",in_stock:true}]);const row=JSON.parse(String(db.prepare("SELECT data FROM recipes WHERE id='a'").get()!.data));row.start.urls=["https://other.invalid"];row.key="code";db.prepare("UPDATE recipes SET data=? WHERE id='a'").run(JSON.stringify(row));
 // The old capture finishes after the edit and has the same SKU under both key names.
 db.prepare("UPDATE rows SET data=? WHERE run_id=?").run(JSON.stringify({sku:"A",code:"A",in_stock:true}),old);db.prepare("UPDATE runs SET finished_at=finished_at+21600000 WHERE id=?").run(old);
 add(1,[{code:"A",_status:false,in_stock:true}]);const wall=add(2,[{code:"A",in_stock:true}]);db.prepare("UPDATE runs SET stop_reason='login_required' WHERE id=?").run(wall);add(3,[{code:"A",in_stock:false}]);expect(read("A").days.slice(0,4).map(x=>x.state)).toEqual(["unknown","unknown","unknown","out"]);
});
it("real scheduler binds the in-flight source before recipe edits and never retrofits older unmarked runs",async()=>{
 const {s,db}=fixture();const {saveRecipe,runScheduled}=await import("../src/api");let finish:undefined|(()=>void),started!:()=>void;
 const inFlight=new Promise<void>(ok=>{started=ok;});const conn={id:"fake",kind:"headless"};
 const d={cfg:{port:0,home:tmpdir(),token:"fixture-token",extensionDir:""},store:s,instance:async()=>conn,hub:{pick:()=>conn,run:(_c:unknown,_id:string,_job:unknown,on:(x:unknown)=>void)=>{finish=()=>{on({type:"rows",startIdx:0,rows:[{sku:"A",code:"A",in_stock:true}]});on({type:"done",status:"completed"})};started();}}} as unknown as Deps;
 const {recipe:r}=saveRecipe(d,{id:"inflight",name:"local",key:"sku",mode:"list",item:".item",start:{urls:["https://old.invalid"]}});
 const p=runScheduled(d,r.id);await inFlight;const atStart=JSON.parse(s.recipeRuns(r.id,1)[0].spec).stock_source;expect(atStart).toBe(stockSource(s.getRecipe(r.id)));
 saveRecipe(d,{...r,key:"code",start:{urls:["https://new.invalid"]}});expect(stockSource(s.getRecipe(r.id))).not.toBe(atStart);finish!();await p;
 const run=s.recipeRuns(r.id,1)[0];expect(run.status).toBe("completed");expect(JSON.parse(run.spec).stock_source).toBe(atStart);expect(atStart).toMatch(/^v1:[a-f0-9]{64}$/);
 expect(s.stockHistory(r.id,null).products).toEqual([]);expect(()=>s.stockHistory(r.id,"A")).toThrow();
 expect(Number(db.prepare("SELECT count(*) AS n FROM rows WHERE run_id=?").get(run.id)!.n)).toBe(1);
});
