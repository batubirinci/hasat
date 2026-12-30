// Acceptance on real compiled artifacts, on a paired temporary SQLite service; HTML, requests and exports aren't mocked.
import assert from "node:assert/strict";import fs from "node:fs/promises";import path from "node:path";import {tmpdir} from "node:os";import {execFileSync} from "node:child_process";import {createHash} from "node:crypto";import {DatabaseSync} from "node:sqlite";import {chromium} from "playwright";
import {dictionary} from "./ux-copy-metrics.mjs";import {paintInput,effectivePaint,assertReadable} from "./ux-wave2-visibility.mjs";import {startFixtureService} from "./rehearsal-daemon.mjs";import {finishRecordings,manifestFor} from "./frame-evidence.mjs";import {measureFilm,assertMovingFilm} from "./site-budget-visual.mjs";
const repo=process.cwd(),base=path.resolve(process.argv[2]),out=path.resolve(process.env.H06_EVIDENCE||"artifacts/stratified-sampling"),sha=x=>createHash("sha256").update(x).digest("hex"),rev=(dir,key)=>execFileSync("git",["-C",dir,"rev-parse",key],{encoding:"utf8"}).trim();
assert.equal(rev(base,"HEAD"),"90bb1d4a7ce578af471fcd79dc22aae9d54cd59b");
assert.equal(rev(base,"HEAD^{tree}"),"f17f3ab96f2655caed31354af4aa441471f4175f");
const tmp=await fs.mkdtemp(path.join(tmpdir(),"hasat-h06-")),id="11111111-2222-4333-8444-555555555555",route="#/runs/daemon/"+id;
await fs.mkdir(out,{recursive:true});execFileSync("python3",["extension/scripts/stratified-oracle.py",out]);
const source=JSON.parse(await fs.readFile(path.join(out,"source.json"),"utf8")),csv=await fs.readFile(path.join(out,"reference.csv")),report=JSON.parse(await fs.readFile(path.join(out,"reference-report.json"),"utf8"));
import {FOCUS_ACTIONS} from "./stratified-proof.mjs";
const m={status:"incomplete",commit:rev(repo,"HEAD"),tree:rev(repo,"HEAD^{tree}"),baseline:rev(base,"HEAD"),views:[],frames:[],actions:[],videos:[],checks:[],exports:[],network:[]};
const files=["source.json","reference.csv","reference-report.json"],save=()=>fs.writeFile(path.join(out,"manifest.json"),JSON.stringify(m,null,2));
let ctx,p,d,db;
try{
 for(const lang of ["tr","en"])for(const [width,height] of [[390,844],[1280,840]])for(const theme of ["light","dark"]){
  const v=[lang,width,theme].join("-"),T=await dictionary(repo,lang);m.views.push(v);
  for(const [kind,dir] of [["base",base],["candidate",repo]]){
   const run=path.join(tmp,v+"-"+kind),profile=path.join(run,"profile"),home=path.join(run,"home"),video=path.join(run,"video"),ext=path.join(dir,"extension/dist");
   await fs.mkdir(video,{recursive:true});d=await startFixtureService(home,dir);db=new DatabaseSync(path.join(home,"hasat.db"));
   db.exec("BEGIN");db.prepare("INSERT INTO runs(id,status,browser,started_at,finished_at,row_count,spec) VALUES(?,?,?,?,?,?,?)")
     .run(id,"completed","chrome",1730000000000,1730000000001,source.length,JSON.stringify({mode:"json",url:"http://127.0.0.1/fixture"}));
   const ins=db.prepare("INSERT INTO rows(run_id,idx,data) VALUES(?,?,?)");source.forEach((r,i)=>ins.run(id,i,JSON.stringify(r)));db.exec("COMMIT");
   const digest=()=>sha(JSON.stringify([db.prepare("SELECT * FROM runs WHERE id=?").get(id),db.prepare("SELECT idx,data FROM rows WHERE run_id=? ORDER BY idx").all(id)]));
   const before=digest(),offsets=[],downloads=[],unexpected=[];
   ctx=await chromium.launchPersistentContext(profile,{channel:"chromium",headless:true,chromiumSandbox:true,viewport:{width,height},recordVideo:{dir:video,size:{width,height}},
      args:["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1","--disable-extensions-except="+ext,"--load-extension="+ext]});
   await ctx.route(/^https?:/,r=>{if(new URL(r.request().url()).origin!==d.origin){unexpected.push(new URL(r.request().url()).hostname);return r.abort();}return r.continue();});
   await ctx.routeWebSocket(/.*/,w=>{if(new URL(w.url()).host===new URL(d.origin).host)return w.connectToServer();unexpected.push(new URL(w.url()).hostname);w.close();});
   ctx.on("request",r=>{if(r.url()===d.origin+"/api/get_run"){const a=r.postDataJSON();if(a.run_id===id)offsets.push(a.offset??0);}});
   const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent("serviceworker");await worker.evaluate(x=>chrome.storage.local.set(x),{lang,theme,daemonPort:d.port,daemonToken:d.token,instance:"chrome",autoPairOff:true});
   p=await ctx.newPage();p.on("download",f=>downloads.push(f.suggestedFilename()));p.setDefaultTimeout(15000);
   await p.goto("chrome-extension://"+new URL(worker.url()).host+"/masa.html#/runs");
   await p.waitForFunction(s=>document.documentElement.lang===s.lang&&document.documentElement.dataset.theme===s.theme,{lang,theme});
   const link=p.locator('a[href="'+route+'"]'),menu=p.locator("details.menu>summary"),button=k=>p.getByRole("button",{name:T[k],exact:true});
   let seq=0;
   async function shot(label,loc){
    await loc.waitFor();await loc.evaluate(e=>e.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"}));
    await p.mouse.move(0,0);await p.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
    const metrics=await loc.evaluate(e=>{const r=e.getBoundingClientRect(),hits=[.2,.5,.8].flatMap(y=>[.2,.5,.8].map(x=>e.contains(document.elementFromPoint(r.left+r.width*x,r.top+r.height*y))));
     return {x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bottom:r.bottom,hits,focus:e===document.activeElement,
       width:innerWidth,height:innerHeight,overflow:document.scrollingElement.scrollWidth-innerWidth};});
    assert.ok(metrics.w>0&&metrics.h>0&&metrics.x>=-1&&metrics.y>=-1&&metrics.right<=width+1&&metrics.bottom<=height+1&&metrics.hits.every(Boolean)&&metrics.overflow<=2,JSON.stringify({label,metrics}));
    if(kind==="candidate"&&label.endsWith("-after")&&FOCUS_ACTIONS.includes(label.slice(0,-6)))assert.equal(metrics.focus,true,label+" focus lost");
    const paint=effectivePaint(await loc.evaluate(paintInput));assertReadable(paint);
    const file=v+"-"+kind+"-"+String(++seq).padStart(3,"0")+"-"+label+".png",bytes=await p.screenshot({path:path.join(out,file),animations:"disabled"});
    assert.equal(bytes.readUInt32BE(16),width);assert.equal(bytes.readUInt32BE(20),height);files.push(file);m.frames.push({v,kind,label,file,metrics,contrast:paint.ratio});return file;
   }
   const act=async(label,from,fn,to)=>{const before=await shot(label+"-before",from);await fn();const after=await shot(label+"-after",to);m.actions.push({v,kind,label,before,after});await save();};
   await act("select-table",link,()=>link.press("Enter"),menu);await menu.waitFor();
   const completed=()=>[0,500,1000,1500].every(x=>offsets.includes(x));assert.ok(completed(),"missing real source pages: "+offsets);
   if(kind==="base"){
    await act("legacy-export-options",menu,()=>menu.press("Enter"),button("recipient.open"));assert.equal(await button("sample.open").count(),0);
   }else{
    await act("open-export",menu,()=>menu.press("Enter"),button("sample.open"));
    const title=p.locator("#sample-title"),box=p.getByRole("dialog"),group=box.getByRole("combobox").nth(0),size=box.getByRole("spinbutton"),seed=box.getByRole("textbox");
    await act("open-sampling",button("sample.open"),()=>button("sample.open").press("Enter"),title);assert.ok(await title.evaluate(e=>e===document.activeElement));
    assert.ok(await button("sample.preview").isDisabled());await act("group",group,async()=>{await group.focus();await group.selectOption("group");},group);
    await act("sample-size",size,async()=>{await size.fill("99");assert.equal(await size.inputValue(),"99");},size);
    await act("confirm-100",size,()=>size.fill("100"),size);
    await act("seed",seed,()=>seed.fill("pilot"),seed);const cells=box.locator("tbody tr");
    const verifyTable=async()=>{assert.deepEqual(await cells.evaluateAll(rr=>rr.map(r=>Array.from(r.cells,c=>c.textContent.trim()))),"ABCDE".split("").map(g=>[JSON.stringify(g),"400","20","20"]));};
    await act("preview",button("sample.preview"),async()=>{await button("sample.preview").press("Enter");await cells.first().waitFor();await verifyTable();},title);
    assert.ok(await title.evaluate(e=>e===document.activeElement));assert.equal(downloads.length,0);
    const expectPages=()=>{const found=offsets.slice(-4);assert.deepEqual(found,[0,500,1000,1500]);};expectPages();
    async function file(label,loc,wantName,oracle,fileType){
     const pending=p.waitForEvent("download"),len=offsets.length;
     await act(label,loc,async()=>{await loc.press("Enter");await pending;await box.getByRole("status").waitFor();},box.getByRole("status"));
     const hit=await pending;assert.equal(hit.suggestedFilename(),wantName);const bytes=await fs.readFile(await hit.path());
     if(fileType==="csv")assert.deepEqual(bytes,oracle);else assert.deepEqual(JSON.parse(bytes),oracle);
     const name=v+"-"+label+(fileType==="csv"?".csv":".json");await fs.writeFile(path.join(out,name),bytes);files.push(name);
     assert.deepEqual(offsets.slice(len),[0,500,1000,1500]);m.exports.push({v,label,file:name,filename:hit.suggestedFilename(),sha256:sha(bytes),count:100});return bytes;
    }
    const a=await file("download-csv",button("sample.csv"),"hasat-sample.csv",csv,"csv");
    await file("download-counts",button("sample.report"),"hasat-sample-report.json",report,"json");
    await act("edit",button("recipient.edit"),()=>button("recipient.edit").press("Enter"),title);
    await act("repeat",button("sample.preview"),async()=>{await button("sample.preview").press("Enter");await cells.first().waitFor();await verifyTable();},title);
    const b=await file("repeat-csv",button("sample.csv"),"hasat-sample.csv",csv,"csv");assert.deepEqual(a,b);assert.deepEqual(downloads,["hasat-sample.csv","hasat-sample-report.json","hasat-sample.csv"]);
    await act("close",button("common.cancel"),()=>button("common.cancel").press("Enter"),menu);assert.ok(await menu.evaluate(e=>e===document.activeElement));
    if(v==="en-1280-light"){
     // A separate synthetic source changes AFTER its preview, without changing row count. Never write the primary source.
     const other="aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",otherRoute="#/runs/daemon/"+other;
     db.prepare("INSERT INTO runs(id,status,browser,started_at,finished_at,row_count,spec) VALUES(?,?,?,?,?,?,?)").run(other,"completed","chrome",1730000001000,1730000001001,3,JSON.stringify({mode:"json",url:"http://127.0.0.1/small"}));
     [null,"X","X"].forEach((group,i)=>ins.run(other,i,JSON.stringify({sku:String(i),group})));
     await p.goto(p.url().split("#")[0]+otherRoute);await menu.waitFor();await menu.press("Enter");await button("sample.open").press("Enter");await group.selectOption("group");
     await act("small-group",button("sample.preview"),async()=>{await button("sample.preview").press("Enter");await cells.first().waitFor();},box.getByRole("status"));
     assert.deepEqual(await cells.evaluateAll(rr=>rr.map(r=>Array.from(r.cells,c=>c.textContent.trim()))),[['"X"',"2","50","2"],[T["sample.missing"],"1","50","1"]]);
     assert.ok((await box.getByRole("status").innerText()).includes("97"));
     db.prepare("UPDATE rows SET data=? WHERE run_id=? AND idx=0").run(JSON.stringify({sku:"changed",group:null}),other);
     const n=downloads.length;await act("reject-stale",button("sample.csv"),async()=>{await button("sample.csv").press("Enter");await box.getByRole("alert").waitFor();},box.getByRole("alert"));
     assert.equal(downloads.length,n);assert.equal(await button("sample.csv").count(),0);m.stale={view:v,denied:true,downloads:0,shortfall:97};
    }
   }
   assert.equal(before,digest());assert.deepEqual(unexpected,[]);m.checks.push({v,kind,initial:before,final:digest(),offsets:[...offsets],downloads:[...downloads]});
   await p.waitForTimeout(400);const name=v+"-"+kind+".webm";await finishRecordings(ctx,[[name,p]],video,out);ctx=null;p=null;
   const film=measureFilm(path.join(out,name),width,height);assertMovingFilm(film);m.videos.push({v,kind,file:name,...film});files.push(name);db.close();db=null;await d.close();d=null;await save();
  }
 }
 m.files=await manifestFor(out,files);m.status="complete";await save();
}catch(e){m.error=String(e).slice(0,800);if(p&&!p.isClosed())await p.screenshot({path:path.join(out,"failure.png"),timeout:2500}).catch(()=>{});await save();throw e;}
finally{await ctx?.close();db?.close();await d?.close();await fs.rm(tmp,{recursive:true,force:true});}
