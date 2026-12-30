// Only the disposable real paired daemon may be contacted. No merchant or personal browser data.
import assert from "node:assert/strict";import fs from "node:fs/promises";import path from "node:path";import {tmpdir} from "node:os";import {execFileSync} from "node:child_process";import {chromium} from "playwright";
import {BASE,TREE,VIEWS,frameName} from "./stock-proof.mjs";import {DAY,name,product,seed,digest,reference} from "./stock-fixture.mjs";import {startFixtureService} from "./rehearsal-daemon.mjs";import {dictionary} from "./ux-copy-metrics.mjs";import {paintInput,effectivePaint,assertReadable} from "./ux-wave2-visibility.mjs";import {geometryFailures} from "./geo-proof.mjs";import {finishRecordings,manifestFor} from "./frame-evidence.mjs";import {measureFilm,assertMovingFilm} from "./site-budget-visual.mjs";
const repo=process.cwd(),baseline=path.resolve(process.argv[2]),out=path.resolve(process.env.H08_EVIDENCE||"artifacts/stock-history"),rev=(d,s)=>execFileSync("git",["-C",d,"rev-parse",s],{encoding:"utf8"}).trim();
assert.equal(rev(baseline,"HEAD"),BASE);assert.equal(rev(baseline,"HEAD^{tree}"),TREE);const first=Math.floor(Date.now()/DAY)*DAY-29*DAY,expected=reference(first),tmp=await fs.mkdtemp(path.join(tmpdir(),"h08-real-"));
const m={commit:rev(repo,"HEAD"),tree:rev(repo,"HEAD^{tree}"),status:"incomplete",base:BASE,baseTree:TREE,first,views:[],checks:[],actions:[],frames:[],videos:[]};const files=[],save=()=>fs.writeFile(path.join(out,"manifest.json"),JSON.stringify(m,null,2));await fs.mkdir(out,{recursive:true});await save();let d,ctx;
function measure(el){const r=el.getBoundingClientRect();return {w:r.width,h:r.height,left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:innerWidth,height:innerHeight,overflow:document.scrollingElement.scrollWidth-innerWidth,focus:el===document.activeElement,hits:[.2,.5,.8].flatMap(y=>[.2,.5,.8].map(x=>el.contains(document.elementFromPoint(r.x+x*r.width,r.y+y*r.height))))};}
try{for(const v of VIEWS){const [lang,ws,theme]=v.split("-"),width=Number(ws),height=width===390?844:840,T=await dictionary(repo,lang);m.views.push(v);
 for(const [kind,project] of [["base",baseline],["candidate",repo]]){
 assert.equal(Math.floor(Date.now()/DAY)*DAY-29*DAY,first,"UTC midnight crossed; rerun");
 const run=path.join(tmp,v+"-"+kind),home=path.join(run,"home"),videos=path.join(run,"video"),ext=path.join(project,"extension/dist");
 await fs.mkdir(videos,{recursive:true});d=await startFixtureService(home,project);await seed(d,home,first);const origin=d.origin,before=digest(home),unexpected=[],responses=[];
 ctx=await chromium.launchPersistentContext(path.join(run,"profile"),{headless:true,chromiumSandbox:true,channel:"chromium",viewport:{width,height},recordVideo:{dir:videos,size:{width,height}},args:["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1","--disable-extensions-except="+ext,"--load-extension="+ext]});
 const canary="http://127.0.0.1:19779/h08-blocked";let canaryCount=0;await ctx.route(/^https?:/,r=>{const u=new URL(r.request().url());if(u.href===canary){canaryCount++;return r.abort();}if(u.origin===origin)return r.continue();unexpected.push(u.origin);return r.abort();});
 await ctx.routeWebSocket(/.*/,s=>{if(new URL(s.url()).host===new URL(origin).host)return s.connectToServer();unexpected.push(new URL(s.url()).origin);s.close()});
 const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent("serviceworker");await worker.evaluate(x=>chrome.storage.local.set(x),{theme,lang,autoPairOff:true,daemonToken:d.token,daemonPort:d.port,instance:"chrome"});
 const p=await ctx.newPage();p.setDefaultTimeout(15000);p.on("response",r=>{if(r.url()===origin+"/api/stock_history")responses.push(r);});
 await p.goto("chrome-extension://"+new URL(worker.url()).host+"/masa.html#/recipes");await p.waitForFunction(x=>document.documentElement.lang===x.lang&&document.documentElement.dataset.theme===x.theme,{theme,lang});
 const canaryDenied=await p.evaluate(async u=>{try{await fetch(u);return false}catch{return true}},canary);assert.ok(canaryDenied);assert.equal(canaryCount,1);
 const check={v,kind,before,canaryDenied,unexpected},link=p.getByRole("link",{name,exact:true}),rh=p.getByRole("heading",{name,exact:true}),open=p.locator("#open-stock"),select=p.locator("#stock-product"),h=p.locator("#stock-title"),gap=p.locator("#stock-day-26"),btn=k=>p.getByRole("button",{name:T["stock."+k],exact:true});
 let n=0;async function frame(label,edge,loc){
 await loc.waitFor();await loc.evaluate(el=>el.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"}));await p.mouse.move(0,0);await p.evaluate(async()=>{await document.fonts.ready;await new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok)))});
 const geometry=await loc.evaluate(measure);assert.deepEqual(geometryFailures(geometry,width,height),[],label);assert.deepEqual(geometry.hits,Array(9).fill(true),label);
 const paint=effectivePaint(await loc.evaluate(paintInput));assertReadable(paint);if(kind==="candidate"&&edge==="after"&&label!=="open-recipe")assert.equal(geometry.focus,true,label+" focus");
 const file=frameName(v,kind,++n,label,edge),b=await p.screenshot({path:path.join(out,file),animations:"disabled"});assert.equal(b.readUInt32BE(16),width);assert.equal(b.readUInt32BE(20),height);files.push(file);m.frames.push({v,kind,label,edge,file,geometry,contrast:paint.ratio});return file;
 }
 async function action(label,from,fn,to){const before=await frame(label,"before",from);await fn();const after=await frame(label,"after",to);m.actions.push({v,kind,label,before,after});await save();}
 await action("open-recipe",link,()=>link.press("Enter"),rh);
 if(kind==="base"){assert.equal(await open.count(),0);check.absent=true;}else{
 await action("open-history",open,async()=>{await open.press("Enter");await select.waitFor()},h);assert.equal(await btn("timeline").isEnabled(),false);
 await action("select-product",select,async()=>{await select.focus();await select.selectOption({label:product});assert.equal(await btn("timeline").isEnabled(),true)},select);
 await action("open-timeline",btn("timeline"),async()=>{await btn("timeline").press("Enter");await p.locator("#stock-day-29").waitFor()},h);
 const ds=await p.locator("[data-stock-day]").evaluateAll(es=>es.map(e=>({state:e.getAttribute("data-state"),date:e.getAttribute("aria-label").split(" · ")[0],visible:e.textContent.trim(),accessible:e.getAttribute("aria-label")})));check.uiDays=ds.map(({date,state})=>({date,state}));assert.deepEqual(check.uiDays,expected);
 ds.forEach((x,i)=>{assert.equal(x.accessible,x.date+" · "+T["stock."+x.state]);assert.equal(x.visible,x.date.slice(-2)+" "+(i<16?"✓":i<25?"−":"?"))});
 assert.equal(responses.length,2);const live=await responses[1].json();check.requests=responses.length;check.apiDays=live.days.map(({state,date})=>({date,state}));assert.deepEqual(check.apiDays,expected);assert.deepEqual(live.summary,{in:16,out:9,unknown:5,observed:25});check.counts=live.summary;
 await action("inspect-unknown",gap,()=>gap.press("Enter"),h);assert.equal(await p.locator("#stock-detail").innerText(),expected[26].date+" · "+T["stock.unknown"]);assert.equal(await p.locator("#stock-reason").innerText(),T["stock.no-run"]);check.unknownReason=live.days[26].reason;
 await action("show-summary",btn("summary"),()=>btn("summary").press("Enter"),h);assert.equal(await p.locator("#stock-totals").innerText(),T["stock.totals"].replace("{i}","16").replace("{o}","9").replace("{u}","5"));assert.equal(await p.locator("#stock-ratio").innerText(),T["stock.rate"].replace("{p}","64").replace("{n}","25"));check.rate=64;
 await action("return-timeline",btn("timeline"),()=>btn("timeline").press("Enter"),gap);await action("close",btn("close"),()=>btn("close").press("Enter"),open);
 }
 assert.deepEqual(unexpected,[]);check.after=digest(home);assert.equal(before,check.after);m.checks.push(check);
 await p.waitForTimeout(420);const file=v+"-"+kind+".webm";await finishRecordings(ctx,[[file,p]],videos,out);ctx=null;const film=measureFilm(path.join(out,file),width,height);assertMovingFilm(film);m.videos.push({v,kind,file,...film});files.push(file);await d.close();d=null;await save();
 }}m.files=await manifestFor(out,files);m.status="complete";await save();
}catch(e){m.error=String(e).slice(0,800);await save();throw e;}finally{await ctx?.close();await d?.close();await fs.rm(tmp,{recursive:true,force:true})}
