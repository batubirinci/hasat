// Product controls only. The browser gets a fresh synthetic-only profile and an actual paired disposable daemon.
// Each interaction is recorded before and after; no fetch, status, clock, or UI return is substituted.
import assert from "node:assert/strict";import fs from "node:fs/promises";import path from "node:path";import {tmpdir} from "node:os";import {execFileSync} from "node:child_process";
import {chromium} from "playwright";import {budgetFixture,seedRecipes,until} from "./site-budget-fixture.mjs";import {startFixtureService} from "./rehearsal-daemon.mjs";
import {dictionary} from "./ux-copy-metrics.mjs";
import {measureBudgetTarget,assertBudgetGeometry,measureFilm,assertMovingFilm} from "./site-budget-visual.mjs";import {finishRecordings,manifestFor} from "./frame-evidence.mjs";
const repo=process.cwd(),baseline=path.resolve(process.argv[2]),out=path.resolve(process.env.H05_EVIDENCE||"artifacts/site-budget");
const rev=(dir,arg)=>execFileSync("git",["-C",dir,"rev-parse",arg],{encoding:"utf8"}).trim();
assert.equal(rev(baseline,"HEAD^{tree}"),"b6dda498141daf404a534118eb84d4a197211afb");
const root=await fs.mkdtemp(path.join(tmpdir(),"h05-frames-"));await fs.mkdir(out,{recursive:true});
const m={status:"incomplete",tree:rev(repo,"HEAD^{tree}"),commit:rev(repo,"HEAD"),baseline:rev(baseline,"HEAD"),views:[],actions:[],frames:[],videos:[],wire:[],unexpected:[],focusChecks:[]};
const save=()=>fs.writeFile(path.join(out,"frames.json"),JSON.stringify(m,null,2));await save();
let ctx,p,d,f;const files=[];
try{
 for(const lang of ["tr","en"])for(const [width,height] of [[390,844],[1280,840]])for(const theme of ["dark","light"]){
  const key=[lang,width,theme].join("-");m.views.push(key);const T=await dictionary(repo,lang);
  f=await budgetFixture();const beforeHome=path.join(root,key+"-before"),home=path.join(root,key+"-home");
  let part="",n=0,videoDir="",connectOrigin="",state="";
  async function browser(dir,label){
   const ext=path.join(dir,"extension/dist");part=label;videoDir=path.join(root,key+"-"+label+"-video");await fs.mkdir(videoDir);
   connectOrigin=d.origin;ctx=await chromium.launchPersistentContext("",{channel:"chromium",headless:true,chromiumSandbox:true,viewport:{width,height},recordVideo:{dir:videoDir,size:{width,height}},args:["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1","--disable-extensions-except="+ext,"--load-extension="+ext]});
   await ctx.route(/^https?:\/\//,route=>{if(new URL(route.request().url()).origin===connectOrigin)return route.continue();m.unexpected.push(new URL(route.request().url()).origin);return route.abort();});
   await ctx.routeWebSocket(/.*/,ws=>{if(new URL(ws.url()).host===new URL(connectOrigin).host)return ws.connectToServer();m.unexpected.push(new URL(ws.url()).origin);ws.close();});
   const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent("serviceworker");await worker.evaluate(s=>chrome.storage.local.set(s),{theme,lang,autoPairOff:true,daemonToken:d.token,daemonPort:d.port,instance:"chrome"});
   p=await ctx.newPage();await p.goto("chrome-extension://"+new URL(worker.url()).host+"/masa.html#/recipes");await p.waitForFunction(s=>document.documentElement.dataset.theme===s.theme&&document.documentElement.lang===s.lang,{theme,lang});
   await p.getByRole("link",{name:"Alpha",exact:true}).waitFor();
  }
  async function finish(){const file=key+"-"+part+".webm";await finishRecordings(ctx,[[file,p]],videoDir,out);ctx=null;p=null;
   const measured=measureFilm(path.join(out,file),width,height);assertMovingFilm(measured);files.push(file);m.videos.push({view:key,part,file,...measured});}
  async function frame(label,loc){
   state=label;await loc.waitFor();await loc.evaluate(e=>e.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"}));await p.mouse.move(0,0);await p.evaluate(async()=>{await document.fonts.ready;await new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok)));});
   const file=key+"-"+String(++n).padStart(3,"0")+"-"+label+".png";const b=await p.screenshot({path:path.join(out,file),animations:"disabled"});
   assert.equal(b.readUInt32BE(16),width);assert.equal(b.readUInt32BE(20),height);const geometry=await loc.evaluate(e=>{const r=e.getBoundingClientRect(),inside=e.closest("#site-budget");return {x:r.x,y:r.y,w:r.width,h:r.height,inside:!!inside,viewport:innerWidth,scrollWidth:inside?.scrollWidth,clientWidth:inside?.clientWidth,focus:document.activeElement?.id||document.activeElement?.tagName,text:(e.textContent||e.getAttribute("aria-label")||"").trim().slice(0,140)};});
   assert.ok(geometry.w>0&&geometry.h>0,"invisible target: "+label);
   if(geometry.inside)assert.ok((geometry.scrollWidth??0)<=(geometry.clientWidth??0)+2,"feature overflows: "+label);
   const visibility=await loc.evaluate(measureBudgetTarget),readability=assertBudgetGeometry(visibility);
   files.push(file);m.frames.push({view:key,file,label,geometry,visibility,readability});return file;
  }
  async function ready(loc){await loc.waitFor();await until(()=>loc.isEnabled(),"enabled action");}
  async function focused(label,loc){const focused=await loc.evaluate(e=>e===document.activeElement);assert.equal(focused,true,label+" focus lost");m.focusChecks.push({view:key,label,focused});}
  async function act(name,from,action,to){await ready(from);const before=await frame(name+"-before",from);await action();const after=await frame(name+"-after",to());m.actions.push({view:key,name,before,after});await save();}
  const button=key=>p.getByRole("button",{name:T["traffic."+key],exact:true}),head=()=>p.locator("#site-budget-title"),limit=()=>p.getByLabel(T["traffic.quota"],{exact:true});
  const policy=()=>p.getByRole("region",{name:"127.0.0.1",exact:true}),check=name=>p.getByRole("checkbox",{name,exact:true}),status=()=>p.getByRole("status").filter({hasText:lang==="tr"?/iş bekliyor/:/waiting/});
  const open=async(label)=>{await act("open",button("title"),()=>button("title").press("Enter"),head);await focused(label,head());};
  d=await startFixtureService(beforeHome,baseline);await seedRecipes(d.api,f);await browser(baseline,"base");assert.equal(await p.locator("#open-site-budget").count(),0);
  await frame("unmodified-main-no-budget",p.getByRole("link",{name:"Alpha",exact:true}));
  // The legacy recording must contain real motion too. Read, do not run, a recipe on unmodified main.
  await p.getByRole("link",{name:"Alpha",exact:true}).press("Enter");
  await frame("legacy-recipe-detail-readonly",p.getByRole("heading",{name:"Alpha",exact:true}));
  await p.goBack();await p.getByRole("link",{name:"Alpha",exact:true}).waitFor();await p.waitForTimeout(350);await finish();await d.close();
  d=await startFixtureService(home,repo);await seedRecipes(d.api,f);await browser(repo,"candidate");await open("open-candidate");
  assert.equal(await p.locator("#budget-mode-limit").innerText(),T["traffic.modes"]);
  await frame("visible-mode-warning",p.locator("#budget-mode-limit"));
  await act("enter-host",p.getByLabel(T["traffic.host"],{exact:true}),()=>p.getByLabel(T["traffic.host"],{exact:true}).fill("127.0.0.1"),()=>limit());
  assert.equal(await p.getByLabel(T["traffic.host"],{exact:true}).inputValue(),"127.0.0.1");assert.equal(await limit().inputValue(),"100");await act("save",button("save"),()=>button("save").press("Enter"),policy);
  await ready(check("Alpha"));assert.equal(await button("start").isDisabled(),true);await frame("disabled-unselected-launch",button("start"));
  for(const name of ["Alpha","Bravo","Charlie"]){await act("choose-"+name,check(name),()=>check(name).press("Space"),()=>check(name));assert.ok(await check(name).isChecked());await focused("choose-"+name,check(name));}
  await act("launch",button("start"),()=>button("start").press("Enter"),status);
  await until(async()=>f.requests.filter(x=>x.host==="127.0.0.1").length===100,"100 emitted");
  assert.equal(new Set(f.requests.filter(x=>x.path!=="/robots.txt").map(x=>x.path.split("/")[1])).size,3);
  await frame("waiting-policy",policy());
  const why=policy().getByText(T["traffic.why"],{exact:true});
  await act("explain",why,()=>why.press("Enter"),()=>policy().getByText(lang==="tr"?/En erken yeni istek/:/Earliest new request/));
  const cancel=policy().getByRole("button",{name:lang==="tr"?/^İptal et:/:/^Cancel:/}).first();
  await act("cancel",cancel,()=>cancel.press("Enter"),()=>p.getByText(T["traffic.cancelled"],{exact:true}));await focused("cancel",head());await p.waitForTimeout(350);await finish();await d.close();
  d=await startFixtureService(home,repo);await browser(repo,"restart");await open("open-restart");
  assert.equal((await d.api("site_budget_status")).policies[0].used,100);await frame("persisted-after-restart",policy());
  await act("choose-again",check("Alpha"),()=>check("Alpha").press("Space"),()=>check("Alpha"));await focused("choose-again",check("Alpha"));assert.ok(await check("Alpha").isChecked());
  await act("restart-wait",button("start"),()=>button("start").press("Enter"),status);
  await act("other-recipe",check("Delta"),()=>check("Delta").press("Space"),()=>check("Delta"));await focused("choose-other",check("Delta"));assert.ok(await check("Delta").isChecked());
  await act("other-origin",button("start"),async()=>{await button("start").press("Enter");await until(async()=>f.requests.filter(r=>r.host==="localhost").length===2,"independent permitted site");},status);
  const ret=p.locator("#site-budget").getByRole("button",{name:T["nav.recipes"],exact:true});
  await act("return",ret,()=>ret.press("Enter"),()=>button("title"));
  await focused("return",button("title"));
  assert.equal(f.requests.filter(r=>r.host==="127.0.0.1").length,100);m.wire.push({view:key,requests:f.requests.slice()});
  await p.waitForTimeout(350);await finish();await d.close();d=null;await f.close();f=null;await save();
 }
 assert.deepEqual(m.unexpected,[]);m.files=await manifestFor(out,files);m.status="complete";await save();
}catch(e){m.failure=String(e).slice(0,900);if(p&&!p.isClosed())await p.screenshot({path:path.join(out,"failure.png"),timeout:3000}).catch(()=>{});await save();throw e;}
finally{await ctx?.close();await d?.close();await f?.close();await fs.rm(root,{recursive:true,force:true});}
