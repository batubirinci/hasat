import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import {execFileSync} from "node:child_process";
import {budget, compareFrames, chipVisibility} from "./ux-wave2-metrics.mjs";
import {dictionary} from "./ux-copy-metrics.mjs";
const c=JSON.parse(await fs.readFile(new URL("./ux-wave2-contract.json",import.meta.url),"utf8"));
for(const lang of ["tr","en"]) test("freeze shorter, meaningful "+lang+" helpers",async()=>{
  const raw=execFileSync("git",["show",c.base+":extension/src/ui/i18n/"+lang+".ts"],{encoding:"utf8"});
  const base=Object.fromEntries([...raw.matchAll(/^  "([^"]+)": ("(?:[^"\\]|\\.)*"),$/gm)].map(m=>[m[1],JSON.parse(m[2])]));
  const current=await dictionary(".",lang);
  console.log(lang,budget(base,current,c.items,lang));
  for(const key of ["maps.notMaps","maps.how","images.needPermission","runs.noMatch","runs.noDaemon",
      "recipes.needDaemon","preActions.destructiveBlocked","recipe.make","common.cancelPick","run.notSaved"]) {
    assert.ok(base[key]);assert.equal(current[key],base[key],key);
  }
});
test("rejects unchanged, clipped, hidden, non-comparable or relabelled states",()=>{
  const a={width:390,height:844,key:"list",theme:"dark",lang:"tr",words:12,lines:3,visibleWords:28,controls:["Geri"],paint:{foreground:[0,0,0],background:[255,255,255],ratio:21},style:{color:"black",fontSize:"13px",opacity:"1"}};
  const b={...a,words:8,lines:2,visibleWords:24};compareFrames(a,b);
  for(const change of [{words:12},{words:0},{lines:4},{lines:0},{visibleWords:28},{controls:[]},{lang:"en"},{width:520},{style:{...a.style,opacity:0}}])assert.throws(()=>compareFrames(a,{...b,...change}));
});
test("identifies a partly cut row but does not count offscreen rows",()=>{
  const chips=[{top:2,bottom:32},{top:38,bottom:68},{top:74,bottom:104},{top:110,bottom:140}];
  assert.deepEqual(chipVisibility({top:0,bottom:92},chips),{visible:[0,1],partial:[2]});
  assert.deepEqual(chipVisibility({top:0,bottom:106},chips),{visible:[0,1,2],partial:[]});
});
import {effectivePaint,assertReadable,assertRoster,assertColumnFocus,RESULT_COLUMNS} from "./ux-wave2-visibility.mjs";
const flat=(background,opacity=1)=>({background,opacity,backgroundImage:"none",filter:"none",backdropFilter:"none",mixBlendMode:"normal",textShadow:"none",element:"div"});
test("effective contrast traverses translucent ancestors; identical own styles cannot hide a 1:1 failure",()=>{
 const sample=(color,opa=1)=>effectivePaint({color:"rgb(143, 136, 118)",layers:[flat("rgba(0, 0, 0, 0)"),flat(color,opa),flat("rgb(31, 29, 23)")]});
 const good=sample("rgb(31, 29, 23)"),bad=sample("rgb(143, 136, 118)"),faded=sample("rgba(0, 0, 0, 0)",.1);
 const layered=effectivePaint({color:"rgb(0, 0, 0)",layers:[flat("rgba(255, 255, 255, 0.5)"),flat("rgb(0, 0, 0)",.5),flat("rgb(255, 255, 255)")]});
 assert.deepEqual(layered.foreground,[127.5,127.5,127.5]);assert.deepEqual(layered.background,[191.25,191.25,191.25]);
 assert.ok(Math.abs(good.ratio-4.77478)<.0001);assertReadable(good);
 assert.equal(bad.ratio,1);assert.throws(()=>assertReadable(bad),/contrast/);assert.throws(()=>assertReadable(faded),/contrast/);
 const a={width:390,height:844,key:"maps",theme:"dark",lang:"tr",words:12,lines:3,visibleWords:28,controls:["Geri"],style:{color:"rgb(143, 136, 118)",backgroundColor:"transparent"},paint:good};
 const b={...a,words:7,lines:2,visibleWords:23};compareFrames(a,b);
 assert.throws(()=>compareFrames(a,{...b,paint:bad}),/contrast/);
 const stillReadable=effectivePaint({color:"rgb(0, 0, 0)",layers:[flat("rgb(255, 255, 255)")]});
 assertReadable(stillReadable);assert.throws(()=>compareFrames(a,{...b,paint:stillReadable}),/paint/);
 assert.throws(()=>effectivePaint({color:"rgb(0, 0, 0)",layers:[{...flat("rgb(20, 20, 20)"),backgroundImage:"linear-gradient(black,white)"}]}),/unsupported/);
 assert.throws(()=>effectivePaint({color:"rgb(0, 0, 0)",layers:[flat("rgba(0, 0, 0, 0)") ]}));
});
test("every real result field matters, including derived fields; last-only, duplicates, middle loss, hidden or unreachable fail",()=>{
 assertRoster(RESULT_COLUMNS);for(const cols of [[RESULT_COLUMNS.at(-1)],RESULT_COLUMNS.filter((_,i)=>i!==3),[...RESULT_COLUMNS].reverse(),RESULT_COLUMNS.map((v,i)=>i===3?RESULT_COLUMNS[0]:v)])assert.throws(()=>assertRoster(cols),/column/);
 const all=RESULT_COLUMNS.map(name=>({name,focused:true,withinClip:true,hit:true,tabIndex:0}));
 assertColumnFocus(all);for(const change of [{focused:false},{withinClip:false},{hit:false},{tabIndex:-1}])assert.throws(()=>assertColumnFocus(all.map((r,i)=>i===3?{...r,...change}:r)),/column/);
});
