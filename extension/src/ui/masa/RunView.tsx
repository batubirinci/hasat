import {coherentPairedRead} from "../workspace-peer";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { Row } from "@hasat/shared";
import { columnsOf } from "../../core/arrange";
import {onWorkspaceChange} from "../../workspace-events";
import { deleteTable, readPanelView, replaceRows, updateTable, type TableMeta } from "../../db";
import { daemonCall, useBridgeStatus } from "../daemon";
import { DataGrid, type GridEdit } from "../grid/DataGrid";
import { ExportMenu } from "../grid/ExportMenu";
import { dateTime, duration, t } from "../i18n";
import { Icon } from "../icons";
import { Button, Chip, EmptyState, STATUS_TONE } from "../kit";
import { errMsg } from "../shared";
import { SaveRecipe } from "../SaveRecipe";
import { DeleteButton, NeedDaemon } from "./common";
import { currentPanel,currentDaemon } from "./recipientFresh";
import { DiffSummary } from "./DiffSummary";
import { routeHash, type Route } from "./route";
import { fromDaemon, fromPanel, type DaemonRun, type RunItem } from "./runs";

type RunRoute = Extract<Route, { page: "run" }>;
/** get_run's answer: the run summary, a page of rows and where the next page starts. */
export type DaemonRunPage = DaemonRun & { rows: Row[]; next_offset: number | null; error?: string; sink_errors?: string[] };

const Back = () => (
  <a className="btn btn-ghost back-link" href={routeHash({ page: "runs" })}>
    <Icon name="back" /> {t("run.allRuns")}
  </a>
);

function RunHead({ run, children }: { run: RunItem; children?: ReactNode }) {
  return (
    <header className="page-head">
      <div className="page-title">
        <h1>{run.name}</h1>
        <p className="run-meta">
          <Chip tone={STATUS_TONE[run.status]}>{t(`status.${run.status}`)}</Chip>
          <Chip>{t(`source.${run.source}`)}</Chip>
          <span>{t("home.rows", { count: run.rows })}</span>
          <span className="muted">{dateTime(run.started)}</span>
          {run.ms !== undefined && <span className="muted">{duration(run.ms / 1000)}</span>}
        </p>
      </div>
      {children && <div className="actions">{children}</div>}
    </header>
  );
}

/** A panel run (IndexedDB): editable once it has finished, like the old table page; refreshed every 2 s while it runs. */
function PanelRun({ id }: { id: number }) {
  const [meta, setMeta] = useState<TableMeta | null | undefined>(); // undefined = loading, null = not found
  const [rows, setRows] = useState<Row[]>([]);
  const [note, setNote] = useState("");
  const queue = useRef(Promise.resolve()); // one write at a time, in order
  const generation=useRef(0);
  const load=useCallback(async()=>{
    const n=++generation.current;
    try{const v=await readPanelView(id);if(n===generation.current){setMeta(v.meta??null);setRows(v.rows);setNote("");}}
    catch(e){if(n===generation.current){setMeta(null);setRows([]);setNote(errMsg(e));}}
  },[id]);
  useEffect(()=>{void load();const stop=onWorkspaceChange(()=>{setMeta(undefined);setRows([]);void load();});return ()=>{generation.current++;stop();};},[load]);
  const running = meta?.status === "running";
  useEffect(() => {
    if (!running) return;
    const i = setInterval(() => void load(), 2000);
    return () => clearInterval(i);
  }, [running, load]);

  if (meta === undefined) return <p className="muted">{t("common.loading")}</p>;
  if (meta === null)
    return (
      <div className="page">
        <Back />
        <EmptyState icon="warn" tone="danger" text={note || t("run.missing")} />
      </div>
    );
  const columns = meta.columns.length ? meta.columns : columnsOf(rows);
  /** The state changes first (a follow-up edit sees the new rows), then IndexedDB; a failed write says so and re-reads it. */
  const write = (f: () => Promise<void>) =>
    void (queue.current = queue.current.then(async () => {
      setNote("");
      try {
        await f();
      } catch (e) {
        await load();
        setNote(t("run.notSaved", { error: errMsg(e) }));
      }
    }));
  const edit: GridEdit | undefined = running
    ? undefined // the job's final write would overwrite any edit
    : {
        save(cols, data) {
          setMeta({ ...meta, columns: cols, rowCount: data.length });
          setRows(data);
          write(async () => {
            await replaceRows(id, data);
            await updateTable(id, { columns: cols, rowCount: data.length });
          });
        },
        reorder(cols) {
          setMeta({ ...meta, columns: cols });
          write(() => updateTable(id, { columns: cols }));
        },
      };
  async function remove() {
    try {
      await deleteTable(id);
      location.hash = routeHash({ page: "runs" });
    } catch (e) {
      setNote(errMsg(e));
    }
  }
  return (
    <div className="page">
      <Back />
      <RunHead run={fromPanel({ ...meta, id })}>
        {running && (
          <Button variant="danger" icon="stop" onClick={() => void chrome.runtime.sendMessage({ type: "cancelJob", tableId: id }).catch(() => {}).then(load)}>
            {t("run.stop")}
          </Button>
        )}
        {!running && meta.recipe && <SaveRecipe draft={() => meta.recipe ?? null} columns={columns} defaultName={meta.name} />}
        {!running && <DeleteButton onDelete={() => void remove()} />}
      </RunHead>
      {note && (
        <p className="error" role="alert">
          {note}
        </p>
      )}
      <DataGrid columns={columns} rows={rows} edit={edit} readOnlyNote={running ? t("grid.whileRunning") : undefined} actions={(shown) => <ExportMenu name={meta.name} columns={columns} rows={shown} sampleSource={rows} verifyRecipient={()=>currentPanel(id,meta,rows)} recipientScope={meta.status==="completed"&&rows.length===meta.rowCount?"panel:"+id:undefined} />} />
    </div>
  );
}

/**
 * A daemon run: read only, its rows fetched page by page with get_run. While it runs, every 3 s the rows after those
 * already here are fetched; once it has ended, it is read once more from the start (a finished run's rows are final).
 */
function DaemonRunView({ id }: { id: string }) {
  const status = useBridgeStatus();
  const connected = status === "connected";
  const [info, setInfo] = useState<DaemonRunPage | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [tick, setTick] = useState(0);
  const epoch=useRef<string|null>(null),revisionTick=useRef(0);
  const have = useRef<Row[]>([]); // the rows read so far, for a refresh to append to
  const activeRead=useRef<AbortController|null>(null);
  useEffect(()=>onWorkspaceChange(()=>{
    revisionTick.current++;activeRead.current?.abort();epoch.current=null;have.current=[];setRows([]);setInfo(null);setErr("");setTick(n=>n+1);
  }),[]);
  useEffect(() => {
    // Do not start reads before the bridge confirms a connection. A retired view's
    // IDB/identity waits must not initiate HTTP reads once another view connects.
    if (!connected) return;
    const controller=new AbortController(),signal=controller.signal;
    activeRead.current=controller;
    const generation=revisionTick.current;
    const current=()=>!signal.aborted&&generation===revisionTick.current;
    void (async () => {
      setLoading(true);
      try {
        let from = tick === 0 ? 0 : have.current.length;
        let all = have.current.slice(0, from);
        for (let offset: number | null = from; offset !== null; ) {
          const {revision,value:page}=await coherentPairedRead((_,__,call)=>call<DaemonRunPage>("get_run", { run_id: id, offset, limit: 500, max_cell_chars: 0, max_response_chars: 0 }),undefined,signal); // whole rows: the budget is for agents
          if (!current()) return;
          if(epoch.current!==null&&epoch.current!==revision)throw Error("workspace:pending");
          epoch.current=revision;
          if (offset === from) {
            setInfo(page);
            if (from > 0 && page.status !== "running") {
              [from, all, offset] = [0, [], 0]; // it just ended: read it whole
              continue;
            }
          }
          all.push(...page.rows);
          if (tick === 0) setRows([...all]); // the first load fills in as pages arrive; a refresh swaps at the end
          offset = page.next_offset;
        }
        have.current = all;
        setRows(all);
        setErr("");
      } catch (e) {
        if(current()){if(e instanceof Error&&e.message==="workspace:pending"){epoch.current=null;have.current=[];setRows([]);setInfo(null);}setErr(errMsg(e));}
      } finally {
        if (current()) setLoading(false);
      }
    })();
    return () => {
      controller.abort();
      if(activeRead.current===controller)activeRead.current=null;
    };
  }, [id, connected, tick]);
  const running = info?.status === "running";
  useEffect(() => {
    if (!running || loading) return;
    const i = setTimeout(() => setTick((n) => n + 1), 3000);
    return () => clearTimeout(i);
  }, [running, loading]);

  if (status === null) return <p className="muted">{t("common.loading")}</p>;
  if (!connected)
    return (
      <div className="page">
        <Back />
        <NeedDaemon />
      </div>
    );
  if (!info)
    return (
      <div className="page">
        <Back />
        {err ? <EmptyState icon="warn" tone="danger" text={err} /> : <p className="muted">{t("common.loading")}</p>}
      </div>
    );
  const columns = columnsOf(rows);
  const name = fromDaemon(info).name;
  const shownEpoch=epoch.current; // the immutable source of this grid, not a ref fetched later on click
  // The grid may already show page one. Decide from the unfiltered page read, not the visible row count.
  const exportReady = !loading && !err && rows.length === info.row_count;
  return (
    <div className="page">
      <Back />
      <RunHead run={fromDaemon(info)}>
        {info.recipe_id && (
          <a className="btn btn-secondary" href={routeHash({ page: "recipe", id: info.recipe_id })}>
            <Icon name="recipe" /> {t("run.toRecipe")}
          </a>
        )}
      </RunHead>
      {info.error && <p className="error">{info.error}</p>}
      {info.sink_errors?.length ? <p className="error">{t("recipes.sinkErrors", { errors: info.sink_errors.join("; ") })}</p> : null}
      {err && (
        <p className="error" role="alert">
          {err}
        </p>
      )}
      <DataGrid
        columns={columns}
        rows={rows}
        readOnlyNote={loading && tick === 0 ? t("run.loadingRows", { count: rows.length, total: info.row_count }) : t("grid.readOnlyDaemon")}
        actions={(shown) => exportReady
          ? <ExportMenu name={name} columns={columns} rows={shown} sampleSource={rows} verifyRecipient={()=>coherentPairedRead((rev,_,call)=>rev===shownEpoch?currentDaemon(id,info,rows,call):Promise.resolve(false)).then(r=>r.value,()=>false)} recipientScope={info.status==="completed"?"daemon:"+id:undefined} />
          : <span className="muted">{loading
              ? t("export.waitForRows")
              : t("export.incompleteRows", { count: rows.length, total: info.row_count })}</span>}
      />
      <DiffSummary run={info} revision={shownEpoch??undefined} />
    </div>
  );
}

/** The run view: a panel run or a daemon run, by route. */
export function RunView({ route }: { route: RunRoute }) {
  return route.source === "panel" ? <PanelRun key={route.id} id={route.id} /> : <DaemonRunView key={route.id} id={route.id} />;
}
