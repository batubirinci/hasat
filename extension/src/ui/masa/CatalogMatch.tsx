import {coherentPairedRead} from "../workspace-peer";
import { useEffect, useRef, useState } from "react";
import { matchCatalogs, decisionRows, pairId, evidenceText, type Comparison, type Decisions } from "../../core/catalogIdentity";
import { toCSV } from "../../core/export";
import {onWorkspaceChange} from "../../workspace-events";
import {listTables } from "../../db";
import { useBridgeStatus } from "../daemon";
import { t } from "../i18n";
import { Button } from "../kit";
import { download } from "../shared";
import { readCatalog } from "./catalogRead";
import { routeHash } from "./route";
import { fromPanel, fromDaemon, mergeRuns, type RunItem, type DaemonRuns } from "./runs";

const batch = 20;
export function CatalogMatch() {
  const bridge = useBridgeStatus(),
    [panel, setPanel] = useState<RunItem[]>([]),
    [daemon, setDaemon] = useState<RunItem[]>([]);
  const [offset, setOffset] = useState(0),
    [total, setTotal] = useState(0),
    [netBusy, setNetBusy] = useState(false);
  const [panelErr, setPanelErr] = useState(false),
    [daemonErr, setDaemonErr] = useState(false);
  const epoch = useRef(0),
    version = useRef(0);
  const [a, setA] = useState(""),
    [b, setB] = useState(""),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState("");
  const [cmp, setCmp] = useState<Comparison | null>(null),
    [d, setD] = useState<Decisions>({}),
    [result, setResult] = useState(false),
    [shown, setShown] = useState(batch);
  const statusRef = useRef<HTMLHeadingElement>(null);
  const published=useRef(""),bridgeRef=useRef(bridge),lastBridge=useRef(bridge);bridgeRef.current=bridge;
  const [known,setKnown]=useState(false);
  async function more(at:number,token:number){
    setNetBusy(true);
    try{
      const {revision,value}=await coherentPairedRead(async (revision,connected,call)=>{
        if(at&&revision!==published.current)throw Error("workspace:pending");
        const [ts,x]=await Promise.all([listTables(),connected
          ?call<DaemonRuns>("list_runs",{limit:50,offset:at}):Promise.resolve({runs:[],total:0})]);
        return {ts,x};
      },()=>bridgeRef.current);
      if(epoch.current!==token)return;
      const {ts,x}=value;published.current=revision;
      setPanel(ts.map(v=>fromPanel({...v,id:v.id!})));setDaemon(prev=>mergeRuns(at?prev:[],x.runs.map(fromDaemon)));
      setOffset(at+x.runs.length);setTotal(x.runs.length?(x.total??at+x.runs.length):at);
      setPanelErr(false);setDaemonErr(false);setKnown(true);
    }catch{
      if(epoch.current===token){setPanel([]);setDaemon([]);setKnown(false);setPanelErr(true);setDaemonErr(true);clear();}
    }finally{if(epoch.current===token)setNetBusy(false);}
  }
  useEffect(()=>{
    const restart=()=>{const token=++epoch.current;setKnown(false);setPanel([]);setDaemon([]);setOffset(0);setTotal(0);
      setPanelErr(false);setDaemonErr(false);setA("");setB("");clear();void more(0,token);};
    const stop=onWorkspaceChange(restart,false);restart();
    return ()=>{stop();epoch.current++;version.current++;};
  },[]);
  useEffect(()=>{const prev=lastBridge.current;lastBridge.current=bridge;if(prev!==null&&prev!==bridge){version.current++;setKnown(false);clear();void more(0,++epoch.current);}},[bridge]);
  useEffect(()=>{if(!panelErr&&!daemonErr)return;const retry=()=>void more(0,++epoch.current);
    window.addEventListener("focus",retry);return ()=>window.removeEventListener("focus",retry);},[panelErr,daemonErr,bridge]);
  useEffect(() => {
    if (cmp) statusRef.current?.focus();
  }, [cmp, result]);
  const opts = mergeRuns(panel, daemon).filter((r) => r.status === "completed");
  function clear() {
    version.current++;
    setCmp(null);
    setD({});
    setErr("");
    setBusy(false);
    setResult(false);
    setShown(batch);
  }
  async function compare() {
    const l = opts.find((r) => r.key === a),
      r = opts.find((r) => r.key === b);
    if (!l || !r || a === b) {
      setErr(t("match.empty"));
      return;
    }
    clear();
    const token = version.current;
    setBusy(true);
    const cancel = () => token !== version.current;
    try {
      const {value:[x,y]}=await coherentPairedRead(async(rev,_,call)=>{if(rev!==published.current)throw Error("workspace:pending");return Promise.all([readCatalog(l,cancel,call),readCatalog(r,cancel,call)]);},()=>bridgeRef.current);
      if (!cancel()) setCmp(matchCatalogs(x, y));
    } catch (e) {
      if (!cancel()) setErr(t(e instanceof Error && e.message==="workspace:pending"?"workspace.pendingView":e instanceof RangeError?"match.limit":"match.incomplete"));
    } finally {
      if (!cancel()) setBusy(false);
    }
  }
  const select = (label: string, value: string, change: (v: string) => void) => (
    <label>
      {label}
      <select
        className="input"
        aria-label={label}
        value={value}
        onChange={(e) => {
          clear();
          change(e.target.value);
        }}
      >
        <option value="">{t("match.pick")}</option>
        {opts.map((o) => (
          <option key={o.key} value={o.key}>
            {o.name} · {t(`source.${o.source}`)} · {o.key} ({o.rows})
          </option>
        ))}
      </select>
    </label>
  );
  const rows = cmp ? decisionRows(cmp, d) : [],
    occupiedL = new Set(rows.map((x) => x.left_row - 1)),
    occupiedR = new Set(rows.map((x) => x.right_row - 1));
  const reviews = cmp?.pairs.filter((p) => p.kind === "review") ?? [];
  const locked = (p: { a: number; b: number }) => occupiedL.has(p.a) || occupiedR.has(p.b);
  const pending = reviews.filter((p) => !d[pairId(p)] && !locked(p)).length;
  const decision = (k: string, val: "accept" | "reject" | undefined) => setD((v) => ({ ...v, [k]: val }));
  function report() {
    const exportRows = rows.map((row) => ({ left_catalog: a, right_catalog: b, ...row }));
    if (exportRows.length)
      download("hasat-catalog-matches.csv", toCSV(Object.keys(exportRows[0]), exportRows), "text/csv;charset=utf-8");
  }
  return (
    <div className="page match-page">
      <a className="btn btn-ghost back-link" href={routeHash({ page: "runs" })}>
        {t("run.allRuns")}
      </a>
      <header>
        <h1>{t("match.title")}</h1>
        <p className="muted">{t("match.scope")}</p>
      </header>
      {(panelErr||daemonErr)?<p role="alert">{t("workspace.pendingView")}</p>:!known?<p>{t("common.loading")}</p>:!cmp ? (
        <>
          <div className="match-select">
            {select(t("match.a"), a, setA)}
            {select(t("match.b"), b, setB)}
          </div>
          {bridge !== null && bridge !== "connected" && <small>{t("match.service")}</small>}
          {(panelErr || daemonErr) && <p role="alert">{t("match.loadError")}</p>}
          {offset < total && (
            <Button disabled={netBusy} onClick={() => void more(offset, epoch.current)}>
              {t("match.moreRuns")}
            </Button>
          )}
          {err && (
            <p role="alert" className="error">
              {err}
            </p>
          )}
          <div>
            <Button variant="primary" disabled={busy} onClick={() => void compare()}>
              {busy ? t("common.loading") : t("match.run")}
            </Button>
            {busy && <Button onClick={clear}>{t("match.end")}</Button>}
          </div>
        </>
      ) : (
        <>
          <div className="actions">
            <Button onClick={clear}>{t("match.change")}</Button>
          </div>
          {!result ? (
            <>
              <h2 tabIndex={-1} ref={statusRef}>
                {t("match.summary", { auto: cmp.pairs.length - reviews.length, review: pending })}
              </h2>
              <small>
                {t("match.unmatched", {
                  a: cmp.left.length - new Set(cmp.pairs.map((p) => p.a)).size,
                  b: cmp.right.length - new Set(cmp.pairs.map((p) => p.b)).size,
                })}
              </small>
              {!cmp.pairs.length && <p>{t("match.nothing")}</p>}
              <div>
                <Button
                  variant="primary"
                  onClick={() => {
                    setResult(true);
                    setShown(batch);
                  }}
                >
                  {t("match.result")}
                </Button>
              </div>
              {cmp.pairs.slice(0, shown).map((p) => {
                const key = pairId(p),
                  l = cmp.left[p.a],
                  r = cmp.right[p.b],
                  v = d[key],
                  blocked = p.kind === "review" && !v && locked(p);
                return (
                  <section className="card match-pair" key={key} data-pair={key}>
                    <strong>
                      {p.kind === "auto"
                        ? t("match.auto")
                        : v === "accept"
                          ? t("match.accepted")
                          : v === "reject"
                            ? t("match.rejected")
                            : blocked
                              ? t("match.locked")
                              : t("match.review")}{" "}
                      · {t(p.reason === "title" ? "match.titleOnly" : p.reason === "gtin" ? "match.gtin" : "match.maker")}
                    </strong>
                    {[l, r].map((x, i) => (
                      <div key={i}>
                        <b>
                          {i ? "B" : "A"} · {t("match.row", { n: (i ? p.b : p.a) + 1 })}
                        </b>
                        : {x.raw.title || t("match.unknown")}
                      </div>
                    ))}
                    <details>
                      <summary>{t("match.evidence")}</summary>
                      {p.checkFields && (
                        <div data-check-fields>
                          {t("match.checkFields")}{" "}
                          {[a, b].map((k, i) => {
                            const run = opts.find((o) => o.key === k),
                              label = `${i ? "B" : "A"}${(i ? p.b : p.a) + 1} `;
                            return run ? (
                              <a key={k} href={routeHash(run.route)} target="_blank" rel="noreferrer">
                                {label}
                              </a>
                            ) : (
                              <span key={k}>{label}</span>
                            );
                          })}
                        </div>
                      )}

                      {[l, r].map((x, i) => (
                        <div key={i} className="match-proof" data-proof={i ? "B" : "A"}>
                          {`${i ? "B" : "A"}: ${evidenceText(x) || x.raw.title || t("match.unknown")}`}
                        </div>
                      ))}
                    </details>
                    {p.kind === "review" && !blocked && (
                      <div className="actions">
                        {v ? (
                          <Button onClick={() => decision(key, undefined)}>{t("match.undo")}</Button>
                        ) : (
                          <>
                            <Button onClick={() => decision(key, "accept")}>{t("match.accept")}</Button>
                            <Button onClick={() => decision(key, "reject")}>{t("match.reject")}</Button>
                          </>
                        )}
                      </div>
                    )}
                  </section>
                );
              })}
              {shown < cmp.pairs.length && <Button onClick={() => setShown((n) => n + batch)}>{t("match.more")}</Button>}
            </>
          ) : (
            <>
              <h2 tabIndex={-1} ref={statusRef}>
                {t("match.count", { n: rows.length })}
              </h2>
              {pending > 0 && <small>{t("match.pending", { n: pending })}</small>}
              {!rows.length && <p>{t("match.noMatch")}</p>}
              <div className="actions">
                <Button
                  onClick={() => {
                    setResult(false);
                    setShown(batch);
                  }}
                >
                  {t("match.back")}
                </Button>
                {rows.length > 0 && (
                  <Button variant="primary" onClick={report}>
                    {t("match.csv")}
                  </Button>
                )}
              </div>
              {rows.slice(0, shown).map((x) => (
                <div className="card match-pair" key={x.left_row}>
                  <b>
                    A{x.left_row} → B{x.right_row} · {t(x.decision === "auto" ? "match.auto" : "match.accepted")}
                  </b>
                  <span>
                    {x.left_name} → {x.right_name}
                  </span>
                </div>
              ))}
              {shown < rows.length && <Button onClick={() => setShown((n) => n + batch)}>{t("match.moreResult")}</Button>}
            </>
          )}
        </>
      )}
    </div>
  );
}
