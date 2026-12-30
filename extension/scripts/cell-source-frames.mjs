// Real unpacked Hasat extension, fresh profile, local synthetic fixture; no personal browser or external catalog.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import { finishRecordings, manifestFor } from "./frame-evidence.mjs";
import { measureInspectorGeometry, assertInspectorGeometry } from "./inspector-geometry.mjs";
const out=path.resolve(process.env.FRAME_DIR || "artifacts/cell-source");
const ext=path.resolve("extension/dist"),records=[], t0=performance.now();
await mkdir(out,{recursive:true});
// In a reused local output directory, never let an earlier success manifest attest to this run.
await writeFile(path.join(out,"manifest.json"),JSON.stringify({status:"incomplete",actionFrames:0},null,2));
const html='<meta charset=utf-8><title>Seramik kataloğu</title><h1>Seramik kataloğu</h1><table><thead><tr><th>Current price</th><th>Old price</th><th>Member price</th><th>Other</th></tr></thead><tbody>'+Array.from({length:10},(_,i)=>
 '<tr><td>'+(21+i)+' TL</td><td>'+(41+i)+' TL</td><td>'+(11+i)+' TL</td><td>Unlabelled '+(i+1)+'</td></tr>').join("")+"</tbody></table>";
const server=createServer((req,res)=>{if(req.url!=="/catalog"){res.writeHead(404);return res.end()} res.writeHead(200,{"Content-Type":"text/html;charset=utf-8"});res.end(html)});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const url="http://127.0.0.1:"+server.address().port+"/catalog";
let context, active, panelForVideo, masaForVideo, failure; const movies=await mkdtemp(path.join(tmpdir(),"hasat-h01-video-"));
const log=async()=>writeFile(path.join(out,"actions.json"),JSON.stringify({scope:"real unpacked MV3; synthetic loopback catalog only",records},null,2));
async function frame(page,mode,name,assertion,check){
 const geometry=await check();
 const file=mode+"-"+String(records.length+1).padStart(2,"0")+"-"+name+".png";
 await page.screenshot({path:path.join(out,file),animations:"disabled"});
 records.push({mode,action:name,assertion,status:"pass",elapsedMs:Math.round(performance.now()-t0),timestamp:new Date().toISOString(),file,...(geometry?{geometry}:{})});await log();
}
const visible=async loc=>{await loc.waitFor({state:"visible",timeout:10000});assert.ok(await loc.isVisible())};
// DOM visibility alone is not enough: the 960px shell previously cut every mobile source label out of the screenshot.
async function inspectorOnscreen(section,hasSource,mobile){
 const geometry=await section.evaluate(measureInspectorGeometry,hasSource);
 assertInspectorGeometry(geometry,mobile);
 return geometry;
}
// Native Chromium self-check, not an application action frame: prove generated
// quotes pass and a partially covered real amount (even with its center clear)
// or an amount outside the viewport is rejected by the exact same verifier.
async function verifyGeometryContract(context){
 const probe=await context.newPage();
 try{
  await probe.setViewportSize({width:360,height:260});
  await probe.setContent('<meta charset="utf-8"><style>body{font:16px Arial;margin:16px}section{border:1px solid #444;padding:10px}p{margin:4px 0}.tbl{margin-top:8px;width:250px;overflow:auto}.tbl div{width:600px}q::before{content:open-quote}q::after{content:close-quote}</style><section><strong>Kaynak</strong> <span class="muted">Satır 1</span><p><b data-source-label>Current price</b> · <q data-source-quote>21 TL</q></p><button>Kapat</button></section><div class="tbl"><div>Wide table</div></div>');
  const section=probe.locator("section"), quote=probe.locator("q");
  const pseudo=await quote.evaluate(q=>[getComputedStyle(q,"::before").content,getComputedStyle(q,"::after").content]);
  assert.ok(pseudo.every(v=>v!=="none"&&v!=="normal"&&v!==""),"generated quote glyphs missing");
  const clear=await inspectorOnscreen(section,true,true);
  const amount=clear.nodes.find(n=>n.selector==="[data-source-quote]").texts[0].rects[0];
  await probe.evaluate(r=>{
   const cover=document.createElement("div");cover.id="amount-cover";
   Object.assign(cover.style,{position:"fixed",zIndex:"9999",background:"black",left:r.left+"px",top:r.top+"px",width:r.width*.34+"px",height:r.height+"px"});
   document.body.append(cover);
  },amount);
  const covered=await section.evaluate(measureInspectorGeometry,true);
  const realSamples=covered.nodes.find(n=>n.selector==="[data-source-quote]").texts[0].rects[0].uncovered;
  assert.equal(realSamples[4],true,"test must leave center of amount unobstructed");
  assert.ok(realSamples.includes(false),"test must actually occlude part of the amount");
  assert.throws(()=>assertInspectorGeometry(covered,true),/clipped or occluded/);
  await probe.locator("#amount-cover").evaluate(el=>el.remove());
  await quote.evaluate(el=>{el.style.position="relative";el.style.left="360px"});
  const clipped=await section.evaluate(measureInspectorGeometry,true);
  assert.throws(()=>assertInspectorGeometry(clipped,true),/clipped or occluded/);
  await writeFile(path.join(out,"geometry-contract.json"),JSON.stringify({status:"pass",scope:"native Chromium verifier fixture, separate from the 22 real extension actions",pseudo,clear,covered,clipped},null,2));
 }finally{await probe.close()}
}


try {
 context=await chromium.launchPersistentContext("",{channel:"chromium",headless:true,chromiumSandbox:true,recordVideo:{dir:movies,size:{width:1280,height:850}},args:["--disable-extensions-except="+ext,"--load-extension="+ext]});
 const worker=context.serviceWorkers()[0]||await context.waitForEvent("serviceworker",{timeout:30000});
 const id=new URL(worker.url()).host;
 await verifyGeometryContract(context);
 const fixture=await context.newPage();await fixture.goto(url);
 await worker.evaluate(()=>chrome.storage.local.set({lang:"tr",theme:"light"}));
 await frame(fixture,"capture","catalog","the real fixture tab displays ten source rows",async()=>assert.equal(await fixture.locator("tbody tr").count(),10));
 // Load the real sidepanel.html entry in an inactive extension tab; the synthetic catalog remains the selected tab.
 // No fake Chrome API, direct job port, injected table rows, or test-only feature switch is used.
 const [panel]=await Promise.all([context.waitForEvent("page"),worker.evaluate(()=>chrome.tabs.create({active:false,url:chrome.runtime.getURL("sidepanel.html")}))]);
 panelForVideo=active=panel;await panel.setViewportSize({width:520,height:840});
 await worker.evaluate(async u=>{const t=(await chrome.tabs.query({})).find(t=>t.url===u);if(!t)throw Error("Catalog tab not found");await chrome.tabs.update(t.id,{active:true});},url);
 const quick=panel.getByRole("button",{name:"Listeyi çıkar"});
 await frame(panel,"capture","before-select","real panel recognises a repeating list on the selected catalog",async()=>{await visible(quick);assert.ok((await panel.locator(".offer").innerText()).includes("10"));});
 await quick.click();
 const start=panel.getByRole("button",{name:"Çalıştır",exact:true});
 await frame(panel,"capture","preview","after selecting the list, preview contains correct current and old values",async()=>{await visible(start);await visible(panel.locator(".preview td",{hasText:"21 TL"}).first());await visible(panel.locator(".preview td",{hasText:"41 TL"}).first());});
 await start.click();
 const show=panel.getByRole("button",{name:"Masada aç"});
 await frame(panel,"capture","run","actual Start click yields Completed and 10 result rows",async()=>{await visible(show);assert.equal(await panel.locator(".outcome h3").innerText(),"Tamamlandı");assert.equal(await panel.locator(".stats .stat b").first().innerText(),"10");});
 await writeFile(path.join(out,"capture.json"),JSON.stringify({userAction:"Çalıştır",rowCount:10,status:"completed",fixture:"synthetic loopback",entry:"real sidepanel.html in inactive tab"},null,2));
 const [page]=await Promise.all([context.waitForEvent("page"),show.click()]); masaForVideo=active=page;
 await page.waitForURL(/masa\.html#\/runs\/panel\/[0-9]+$/);
 const section=page.getByRole("region",{name:"Yakalanan hücre kaynağı"});
 const target=v=>page.locator('.tr[aria-rowindex="2"] [role="cell"]').filter({hasText:new RegExp("^"+v+"$")}).getByRole("button",{name:"Hücre kaynağını incele"});
 for(const [mode,width,height,theme] of [["wide-light",1280,820,"light"],["mobile-dark",390,844,"dark"]]){
   await page.setViewportSize({width,height});await worker.evaluate(th=>chrome.storage.local.set({theme:th}),theme);
   await page.waitForFunction(th=>document.documentElement.dataset.theme===th,theme);
   await frame(page,mode,"before","10 rows captured, first result visible, panel closed",async()=>{await target("21 TL").scrollIntoViewIfNeeded();await visible(target("21 TL"));const b=await target("21 TL").boundingBox();assert.ok(b && b.x>=0 && b.x+b.width<=width+1);assert.equal(await section.count(),0)});
   await target("21 TL").focus();
   await frame(page,mode,"focus","keyboard focus is on exact current price source button",async()=>assert.equal(await target("21 TL").evaluate(e=>e===document.activeElement),true));
   await target("21 TL").press("Enter");
   await frame(page,mode,"open-current","keyboard opens source, exact label and quote, focus on Close",async()=>{await visible(section);assert.equal(await section.locator("[data-source-label]").innerText(),"Current price");assert.equal(await section.locator("q").innerText(),"21 TL");assert.ok(await section.getByRole("button").evaluate(e=>e===document.activeElement));return inspectorOnscreen(section,true,mode==="mobile-dark")});
   await page.keyboard.press("Escape");
   await frame(page,mode,"close","Escape closes panel and returns focus to cell",async()=>{await section.waitFor({state:"detached"});assert.ok(await target("21 TL").evaluate(e=>e===document.activeElement))});
   for(const [v,label] of [["41 TL","Old price"],["11 TL","Member price"]]){
    await target(v).click();await frame(page,mode,label.replace(" ","-").toLowerCase(),"button opens that source and not the current-price source",async()=>{await visible(section);assert.equal(await section.locator("[data-source-label]").innerText(),label);assert.equal(await section.locator("q").innerText(),v);return inspectorOnscreen(section,true,mode==="mobile-dark")});
    await section.getByRole("button").click();
   }
   await target("Unlabelled 1").click();await frame(page,mode,"missing","unsupported source honestly unavailable; no quote",async()=>{await visible(section.locator("[data-source-unavailable]"));assert.equal(await section.locator("q").count(),0);return inspectorOnscreen(section,false,mode==="mobile-dark")});
   await section.getByRole("button").click();
   await frame(page,mode,"closed","source closed, grid available",async()=>{await section.waitFor({state:"detached"});await visible(target("Unlabelled 1"));if(mode==="mobile-dark")assert.equal(await page.evaluate(()=>Math.abs(scrollX)<=1&&document.scrollingElement.scrollWidth<=innerWidth+1),true)});
 }
 // Double-click still edits cell text; the exact unedited sibling keeps source when the change commits.
 await page.setViewportSize({width:1280,height:820});
 const editable=page.locator('.tr[aria-rowindex="2"] [role="cell"]').filter({hasText:/^21 TL$/});
 await editable.dblclick({position:{x:115,y:15}});
 const editor=page.locator(".td.editing input");await visible(editor);await editor.fill("29 TL");await editor.press("Enter");
 await target("29 TL").click();
 await frame(page,"edit","changed","edited value has no source",async()=>{await visible(section.locator("[data-source-unavailable]"));});
 await section.getByRole("button").click();await target("41 TL").click();
 await frame(page,"edit","sibling","unmodified sibling still has authentic source",async()=>{await visible(section.locator("q"));assert.equal(await section.locator("[data-source-label]").innerText(),"Old price");assert.equal(await section.locator("q").innerText(),"41 TL")});
 // The contact sheet uses exactly the captured PNGs, not regenerated UI drawings.
 const sheet=await context.newPage();await sheet.setViewportSize({width:1040,height:800});
 const frames=await Promise.all(records.map(async r=>'<figure><figcaption>'+r.mode+' · '+r.action+'</figcaption><img src="data:image/png;base64,'+(await readFile(path.join(out,r.file))).toString("base64")+'"></figure>'));
 await sheet.setContent('<meta charset=utf-8><style>body{font:15px system-ui;background:#111;color:white;display:grid;grid-template-columns:1fr 1fr;gap:12px}figure{margin:0;padding:8px;background:#202020}figcaption{margin:0 0 6px}img{width:100%;height:270px;object-fit:contain}</style>'+frames.join(""));
 await sheet.locator("img").evaluateAll(images=>Promise.all(images.map(i=>i.decode())));
 await sheet.screenshot({path:path.join(out,"contact-sheet.png"),fullPage:true});
 assert.equal(records.length,22,"all expected action frames are required");
} catch(e){
 failure=e;
 records.push({status:"failed",reason:String(e),elapsedMs:Math.round(performance.now()-t0),timestamp:new Date().toISOString()});await log();
 if(active)await active.screenshot({path:path.join(out,"failure.png")}).catch(()=>{});
} finally {
 try {
  const pages=[["capture-actions.webm",panelForVideo],["masa-actions.webm",masaForVideo]].filter(([,page])=>page);
  const videos=await finishRecordings(context,pages,movies,out);
  if(!failure){
   assert.equal(videos.length,2,"both authentic action recordings are required");
   const files=await manifestFor(out,["actions.json","capture.json","geometry-contract.json",...records.map(r=>r.file),"contact-sheet.png",...videos]);
   await writeFile(path.join(out,"manifest.json"),JSON.stringify({status:"complete",scope:"real unpacked MV3; synthetic loopback catalog only",actionFrames:records.length,files},null,2));
  }
 }catch(e){
  records.push({status:"failed",reason:String(e),elapsedMs:Math.round(performance.now()-t0),timestamp:new Date().toISOString()});await log();
  failure??=e;
 }finally{await rm(movies,{recursive:true,force:true});await new Promise(done=>server.close(done));}
}
if(failure)throw failure;
console.log("PASS: "+records.length+" asserted screenshots, two finalized action recordings, real local Chrome extension");
