// Real sandboxed MV3 browser. No mock API, network, upload, real documents or persistent personal profile.
import fs from "node:fs/promises";import path from "node:path";import {tmpdir} from "node:os";import {execFileSync} from "node:child_process";import {createHash} from "node:crypto";import assert from "node:assert/strict";
import {chromium} from "playwright";import {BASE,TREE,VIEWS,FOCUS,shot} from "./pdf-proof.mjs";import {manifestFor,finishRecordings} from "./frame-evidence.mjs";import {measureFilm,assertMovingFilm} from "./site-budget-visual.mjs";import {paintInput} from "./ux-wave2-visibility.mjs";
import {corpus,pdf} from "./pdf-fixture.mjs";
const base=path.resolve(process.argv[2]),repo=process.cwd(),dir=path.resolve("artifacts/pdf-clauses"),scratch=await fs.mkdtemp(path.join(tmpdir(),"hasat-pdf-"));
const sha=(repo,rev)=>execFileSync("git",["-C",repo,"rev-parse",rev],{encoding:"utf8"}).trim();
assert.equal(sha(base,"HEAD"),BASE);assert.equal(sha(base,"HEAD^{tree}"),TREE);
const m={status:"incomplete",head:sha(repo,"HEAD"),tree:sha(repo,"HEAD^{tree}"),base:BASE,baseTree:TREE,views:[]},files=["contract.json","baseline-build.txt"];
for(let i=1;i<=10;i++)for(const k of ["old","new","shift"])files.push("case-"+i+"-"+k+".pdf");
const save=()=>fs.writeFile(path.join(dir,"manifest.json"),JSON.stringify(m,null,2)),hash=b=>createHash("sha256").update(b).digest("hex");
await fs.mkdir(dir,{recursive:true});await save();let ctx;
const words=s=>s.trim().split(/\s+/u).filter(Boolean).length;
try{for(const view of VIEWS){
 const [lang,width,theme]=view.split("-"),w=Number(width),h=w===390?844:840,r={view,actions:[],network:[],downloads:0,result:{},selection:{}};m.views.push(r);
 for(const mode of ["baseline","candidate"]){
 const ext=path.join(mode==="baseline"?base:repo,"extension/dist"),vids=path.join(scratch,view+"-"+mode+"-video");await fs.mkdir(vids,{recursive:true});
 ctx=await chromium.launchPersistentContext(path.join(scratch,view+"-"+mode),{channel:"chromium",headless:true,chromiumSandbox:true,viewport:{width:w,height:h},...(mode==="candidate"?{recordVideo:{dir:vids,size:{width:w,height:h}}}:{}),args:["--host-resolver-rules=MAP * ~NOTFOUND","--disable-extensions-except="+ext,"--load-extension="+ext]});
 await ctx.route(/^https?:/,route=>{r.network.push(route.request().url());return route.abort();});
 await ctx.routeWebSocket(/.*/,ws=>{r.network.push(ws.url());ws.close();});
 const sw=ctx.serviceWorkers()[0]||await ctx.waitForEvent("serviceworker");await sw.evaluate(({lang,theme})=>chrome.storage.local.set({lang,theme,autoPairOff:true}),{lang,theme});
 const p=await ctx.newPage();p.setDefaultTimeout(18000);p.on("download",()=>r.downloads++);const $=s=>p.locator(s),id=s=>$("#"+s),nav=id("open-pdf");
 await p.goto("chrome-extension://"+new URL(sw.url()).host+"/masa.html#/runs");await p.waitForFunction(([l,t])=>document.documentElement.lang===l&&document.documentElement.dataset.theme===t,[lang,theme]);await p.locator("main h1").waitFor();
 await p.waitForFunction(()=>!!document.querySelector("main .empty,main table,main .run-list,main [role='table']"));await p.evaluate(()=>document.fonts.ready);
 const visibleViewport=await p.evaluate(()=>{
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT),pieces=[];
  for(let n=walker.nextNode();n;n=walker.nextNode()){
   const owner=n.parentElement;if(!owner||!n.textContent.trim()||["SCRIPT","STYLE"].includes(owner.tagName))continue;
   const range=document.createRange();range.selectNodeContents(n);
   if([...range.getClientRects()].some(b=>{const left=Math.max(0,b.left),right=Math.min(innerWidth,b.right),top=Math.max(0,b.top),bottom=Math.min(innerHeight,b.bottom);
    return right-left>1&&bottom-top>1&&owner.contains(document.elementFromPoint((left+right)/2,(top+bottom)/2));}))pieces.push(n.textContent.trim());
  }return pieces.join(" ");
 });
 const navRoster=await $("nav a").evaluateAll(es=>es.map(e=>({text:e.textContent,href:e.getAttribute("href"),title:e.title,current:e.getAttribute("aria-current"),name:e.getAttribute("aria-label")})));
 const file=view+"-"+mode+"-runs.png";await p.screenshot({path:path.join(dir,file)});files.push(file);
 const mainText=(await $("main").innerText()).trim(),navText=(await $("nav").innerText()).trim(),stats={file,navRoster,navText,viewportWords:words(visibleViewport),visibleViewport,mainText,mainWords:words(mainText),navWords:words(navText),headerWords:words(await $(".mh").innerText()),toolLinks:await nav.count()};
 if(mode==="baseline"){r.baseline=stats;assert.equal(stats.toolLinks,0);await ctx.close();ctx=null;continue;}r.initial=stats;r.viewportDelta=r.initial.viewportWords-r.baseline.viewportWords;
 async function snap(label,edge,loc){
  await loc.waitFor();await loc.evaluate(e=>e.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"}));await p.mouse.move(0,0);await p.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
  const geometry=await loc.evaluate(e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,overflow:document.scrollingElement.scrollWidth-innerWidth,hits:[.2,.5,.8].flatMap(y=>[.2,.5,.8].map(x=>e.contains(document.elementFromPoint(r.x+r.width*x,r.y+r.height*y))))};});
  const focused=await loc.evaluate(e=>e===document.activeElement),paint=await loc.evaluate(paintInput);
  if(edge==="after"&&FOCUS.has(label))assert.equal(focused,true,label);
  const file=shot(view,label,edge);await p.screenshot({path:path.join(dir,file)});files.push(file);return {file,viewport:{width:w,height:h},geometry,paint,focused};
 }
 async function action(name,from,fn,to){const before=await snap(name,"before",from);await fn();const after=await snap(name,"after",to);r.actions.push({id:name,before,after});}
 const key=async loc=>{await loc.focus();await loc.press("Enter");},choose=async(s,name,buffer)=>{const el=id("pdf-"+s),event=p.waitForEvent("filechooser");await key(el);await(await event).setFiles({name,mimeType:"application/pdf",buffer});await id("pdf-name-"+s).waitFor();};
 const source=corpus[0],old=source.old,now=source.now,beforeHash=hash(old),afterHash=hash(now);
 const title=id("pdf-title"),prev=id("pdf-before"),next=id("pdf-after"),run=id("pdf-compare"),status=id("pdf-status"),row=id("pdf-change-0"),left=id("pdf-src-before-0"),right=id("pdf-src-after-0"),src=id("pdf-source-title"),back=id("pdf-source-back"),clear=id("pdf-cancel");
 await action("open",nav,()=>key(nav),title);
 await action("choose-before",prev,()=>choose("before","edition-before.pdf",old),id("pdf-name-before"));r.selection.before=await id("pdf-name-before").innerText();
 await action("choose-after",next,()=>choose("after","edition-after.pdf",now),id("pdf-name-after"));r.selection.after=await id("pdf-name-after").innerText();
 await action("compare",run,async()=>{await key(run);await row.waitFor();},status);r.result.count=await status.innerText();
 await action("change",row,async()=>{await key(row);await left.waitFor();},left);assert.equal(await row.getAttribute("aria-expanded"),"true");
 const qs=await $(".pdf-evidence blockquote").allInnerTexts();assert.deepEqual(qs,["Article 2. Notice within 12 days.","Article 2. Notice within 18 days."]);
 for(const [side,loc] of [["before",left],["after",right]]){
  await action("source-"+side,loc,()=>key(loc),src);r.result[side+"Page"]=await src.innerText();r.result[side]=await $("#pdf-page-text mark").innerText();
  assert.equal(await $(".pdf-card .pdf-filename").innerText(),side==="before"?r.selection.before:r.selection.after);
  const pageText=await $("#pdf-page-text").innerText();assert.ok(pageText.includes(r.result[side]));
  assert.ok(pageText.includes(side==="before"?"Article 1. Store all records locally.":"Article 3. Inspect the shipment."));
  await action("return-"+side,back,()=>key(back),loc);
 }
 await action("reset",clear,()=>key(clear),prev);assert.equal(await run.isEnabled(),false);
 await action("old-again",prev,()=>choose("before","edition-before.pdf",old),id("pdf-name-before"));
 await action("bad-file",next,()=>choose("after","broken.pdf",Buffer.from("Not a PDF")),id("pdf-name-after"));
 await action("deny",run,async()=>{await key(run);await p.locator("#pdf-status[role=alert]").waitFor();},status);r.denial=await status.innerText();assert.equal(await row.count(),0);
 await action("clear-denial",clear,()=>key(clear),prev);r.cancelCleared=(await run.isEnabled())===false&&(await status.count())===0;
 await action("scan-before",prev,()=>choose("before","edition-before.pdf",old),id("pdf-name-before"));
 const mixed=pdf([{lines:["Article 1. Store all records locally."]},{lines:[],image:true}]);
 await action("scan-after",next,()=>choose("after","mixed-scan.pdf",mixed),id("pdf-name-after"));
 await action("pause-ocr",run,async()=>{await key(run);await id("pdf-unreadable").waitFor();},status);
 r.partial={status:await status.innerText(),pages:await id("pdf-unreadable").innerText(),definite:await $(".pdf-list li").count()};
 await action("reset-ocr",clear,()=>key(clear),prev);assert.equal(await id("pdf-unreadable").count(),0);
 await action("close",id("pdf-close"),()=>key(id("pdf-close")),nav);assert.equal(await title.count(),0);
 assert.deepEqual(r.network,[]);assert.equal(r.downloads,0);r.unchanged=hash(old)===beforeHash&&hash(now)===afterHash;
 await p.waitForTimeout(300);const film=view+".webm";await finishRecordings(ctx,[[film,p]],vids,dir);ctx=null;const measure=measureFilm(path.join(dir,film),w,h);assertMovingFilm(measure);r.video={file:film,measure};files.push(film);await save();
 }}
 m.files=await manifestFor(dir,files.sort());m.status="complete";await save();
}catch(e){m.failure=String(e);await save();throw e;}finally{if(ctx)await ctx.close();await fs.rm(scratch,{force:true,recursive:true});}
