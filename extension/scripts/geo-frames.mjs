import assert from "node:assert/strict";import fs from "node:fs/promises";import path from "node:path";import {tmpdir} from "node:os";import {createHash} from "node:crypto";import {execFileSync} from "node:child_process";import {chromium} from "playwright";
import {BASE,TREE,VIEWS,FOCUS,geometryFailures,LEGACY_RED} from "./geo-proof.mjs";import {dictionary} from "./ux-copy-metrics.mjs";import {paintInput,effectivePaint,assertReadable} from "./ux-wave2-visibility.mjs";import {finishRecordings,manifestFor} from "./frame-evidence.mjs";import {measureFilm,assertMovingFilm} from "./site-budget-visual.mjs";
const dir=process.cwd(),base=path.resolve(process.argv[2]),out=path.resolve(process.env.H07_EVIDENCE||"artifacts/geo-selection");const rev=(p,s)=>execFileSync("git",["-C",p,"rev-parse",s],{encoding:"utf8"}).trim(),sha=x=>createHash("sha256").update(x).digest("hex");assert.equal(rev(base,"HEAD"),BASE);assert.equal(rev(base,"HEAD^{tree}"),TREE);
await fs.mkdir(out,{recursive:true});execFileSync("python3",["extension/scripts/geo-oracle.py",out]);const files=["source.json","reference.csv","expected.json"],rows=JSON.parse(await fs.readFile(path.join(out,files[0]))),csv=await fs.readFile(path.join(out,files[1])),oracle=JSON.parse(await fs.readFile(path.join(out,files[2])));
const m={status:"incomplete",commit:rev(dir,"HEAD"),tree:rev(dir,"HEAD^{tree}"),base:BASE,baseTree:TREE,views:[],frames:[],actions:[],videos:[],exports:[],checks:[],baselineGeometryRed:[]};const save=()=>fs.writeFile(path.join(out,"manifest.json"),JSON.stringify(m,null,2));await save();const tmp=await fs.mkdtemp(path.join(tmpdir(),"hasat-h07-"));let ctx,p;
async function fixture(page,mode,id,rows){return page.evaluate(async({mode,id,rows})=>{
 const db=await new Promise((ok,no)=>{const r=indexedDB.open("scraper61",1);r.onupgradeneeded=()=>{r.result.createObjectStore("tables",{keyPath:"id",autoIncrement:true});r.result.createObjectStore("rows",{keyPath:["tableId","idx"]});};r.onerror=()=>no(r.error);r.onsuccess=()=>ok(r.result);});
 try{return await new Promise((ok,no)=>{const t=db.transaction(["tables","rows"],mode==="read"?"readonly":"readwrite"),a=t.objectStore("tables"),b=t.objectStore("rows");let read=null;
 if(mode==="seed"){a.put({id,name:"Geo fixture "+id,kind:"list",url:"",columns:Object.keys(rows[0]),createdAt:id,rowCount:rows.length,status:"completed"});rows.forEach((data,idx)=>b.put({tableId:id,idx,data}));}
 else if(mode==="change")b.put({tableId:id,idx:0,data:{...rows[0],name:"different"}});
 else read=[a.get(id),b.getAll(IDBKeyRange.bound([id,-Infinity],[id,Infinity]))];
 t.oncomplete=()=>ok(read?read.map(r=>r.result):null);t.onerror=()=>no(t.error);});}finally{db.close();}
 },{mode,id,rows});}
try{for(const v of VIEWS){const [lang,ws,theme]=v.split("-"),width=Number(ws),height=width===390?844:840,T=await dictionary(dir,lang);m.views.push(v);
 for(const [kind,project] of [["base",base],["candidate",dir]]){
 const ext=path.join(project,"extension/dist"),run=path.join(tmp,v+"-"+kind),video=path.join(run,"video");await fs.mkdir(video,{recursive:true});const unexpected=[],downloads=[];
 ctx=await chromium.launchPersistentContext(path.join(run,"profile"),{headless:true,chromiumSandbox:true,channel:"chromium",viewport:{width,height},recordVideo:{dir:video,size:{width,height}},args:["--host-resolver-rules=MAP * ~NOTFOUND","--disable-extensions-except="+ext,"--load-extension="+ext]});
 const canary="http://127.0.0.1:19778/h07-offline-check";await ctx.route(/^https?:/,r=>r.abort());await ctx.routeWebSocket(/.*/,w=>{unexpected.push("websocket");w.close();});
 const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent("serviceworker");await worker.evaluate(x=>chrome.storage.local.set(x),{lang,theme,autoPairOff:true});const home="chrome-extension://"+new URL(worker.url()).host+"/masa.html";p=await ctx.newPage();p.setDefaultTimeout(15000);
 await ctx.setOffline(true);await p.goto(home+"#/runs");const offline=await p.evaluate(()=>navigator.onLine===false);assert.ok(offline);const canaryDenied=await p.evaluate(async u=>{try{await fetch(u);return false;}catch{return true;}},canary);assert.ok(canaryDenied);
 await fixture(p,"seed",707,rows);if(v==="en-1280-light"&&kind==="candidate")await fixture(p,"seed",708,rows);
 await p.goto(home+"#/runs/panel/707");await p.getByRole("heading",{name:"Geo fixture 707"}).waitFor();await p.waitForFunction(x=>document.documentElement.lang===x.lang&&document.documentElement.dataset.theme===x.theme,{lang,theme});
 ctx.on("request",r=>{if(/^https?:/.test(r.url()))unexpected.push(new URL(r.url()).origin);});p.on("download",x=>downloads.push(x.suggestedFilename()));
 const before=sha(JSON.stringify(await fixture(p,"read",707,rows))),menu=p.locator("details.menu>summary"),btn=(k)=>p.getByRole("button",{name:T[k],exact:true}),title=p.locator("#geo-title"),box=p.locator(".geo-dialog"),map=box.locator("svg"),precision=box.locator("details>summary");let seq=0;
 function measure(el){const r=el.getBoundingClientRect();return {w:r.width,h:r.height,left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:innerWidth,height:innerHeight,overflow:document.scrollingElement.scrollWidth-innerWidth,focus:el===document.activeElement,hits:[.2,.5,.8].flatMap(y=>[.2,.5,.8].map(x=>el.contains(document.elementFromPoint(r.x+x*r.width,r.y+y*r.height))))};}
 async function shot(label,loc){
 await loc.waitFor();await loc.evaluate(e=>e.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"}));await p.mouse.move(0,0);await p.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
 const geometry=await loc.evaluate(measure);
 assert.ok(geometry.w&&geometry.h&&geometry.hits.every(Boolean)&&geometry.overflow<=2,JSON.stringify({label,geometry}));const paint=effectivePaint(await loc.evaluate(paintInput));assertReadable(paint);
 const file=v+"-"+kind+"-"+String(++seq).padStart(3,"0")+"-"+label+".png";const bytes=await p.screenshot({path:path.join(out,file),animations:"disabled"});assert.equal(bytes.readUInt32BE(16),width);assert.equal(bytes.readUInt32BE(20),height);const rec={v,kind,label,file,geometry,contrast:paint.ratio};
 const failures=geometryFailures(geometry,width,height);
 const known=kind==="base"&&LEGACY_RED.includes(file)&&failures.length===1&&failures[0]==="left";
 rec.geometryFailures=failures;rec.geometryOutcome=known?"known-baseline-red":failures.length?"fail":"pass";
 if(known)m.baselineGeometryRed.push(file);
 m.frames.push(rec);files.push(file);return file;}
 async function act(label,from,fn,to){const before=await shot(label+"-before",from);await fn();if(label==="preview"||label==="preview-again")await box.locator("#geo-count").waitFor();if(label==="edit")await map.waitFor();const after=await shot(label+"-after",to);m.actions.push({v,kind,label,before,after});if(kind==="candidate"&&FOCUS.includes(label))assert.ok(m.frames.at(-1).geometry.focus);await save();}
 await act("export-menu",menu,()=>menu.press("Enter"),btn(kind==="base"?"sample.open":"geo.open"));
 const popup=p.locator(".menu-list");const items=[];
 for(const item of await popup.locator("button").all()){
  items.push({text:await item.innerText(),geometry:await item.evaluate(measure),contrast:effectivePaint(await item.evaluate(paintInput)).ratio});
 }
 const dropdown={panel:await popup.evaluate(measure),items};


 let count=0;
 if(kind==="base")assert.equal(await btn("geo.open").count(),0);
 else{
 await act("open-area",btn("geo.open"),()=>btn("geo.open").press("Enter"),title);const expectedStats=T["geo.stats"].replace("{n}","50").replace("{m}","2").replace("{i}","2");await box.getByText(expectedStats,{exact:true}).waitFor();
 await act("mouse-corner",map,()=>map.click({position:{x:30,y:30}}),map);
 await act("keyboard-corner",map,async()=>{await map.press("Shift+ArrowRight");await map.press("Enter");},map);
 await act("undo",btn("geo.undo"),()=>btn("geo.undo").press("Enter"),map);
 await act("reset",btn("geo.reset"),()=>btn("geo.reset").press("Enter"),map);assert.equal(await map.locator("rect").count(),0);
 await act("coordinates",precision,()=>precision.press("Enter"),box.getByRole("textbox").first());
 let j=0;const pts=[[-2,-1],[2,-1],[2,1],[-2,1]];
 async function enter(x,y){const txt=box.getByRole("textbox");await txt.nth(0).fill(String(y));await txt.nth(1).fill(String(x));await btn("geo.add").press("Enter");}
 for(const [x,y] of pts)await act("corner-"+(++j),box.getByRole("textbox").first(),()=>enter(x,y),map);
 await act("preview",btn("geo.preview"),()=>btn("geo.preview").press("Enter"),title);assert.equal(await box.locator("#geo-count").innerText(),T["geo.result"].replace("{n}","34").replace("{b}","10"));
 const ids=()=>box.locator("tbody th").allTextContents(),edge=()=>box.locator("tbody tr").evaluateAll((rs,txt)=>rs.filter(r=>r.lastElementChild.textContent===txt).map(r=>Number(r.firstElementChild.textContent)),T["geo.edge"]),first=await ids(),firstEdge=await edge();
 await act("next",btn("recipient.next"),()=>btn("recipient.next").press("Enter"),box.locator("tbody th").first());assert.deepEqual([...first,...await ids()].map(Number),oracle.selected);assert.deepEqual([...firstEdge,...await edge()],oracle.boundary);count=34;
 await act("previous",btn("recipient.prev"),()=>btn("recipient.prev").press("Enter"),box.locator("tbody th").first());
 const pending=p.waitForEvent("download");await act("download",btn("geo.export"),async()=>{await btn("geo.export").press("Enter");await pending;},box.getByRole("status"));
 const downloaded=await pending;assert.equal(downloaded.suggestedFilename(),"hasat-area.csv");const byte=await fs.readFile(await downloaded.path());assert.deepEqual(byte,csv);const name=v+"-selected.csv";await fs.writeFile(path.join(out,name),byte);files.push(name);m.exports.push(name);
 await act("edit",btn("recipient.edit"),()=>btn("recipient.edit").press("Enter"),title);
 await act("preview-again",btn("geo.preview"),()=>btn("geo.preview").press("Enter"),title);
 await act("close",btn("common.cancel"),()=>btn("common.cancel").press("Enter"),menu);
 if(v==="en-1280-light"){
 await p.goto(home+"#/runs/panel/708");await p.getByRole("heading",{name:"Geo fixture 708"}).waitFor();await menu.press("Enter");await btn("geo.open").press("Enter");await precision.press("Enter");for(const [x,y] of pts)await enter(x,y);await btn("geo.preview").press("Enter");await box.locator("#geo-count").waitFor();await fixture(p,"change",708,rows);
 await act("stale-denial",btn("geo.export"),()=>btn("geo.export").press("Enter"),box.getByRole("alert"));assert.equal(await btn("geo.export").count(),0);assert.equal(downloads.length,1);m.stale={view:v,denied:true,extraDownloads:0};}
 }
 const after=sha(JSON.stringify(await fixture(p,"read",707,rows)));assert.equal(before,after);assert.deepEqual(unexpected,[]);m.checks.push({v,kind,rows:count,before,after,downloads,unexpected,offline,canaryDenied,menu:dropdown});
 await p.waitForTimeout(400);const name=v+"-"+kind+".webm";await finishRecordings(ctx,[[name,p]],video,out);ctx=null;p=null;const film=measureFilm(path.join(out,name),width,height);assertMovingFilm(film);m.videos.push({v,kind,file:name,...film});files.push(name);await save();
 }}
 m.files=await manifestFor(out,files);m.status="complete";await save();
}catch(err){m.error=String(err).slice(0,800);await save();throw err;}finally{await ctx?.close();await fs.rm(tmp,{recursive:true,force:true});}
