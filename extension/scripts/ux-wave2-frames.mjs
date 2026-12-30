// Actual MV3 + actual disposable daemon. No DOM injection, stubbed APIs, shared profile or internet site.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";
import { finishRecordings, manifestFor } from "./frame-evidence.mjs";
import { words, dictionary, measureText, assertTextGeometry } from "./ux-copy-metrics.mjs";
import {paintInput,effectivePaint,assertReadable,INPUT_COLUMNS,RESULT_COLUMNS,assertRoster,assertColumnFocus} from "./ux-wave2-visibility.mjs";
import { budget, compareFrames, chipVisibility } from "./ux-wave2-metrics.mjs";

const contract=JSON.parse(await fs.readFile(new URL("./ux-wave2-contract.json",import.meta.url),"utf8"));
const before=path.resolve(process.env.UX2_BASELINE_CHECKOUT||"missing-baseline");
const after=path.resolve(".");
const sha=repo=>execFileSync("git",["-C",repo,"rev-parse","HEAD"],{encoding:"utf8"}).trim();
assert.equal(sha(before),contract.base);assert.notEqual(after,before);
const out=path.resolve(process.env.UX2_FRAME_DIR||"artifacts/ux-wave2");
await fs.mkdir(out,{recursive:true});
const state={status:"incomplete",before:sha(before),after:sha(after),beforeTree:execFileSync("git",["-C",before,"rev-parse","HEAD^{tree}"],{encoding:"utf8"}).trim(),afterTree:execFileSync("git",["-C",after,"rev-parse","HEAD^{tree}"],{encoding:"utf8"}).trim(),negativeControls:[],scope:"real Hasat extension, isolated loopback fixture and real disposable daemon; no customer data",steps:[],frames:[],recordings:[],layout:[],actions:[]};
const save=()=>fs.writeFile(path.join(out,"manifest.json"),JSON.stringify(state,null,2));
await save();
const cat=await fs.readFile(new URL("../test/fixtures/ux-wave2-catalog.html",import.meta.url),"utf8");
const server=createServer((req,res)=>{
 if(req.url!=="/catalog"){res.writeHead(404);return res.end();}
 res.writeHead(200,{"content-type":"text/html;charset=utf-8"});res.end(cat);
});
await new Promise((ok,fail)=>server.once("error",fail).listen(0,"127.0.0.1",ok));
const fixtureURL="http://127.0.0.1:"+server.address().port+"/catalog";
const temp=await fs.mkdtemp(path.join(tmpdir(),"hasat-ux2-"));
const roots={before,after}; let ctx,daemon,active,activeRecording;
const daemonByRev={};
// Pinned extension connects only to its own fresh daemon (not the user's default port/home).
async function startDaemon(repo,rev){
 const probe=createServer();await new Promise((ok,fail)=>probe.once("error",fail).listen(0,"127.0.0.1",ok));
 const port=probe.address().port;await new Promise(ok=>probe.close(ok));
 const home=path.join(temp,"home-"+rev);await fs.mkdir(home,{mode:0o700});
 const child=spawn(process.execPath,[path.join(repo,"daemon/dist/cli.mjs"),"daemon"],{cwd:repo,env:{...process.env,HASAT_HOME:home,HASAT_PORT:String(port)},stdio:"ignore"});
 daemon=child;
 const origin="http://127.0.0.1:"+port;
 for(let n=0;n<150;n++){
   if(child.exitCode!==null)throw Error("isolated daemon exited: "+child.exitCode);
   const health=await fetch(origin+"/health").then(r=>r.json()).catch(()=>null);
   if(health?.name==="hasat")return {home,port,origin,token:(await fs.readFile(path.join(home,"token"),"utf8")).trim()};
   await sleep(100);
 }
 throw Error("disposable daemon not ready");
}
async function stopDaemon(){
 if(!daemon)return;const p=daemon;daemon=null;
 if(p.exitCode===null&&p.signalCode===null) {
   const done=new Promise(ok=>p.once("exit",ok));p.kill("SIGTERM");await done;
 }
}
function visibleCopy(el){
 const nodes=document.createTreeWalker(el,NodeFilter.SHOW_TEXT),result=[];
 for(let n=nodes.nextNode();n;n=nodes.nextNode()){
   const p=n.parentElement,s=n.data.trim();if(!s||!p||p.closest(".sr-only,[aria-hidden=true],option,textarea,script,style"))continue;
   if(!p.checkVisibility({opacityProperty:true,visibilityProperty:true}))continue;
   const r=document.createRange();r.selectNodeContents(n);
   if([...r.getClientRects()].some(x=>x.width>1&&x.height>1&&x.bottom>0&&x.right>0&&x.left<innerWidth&&x.top<innerHeight))result.push(s);
 }
 return result.join(" ");
}
function captureControls(root){
 return [...root.querySelectorAll("button,a[href],input,textarea,select")].filter(e=>e.getClientRects().length&&!e.matches('[type=hidden],[type=file]')).map(el=>{
   const label=el.getAttribute("aria-label")||el.labels?.[0]?.textContent?.trim()||el.getAttribute("title")||(el.matches("select")?el.selectedOptions[0]?.textContent:el.innerText.trim());
   return [el.tagName,label||"",!!el.disabled,el.getAttribute("type")||""];
 });
}
try{
 const copies={};
 for(const lang of ["tr","en"]){
   copies[lang]={before:await dictionary(before,lang),after:await dictionary(after,lang)};
   budget(copies[lang].before,copies[lang].after,contract.items,lang);
 }
 for(const rev of ["before","after"]){
   const repo=roots[rev],ext=path.join(repo,"extension/dist");assert.equal(JSON.parse(await fs.readFile(path.join(ext,"manifest.json"),"utf8")).manifest_version,3);
   daemonByRev[rev]=await startDaemon(repo,rev);
   const service=daemonByRev[rev];
   for(const lang of ["tr","en"])for(const v of contract.layouts)for(const shell of ["panel","masa"]){
    const width=shell==="panel"?v.panelWidth:v.masaWidth,height=v.height,theme=v.theme;
    const T=k=>{const s=copies[lang][rev][k];assert.ok(s,k);return s};
    const prefix=[rev,lang,shell,width,theme].join("-"),dir=path.join(temp,prefix);
    await fs.mkdir(dir); const video=prefix+"-actions.webm";
    ctx=await chromium.launchPersistentContext("",{channel:"chromium",chromiumSandbox:true,headless:true,
      viewport:{width,height},recordVideo:{dir,size:{width,height}},args:["--disable-extensions-except="+ext,"--load-extension="+ext]});
    const permitted=[new URL(fixtureURL).origin,service.origin];await ctx.route(/^https?:\/\//,r=>permitted.includes(new URL(r.request().url()).origin)?r.continue():r.abort());
    const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent("serviceworker");
    const fixture=await ctx.newPage();await fixture.goto(fixtureURL);
    await worker.evaluate(x=>chrome.storage.local.set(x),{lang,theme,autoPairOff:true});
    const dest=shell==="panel"?"sidepanel.html":"masa.html#/runs";
    const [p]=await Promise.all([ctx.waitForEvent("page"),worker.evaluate(dest=>chrome.tabs.create({active:false,url:chrome.runtime.getURL(dest)}),dest)]);
    active=p;activeRecording={dir,prefix,rev,shell,lang,width,height,theme};
    await worker.evaluate(async url=>{const f=(await chrome.tabs.query({})).find(t=>t.url===url);if(!f)throw Error("fixture missing");await chrome.tabs.update(f.id,{active:true});},fixtureURL);
    const root=p.locator(shell==="panel"?".panel-body":".mmain");
    const btn=k=>p.getByRole("button",{name:T(k),exact:true});
    const shot=async(label)=>{
      const file=prefix+"-"+label+".png";assert.ok(!state.frames.includes(file));
      const b=await p.screenshot({path:path.join(out,file),animations:"disabled"});
      assert.equal(b.subarray(0,8).toString("hex"),"89504e470d0a1a0a");assert.equal(b.readUInt32BE(16),width);assert.equal(b.readUInt32BE(20),height);
      state.frames.push(file);await save();return file;
    };
    const tick=()=>p.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
    const action=async(name,beforeFrame)=>{assert.ok(state.frames.includes(beforeFrame),"missing pre-action frame: "+name);state.actions.push({rev,lang,theme,shell,name,before:beforeFrame,after:await shot(name)});await save();};
    const measure=async(key)=>{
      const loc=p.getByText(T(key),{exact:true});await loc.waitFor({state:"visible"});
      await p.evaluate(async()=>{await document.fonts.ready;window.scrollTo(0,0);});await tick();
      assert.equal(await loc.count(),1);
      const g=await loc.evaluate(measureText),lines=assertTextGeometry(g),text=await root.evaluate(visibleCopy);
      const style=await loc.evaluate(e=>Object.fromEntries(["color","backgroundColor","fontSize","fontWeight","opacity","lineHeight"].map(k=>[k,getComputedStyle(e)[k]])));
      const paint=effectivePaint(await loc.evaluate(paintInput));assertReadable(paint);
      if(rev==="after"&&lang==="tr"&&theme==="dark"&&key==="maps.intro"){
        // Deliberately break only this disposable UI, then restore it before any candidate frame.
        for(const [prop,value] of [["background-color",style.color],["opacity","0.08"]]){
          const prior=await loc.evaluate((e,[k,v])=>{const s=e.parentElement.style,old=[s.getPropertyValue(k),s.getPropertyPriority(k)];s.setProperty(k,v,"important");return old;},[prop,value]);
          try{
            const failed=effectivePaint(await loc.evaluate(paintInput));assert.throws(()=>assertReadable(failed),/contrast/);
            state.negativeControls.push({kind:"ancestor-"+prop,key,ratio:failed.ratio,frame:await shot("negative-control-"+prop)});
          }finally{
            await loc.evaluate((e,[k,v,priority])=>{const s=e.parentElement.style;if(v)s.setProperty(k,v,priority);else s.removeProperty(k);},[prop,...prior]);
          }
          assert.deepEqual(effectivePaint(await loc.evaluate(paintInput)),paint,"paint not restored");
        }
      }
      const row={rev,lang,key,theme,width,height,paint,words:words(g.text),lines,visibleWords:words(text),visibleCopy:text,geometry:g,style,controls:await root.evaluate(captureControls),video,frame:await shot(key)};
      state.steps.push(row);await save();return row.frame;
    };
    if(shell==="masa"){
      await p.getByText(T("runs.noDaemon"),{exact:false}).last().waitFor();
      const runsFrame=await measure("runs.empty");assert.equal(await p.getByText(T("runs.noMatch"),{exact:true}).count(),0);
      await p.locator(".mnav a[href='#/recipes']").press("Enter");
      await p.getByText(T("recipes.needDaemon"),{exact:true}).waitFor();assert.equal(await p.getByText(T("recipes.empty"),{exact:true}).count(),0);
      const unpaired=await shot("unpaired-not-empty");state.actions.push({rev,lang,theme,shell,name:"open-unpaired-recipes",before:runsFrame,after:unpaired});
      // Pair from inside the isolated test VM with the token created by this disposable daemon; never save its value.
      const ready=p.waitForResponse(r=>r.url()===service.origin+"/api/list_recipes"&&r.request().method()==="POST"&&r.ok(),{timeout:30000});
      await worker.evaluate(creds=>chrome.storage.local.set(creds),{daemonToken:service.token,daemonPort:service.port,instance:"chrome"});
      const r=await ready;assert.deepEqual((await r.json()).recipes,[]);
      const recipesFrame=await measure("recipes.empty");state.actions.push({rev,lang,theme,shell,name:"pair-real-empty-daemon",before:unpaired,after:recipesFrame});
      assert.equal(await p.getByText(T("recipes.needDaemon"),{exact:true}).count(),0);
      await btn("recipes.import").waitFor({state:"visible"});
    } else {
      const nav=p.getByRole("navigation",{name:T("home.tools")});
      const home=p.getByRole("button",{name:T("page.go.list"),exact:true});
      await home.waitFor();assert.equal(await nav.getByRole("button").count(),7);
      for(const id of ["list","pages","contacts","text","shopify","maps","images"]){
        await nav.getByRole("button",{name:T("tool."+id),exact:true}).press("Enter");
        await p.getByRole("heading",{name:T("tool."+id),exact:true}).waitFor();
        if(["contacts","text"].includes(id))await p.waitForFunction(u=>document.querySelector("textarea")?.value===u,fixtureURL);
        if(id==="shopify")await p.waitForFunction(u=>document.querySelector("input")?.value===new URL(u).origin,fixtureURL);
        assert.equal(await p.getByRole("progressbar").getAttribute("aria-valuenow"),"1");
        const introFrame=await measure(id+".intro");
        if(id==="list"){
           await btn("list.pick").press("Enter");
           await p.getByRole("status").filter({hasText:T("list.pickHint")}).waitFor();
           await fixture.waitForFunction(()=>[...document.documentElement.children].some(x=>x.shadowRoot?.childElementCount>0));
           assert.ok(await btn("list.pick").isDisabled());await btn("common.cancelPick").waitFor();
           assert.equal(await p.getByText(T("list.intro"),{exact:true}).count(),rev==="before"?1:0);
           assert.match(await p.getByRole("status").filter({hasText:T("list.pickHint")}).innerText(),lang==="tr"?/sayfadaki/i:/on the page/i);
           const pickFrame=await measure("list.pickHint");state.actions.push({rev,lang,theme,shell,name:"start-selection",before:introFrame,after:pickFrame});
           await fixture.keyboard.press("Escape");await p.getByText(T("err.pickCancelled"),{exact:true}).waitFor();
           assert.ok(await btn("list.pick").isEnabled());await p.getByText(T("list.intro"),{exact:true}).waitFor();await action("page-escape-restored-intro",pickFrame);
           await btn("list.pick").press("Enter");await fixture.waitForFunction(()=>[...document.documentElement.children].some(x=>x.shadowRoot?.childElementCount>0));const secondPick=await shot("second-pick-active");await btn("common.cancelPick").press("Enter");
           await p.getByText(T("err.pickCancelled"),{exact:true}).waitFor();assert.ok(await btn("list.pick").isEnabled());await action("panel-cancel",secondPick);
        } else if(["pages","contacts","text"].includes(id)){
           const input=p.getByRole("textbox",{name:T("urls.title")});
           await input.fill("");assert.ok(await btn("common.next").isDisabled());const empty=await shot(id+"-empty-disabled");
           await input.fill(fixtureURL);assert.ok(await btn("common.next").isEnabled());const valid=await shot(id+"-valid-enabled");state.actions.push({rev,lang,theme,shell,name:id+"-enter-url",before:empty,after:valid});await btn("common.next").press("Enter");
           await p.waitForFunction(()=>document.querySelector("[role=progressbar]")?.getAttribute("aria-valuenow")==="2");await action(id+"-next",valid);
           await btn("common.back").press("Enter");
        } else if(id==="maps"){
           await btn("common.next").press("Enter");await p.getByRole("alert").filter({hasText:T("maps.notMaps")}).waitFor();
           await p.getByText(T("maps.how"),{exact:true}).waitFor();await action("wrong-tab-denied",introFrame);
        } else if(id==="images"){
           await btn("images.scan").press("Enter");await p.getByRole("alert").filter({hasText:T("images.none")}).waitFor();await action("no-images-not-success",introFrame);
        } else if(id==="shopify"){
           await p.getByLabel(T("shopify.url"),{exact:true}).fill("");assert.ok(await btn("shopify.detect").isDisabled());await action("empty-store-disabled",introFrame);
        }
        await btn("common.back").press("Enter");await nav.waitFor();
      }
      await home.waitFor();await home.click();await btn("run.start").waitFor();
      await p.locator(".preview td").first().waitFor();
      assertRoster(await p.locator(".preview .chip>span").allTextContents(),INPUT_COLUMNS);
      assertRoster(await p.locator(".preview th.mono").allTextContents(),INPUT_COLUMNS);
      await btn("run.start").click();
      await p.getByRole("heading",{name:T("status.completed"),exact:true}).waitFor();
      await p.locator(".preview .chip").last().waitFor();await tick();
      assert.equal(await p.locator(".stats .stat b").first().innerText(),"10");
      const chips=p.locator(".preview .chips");
      await chips.evaluate(e=>{e.scrollTop=0;window.scrollTo(0,0)});await tick();
      const box=await chips.evaluate(e=>{const r=e.getBoundingClientRect();return {top:r.top,bottom:r.bottom}});
      const boxes=await chips.locator(".chip").evaluateAll(es=>es.map(e=>{const r=e.getBoundingClientRect();return {top:r.top,bottom:r.bottom}}));
      const bounds=chipVisibility(box,boxes);
      assert.ok(bounds.visible.length>0);if(rev==="after")assert.equal(bounds.partial.length,0,"partly clipped initial chip row");
      const f=await shot("column-rows-first");
      const cs=chips.locator(".chip");
      const roster=async()=>cs.locator(":scope > span").allTextContents();
      const headers=p.locator(".preview thead th.mono");
      assertRoster(await roster());assertRoster(await headers.allTextContents());
      assert.deepEqual(await p.locator(".preview tbody tr").first().locator("td:not(.rowctl)").allTextContents(),["21 TL","21","41 TL","41","11 TL","11","Unlabelled 1"]);
      if(rev==="after"&&lang==="tr"&&theme==="dark"){
        // Remove exactly the middle chip (retaining good first+last). The old geometry-only check passed.
        const middle=await cs.nth(3).elementHandle();
        await middle.evaluate(e=>{const marker=document.createComment("UX negative control");e.replaceWith(marker);e.__uxRestoreMark=marker;});
        try {
          assert.throws(()=>assertRoster(RESULT_COLUMNS.filter((_,i)=>i!==3)),/column/);
          const incomplete=await roster();assert.equal(incomplete.length,RESULT_COLUMNS.length-1);
          assert.throws(()=>assertRoster(incomplete),/column/);
          state.negativeControls.push({kind:"missing-middle-chip",actual:incomplete,frame:await shot("negative-control-middle-chip")});
        }finally{
          await middle.evaluate(e=>{e.__uxRestoreMark.replaceWith(e);delete e.__uxRestoreMark;});await middle.dispose();
        }
        assertRoster(await roster());
      }
      const focusChecks=[];await cs.first().focus();
      for(const [i,name] of RESULT_COLUMNS.entries()){
        const chip=cs.nth(i);
        if(i>0){
          let found=false;
          for(let n=0;n<5;n++){
            await p.keyboard.press("Tab");
            if(await chip.evaluate(e=>e===document.activeElement)){found=true;break;}
          }
          assert.ok(found,"not reachable by Tab: "+name);
        }
        await tick();
        const r=await chip.evaluate(e=>{
          const rect=e.getBoundingClientRect(),clip=e.parentElement.getBoundingClientRect(),label=e.querySelector(":scope>span");
          const range=document.createRange();range.selectNodeContents(label);
          const rr=range.getBoundingClientRect();
          const f=document.elementFromPoint(rr.left+rr.width/2,rr.top+rr.height/2);
          return {name:label.innerText,tabIndex:e.tabIndex,focused:e===document.activeElement,
            withinClip:rect.top>=Math.max(0,clip.top)-1 && rect.bottom<=Math.min(innerHeight,clip.bottom)+1 && rect.left>=Math.max(0,clip.left)-1 && rect.right<=Math.min(innerWidth,clip.right)+1,
            hit:!!f&&label.contains(f),scrollTop:e.parentElement.scrollTop};
        });
        r.frame=await shot("column-focus-"+String(i+1).padStart(2,"0"));focusChecks.push(r);
      }
      assertColumnFocus(focusChecks);
      const grid=p.locator(".preview-scroll");await grid.scrollIntoViewIfNeeded();await grid.hover();
      const overflow=await grid.evaluate(e=>e.scrollWidth-e.clientWidth);
      assert.ok(overflow>0,"missing horizontal-scroll fixture");
      await p.mouse.wheel(overflow+250,0);
      await p.waitForFunction(()=>{const e=document.querySelector(".preview-scroll");return e&&e.scrollWidth-e.clientWidth-e.scrollLeft<2;});
      const scroll=await grid.evaluate(e=>{const overflow=e.scrollWidth-e.clientWidth,end=e.scrollLeft;
        const th=e.querySelector("thead th:last-child"),r=th.getBoundingClientRect(),p=e.getBoundingClientRect();
        return {overflow,end,lastVisible:r.right<=p.right+1&&r.right>p.left,doc:document.scrollingElement.scrollWidth,viewport:innerWidth};});
      assert.ok(Math.abs(scroll.overflow-scroll.end)<=1&&scroll.lastVisible&&scroll.doc<=scroll.viewport+1);
      state.layout.push({rev,lang,theme,width,box,boxes,...bounds,scroll,focusChecks,headers:await headers.allTextContents(),frame:f});await action("last-column-reachable",f);
    }
    await finishRecordings(ctx,[[video,p]],dir,out);ctx=null;active=null;activeRecording=null;
    const probe=JSON.parse(execFileSync("ffprobe",["-v","error","-select_streams","v:0","-count_frames","-show_entries","stream=codec_name,width,height,nb_read_frames","-of","json",path.join(out,video)],{encoding:"utf8"})).streams;
    assert.equal(probe.length,1);assert.ok(+probe[0].nb_read_frames>1&&probe[0].width===width&&probe[0].height===height);
    state.recordings.push({file:video,...probe[0]});await save();
   }
   await stopDaemon();
 }
 assert.equal(state.steps.length,80);assert.equal(state.recordings.length,16);
 state.comparison=[];state.baselineRed=[];
 for(const theme of ["dark","light"])for(const lang of ["tr","en"])for(const key of Object.keys(contract.items)){
   const rows=state.steps.filter(s=>s.theme===theme&&s.lang===lang&&s.key===key);assert.equal(rows.length,2);const [a,b]=rows;
   assert.equal(a.rev,"before");assert.equal(b.rev,"after");
   assert.throws(()=>compareFrames(a,{...a}),/unchanged/);state.baselineRed.push({key,theme,lang,unchangedRejected:true,visibleWords:a.visibleWords,wrappedHelperLines:a.lines});
   compareFrames(a,b);
   state.comparison.push({theme,lang,key,contrast:[a.paint.ratio,b.paint.ratio],helperWords:[a.words,b.words],visibleWords:[a.visibleWords,b.visibleWords],lines:[a.lines,b.lines]});
 }
 assert.deepEqual(state.negativeControls.map(n=>n.kind),["ancestor-background-color","ancestor-opacity","missing-middle-chip"]);
 assert.equal(state.layout.length,8);assert.ok(state.layout.filter(s=>s.rev==="before"&&s.width===390).every(s=>s.partial.length>0),"fixture did not reproduce clipping");
 assert.ok(state.actions.length>0&&state.actions.every(a=>a.before!==a.after&&state.frames.includes(a.before)&&state.frames.includes(a.after)),"action evidence incomplete");
 const files=[...state.frames,...state.recordings.map(r=>r.file)];assert.equal(files.length,new Set(files).size);
 state.files=await manifestFor(out,files);state.status="complete";await save();
 console.log("Verified",state.comparison.length,"matched screen pairs;",state.frames.length,"actual PNGs;",state.recordings.length,"actual WebMs");
}catch(e){
 state.error=String(e);
 if(active&&activeRecording){
   const {dir,prefix,...where}=activeRecording;state.failedAt=where;
   await active.screenshot({path:path.join(out,prefix+"-failed-action.png")}).catch(()=>{});
   if(ctx)try{
     const name=prefix+"-incomplete.webm";await finishRecordings(ctx,[[name,active]],dir,out);ctx=null;state.partialRecording=name;
   }catch{ /* The verified frames and original failure survive even when the encoder is unavailable. */ }
 }
 throw e;
}finally{
 if(ctx)await ctx.close().catch(()=>{});
 await stopDaemon();await new Promise(ok=>server.close(ok));await fs.rm(temp,{recursive:true,force:true});await save();
}
