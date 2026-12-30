// Browser-side geometry samples and independently replayable, full-decoding media gates.
// All measured content is produced by the real local application under CI; this module never changes it.
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {effectivePaint,assertReadable} from "./ux-wave2-visibility.mjs";

export function measureBudgetTarget(el){
 const associated=el instanceof HTMLInputElement&&el.labels?.length?el.labels[0]:el;
 const root=el.closest("#site-budget");
 const box=r=>({left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height});
 const sample=[.2,.5,.8];
 const measured=(r,owner)=>({...box(r),hit:sample.flatMap(y=>sample.map(x=>owner.contains(document.elementFromPoint(r.left+r.width*x,r.top+r.height*y))))});
 const explicitHidden=owner=>{
   for(let e=owner;e;e=e.parentElement)if(e.tagName==="DETAILS"&&!e.open&&!e.querySelector(":scope > summary")?.contains(owner))return true;
   return false;
 };
 const disabled=el=>Boolean(el.closest("button,input,textarea,select")?.matches(":disabled"));
 const paint=owner=>{
   const layers=[];
   for(let e=owner;e;e=e.parentElement){
     const s=getComputedStyle(e);layers.push({background:s.backgroundColor,opacity:Number(s.opacity),backgroundImage:s.backgroundImage,
       mixBlendMode:s.mixBlendMode,filter:s.filter,backdropFilter:s.backdropFilter,textShadow:s.textShadow,element:e.tagName.toLowerCase()});
   }
   return {color:getComputedStyle(owner).color,layers};
 };
 const probes=[],walker=document.createTreeWalker(associated,NodeFilter.SHOW_TEXT);
 for(let text=walker.nextNode();text;text=walker.nextNode()){
   const owner=text.parentElement;if(!text.data.trim()||explicitHidden(owner))continue;
   const range=document.createRange();range.setStart(text,text.data.length-text.data.trimStart().length);range.setEnd(text,text.data.trimEnd().length);
   probes.push({kind:"text",text:text.data.trim(),disabled:disabled(owner),rects:[...range.getClientRects()].map(r=>measured(r,owner)),paint:paint(owner)});
 }
 const selector="button,input,textarea,select,summary,a[href]";
 const controls=[...(associated.matches(selector)?[associated]:[]),...associated.querySelectorAll(selector)];
 for(const e of controls)if(!explicitHidden(e)){
   // A native checkbox's indicator is not text; its visible associated label is measured above.
   const checkbox=e instanceof HTMLInputElement&&e.type==="checkbox";
   probes.push({kind:checkbox?"native-checkbox":"control",text:e.getAttribute("aria-label")||e.textContent?.trim()||e.value||e.tagName,
     disabled:disabled(e),rects:[...e.getClientRects()].map(r=>measured(r,e)),paint:checkbox?null:paint(e)});
 }
 const focus=document.activeElement;
 return {target:measured(associated.getBoundingClientRect(),associated),viewport:{width:innerWidth,height:innerHeight},
   scrollX,scrollY,documentWidth:document.scrollingElement.scrollWidth,rootWidth:root?.clientWidth??null,rootScrollWidth:root?.scrollWidth??null,
   focus:{tag:focus?.tagName,id:focus?.id||"",target:el===focus},probes};
}

export function assertBudgetGeometry(g){
 const inView=r=>r&&[r.left,r.top,r.right,r.bottom,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0&&
   r.left>=-1&&r.top>=-1&&r.right<=g.viewport.width+1&&r.bottom<=g.viewport.height+1;
 const hit=r=>inView(r)&&r.hit?.length===9&&r.hit.every(v=>v===true);
 assert.ok(hit(g.target),"budget target clipped or covered: "+JSON.stringify(g.target));
 assert.ok(Math.abs(g.scrollX)<=1&&g.documentWidth<=g.viewport.width+1,"horizontal document overflow");
 if(g.rootWidth!==null)assert.ok(g.rootScrollWidth<=g.rootWidth+2,"horizontal budget overflow");
 assert.ok(g.probes?.length>0,"missing critical text/control measurements");
 let min=Infinity,active=0,disabled=0;
 for(const p of g.probes){
   assert.ok(p.rects?.length&&p.rects.every(hit),"unreadable/occluded budget target: "+JSON.stringify(p));
   assert.equal(typeof p.disabled,"boolean");
   if(p.disabled)disabled++;else active++;
   if(p.kind==="native-checkbox"){assert.equal(p.paint,null);continue;}
   const colors=effectivePaint(p.paint);
   if(!p.disabled){assertReadable(colors);min=Math.min(min,colors.ratio);}
 }
 // Test frames with disabled controls still have visible, readable labels and headings on screen;
 // disabled-only targets are explicitly counted rather than labelled normal-contrast passes.
 return {active,disabled,minContrast:Number.isFinite(min)?min:null};
}
function run(command,args,limit=96*1024*1024){
 const r=spawnSync(command,args,{maxBuffer:limit});
 assert.equal(r.error,undefined,command+" failed: "+r.error);
 assert.equal(r.status,0,command+" failed: "+r.stderr?.toString());
 assert.equal(r.stderr?.length,0,command+" reported decode errors: "+r.stderr?.toString());
 return r.stdout;
}
export function measureFilm(file,width,height){
 const probe=JSON.parse(run("ffprobe",["-v","error","-count_frames","-select_streams","v:0","-show_entries","stream=width,height,nb_read_frames","-of","json",file]).toString());
 assert.equal(probe.streams?.length,1);const s=probe.streams[0],count=Number(s.nb_read_frames);
 assert.equal(s.width,width);assert.equal(s.height,height);assert.ok(Number.isSafeInteger(count)&&count>0);
 const bytes=run("ffmpeg",["-v","error","-xerror","-err_detect","explode","-i",file,"-map","0:v:0","-vsync","0",
   "-vf","scale=96:64:flags=area","-pix_fmt","gray","-threads","1","-f","rawvideo","-"]);
 const per=96*64;assert.equal(bytes.length,count*per,"partial video decode");
 // A fixed 96x64 luminance grid ignores subpixel encoding noise. A transition must change at least
 // 48 cells by >=12/255 compared with a real earlier frame. Merely having many encoded frames is not motion.
 const first=bytes.subarray(0,per);let maxChangedPixels=0,significantFrames=0,anchor=first;
 for(let i=1;i<count;i++){
   const frame=bytes.subarray(i*per,(i+1)*per);
   let changed=0,changedFirst=0;
   for(let j=0;j<per;j++){if(Math.abs(frame[j]-anchor[j])>=12)changed++;if(Math.abs(frame[j]-first[j])>=12)changedFirst++;}
   maxChangedPixels=Math.max(changed,changedFirst,maxChangedPixels);
   if(changed>=48){significantFrames++;anchor=frame;}
 }
 return {decoded:count,width,height,maxChangedPixels,significantFrames};
}
export function assertMovingFilm(m){assert.ok(m.decoded>=9&&m.maxChangedPixels>=48&&m.significantFrames>=1,"static or too-short recording: "+JSON.stringify(m));}
export function assertChangedPixels(a,b,pixels){
 assert.equal(a.length,pixels*3);assert.equal(b.length,a.length);
 let changed=0;for(let i=0;i<a.length;i+=3)if(Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]))>=12)changed++;
 assert.ok(changed>=8,"action did not change rendered pixels");return changed;
}
export function readActionFrame(file,width,height){
 const bytes=run("ffmpeg",["-v","error","-xerror","-err_detect","explode","-i",file,"-frames:v","1","-pix_fmt","rgb24","-threads","1","-f","rawvideo","-"]);
 assert.equal(bytes.length,width*height*3,"incorrect screenshot dimensions/pixels");return bytes;
}
