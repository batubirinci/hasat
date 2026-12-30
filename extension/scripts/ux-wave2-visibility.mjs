import assert from "node:assert/strict";

export const INPUT_COLUMNS=["current_price","old_price","member_price","other"];
// Four true source columns; cleaning also inserts an amount beside each of the three currency columns.
export const RESULT_COLUMNS=["current_price","current_price_amount","old_price","old_price_amount","member_price","member_price_amount","other"];
export function assertRoster(actual, expected=RESULT_COLUMNS) {
  assert.deepEqual(actual,expected,"missing, duplicate or misordered column");
}
export function assertColumnFocus(records) {
  assertRoster(records.map(r=>r.name));
  for(const r of records)assert.ok(r.focused&&r.tabIndex===0&&r.withinClip&&r.hit,
    "column not fully visible, focused or hit-testable: "+r.name);
}

// Browser-side serialization. All current helpers are plain text over flat product surfaces.
// Unsupported paint (image/gradient, filter, blending etc.) fails closed rather than inventing a contrast ratio.
export function paintInput(el) {
  const layers=[];
  for(let e=el;e;e=e.parentElement) {
    const s=getComputedStyle(e);
    layers.push({background:s.backgroundColor,opacity:Number(s.opacity),backgroundImage:s.backgroundImage,
      mixBlendMode:s.mixBlendMode,filter:s.filter,backdropFilter:s.backdropFilter, textShadow:s.textShadow,
      element:e.tagName.toLowerCase()});
  }
  return {color:getComputedStyle(el).color,layers};
}
function rgba(s){
  const m=/^rgba?\((\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?)(?:,\s*([\d.]+))?\)$/.exec(s);
  assert.ok(m,"unsupported computed sRGB color: "+s);
  const a=[Number(m[1]),Number(m[2]),Number(m[3]),m[4]===undefined?1:Number(m[4])];
  assert.ok(a.slice(0,3).every(x=>x>=0&&x<=255)&&a[3]>=0&&a[3]<=1);return a;
}
function over(top,bottom){
  const a=top[3]+bottom[3]*(1-top[3]);
  if(!a)return [0,0,0,0];
  return [...top.slice(0,3).map((v,i)=>(v*top[3]+bottom[i]*bottom[3]*(1-top[3]))/a),a];
}
const lum=col=>{
  const x=col.slice(0,3).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
  return .2126*x[0]+.7152*x[1]+.0722*x[2];
};
export function effectivePaint(input){
  let fg=rgba(input.color),bg=[0,0,0,0];
  for(const s of input.layers){
    assert.ok(s.backgroundImage==="none"&&s.filter==="none"&&s.backdropFilter==="none"&&s.mixBlendMode==="normal"&&s.textShadow==="none","unsupported non-flat paint at "+s.element);
    assert.ok(Number.isFinite(s.opacity)&&s.opacity>=0&&s.opacity<=1);
    const surf=rgba(s.background);
    fg=over(fg,surf);bg=over(bg,surf);
    fg[3]*=s.opacity;bg[3]*=s.opacity;
  }
  assert.ok(fg[3]>.999999&&bg[3]>.999999,"unknown canvas behind translucent root");
  const a=lum(fg),b=lum(bg);
  return {foreground:fg.slice(0,3),background:bg.slice(0,3),ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
}
export function assertReadable(paint){
  assert.ok(paint&&Array.isArray(paint.foreground)&&Array.isArray(paint.background)&&
    Number.isFinite(paint.ratio)&&paint.ratio>=4.5,"body text effective contrast below 4.5:1 or unknown");
}
