// Genuine Hasat MV3 before/after; no mock Chrome APIs or personal profiles.
import assert from "node:assert/strict";
import {createServer} from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import {tmpdir} from "node:os";
import {execFileSync} from "node:child_process";
import {chromium} from "playwright";
import {finishRecordings,manifestFor} from "./frame-evidence.mjs";
import {words,dictionary,verifyDictionaries,measureText,assertTextGeometry,compare} from "./ux-copy-metrics.mjs";
const c=JSON.parse(await fs.readFile(new URL("./ux-copy-contract.json",import.meta.url),"utf8"));
const before=path.resolve(process.env.UX_BASELINE_CHECKOUT||"missing-ux-baseline");
const after=path.resolve(".");
assert.notEqual(before,after);const sha=p=>execFileSync("git",["-C",p,"rev-parse","HEAD"],{encoding:"utf8"}).trim();
assert.equal(sha(before),c.base,"wrong immutable before checkout");
const out=path.resolve(process.env.UX_FRAME_DIR||"artifacts/ux-copy");
await fs.mkdir(out,{recursive:true});
const manifestPath=path.join(out,"manifest.json");
const state={status:"incomplete",before:sha(before),after:sha(after),scope:"real MV3; isolated synthetic loopback only",frames:[],steps:[],recordings:[],actions:[]};
const save=async()=>fs.writeFile(manifestPath,JSON.stringify(state,null,2));
await save();
const dict={};
for(const lang of ["tr","en"]){
 const a=await dictionary(before,lang),b=await dictionary(after,lang);dict[lang]=b;verifyDictionaries(c,a,b,lang);
}
const content='<!doctype html><meta charset=utf-8><title>Seramik kataloğu</title><h1>Seramik kataloğu</h1><table><thead><tr><th>Current price</th><th>Old price</th><th>Member price</th><th>Other</th></tr></thead><tbody>'+Array.from({length:10},(_,i)=>
 '<tr><td>'+(21+i)+' TL</td><td>'+(41+i)+' TL</td><td>'+(11+i)+' TL</td><td>Unlabelled '+(i+1)+'</td></tr>').join("")+"</tbody></table>";
const server=createServer((req,res)=>{if(req.url!=="/catalog"){res.writeHead(404);return res.end()}res.writeHead(200,{"Content-Type":"text/html;charset=utf-8"});res.end(content)});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));const url="http://127.0.0.1:"+server.address().port+"/catalog";
let ctx,active,work;
try{
 for(const [rev,repo] of [["before",before],["after",after]])for(const lang of ["tr","en"])for(const v of c.viewports){
  const ext=path.join(repo,"extension/dist"),pkg=JSON.parse(await fs.readFile(path.join(ext,"manifest.json"),"utf8"));assert.equal(pkg.manifest_version,3);
  const prefix=rev+"-"+lang+"-"+v.width+"-"+v.theme,videoFile=prefix+"-actions.webm",T=k=>dict[lang][k];
  work=await fs.mkdtemp(path.join(tmpdir(),"hasat-ux-copy-"));
  active=null;
  ctx=await chromium.launchPersistentContext("",{channel:"chromium",headless:true,chromiumSandbox:true,recordVideo:{dir:work,size:{width:v.width,height:v.height}},args:["--disable-extensions-except="+ext,"--load-extension="+ext]});
  // No real website, signed-in session, production data, or data upload.
  await ctx.route(/^https?:\/\//,route=>new URL(route.request().url()).origin===new URL(url).origin?route.continue():route.abort());
  const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent("serviceworker",{timeout:30000});
  const fixture=await ctx.newPage();await fixture.goto(url);assert.equal(await fixture.locator("tbody tr").count(),10);
  await worker.evaluate(o=>chrome.storage.local.set(o),{lang,theme:v.theme});
  const [page]=await Promise.all([ctx.waitForEvent("page"),worker.evaluate(()=>chrome.tabs.create({active:false,url:chrome.runtime.getURL("sidepanel.html")}))]);active=page;
  await page.setViewportSize({width:v.width,height:v.height});
  await worker.evaluate(async u=>{const f=(await chrome.tabs.query({})).find(t=>t.url===u);if(!f)throw Error("Fixture not found");await chrome.tabs.update(f.id,{active:true})},url);
  const record=async(action,detail)=>{state.actions.push({rev,lang,width:v.width,theme:v.theme,action,detail,status:"pass"});await save()};
  const frame=async(label,type)=>{
   const f=prefix+"-"+label+".png";assert.ok(!state.frames.some(x=>x.file===f),"duplicate frame");
   const bytes=await page.screenshot({path:path.join(out,f),animations:"disabled"});
   assert.ok(bytes.subarray(0,8).equals(Buffer.from("89504e470d0a1a0a","hex"))&&bytes.readUInt32BE(16)===v.width&&bytes.readUInt32BE(20)===v.height,"invalid actual viewport PNG");
   state.frames.push({file:f,type,rev,lang,width:v.width,theme:v.theme});await save();return f;
  };
  const top=async()=>page.evaluate(()=>window.scrollTo(0,0));
  const checkedText=async(loc,{strict=true}={})=>{
   await loc.waitFor({state:"visible",timeout:15000});assert.equal(await loc.count(),1);
   await loc.evaluate(el=>el.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"}));
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   const g=await loc.evaluate(measureText);
   try {return {g,lines:assertTextGeometry(g),geometryOk:true}}
   catch(e){if(strict)throw e;return {g,lines:0,geometryOk:false}}
  };
  // Primary frame = normal top viewport. For every helper, additional real scroll-aligned
  // frame plus exact text-range hit tests; no reliance on screenshot cropping or OCR.
  const measure=async(stage)=>{
   await page.evaluate(()=>document.fonts.ready);
   await top();const primary=await frame(stage,"primary"),helpers=[];
   for(const item of c.items.filter(x=>x.screen===stage&&x.locale===lang)){
    const expected=item[rev],loc=page.getByText(expected,{exact:true}),{g,lines,geometryOk}=await checkedText(loc);assert.equal(g.text,expected);
    const detailFrame=await frame(stage+"-detail-"+item.key,"detail");
    helpers.push({key:item.key,text:g.text,words:words(g.text),lines,geometryOk,geometry:g,detailFrame});
   }
   await top();state.steps.push({rev,lang,...v,stage,primary,helpers,video:videoFile,checksOk:true});await save();
  };
  const but=k=>page.getByRole("button",{name:T(k),exact:true});
  const quick=but("page.go.list");await quick.waitFor({state:"visible",timeout:15000});
  assert.ok((await page.locator(".offer").innerText()).includes("10"));
  assert.equal(await page.getByRole("navigation",{name:T("home.tools")}).getByRole("button").count(),7);
  assert.ok(await quick.isEnabled());await checkedText(quick);
  await record("home-recognized","10 list items; seven tools; extract CTA accessible and visible");
  await measure("02-home");
  await quick.click();
  const start=but("run.start"),radios=page.locator('input[name="paging"]');await radios.first().waitFor();
  await page.locator(".preview td",{hasText:"21 TL"}).first().waitFor();assert.ok((await page.locator(".preview").innerText()).includes("41 TL"));
  assert.equal(await radios.count(),4);assert.ok(await radios.first().isChecked());assert.ok(await start.isEnabled());
  await checkedText(start);await record("preview","four methods, default single page, start enabled, correct first current and old prices");
  await measure("03-preview");
  // Move and restore actual column order using keyboard; no synthetic component events.
  const chips=page.locator(".preview .chip[draggable=true]"),order=await chips.allTextContents();assert.ok(order.length>=2);
  await chips.first().focus();assert.ok(await chips.first().evaluate(e=>e===document.activeElement));
  await chips.first().press("ArrowRight");
  const swapped=[order[1],order[0],...order.slice(2)];
  await page.waitForFunction(a=>JSON.stringify([...document.querySelectorAll(".preview .chip[draggable=true]")].map(x=>x.textContent))===JSON.stringify(a),swapped);
  await frame("keyboard-reordered","action");
  await chips.nth(1).press("ArrowLeft");await page.waitForFunction(a=>JSON.stringify([...document.querySelectorAll(".preview .chip[draggable=true]")].map(x=>x.textContent))===JSON.stringify(a),order);
  await record("keyboard","actual arrow keys reordered and restored source columns");
  // A next-page or load-more option cannot run until its page button is selected.
  for(const i of [2,3]){
   await radios.nth(i).check();assert.ok(await start.isDisabled());await but("list.pickNext").waitFor();
  }
  await radios.first().check();assert.ok(await start.isEnabled());
  await record("pagination","next/link selection still required, restored default");
  // Real attempted add to synthetic configuration; guard must block before any action executes.
  const input=page.locator("[data-preaction-css]");await input.fill("Delete");await page.locator("[data-preaction-add]").click();
  const warning=page.getByText(T("preActions.destructiveBlocked"),{exact:true});await checkedText(warning);assert.equal(await page.locator("[data-remove-preaction]").count(),0);
  await frame("destructive-guard","action");await input.fill("");await warning.waitFor({state:"detached"});
  await record("destructive-guard","unchanged exact blocked message; zero queued actions");
  await start.click();await page.locator(".outcome h3").waitFor();
  assert.equal(await page.locator(".outcome h3").innerText(),T("status.completed"));
  assert.equal(await page.locator(".stats .stat b").first().innerText(),"10");
  for(const key of ["run.openInMasa","recipe.make","run.again","run.done"]){await checkedText(but(key));assert.ok(await but(key).isEnabled())}
  await checkedText(page.getByRole("button",{name:"CSV",exact:true}));
  await page.getByRole("heading",{name:T("run.firstRows"),exact:true}).waitFor();
  await record("result","10 captured rows, completed, Masa/recipe/CSV/settings/done accessible and enabled");
  await measure("04-run");
  const names=await finishRecordings(ctx,[[videoFile,page]],work,out);ctx=null;active=null;
  assert.deepEqual(names,[videoFile]);
  const probe=JSON.parse(execFileSync("ffprobe",["-v","error","-select_streams","v:0","-count_frames","-show_entries","stream=codec_name,width,height,nb_read_frames","-of","json",path.join(out,videoFile)],{encoding:"utf8"}));
  assert.ok(probe.streams.length===1&&Number(probe.streams[0].nb_read_frames)>1&&probe.streams[0].width===v.width&&probe.streams[0].height===v.height,"undecodable or empty action recording");
  state.actions.push({action:"video-decoded",file:videoFile,...probe.streams[0],status:"pass"});state.recordings.push(...names);await fs.rm(work,{recursive:true,force:true});work=null;await save();
 }
 const primary=state.frames.filter(x=>x.type==="primary");assert.equal(primary.length,2*c.gate.primaryFramesPerRevision);
 state.comparison=compare(c,state.steps,state.recordings);
 const required=[...state.frames.map(x=>x.file),...state.recordings];
 assert.equal(new Set(required).size,required.length);
 assert.deepEqual(new Set(state.steps.flatMap(x=>[x.primary,...x.helpers.map(h=>h.detailFrame)])),new Set(state.frames.filter(x=>["primary","detail"].includes(x.type)).map(x=>x.file)));
 for(const s of state.steps)assert.ok(state.recordings.includes(s.video),"missing state recording");
 state.files=await manifestFor(out,required);
 assert.equal(state.files.length,required.length);
 state.status="complete";await save();
 console.log(JSON.stringify(state.comparison,null,2));
 console.log("PASS:",primary.length,"real primary frames;",state.recordings.length,"real recordings;",state.frames.length-primary.length,"real detail/action frames");
}catch(e){
 state.error=String(e);if(active)await active.screenshot({path:path.join(out,"failed-action.png")}).catch(()=>{});throw e;
}finally{
 if(ctx)await ctx.close().catch(()=>{});
 if(work)await fs.rm(work,{recursive:true,force:true});
 await new Promise(done=>server.close(done));await save();
}
