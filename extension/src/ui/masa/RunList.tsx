import {coherentPairedRead} from "../workspace-peer";
import { useCallback, useEffect, useRef, useState } from "react";
import { onWorkspaceChange } from "../../workspace-events";
import { listTables, type TableStatus } from "../../db";
import { useBridgeStatus } from "../daemon";
import { dateTime, duration, num, t } from "../i18n";
import { Button, Chip, EmptyState, Select, STATUS_TONE } from "../kit";
import { openRow } from "./common";
import { routeHash } from "./route";
import { filterRuns, fromDaemon, fromPanel, mergeRuns, SOURCES, type DaemonRun, type DaemonRuns, type RunFilter, type RunItem } from "./runs";

export const PAGE = 50;
const STATUSES: TableStatus[] = ["running", "completed", "partial", "failed", "cancelled"];

/**
 * Çalıştırmalar: this browser's panel runs (IndexedDB) and, when the daemon is connected, its runs a page at a time,
 * newest first, filterable by source and status. Every 2 s the panel runs are re-read (a run started in the side panel
 * shows up) and, while a loaded daemon run is running, the daemon's first page and its running runs beyond it.
 */
export function RunList() {
  const bridge = useBridgeStatus();
  const connected = bridge === "connected";
  const bridgeRef=useRef(bridge),lastBridge=useRef(bridge);bridgeRef.current=bridge;
  type Snapshot={revision:string,panel:RunItem[],daemon:RunItem[],total:number};
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null),cache=useRef<Snapshot|null>(null);
  const [filter,setFilter]=useState<RunFilter>({source:"all",status:"all"});
  const [err,setErr]=useState(false),gen=useRef(0),busy=useRef(false);
  const read=useCallback(async(mode:"initial"|"poll"|"more"|"invalidate")=>{
    if(mode==="poll"&&busy.current)return;
    const n=++gen.current;busy.current=true;
    if(mode==="invalidate"){cache.current=null;setSnapshot(null);setErr(false);}
    try{
      const {revision,value}=await coherentPairedRead(async (rev,available,call)=>{
        const prev=cache.current?.revision===rev?cache.current:null;
        const running=(prev?.daemon??[]).filter(x=>x.status==="running").map(x=>x.key.slice(1));
        const getDaemon=async()=>{
          if(!available||(mode==="poll"&&prev&&!running.length))return {daemon:prev?.daemon??[],total:prev?.total??0};
          const offset=mode==="more"&&prev?prev.daemon.length:0;
          const r=await call<DaemonRuns>("list_runs",{offset,limit:PAGE});
          const seen=new Set(r.runs.map(x=>x.run_id));
          const rest=mode==="poll"?await Promise.all(running.filter(id=>!seen.has(id)).map(run_id=>
            call<DaemonRun>("get_run",{run_id,limit:1}).then(fromDaemon))):[];
          return {daemon:mergeRuns(mode==="initial"?[]:prev?.daemon??[],r.runs.map(fromDaemon),rest),total:r.total??offset+r.runs.length};
        };
        const [ts,d]=await Promise.all([listTables(),getDaemon()]);
        return {panel:ts.map(m=>fromPanel({...m,id:m.id!})),...d};
      },()=>bridgeRef.current);
      if(gen.current===n){const next={revision,...value};cache.current=next;setSnapshot(next);setErr(false);}
    }catch{if(gen.current===n){cache.current=null;setSnapshot(null);setErr(true);}}
    finally{if(gen.current===n)busy.current=false;}
  },[]);
  useEffect(()=>{
    void read("initial");
    const stop=onWorkspaceChange(()=>void read("invalidate")),i=setInterval(()=>void read("poll"),2000);
    return ()=>{stop();clearInterval(i);gen.current++;busy.current=false;};
  },[read]);
  useEffect(()=>{const prev=lastBridge.current;lastBridge.current=bridge;if(prev!==null&&prev!==bridge)void read("initial");},[bridge,read]);
  const panel=snapshot?.panel??null,daemon=snapshot?.daemon??[],total=snapshot?.total??0;
  const all=mergeRuns(panel??[],daemon);
  const shown = filterRuns(all, filter);
  return (
    <div className="page">
      <header className="page-head">
        <h1>{t("nav.runs")}</h1>
        <div className="actions">
          <a className="btn btn-secondary" href={routeHash({page:"catalog-match"})}>{t("match.title")}</a>
          <Select<RunFilter["source"]>
            label={t("runs.colSource")}
            value={filter.source}
            options={[{ value: "all", label: t("runs.allSources") }, ...SOURCES.map((s) => ({ value: s, label: t(`source.${s}`) }))]}
            onChange={(source) => setFilter({ ...filter, source })}
          />
          <Select<RunFilter["status"]>
            label={t("runs.colStatus")}
            value={filter.status}
            options={[{ value: "all", label: t("runs.allStatuses") }, ...STATUSES.map((s) => ({ value: s, label: t(`status.${s}`) }))]}
            onChange={(status) => setFilter({ ...filter, status })}
          />
        </div>
      </header>
      {err && (
        <p className="error" role="alert">
          {t("workspace.pendingView")}
        </p>
      )}
      {bridge !== null && !connected && (
        <p className="muted">
          {daemon.length ? (
            t("runs.disconnected")
          ) : (
            <>
              {t("runs.noDaemon")} <a href={routeHash({ page: "connections" })}>{t("nav.connections")}</a>
            </>
          )}
        </p>
      )}
      {err ? null : panel === null ? (
        <p className="muted">{t("common.loading")}</p>
      ) : all.length === 0 ? (
        <EmptyState icon="runs" text={t("runs.empty")} />
      ) : shown.length === 0 ? (
        <EmptyState icon="search" text={t("runs.noMatch")} />
      ) : (
        <div className="list-scroll">
          <table className="list">
            <thead>
              <tr>
                <th scope="col">{t("runs.colName")}</th>
                <th scope="col">{t("runs.colSource")}</th>
                <th scope="col">{t("runs.colStatus")}</th>
                <th scope="col" className="num">
                  {t("runs.colRows")}
                </th>
                <th scope="col">{t("runs.colStarted")}</th>
                <th scope="col" className="num">
                  {t("runs.colDuration")}
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.key} onClick={openRow(r.route)}>
                  <td className="list-name">
                    <a href={routeHash(r.route)}>{r.name}</a>
                  </td>
                  <td>
                    <Chip>{t(`source.${r.source}`)}</Chip>
                  </td>
                  <td>
                    <Chip tone={STATUS_TONE[r.status]}>{t(`status.${r.status}`)}</Chip>
                  </td>
                  <td className="num">{num(r.rows)}</td>
                  <td className="muted">{dateTime(r.started)}</td>
                  <td className="num muted">{r.ms === undefined ? "—" : duration(r.ms / 1000)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {connected && daemon.length < total && (
        <Button onClick={() => void read("more")}>{t("runs.more", { count: total - daemon.length })}</Button>
      )}
    </div>
  );
}
