import fs from "node:fs/promises";import path from "node:path";import assert from "node:assert/strict";import {verify} from "./stock-proof.mjs";import {hash} from "./stock-fixture.mjs";import {readActionFrame,assertChangedPixels,measureFilm,assertMovingFilm} from "./site-budget-visual.mjs";
const [out,c,t]=process.argv.slice(2),m=JSON.parse(await fs.readFile(path.join(out,"manifest.json")));verify(m,c,t);
for(const f of m.files){assert.equal(f.file,path.basename(f.file));const data=await fs.readFile(path.join(out,f.file));assert.equal(f.bytes,data.length);assert.equal(f.sha256,hash(data));}
for(const a of m.actions){const w=Number(a.v.split("-")[1]),h=w===390?844:840;assertChangedPixels(readActionFrame(path.join(out,a.before),w,h),readActionFrame(path.join(out,a.after),w,h),w*h);}
for(const v of m.videos){const x=measureFilm(path.join(out,v.file),v.width,v.height);assertMovingFilm(x);for(const k of Object.keys(x))assert.equal(x[k],v[k]);}
console.log(JSON.stringify({views:m.views.length,actions:m.actions.length,frames:m.frames.length,videos:m.videos.length,decoded:"complete"}));
