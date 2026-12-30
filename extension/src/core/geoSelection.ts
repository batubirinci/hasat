import type {Row} from "@hasat/shared";
import {sampleCSV} from "./stratifiedSample";
export type Point=readonly [number,number]; // longitude, latitude
type Item={i:number;p:Point};
export type Located={points:Item[];missing:number;invalid:number;bounds:Point[]};
export type Area={indices:number[];inside:number;boundary:number;outside:number;boundaryIndices:number[]};
const blank=(v:unknown)=>v==null||typeof v==="string"&&!v.trim();
function scalar(v:unknown,limit:number){if(typeof v!=="number"&&!(typeof v==="string"&&/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(v.trim())))return null;if(typeof v==="string"&&(v.trim().split(".")[1]??"").replace(/0+$/,"").length>7)return null;const n=Number(v);return Number.isFinite(n)&&Math.abs(n)<=limit&&Number(n.toFixed(7))===n?n:null;}
export function defaultAxes(cols:string[]):[string,string]{return cols.includes("latitude")&&cols.includes("longitude")?["latitude","longitude"]:["",""];}
/** Names, not coordinate magnitudes, decide defaults. An unlabelled numeric pair permits manual mapping only. */
export function geoEligible(cols:string[],rows:Row[]):boolean{
 if(defaultAxes(cols).every(Boolean))return true;
 for(const row of rows){let numeric=0,lat=false;for(const k of Object.keys(row)){const n=scalar(row[k],180);if(n===null)continue;numeric++;if(Math.abs(n)<=90)lat=true;if(numeric>=2&&lat)return true;}}
 return false;
}
export function locate(rows:Row[],lat:string,lon:string):Located{
 if(!lat||!lon||lat===lon)throw Error("fields");
 const points:Item[]=[];let missing=0,invalid=0,left=Infinity,right=-Infinity,low=Infinity,high=-Infinity;
 rows.forEach((r,i)=>{const a=Object.hasOwn(r,lat)?r[lat]:null,b=Object.hasOwn(r,lon)?r[lon]:null,y=scalar(a,90),x=scalar(b,180);
 if(!blank(a)&&y===null||!blank(b)&&x===null){invalid++;return;}if(x===null||y===null){missing++;return;}
 left=Math.min(x,left);right=Math.max(x,right);low=Math.min(y,low);high=Math.max(y,high);points.push({i,p:[x,y]});});
 if(points.length&&(right-left>60||high-low>60||low< -85||high>85))throw Error("extent");
 if(!points.length){low=left=-1;right=high=1;}
 const dx=Math.max((right-left)*.05,.00001),dy=Math.max((high-low)*.05,.00001);
 return {points,invalid,missing,bounds:[[Math.max(-180,left-dx),Math.max(-85,low-dy)],[Math.min(180,right+dx),Math.min(85,high+dy)]]};
}
type IP=readonly [bigint,bigint];const fixed=(p:Point):IP=>[BigInt(Math.round(p[0]*1e7)),BigInt(Math.round(p[1]*1e7))];
const turn=(a:IP,b:IP,p:IP)=>(b[0]-a[0])*(p[1]-a[1])-(b[1]-a[1])*(p[0]-a[0]);
const between=(a:bigint,b:bigint,x:bigint)=>a<=x&&x<=b||b<=x&&x<=a;
const on=(a:IP,b:IP,p:IP)=>turn(a,b,p)===0n&&between(a[0],b[0],p[0])&&between(a[1],b[1],p[1]);
const opp=(a:bigint,b:bigint)=>a<0n&&b>0n||b<0n&&a>0n;
function crosses(a:IP,b:IP,c:IP,d:IP){return on(a,b,c)||on(a,b,d)||on(c,d,a)||on(c,d,b)||opp(turn(a,b,c),turn(a,b,d))&&opp(turn(c,d,a),turn(c,d,b));}
export function validateRing(r:readonly Point[]):boolean{
 const n=r.length;if(n<3||n>128||r.some(p=>!p||scalar(p[0],180)===null||scalar(p[1],85)===null))return false;
 if([0,1].some(k=>Math.max(...r.map(p=>p[k]))-Math.min(...r.map(p=>p[k]))>60))return false;
 const q=r.map(fixed);if(new Set(q.map(p=>p.join(":"))).size<n)return false;let area=0n;
 for(let i=0;i<n;i++){const a=q[i],b=q[(i+1)%n],c=q[(i+2)%n];if(on(a,b,c)||on(b,c,a))return false;area+=a[0]*b[1]-a[1]*b[0];
 for(let j=i+2;j<n;j++)if(!(i===0&&j===n-1)&&crosses(a,b,q[j],q[(j+1)%n]))return false;}return area!==0n;
}
export function selectArea(m:Located,ring:readonly Point[]):Area{if(!validateRing(ring))throw Error("polygon");const q=ring.map(fixed),a:Area={indices:[],inside:0,outside:0,boundary:0,boundaryIndices:[]};
 for(const {i,p} of m.points){const t=fixed(p);let wind=0,bound=false;for(let j=0;j<q.length;j++){const u=q[j],v=q[(j+1)%q.length];if(on(u,v,t)){bound=true;break;}
 if(u[1]<=t[1]&&v[1]>t[1]&&turn(u,v,t)>0n)wind++;if(v[1]<=t[1]&&u[1]>t[1]&&turn(u,v,t)<0n)wind--;}
 if(wind||bound){a.indices.push(i);if(bound)a.boundaryIndices.push(i);a[bound?"boundary":"inside"]++;}else a.outside++;}return a;}
export const selectionCSV=(cols:string[],rows:Row[],s:Area)=>sampleCSV(cols,rows,s);
