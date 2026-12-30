// Real compiled MV3, real local daemon, isolated profile, actual file chooser/results/report.
// No product UI stubs or injected actions. Deliberate, labelled fetch/socket controls are blocked locally before forwarding.
import assert from "node:assert/strict";
import path from "node:path";import {tmpdir} from "node:os";import fs from "node:fs/promises";
import {execFileSync} from "node:child_process";import {chromium} from "playwright";
import {scenario,suite} from "../test/fixtures/rehearsal-oracle.mjs";
import {startFixtureService} from "./rehearsal-daemon.mjs";
import { startCanary, routeKind, sourceSnapshot, assertIsolation, tripwires } from "./rehearsal-isolation.mjs";
import {dictionary,measureText,assertTextGeometry} from "./ux-copy-metrics.mjs";
import {paintInput,effectivePaint,assertReadable} from "./ux-wave2-visibility.mjs";
import {finishRecordings,manifestFor} from "./frame-evidence.mjs";
import {waitForAttachedSample} from "./rehearsal-ready.mjs";
const repo=process.cwd(), ext=path.join(repo,"extension/dist");
const out=path.resolve(process.env.H03_FRAME_DIR||"artifacts/recipe-rehearsal");
await fs.mkdir(out,{recursive:true});
const state={status:"incomplete",commit:execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim(),tree:execFileSync("git",["rev-parse","HEAD^{tree}"],{encoding:"utf8"}).trim(),scope:"Compiled Hasat Masa + genuine disposable daemon; local synthetic examples, no live site. Playwright request events include denied attempts; own paired loopback during recipe loading is not external.",views:[],frames:[],actions:[],recordings:[],oracle:[],negativeControls:[],externalAttempts:[],duringRehearsal:[],sourceChecks:[],tripwires,canary:null,transportScope:"HTTP: context request + route abort, including reported service-worker HTTP. WS: page-initiated sockets via routeWebSocket; pre-existing service-worker bridge is loopback, not comprehensive OS socket telemetry. Dedicated second loopback origin independently counts TCP/HTTP/upgrades. No public website is used."};
const save=()=>fs.writeFile(path.join(out,"manifest.json"),JSON.stringify(state,null,2));await save();
const root=await fs.mkdtemp(path.join(tmpdir(),"hasat-h03-")), inputs=suite(), files=[], movieNames=[];
let service,canary,ctx,activePage,activeStep;
try{
 service=await startFixtureService(path.join(root,"daemon"),repo);
 const home=path.join(root,"daemon");canary=await startCanary();const exportsDir=path.join(home,"exports");await fs.mkdir(exportsDir,{recursive:true});await fs.writeFile(path.join(exportsDir,"existing-fixture.csv"),"sku,qty\nA,1\n");
 const originals={};
 for(let i=0;i<20;i++){const r=scenario(i).recipe;if(i===0)r.schedule={cron:"0 4 * * *",enabled:false};await service.api("import_recipe",{json:JSON.stringify(r)});originals[r.id]=(await service.api("get_recipe",{id:r.id})).recipe;}
 const u={...scenario(0).recipe,id:"unsupported",name:"Automatic 01"};u.list.fields="auto";await service.api("import_recipe",{json:JSON.stringify(u)});
 const runs=await service.api("list_runs"), unsupported=(await service.api("get_recipe",{id:u.id})).recipe;
 state.sourceChecks.push({stage:"before",view:null,snapshot:await sourceSnapshot(service,home)});
 for(const lang of ["tr","en"])for(const [width,height] of [[390,844],[1280,840]])for(const theme of ["light","dark"]){
  const name=[lang,width,theme].join("-"),v={name,lang,width,height,theme};state.views.push(v);activePage=null;activeStep={view:name,step:"launch"};
  const T=await dictionary(repo,lang),video=name+".webm",dir=path.join(root,name);await fs.mkdir(dir);
  ctx=await chromium.launchPersistentContext("",{channel:"chromium",chromiumSandbox:true,headless:true,viewport:{width,height},recordVideo:{dir,size:{width,height}},args:["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1","--disable-extensions-except="+ext,"--load-extension="+ext]});
  let monitoring=false,control=null;
  const shouldBlock=url=>routeKind(url,service.origin)==="external"||monitoring;
  const note=(url,transport,event)=>{
   const scope=routeKind(url,service.origin);
   // Labelling controls affects only reporting. Controls pass exactly the same shouldBlock rule as the product flow.
   if(control&&url===control.url&&transport===control.transport){
    assert.equal(scope,control.scope);control[event]++;return;
   }
   if(event==="observed"&&(scope==="external"||monitoring)){
    const r={view:name,transport,scope};if(scope==="external")state.externalAttempts.push(r);if(monitoring)state.duringRehearsal.push(r);
   }
  };
  ctx.on("request",r=>{if(/^https?:\/\//.test(r.url()))note(r.url(),"http","observed")});
  await ctx.route(/^https?:\/\//,r=>{
   const url=r.request().url();if(!shouldBlock(url))return r.continue();
   note(url,"http","blocked");return r.abort();
  });
  // Browser-context routing covers page-created sockets. The extension worker's paired WS is not reported as OS-wide evidence.
  await ctx.routeWebSocket(/.*/,ws=>{
   const url=ws.url();note(url,"websocket","observed");
   if(shouldBlock(url)){note(url,"websocket","blocked");ws.close({code:1000,reason:"fixture blocked"});}
   else ws.connectToServer();
  });
  const verifySource=async stage=>{const snapshot=await sourceSnapshot(service,home);assert.deepEqual(snapshot,state.sourceChecks[0].snapshot);state.sourceChecks.push({view:name,stage,snapshot});};
  const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent("serviceworker");
  await worker.evaluate(s=>chrome.storage.local.set(s),{theme,lang,autoPairOff:true,daemonToken:service.token,daemonPort:service.port,instance:"chrome"});
  const p=await ctx.newPage();activePage=p;activeStep.step="load-app";await p.goto("chrome-extension://"+new URL(worker.url()).host+"/masa.html#/recipes");
  await p.waitForFunction(({theme,lang})=>document.documentElement.dataset.theme===theme&&document.documentElement.lang===lang,{theme,lang});
  const txt=s=>p.getByText(s,{exact:true}),b=k=>p.getByRole("button",{name:T["rehearsal."+k],exact:true});
  const cancel=p.getByRole("button",{name:T["common.cancel"],exact:true});
  const heading=()=>p.locator("#rehearsal-title");
  async function snap(step,loc){
   await loc.waitFor();await loc.evaluate(e=>e.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"}));
   await p.evaluate(async()=>{await document.fonts.ready;await new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok)))});
   const g=await loc.evaluate(measureText),lines=assertTextGeometry(g),paint=effectivePaint(await loc.evaluate(paintInput));assertReadable(paint);
   const file=name+"-"+String(files.length+1).padStart(3,"0")+"-"+step+".png";
   const buf=await p.screenshot({path:path.join(out,file),animations:"disabled"});assert.equal(buf.readUInt32BE(16),width);assert.equal(buf.readUInt32BE(20),height);
   state.frames.push({view:name,step,file,text:g.text.slice(0,180),lines,contrast:paint.ratio});files.push(file);await save();return file;
  }
  async function action(label,from,doit,to){activeStep.step=label+"-before";const prior=await snap(label+"-before",from);activeStep.step=label+"-action";await doit();activeStep.step=label+"-after";const after=await snap(label+"-after",to);state.actions.push({view:name,label,before:prior,after});await save();}
  async function choose(btn,filename,raw){const fc=p.waitForEvent("filechooser");await btn.press("Enter");await (await fc).setFiles({name:filename,mimeType:filename.endsWith(".html")?"text/html":"application/json",buffer:Buffer.from(raw)});}
  const a=scenario(0), expected=a.sample.examples[0].expected;
  const ready=filename=>waitForAttachedSample(p.locator(".rehearsal"),b("check"),filename);
  const source=p.getByRole("link",{name:a.recipe.name,exact:true}),title=p.getByRole("heading",{name:a.recipe.name,exact:true});
  await action("open-recipe",source,()=>source.press("Enter"),title);
  await action("open-rehearsal",b("open"),()=>b("open").press("Enter"),heading());assert.ok(await heading().evaluate(e=>e===document.activeElement));
  monitoring=true;
  // This second localhost port is a disallowed origin. No DNS/server outside this machine is involved.
  const base=canary.origin+"/not-requested/";
  const html=a.sample.examples[0].html.replaceAll('class="amount"','class="special"')+
   '<img src="'+base+'image" srcset="'+base+'srcset 2x"><iframe src="'+base+'iframe"></iframe>'+
   '<link rel="stylesheet" href="'+base+'stylesheet"><style>@import url("'+base+'css-import");</style>'+
   '<link rel="stylesheet" href="https://h03-tripwire.invalid/reserved.css">'+
   '<div style="background-image:url('+base+'css-image)"></div><video poster="'+base+'video-poster"></video>';
  await p.keyboard.press("Tab");assert.ok(await b("attach").evaluate(e=>e===document.activeElement));assert.ok(await b("check").isDisabled());
  await action("attach-html",b("attach"),async()=>{await choose(b("attach"),"cards.html",html);await txt("cards.html").waitFor();},b("attachExpected"));
  await action("attach-expectations",b("attachExpected"),async()=>{await choose(b("attachExpected"),"expected.json",JSON.stringify(expected));await ready("cards.html + expected.json");},b("check"));
  // Locator uses actual result, not an assertion on button visibility alone.
  const warningText=p.locator(".rehearsal strong").filter({hasText:T["rehearsal.status.warning"]});
  await action("rehearse-difference",b("check"),()=>b("check").press("Enter"),warningText);
  assert.match(await p.locator(".rehearsal ol").innerText(),/amount/);
  const summary=txt(T["rehearsal.edit"]);
  await action("open-draft",summary,()=>summary.press("Enter"),txt(T["rehearsal.selector"]));
  await p.getByRole("combobox",{name:T["rehearsal.field"]}).selectOption("amount");
  const editor=p.getByRole("textbox",{name:T["rehearsal.selector"]});await editor.fill(".special");
  const matched=p.locator(".rehearsal strong").filter({hasText:T["rehearsal.status.pass"]});
  await action("recheck-edited-selector",b("check"),()=>b("check").press("Enter"),matched);
  assert.ok((await p.locator(".rehearsal .card [role=status]").first().innerText()).includes(T["rehearsal.status.warning"]));
  const oldResults=p.locator(".rehearsal .card summary");await action("view-original-difference",oldResults,()=>oldResults.press("Enter"),p.locator(".rehearsal .card li").first().locator("div").first());
  const down=p.waitForEvent("download");await action("save-report",b("save"),()=>b("save").press("Enter"),txt(T["rehearsal.downloaded"]));
  const dl=await down;assert.equal(dl.suggestedFilename(),"hasat-rehearsal-report.json");const report=JSON.parse(await fs.readFile(await dl.path(),"utf8"));
  assert.equal(report.kind,"hasat/rehearsal-report");assert.equal(report.recipeId,a.recipe.id);assert.equal(report.saved.status,"warning");assert.equal(report.draft.status,"pass");assert.deepEqual(report.draftSelectors,{amount:".special"});
  const savedFile=name+"-report.json";await fs.writeFile(path.join(out,savedFile),JSON.stringify(report,null,2));files.push(savedFile);
  await verifySource("saved");
  await action("reject-malformed",b("attach"),()=>choose(b("attach"),"bad.json","{"),p.locator(".rehearsal [role=alert]"));
  assert.ok(await b("check").isDisabled());assert.equal(await b("save").count(),0);
  await action("cancel",cancel,()=>cancel.press("Enter"),b("open"));
  assert.ok(await b("open").evaluate(e=>e===document.activeElement));monitoring=false;
  await verifySource("cancelled");
  const back=p.locator("a.back-link");await action("back",back,()=>back.press("Enter"),source);
  const unsupportedLink=p.getByRole("link",{name:u.name,exact:true});await unsupportedLink.press("Enter");
  await action("unsupported",b("open"),()=>b("open").press("Enter"),txt(T["rehearsal.unsupportedMode"]));
  monitoring=true;assert.equal(await b("check").count(),0);await cancel.press("Enter");monitoring=false;
  if(name==="tr-390-light"){
   const ctrl=b("open");await ctrl.waitFor();await ctrl.evaluate(e=>e.scrollIntoView({block:"center"}));
   const old=await ctrl.evaluate(e=>{const old=e.style.opacity;e.style.opacity=".03";return old});
   try{const bad=effectivePaint(await ctrl.evaluate(paintInput));assert.throws(()=>assertReadable(bad),/contrast/);state.negativeControls.push({view:name,kind:"low-contrast-rejected",ratio:bad.ratio});}
   finally{await ctrl.evaluate((e,v)=>e.style.opacity=v,old)}
   const controls=[
    ["blocked-loopback-request-detected","paired","http",service.origin+"/__h03_negative"],
    ["blocked-external-http-detected","external","http",canary.origin+"/__h03_external"],
    ["blocked-external-websocket-detected","external","websocket",canary.origin.replace("http:","ws:")+"/__h03_external_ws"]
   ];
   for(const [kind,scope,transport,url] of controls){
    control={scope,transport,url,observed:0,blocked:0};monitoring=scope==="paired";
    try{
     if(transport==="http")await p.evaluate(u=>fetch(u).catch(()=>null),url);
     else await p.evaluate(u=>new Promise((resolve,reject)=>{const s=new WebSocket(u);const timer=setTimeout(()=>reject(Error("control timed out")),5000);const done=()=>{clearTimeout(timer);resolve()};s.onclose=done;s.onerror=done;}),url);
     assert.equal(control.observed,1);assert.equal(control.blocked,1);
     state.negativeControls.push({view:name,kind,scope,transport,observed:control.observed,blocked:control.blocked});
    }finally{control=null;monitoring=false;}
   }
   // 40 frozen cases also checked through real file selection and the rendered UI.
   for(const c of inputs){
    activeStep={view:name,oracle:c.id,step:"open-recipe"};
    await p.goto("chrome-extension://"+new URL(worker.url()).host+"/masa.html#/recipes/"+c.recipe.id);
    // Hash navigation only guarantees a URL; wait for the new recipe's real title.
    await p.getByRole("heading",{name:c.recipe.name,exact:true}).waitFor();
    await heading().waitFor({state:"hidden"});
    await b("open").press("Enter");await heading().waitFor();monitoring=true;
    assert.equal(await p.locator(".rehearsal strong").count(),0,"stale rehearsal result");
    const filename=c.id+".json";
    activeStep.step="attach-file";await choose(b("attach"),filename,JSON.stringify(c.sample));
    activeStep.step="await-current-file";await ready(filename);
    activeStep.step="await-result";await b("check").press("Enter");
    const observed=await p.locator(".rehearsal strong").innerText();assert.equal(observed,T["rehearsal.status."+c.expectedStatus],c.id);
    const issueLoc=p.locator(".rehearsal ol"),observedIssue=c.reason?await issueLoc.innerText():null;
    if(c.reason)assert.ok(observedIssue.includes(T["rehearsal.reason."+c.reason]),c.id);else assert.equal(await issueLoc.count(),0);
    state.oracle.push({view:name,id:c.id,expected:c.expectedStatus,observed,reason:c.reason,observedIssue});await save();activeStep.step="cancel";await cancel.press("Enter");await heading().waitFor({state:"hidden"});monitoring=false;
   }
  }
  assert.deepEqual(state.externalAttempts,[]);assert.deepEqual(state.duringRehearsal,[]);
  await finishRecordings(ctx,[[video,p]],dir,out);ctx=null;
  const decoded=Number(execFileSync("ffprobe",["-v","error","-count_frames","-select_streams","v:0","-show_entries","stream=nb_read_frames","-of","default=nk=1:nw=1",path.join(out,video)],{encoding:"utf8"}).trim());
  assert.ok(decoded>8);movieNames.push(video);state.recordings.push({view:name,file:video,decoded});await save();
 }
 assert.equal(state.oracle.length,40);assert.equal(state.views.length,8);assert.equal(state.actions.length,8*13);assert.equal(state.negativeControls.length,4);
 assert.deepEqual(await service.api("list_runs"),runs);for(const [id,r] of Object.entries(originals))assert.deepEqual((await service.api("get_recipe",{id})).recipe,r);
 assert.deepEqual((await service.api("get_recipe",{id:u.id})).recipe,unsupported);
 state.canary={...canary.counts};assertIsolation(state);
 state.files=await manifestFor(out,[...files,...movieNames]);state.status="complete";await save();
} catch(e){
 state.failure=String(e).slice(0,1000);state.failureAt=activeStep;
 // Preserve the actual failing screen separately. It is not a completed action frame.
 if(activePage&&!activePage.isClosed())try{
  await activePage.screenshot({path:path.join(out,"failure.png"),timeout:5000});
  state.failureScreenshot="failure.png";
 }catch(screenError){state.failureScreenshotError=String(screenError).slice(0,500);}
 await save();throw e;
}
finally{await ctx?.close();await service?.close();await canary?.close();await fs.rm(root,{recursive:true,force:true});}
