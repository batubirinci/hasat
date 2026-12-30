import {expect,it} from "vitest";
import {toCSV,type Row} from "@hasat/shared";
import {locate,selectArea,validateRing,geoEligible,defaultAxes,selectionCSV,type Point} from "../src/core/geoSelection";
const rect:Point[]=[[-2,-1],[2,-1],[2,1],[-2,1]];
const cases=Array.from({length:50},(_,i)=>{const [x,y]=i<24?[(i%7-3)/2,(i%3-1)/2]:i<34?[[-2,0],[2,0],[0,-1],[0,1],[-2,1]][i%5]:[(i%2===0?3:0),(i%2===0?0:2)];return {id:i+1,latitude:y,longitude:x};});
it("classifies 50 known points by independent rectangle inequalities; keeps duplicate source rows, order, boundary, exact CSV",()=>{
 const rows:Row[]=[...cases,{id:51,latitude:null,longitude:2},{id:52,latitude:12,longitude:"nan"},{id:53,latitude:-92,longitude:0}];const old=JSON.stringify(rows);
 const m=locate(rows,"latitude","longitude");expect(m.missing).toBe(1);expect(m.invalid).toBe(2);
 const a=selectArea(m,rect),inRect=(x:number,y:number)=>Math.abs(x)<=2&&Math.abs(y)<=1;
 const expected=cases.map((r,i)=>inRect(r.longitude,r.latitude)?i:-1).filter(i=>i>=0);
 expect(a.indices).toEqual(expected);expect(a.inside).toBe(24);expect(a.boundary).toBe(10);expect(a.outside).toBe(16);
 expect(selectionCSV(["id","latitude","longitude"],rows,a)).toBe(toCSV(["id","latitude","longitude"],expected.map(i=>rows[i])));
 expect(JSON.stringify(rows)).toBe(old);
});
it("fails closed for empty, line, crossed, overlapping or doubled back rings",()=>{
 for(const p of [[],[[0,0],[1,0],[2,0]],[[0,0],[2,2],[0,2],[2,0]],[[0,0],[2,0],[1,0],[1,1]],[[0,0],[2,0],[2,1],[0,0]]])expect(validateRing(p as unknown as Point[])).toBe(false);
 expect(validateRing(rect)).toBe(true);
});
it("accepts concave rings in either direction and separates edge points",()=>{
 const ring:Point[]=[[0,0],[4,0],[4,1],[1,1],[1,4],[0,4]];
 const rows=[{a:.5,b:3},{a:2,b:2},{a:3,b:1},{a:1,b:1}];const m=locate(rows,"a","b");
 for(const r of [ring,[...ring].reverse()]){const a=selectArea(m,r);expect(a.indices).toEqual([0,2,3]);expect([a.inside,a.boundary,a.outside]).toEqual([1,2,1]);}
});
it("never guesses custom or ambiguous columns, rejects unsuitable extents, partial values and excessive precision",()=>{
 expect(defaultAxes(["lat","lon"])).toEqual(["",""]);expect(defaultAxes(["latitude","longitude"])).toEqual(["latitude","longitude"]);
 expect(()=>locate([{a:0,b:-179},{a:0,b:179}],"a","b")).toThrow();expect(()=>locate([{a:89,b:45}],"a","b")).toThrow();
 expect(()=>locate(cases,"latitude","latitude")).toThrow();
 expect(locate([{a:"1x",b:1},{a:false,b:1},{a:"1,5",b:0},{a:"0.000000001",b:0}],"a","b").invalid).toBe(4);
});

it("uses the existing protected subset writer and never offers a map on text-only columns",()=>{
 expect(geoEligible(["name","city"],[{name:"A",city:"B"}])).toBe(false);
 expect(geoEligible(["a","b"],[{a:"-3.2",b:"8.3"}])).toBe(true);
 const rows=[{"=title":"  =SUM(1)",lat:1,lon:2}],sel=selectArea(locate(rows,"lat","lon"),[[0,0],[3,0],[3,3],[0,3]]);
 expect(selectionCSV(["=title","lat","lon"],rows,sel)).toBe("﻿'=title,lat,lon\r\n'  =SUM(1),1,2");
});
