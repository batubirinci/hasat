import {useLayoutEffect,useMemo,useRef,useState} from "react";
import {createPortal} from "react-dom";
import {cellText,type Row} from "@hasat/shared";
import {defaultAxes,locate,selectArea,validateRing,selectionCSV,type Point,type Area} from "../../core/geoSelection";
import {t} from "../i18n";import {download} from "../shared";
type Props={columns:string[];rows:Row[];verify:()=>Promise<boolean>;onClose:()=>void};
export function GeoDialog({columns,rows,verify,onClose}:Props){
 const dl=useRef<HTMLDialogElement>(null),heading=useRef<HTMLHeadingElement>(null);
 const source=useRef({rows,columns:[...columns]}),live=useRef({rows,columns,verify}),epoch=useRef(0),lock=useRef(false);
 const [axes,setAxes]=useState(()=>defaultAxes(columns)),[ring,R]=useState<Point[]>([]),[cursor,C]=useState<Point|null>(null);
 const [typed,U]=useState(["",""]),[result,S]=useState<Area|null>(null),[stale,F]=useState(false),[busy,B]=useState(false),[saved,D]=useState(false),[page,P]=useState(0);
 const axesOK=axes.every(Boolean)&&axes[0]!==axes[1],map=useMemo(()=>{try{return axesOK?locate(rows,...axes):null;}catch{return null;}},[rows,axes,axesOK]),valid=useMemo(()=>validateRing(ring),[ring]);
 const changed=()=>live.current.rows!==source.current.rows||live.current.columns.length!==source.current.columns.length||live.current.columns.some((v,i)=>v!==source.current.columns[i]);
 useLayoutEffect(()=>{live.current={rows,columns,verify};if(changed()){epoch.current++;F(true);S(null);}},[rows,columns,verify]);
 useLayoutEffect(()=>{const d=dl.current!;d.showModal();return()=>{epoch.current++;d.close();};},[]);
 useLayoutEffect(()=>{heading.current?.focus();},[stale,result]);
 function close(){epoch.current++;dl.current?.close();onClose();}
 function reset(){R([]);C(null);U(["",""]);S(null);D(false);P(0);}
 async function act(save:boolean){if(lock.current||!map||!valid||stale)return;lock.current=true;B(true);D(false);const id=++epoch.current;
 let ok=false;try{ok=await live.current.verify();}catch{/* unavailable: deny */}if(id!==epoch.current)return;
 lock.current=false;B(false);if(!ok||changed()){F(true);S(null);return;}
 if(save){if(result?.indices.length){download("hasat-area.csv",selectionCSV(columns,rows,result),"text/csv;charset=utf-8");D(true);}}
 else{S(selectArea(map,ring));P(0);}}
 const [[x0,y0],[x1,y1]]=map?.bounds??[[-1,-1],[1,1]],W=400,H=224;
 const point=(x:number,y:number):Point=>[+Math.max(x0,Math.min(x1,x)).toFixed(7),+Math.max(y0,Math.min(y1,y)).toFixed(7)];
 const c=cursor??point((x0+x1)/2,(y0+y1)/2),plot=([x,y]:Point):Point=>[(x-x0)/(x1-x0)*W,(y1-y)/(y1-y0)*H];
 const corners=ring.map(q=>plot(q).join(",")).join(" "),[cx,cy]=plot(c);function add(p:Point){if(!busy&&ring.length<128){R(r=>[...r,p]);C(p);}}
 const exact=typed.every(v=>/^[+-]?(?:\d+(?:\.\d{0,7})?|\.\d{1,7})$/.test(v.trim()))&&Number(typed[0])>=y0&&Number(typed[0])<=y1&&Number(typed[1])>=x0&&Number(typed[1])<=x1;
 const edges=useMemo(()=>new Set(result?.boundaryIndices),[result]);
 const key=columns.find(k=>["name","title","id"].includes(k))??columns.find(k=>!axes.includes(k))??columns[0];
 return createPortal(<dialog className="recipient-dialog geo-dialog" aria-labelledby="geo-title" ref={dl} onCancel={e=>{e.preventDefault();close();}}><div className="recipient-body">
 <h2 id="geo-title" tabIndex={-1} ref={heading}>{t(result?"geo.results":"geo.open")}</h2>
 {stale?<p role="alert">{t("recipient.changed")}</p>:result?<><p id="geo-count">{t("geo.result",{n:result.indices.length,b:result.boundary})}</p><div className="recipient-scroll" tabIndex={0} aria-label={t("geo.results")}><table><thead><tr><th>#</th><th>{key}</th><th>{t("geo.position")}</th></tr></thead><tbody>{result.indices.slice(page*20,20+page*20).map(i=><tr key={i}><th scope="row">{i+1}</th><td>{cellText(rows[i][key])}</td><td>{t(edges.has(i)?"geo.edge":"geo.inside")}</td></tr>)}</tbody></table></div>
 {result.indices.length>20&&<div className="recipient-pager"><button className="btn btn-secondary" disabled={!page} aria-label={t("recipient.prev")} onClick={()=>P(page-1)}>‹</button><span>{page+1}/{Math.ceil(result.indices.length/20)}</span><button className="btn btn-secondary" aria-label={t("recipient.next")} disabled={(page+1)*20>=result.indices.length} onClick={()=>P(page+1)}>›</button></div>}
 {saved&&<p role="status">{t("geo.saved")}</p>}</>:<><div className="geo-pair">{(["geo.lat","geo.lon"] as const).map((k,i)=><label key={k}>{t(k)}<select className="input" disabled={busy} value={axes[i]} onChange={e=>{setAxes(i===0?[e.target.value,axes[1]]:[axes[0],e.target.value]);reset();}}><option value="">{t("sample.choose")}</option>{columns.map(k=><option key={k}>{k}</option>)}</select></label>)}</div>
 {axesOK&&!map&&<p role="alert">{t("geo.extent")}</p>}
 {map&&<><p>{t("geo.stats",{n:map.points.length,m:map.missing,i:map.invalid})}</p>{!!map.points.length&&<>
 <svg role="application" aria-label={t("geo.map")} aria-describedby="geo-keys" className="geo-map" viewBox={`0 0 ${W} ${H}`} tabIndex={0}
 onClick={e=>{if(busy)return;const svg=e.currentTarget,m=svg.getScreenCTM();if(!m)return;const p=new DOMPoint(e.clientX,e.clientY).matrixTransform(m.inverse());if(p.x<0||p.x>W||p.y<0||p.y>H)return;svg.focus();add(point(x0+(x1-x0)*p.x/W,y1-(y1-y0)*p.y/H));}}
 onKeyDown={e=>{if(busy)return;const [x,y]=c,step=e.shiftKey?10:100;
 const moves:Record<string,Point>={ArrowLeft:point(x-(x1-x0)/step,y),ArrowRight:point(x+(x1-x0)/step,y),ArrowDown:point(x,y-(y1-y0)/step),ArrowUp:point(x,y+(y1-y0)/step)};
 if(moves[e.key]){e.preventDefault();C(moves[e.key]);}else if(e.key==="Enter"||e.key===" "){e.preventDefault();add(c);}else if(e.key==="Backspace"){e.preventDefault();R(r=>r.slice(0,-1));}}}>
 {map.points.map(({i,p})=>{const [x,y]=plot(p);return <circle key={i} cx={x} cy={y} r="2" fill="currentColor"/>;})}
 {ring.length>=3&&<polygon points={corners} fill="currentColor" opacity=".15"/>}<polyline points={corners} fill="none" stroke="currentColor"/>
 {ring.map((p,i)=>{const [x,y]=plot(p);return <rect key={i} x={x-2} y={y-2} width="4" height="4" fill="currentColor"/>;})}
 <path d={`M${cx-5} ${cy}h10m-5 -5v10`} stroke="currentColor" strokeWidth="2"/></svg>
 <p aria-live="polite">{t("geo.vertices",{n:ring.length})}</p>
 <details><summary>{t("geo.precise")}</summary><p id="geo-keys">{t("geo.keys")}</p><div className="geo-pair">{(["geo.lat","geo.lon"] as const).map((k,i)=><label key={k}>{t(k)}<input type="text" className="input" inputMode="decimal" disabled={busy} value={typed[i]} onChange={e=>U(i===0?[e.target.value,typed[1]]:[typed[0],e.target.value])}/></label>)}</div><button className="btn btn-secondary" disabled={!exact||busy||ring.length>=128} onClick={()=>add([Number(typed[1]),Number(typed[0])])}>{t("geo.add")}</button></details>
 {ring.length>=3&&!valid&&<p role="alert">{t("geo.invalidRing")}</p>}
 <div className="actions"><button className="btn btn-secondary" disabled={!ring.length||busy} onClick={()=>R(r=>r.slice(0,-1))}>{t("geo.undo")}</button><button className="btn btn-secondary" disabled={!ring.length||busy} onClick={reset}>{t("geo.reset")}</button></div></>}</>}</>}
 <div className="actions"><button className="btn btn-secondary" onClick={close}>{t("common.cancel")}</button>{stale?<button className="btn btn-primary" onClick={()=>location.reload()}>{t("recipient.refresh")}</button>:result?<><button className="btn btn-secondary" disabled={busy} onClick={()=>{S(null);D(false);}}>{t("recipient.edit")}</button><button className="btn btn-primary" disabled={busy||!result.indices.length} onClick={()=>void act(true)}>{t("geo.export")}</button></>:<button className="btn btn-primary" disabled={!valid||busy||!map?.points.length} onClick={()=>void act(false)}>{t("geo.preview")}</button>}</div>
 </div></dialog>,document.body);
}
