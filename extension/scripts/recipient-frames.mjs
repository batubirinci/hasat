// Real compiled MV3, native keyboard/modal, actual download bytes. Only fixture inputs are seeded.
import assert from "node:assert/strict";
import fs from "node:fs/promises";import path from "node:path";import {tmpdir} from "node:os";
import {createHash} from "node:crypto";import {execFileSync} from "node:child_process";
import {chromium} from "playwright";
import {finishRecordings,manifestFor} from "./frame-evidence.mjs";
import {dictionary,measureText,assertTextGeometry} from "./ux-copy-metrics.mjs";
import {paintInput,effectivePaint,assertReadable} from "./ux-wave2-visibility.mjs";
import {given,plans,cols,expected,oracleValue,forbidden} from "../test/fixtures/recipient-oracle.mjs";
const out=path.resolve(process.env.H04_FRAME_DIR||"artifacts/recipient-delivery"),ext=path.resolve("extension/dist");
const key="hasat:recipient:v1:panel:92004",files=[],rows=given(),sha=b=>createHash("sha256").update(b).digest("hex");
const rev=r=>execFileSync("git",["rev-parse",r],{encoding:"utf8"}).trim();
const state={status:"incomplete",commit:rev("HEAD"),tree:rev("HEAD^{tree}"),scope:"Actual compiled Hasat in a fresh profile; seeded local synthetic data, not live client data. No external destination; observed browser HTTP and page WS, console, page errors; not an OS-level monitor.",views:[],actions:[],frames:[],exports:[],videos:[],beforeAfter:[],checks:[],network:[],leaks:[]};
await fs.mkdir(out,{recursive:true});const save=()=>fs.writeFile(path.join(out,"manifest.json"),JSON.stringify(state,null,2));await save();
const temp=await fs.mkdtemp(path.join(tmpdir(),"hasat-h04-"));let ctx,page,step="initial";
async function seed(p,runId=92004){await p.evaluate(async ({rows,cols,plans,key,runId})=>{
 const db=await new Promise((ok,no)=>{const q=indexedDB.open("scraper61",1);q.onupgradeneeded=()=>{q.result.createObjectStore("tables",{keyPath:"id",autoIncrement:true});q.result.createObjectStore("rows",{keyPath:["tableId","idx"]});};q.onsuccess=()=>ok(q.result);q.onerror=()=>no(q.error);});
 try{await new Promise((ok,no)=>{const t=db.transaction(["tables","rows"],"readwrite");
 t.objectStore("tables").put({id:runId,name:runId===92005?"Synthetic source freshness":"Synthetic catalogue",kind:"list",url:"",columns:cols,createdAt:92004,rowCount:rows.length,status:"completed"});
 rows.forEach((data,idx)=>t.objectStore("rows").put({tableId:runId,idx,data}));t.oncomplete=ok;t.onerror=()=>no(t.error);});}finally{db.close();}
 localStorage.setItem(key,JSON.stringify(plans.map(p=>({...p,fields:[...p.fields,"secretNote"]}))));
 },{rows,cols,plans,key:"hasat:recipient:v1:panel:"+runId,runId});}
async function source(p){return p.evaluate(async()=>{
 const db=await new Promise((ok,no)=>{const q=indexedDB.open("scraper61",1);q.onsuccess=()=>ok(q.result);q.onerror=()=>no(q.error);});
 try{return await new Promise((ok,no)=>{const t=db.transaction(["tables","rows"]),r=t.objectStore("rows").getAll(IDBKeyRange.bound([92004,-Infinity],[92004,Infinity])),m=t.objectStore("tables").get(92004);
 t.oncomplete=()=>ok({meta:m.result,rows:r.result});t.onerror=()=>no(t.error);});}finally{db.close();}
});}
try{
 let ix=0;
 for(const lang of ["tr","en"])for(const width of [390,1280])for(const theme of ["light","dark"]){
  const v=[lang,width,theme].join("-"),height=width===390?844:840,dir=path.join(temp,v);await fs.mkdir(dir);state.views.push(v);page=null;step=v+":launch";
  ctx=await chromium.launchPersistentContext("",{channel:"chromium",headless:true,chromiumSandbox:true,viewport:{width,height},recordVideo:{dir,size:{width,height}},
   args:["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1","--disable-extensions-except="+ext,"--load-extension="+ext]});
  let monitor=false,count=0,editor=null;
  function observe(kind,data){if(monitor&&forbidden.some(s=>data.includes(s)))state.leaks.push({v,kind});}
  const captures=[];ctx.on("console",m=>{if(!monitor)return;observe("console",m.text());
   captures.push(Promise.all(m.args().map(a=>a.jsonValue())).then(args=>{if(forbidden.some(s=>JSON.stringify(args).includes(s)))state.leaks.push({v,kind:"console-argument"});},()=>{state.leaks.push({v,kind:"uninspectable-console-argument"});}));});
  ctx.on("request",r=>{if(monitor&&/^https?:/i.test(r.url())){observe("http",r.url()+JSON.stringify(r.headers())+(r.postData()||""));state.network.push({v,kind:"http"});}});
  await ctx.route(/^https?:/i,r=>r.abort());await ctx.routeWebSocket(/.*/,ws=>{if(monitor){observe("ws",ws.url());state.network.push({v,kind:"ws"});}ws.close();});
  const w=ctx.serviceWorkers()[0]||await ctx.waitForEvent("serviceworker");await w.evaluate(x=>chrome.storage.local.set(x),{theme,lang,autoPairOff:true,instance:"chrome"});
  const home="chrome-extension://"+new URL(w.url()).host+"/masa.html";page=await ctx.newPage();page.setDefaultTimeout(12000);
  page.on("pageerror",e=>observe("pageerror",String(e)));page.on("download",()=>count++);
  await page.goto(home+"#/runs");await seed(page);await page.goto(home+"#/runs/panel/92004");
  await page.waitForFunction(x=>document.documentElement.lang===x.lang&&document.documentElement.dataset.theme===x.theme,{theme,lang});
  const before=await source(page);assert.equal(before.rows.length,100);
  const T=await dictionary(process.cwd(),lang),b=k=>page.getByRole("button",{name:T["recipient."+k],exact:true}),title=page.locator("#recipient-title");
  const box=page.getByRole("dialog"),select=box.getByRole("combobox"),legend=box.locator("legend"),sum=page.locator("details.menu > summary");
  const check=s=>box.getByRole("checkbox",{name:s,exact:true}),label=s=>box.locator("label.recipient-choice").filter({hasText:new RegExp("^"+s+"$")});
  async function shot(which,target){
   const owner=target.page();await target.waitFor();await target.evaluate(e=>e.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"}));await owner.mouse.move(0,0);
   await owner.evaluate(async()=>{await document.fonts.ready;await new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok)));});
   const n=assertTextGeometry(await target.evaluate(measureText)),p=effectivePaint(await target.evaluate(paintInput));assertReadable(p);
   const filename=v+"-"+String(state.frames.length+1).padStart(3,"0")+"-"+which+".png";
   const data=await owner.screenshot({path:path.join(out,filename),animations:"disabled"});assert.equal(data.readUInt32BE(16),width);assert.equal(data.readUInt32BE(20),height);
   state.frames.push({v,file:filename,lines:n,contrast:p.ratio});files.push(filename);return filename;
  }
  async function act(label,from,fn,to){step=v+":"+label;const before=await shot(label+"-before",from);await fn();const after=await shot(label+"-after",to);state.actions.push({v,label,before,after});await save();}
  const primary=plans[ix++%plans.length];
  await act("menu",sum,()=>sum.press("Enter"),b("open"));
  await act("open",b("open"),()=>b("open").press("Enter"),title);assert.ok(await title.evaluate(e=>e===document.activeElement));monitor=true;
  await act("choose",box.locator("label > span").first(),async()=>{await select.focus();await select.selectOption(primary.id);assert.equal(await select.inputValue(),primary.id);},legend);
  assert.ok(await check("secretNote").isChecked());
  await act("hide",label("secretNote"),async()=>{await check("secretNote").focus();await check("secretNote").press("Space");assert.ok(!await check("secretNote").isChecked());},label("secretNote"));
  await act("preview",b("preview"),async()=>{await b("preview").press("Enter");await box.locator("table th").first().waitFor();},title);
  const pager=n=>box.getByText(n+" / 10",{exact:true});
  await act("next",pager(1),()=>b("next").press("Enter"),pager(2));
  await act("previous",pager(2),()=>b("prev").press("Enter"),pager(1));
  async function checkAndSave(p,first){
    assert.deepEqual(await box.locator("th").allTextContents(),p.fields);const matrix=[];
    for(let n=0;n<10;n++){
     if(n)await b("next").press("Enter");await pager(n+1).waitFor();
     const body=await box.innerText();for(const f of forbidden)assert.ok(!body.includes(f),"unexpected field in recipient preview");
     matrix.push(...await box.locator("tbody tr").evaluateAll(rr=>rr.map(r=>Array.from(r.cells,c=>c.textContent))));
    }
    const indices=Array.from({length:100},(_,i)=>i);assert.deepEqual(matrix,indices.map(i=>p.fields.map(k=>oracleValue(k,i))));
    const promise=page.waitForEvent("download");if(first)await act("download",b("file"),()=>b("file").press("Enter"),box.getByRole("status"));else await b("file").press("Enter");
    const dl=await promise;assert.equal(dl.suggestedFilename(),"hasat-recipient.csv");
    const bytes=await fs.readFile(await dl.path());assert.ok(bytes.equals(Buffer.from(expected(p.fields,indices))),"CSV bytes differ from independent oracle");
    for(const f of forbidden)assert.ok(!bytes.includes(f),"unexpected field in recipient CSV");
    const csv=v+"-"+p.name+".csv";await fs.writeFile(path.join(out,csv),bytes);files.push(csv);state.exports.push({v,csv,profile:p.name,fields:p.fields,rows:matrix.length,filename:dl.suggestedFilename(),digest:sha(bytes),previewDigest:sha(JSON.stringify(matrix))});
  }
  await checkAndSave(primary,true);
  await act("edit",b("edit"),()=>b("edit").press("Enter"),legend);
  await act("select-nested",label("nested"),()=>check("nested").check(),label("nested"));
  await act("deny",b("preview"),()=>b("preview").press("Enter"),box.getByRole("alert"));assert.equal(await b("file").count(),0);
  await act("cancel",box.getByRole("alert"),()=>page.keyboard.press("Escape"),sum);assert.equal(await box.count(),0);assert.ok(await sum.evaluate(e=>e===document.activeElement));monitor=false;assert.equal(count,1);
  if(v==="tr-390-light"){
   for(const p of plans.filter(p=>p.id!==primary.id)){
    await sum.press("Enter");await b("open").press("Enter");monitor=true;await select.selectOption(p.id);await check("secretNote").uncheck();
    await b("preview").press("Enter");await checkAndSave(p,false);await page.keyboard.press("Escape");monitor=false;
   }
   // Build a genuinely new profile via product UI; no column or file without an affirmative action.
   await sum.press("Enter");await b("open").press("Enter");monitor=true;await box.getByRole("textbox",{name:T["recipient.name"]}).fill("New recipient");await b("add").press("Enter");await legend.waitFor();
   assert.equal(await box.locator("input:checked").count(),0);assert.ok(await b("preview").isDisabled());await check("SKU").check();await page.keyboard.press("Escape");monitor=false;
   const stored=JSON.parse(await page.evaluate(k=>localStorage.getItem(k),key));assert.equal(stored.at(-1).name,"New recipient");assert.deepEqual(stored.at(-1).fields,[]);
  }
  assert.equal(count,v==="tr-390-light"?3:1);const after=await source(page);assert.deepEqual(after,before);
  state.beforeAfter.push({v,rows:100,before:sha(JSON.stringify(before)),after:sha(JSON.stringify(after))});
  state.checks.push({v,deniedNoFile:true,cancelRestoredFocus:true,downloads:count});assert.deepEqual(state.network,[]);assert.deepEqual(state.leaks,[]);
  // Real second Masa tab edits the completed source through the normal grid UI. Use a separate
  // synthetic run; the primary source above remains intact. A stale preview must deliver nothing.
  if(v==="en-1280-light"){
   await seed(page,92005);await page.goto(home+"#/runs/panel/92005");await page.getByRole("heading",{name:"Synthetic source freshness",exact:true}).waitFor();await sum.waitFor();
   const prim=plans[0];
   const openRace=async()=>{await sum.press("Enter");await b("open").press("Enter");monitor=true;await select.selectOption(prim.id);await check("secretNote").uncheck();};
   await openRace();
   await act("race-preview-old",b("preview"),async()=>{await b("preview").press("Enter");await box.getByText("SKU-0001",{exact:true}).waitFor();},box.getByText("SKU-0001",{exact:true}));
   const other=editor=await ctx.newPage();await other.goto(home+"#/runs/panel/92005");await other.getByRole("heading",{name:"Synthetic source freshness",exact:true}).waitFor();const beforeRow=other.locator('.tr[aria-rowindex="2"] [role="cell"]').filter({hasText:/^SKU-0001$/});
   const changedRow=other.locator('.tr[aria-rowindex="2"] [role="cell"]').filter({hasText:/^SKU-UPDATED$/});
   await act("race-edit-other-tab",beforeRow,async()=>{
    await beforeRow.dblclick({position:{x:115,y:15}});const input=other.locator(".td.editing input");await input.fill("SKU-UPDATED");await input.press("Enter");await changedRow.waitFor();
    await other.waitForFunction(async()=>{const db=await new Promise((ok,no)=>{const d=indexedDB.open("scraper61",1);d.onsuccess=()=>ok(d.result);d.onerror=()=>no(d.error);});
      try{return await new Promise((ok,no)=>{const tx=db.transaction("rows"),r=tx.objectStore("rows").get([92005,0]);tx.oncomplete=()=>ok(r.result?.data.SKU==="SKU-UPDATED");tx.onerror=()=>no(tx.error);});}finally{db.close();}});
   },changedRow);
   const previous=count;await page.bringToFront();
   await act("race-deny-old",b("file"),async()=>{await b("file").press("Enter");await b("refresh").waitFor();assert.equal(count,previous);assert.equal(await b("file").count(),0);},box.getByRole("alert"));
   await act("race-reload",b("refresh"),async()=>{await Promise.all([page.waitForNavigation({waitUntil:"domcontentloaded"}),b("refresh").press("Enter")]);await page.getByRole("heading",{name:"Synthetic source freshness",exact:true}).waitFor();await sum.waitFor();},sum);
   await openRace();
   await act("race-preview-new",b("preview"),async()=>{await b("preview").press("Enter");await box.getByText("SKU-UPDATED",{exact:true}).waitFor();},box.getByText("SKU-UPDATED",{exact:true}));
   const promise=page.waitForEvent("download");await act("race-file-new",b("file"),()=>b("file").press("Enter"),box.getByRole("status"));
   const dl=await promise;assert.equal(dl.suggestedFilename(),"hasat-recipient.csv");const ar=await fs.readFile(await dl.path());
   const wanted=Buffer.from(expected(prim.fields,Array.from({length:100},(_,i)=>i)).replace("SKU-0001","SKU-UPDATED"));assert.ok(ar.equals(wanted));assert.equal(count,previous+1);
   const raceCsv=v+"-fresh-source.csv";await fs.writeFile(path.join(out,raceCsv),ar);files.push(raceCsv);
   state.freshness={v,oldDownloads:0,newDownloads:1,sourceEdit:"second compiled Masa tab / existing grid editor",csv:raceCsv,sha256:sha(ar),primaryUnchanged:sha(JSON.stringify(await source(page)))===sha(JSON.stringify(before))};
   assert.ok(state.freshness.primaryUnchanged);await page.keyboard.press("Escape");monitor=false;
   assert.deepEqual(state.network,[]);assert.deepEqual(state.leaks,[]);
  }
  await Promise.all(captures);assert.deepEqual(state.leaks,[]);
  const movies=[[v+".webm",page],...(editor?[[v+"-editor.webm",editor]]:[])];await finishRecordings(ctx,movies,dir,out);ctx=null;for(const [movie] of movies){const decoded=Number(execFileSync("ffprobe",["-v","error","-count_frames","-select_streams","v:0","-show_entries","stream=nb_read_frames","-of","default=nk=1:nw=1",path.join(out,movie)],{encoding:"utf8"}).trim());assert.ok(decoded>8);state.videos.push({v,file:movie,decoded});files.push(movie);}await save();
 }
 state.files=await manifestFor(out,files);state.status="complete";await save();
}catch(error){state.failureAt=step;state.failure=String(error).slice(0,900);if(page&&!page.isClosed())try{await page.screenshot({path:path.join(out,"failure.png"),timeout:3000});state.failureFrame="failure.png";}catch{}await save();throw error;}
finally{await ctx?.close();await fs.rm(temp,{recursive:true,force:true});}
