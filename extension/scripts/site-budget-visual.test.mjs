import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from "node:fs";
import path from "node:path";import {tmpdir} from "node:os";import {execFileSync} from "node:child_process";
import {assertBudgetGeometry,measureFilm,assertMovingFilm,assertChangedPixels} from "./site-budget-visual.mjs";
const rect={left:20,top:30,right:160,bottom:52,width:140,height:22,hit:Array(9).fill(true)};
const style=(background,opacity=1)=>({background,opacity,backgroundImage:"none",mixBlendMode:"normal",filter:"none",backdropFilter:"none",textShadow:"none",element:"button"});
const paint=(color,opacity=1)=>({color,layers:[style("rgb(255, 255, 255)",opacity),style("rgb(255, 255, 255)")]});
const good=()=>({viewport:{width:390,height:844},scrollX:0,documentWidth:390,rootWidth:220,rootScrollWidth:220,target:rect,
  probes:[{kind:"text",text:"Safety warning",disabled:false,rects:[rect],paint:paint("rgb(0, 0, 0)")}]});
test("visible readable controls pass; low contrast, hidden text, occlusion, clipping, scroll overflow and missing measurements deny",()=>{
 assertBudgetGeometry(good());
 for(const mutate of [
  g=>g.probes[0].paint=paint("rgb(200, 200, 200)"),
  g=>g.probes[0].paint=paint("rgb(0, 0, 0)",.15),
  g=>g.probes[0].rects=[],
  g=>g.probes[0].rects=[{...rect,hit:[false,...rect.hit.slice(1)]}],
  g=>g.probes[0].rects=[{...rect,left:-5}],
  g=>g.documentWidth=600,
  g=>g.scrollX=12,
  g=>g.target={...rect,top:-4},
  g=>g.probes=[]
 ]){const g=good();mutate(g);assert.throws(()=>assertBudgetGeometry(g));}
});
test("low contrast is exempt only for an actually disabled control; its geometry still counts",()=>{
 const g=good();g.probes[0].disabled=true;g.probes[0].paint=paint("rgb(120, 120, 120)",.45);assertBudgetGeometry(g);
 g.probes[0].rects=[{...rect,hit:Array(9).fill(false)}];assert.throws(()=>assertBudgetGeometry(g));
});
test("unchanged decoded pixels are rejected; real state change is accepted",()=>{
 const a=Buffer.alloc(3000),b=Buffer.from(a);assert.throws(()=>assertChangedPixels(a,b,1000));
 for(let i=0;i<30;i++)b[i]=255;assertChangedPixels(a,b,1000);
});
test("full real WebM decode rejects motionless film, accepts meaningful motion and rejects truncated bytes",()=>{
 const dir=mkdtempSync(path.join(tmpdir(),"h05-visual-oracle-"));
 try{
  const still=path.join(dir,"still.webm"),moving=path.join(dir,"moving.webm");
  const enc=["-an","-c:v","libvpx-vp9","-pix_fmt","yuv420p"];
  execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","color=c=black:s=160x96:r=12:d=2",...enc,still]);
  execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","color=c=black:s=160x96:r=12:d=1","-f","lavfi","-i","color=c=white:s=160x96:r=12:d=1","-filter_complex","[0:v][1:v]concat=n=2:v=1:a=0",...enc,moving]);
  const a=measureFilm(still,160,96),b=measureFilm(moving,160,96);
  assert.ok(a.decoded>=20);assert.throws(()=>assertMovingFilm(a));assertMovingFilm(b);
  assert.throws(()=>measureFilm(moving,390,844));
  const cut=path.join(dir,"truncated.webm");writeFileSync(cut,readFileSync(moving).subarray(0,64));
  assert.throws(()=>measureFilm(cut,160,96));
  console.log(JSON.stringify({still:a,moving:b}));
 }finally{rmSync(dir,{recursive:true,force:true});}
});
