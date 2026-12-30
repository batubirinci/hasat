// Real Chromium negative controls for the measurement gate; synthetic HTML, no extension or network.
// These controls are separate from all product action frames/videos so they cannot count as product evidence.
import {chromium} from "playwright";import assert from "node:assert/strict";import fs from "node:fs/promises";import path from "node:path";
import {measureBudgetTarget,assertBudgetGeometry} from "./site-budget-visual.mjs";
const out=path.resolve(process.env.H05_EVIDENCE||"artifacts/site-budget");
const browser=await chromium.launch({channel:"chromium",headless:true,chromiumSandbox:true,args:["--host-resolver-rules=MAP * ~NOTFOUND"]});
try{
 const page=await browser.newPage({viewport:{width:390,height:844}});await page.route(/^https?:/i,r=>r.abort());
 const cases=[
  ["readable",'<button id="probe">Clear label</button>',"",true],
  ["low-contrast",'<button id="probe">Low contrast</button>',"button{color:#ccc}",false],
  ["covered",'<button id="probe">Blocked button</button><div id="overlay"></div>',"#overlay{position:absolute;left:20px;top:20px;width:160px;height:40px;z-index:3;background:#fff}",false],
  ["clipped",'<div style="width:30px;overflow:hidden"><button id="probe">Clipped text</button></div>',"button{white-space:nowrap}",false],
  ["outside",'<button id="probe">Outside viewport</button>',"button{position:absolute;left:900px;top:20px}",false],
  ["disabled",'<button disabled id="probe">Disabled control</button>',"button{opacity:.3}",true],
 ];
 const evidence=[];
 for(const [name,html,css,expected] of cases){
  await page.setContent('<html><head><style>html,body{background:#fff;color:#111}body{margin:20px;font:14px sans-serif}button{width:160px;height:40px;background:#fff;color:#111;box-sizing:border-box}'+css+'</style></head><body>'+html+'</body></html>');
  const geometry=await page.locator("#probe").evaluate(measureBudgetTarget);let result,problem=null;
  try{result=assertBudgetGeometry(geometry);}catch(e){problem=String(e);}
  assert.equal(problem===null,expected,name+" negative control returned the wrong decision");
  if(name==="disabled")assert.ok(result.disabled>0&&result.active===0);
  evidence.push({name,expected,geometry,problem,result});
 }
 await fs.mkdir(out,{recursive:true});await fs.writeFile(path.join(out,"visual-negative-controls.json"),JSON.stringify(evidence,null,2));
 console.log("Real Chromium geometry and contrast controls:",evidence.map(x=>x.name).join(", "));
}finally{await browser.close();}
