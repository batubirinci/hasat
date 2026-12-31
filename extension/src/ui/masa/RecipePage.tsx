import {coherentPairedRead} from "../workspace-peer";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Recipe } from "@hasat/shared";
import {onWorkspaceChange} from "../../workspace-events";

import { daemonCall, useBridgeStatus } from "../daemon";
import { dateTime, duration, num, t } from "../i18n";
import { Icon } from "../icons";
import { Button, Card, Chip, EmptyState, Field, STATUS_TONE, Toggle } from "../kit";
import { errMsg } from "../shared";
import { DeleteButton, NeedDaemon, openRow, sinkNames } from "./common";
import {StockHistory} from "./StockHistory";
import { Rehearsal } from "./Rehearsal";
import { cronWords } from "./cron";
import type { Diff } from "./DiffSummary";
import { routeHash } from "./route";
import { diffSummary, fromDaemon, modeName, previousCompleted, type DaemonRun, type DaemonRuns } from "./runs";

const HISTORY = 20;

/**
 * "+3 yeni · −1 kalkan" for each completed run against the completed one before it in the same list (recipes with a key
 * column only); once per load of the list. The oldest shown runs, whose partner is beyond it, go without.
 */
function useDiffs(runs: DaemonRun[],key?:string,revision?:string): Record<string, string> {
  const [diffs, setDiffs] = useState<Record<string, string>>({});
  useEffect(() => {
    setDiffs({});
    if (!key||!revision) return;
    let alive = true;
    for (const r of runs) {
      const prev = r.status === "completed" && previousCompleted(runs, r.run_id);
      if (prev)
        coherentPairedRead((rev,_,call)=>{if(rev!==revision)throw Error("workspace:pending");return call<Diff>("diff_runs",{run_a:prev.run_id,run_b:r.run_id,limit:1});}).then(({value:d}) => alive && setDiffs((x) => ({ ...x, [r.run_id]: diffSummary(d.counts) })), () => {});
    }
    return () => {
      alive = false;
    };
  }, [runs,key,revision]);
  return diffs;
}

/** A recipe: its settings, the schedule (toggle, cron and its reading, next three runs), Run now, its runs with diffs, Delete. */
export function RecipePage({ id }: { id: string }) {
  const bridge = useBridgeStatus();
  const connected = bridge === "connected";
  // The authenticated RPC still checks the bridge itself; begin the local fence read while its initial status resolves.
  const readable=bridge===null||connected;
  const [recipe, setRecipe] = useState<Recipe | null>(null);
  const [next, setNext] = useState<string[]>([]);
  const [runs, setRuns] = useState<DaemonRun[]>([]);
  const [stockOpen,setStockOpen]=useState(false);
  const stockReturn=useRef(false);
  useEffect(()=>{if(!stockOpen&&stockReturn.current){document.getElementById("open-stock")?.focus();stockReturn.current=false;}},[stockOpen]);
  const [rehearsing, setRehearsing] = useState(false);
  const returnFocus = useRef(false);
  useEffect(()=>{if(!rehearsing&&returnFocus.current){document.getElementById("open-rehearsal")?.focus();returnFocus.current=false}},[rehearsing]);
  const [cron, setCron] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [revision,setRevision]=useState<string>();
  const diffs = useDiffs(runs,recipe?.key,revision);

  const readGeneration=useRef(0);
  const load = useCallback(async () => {
    const generation=++readGeneration.current;
    try {
      const {value:[r,h],revision:published} = await coherentPairedRead((_,__,call)=>Promise.all([
        call<{ recipe: Recipe; next_runs?: string[] }>("get_recipe", { id }),
        call<DaemonRuns>("list_runs", { recipe_id: id, limit: HISTORY }),
      ]));
      if(readGeneration.current!==generation)return;
      setRevision(published);setRecipe(r.recipe);
      setNext(r.next_runs ?? []);
      setCron(r.recipe.schedule?.cron ?? "");
      setRuns(h.runs);
      setErr("");
    } catch (e) {
      if(readGeneration.current===generation){setRecipe(null);setRuns([]);setErr(errMsg(e));}
    }
  }, [id]);
  useEffect(()=>{if(!readable)return;const refresh=()=>{setRecipe(null);setRuns([]);void load();};
    const stop=onWorkspaceChange(refresh);void load();return ()=>{stop();readGeneration.current++;};},[readable,load]);

  async function act(f: () => Promise<string | void>) {
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      const m = await f();
      if (m) setMsg(m);
      await load();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }
  const saveSchedule = (enabled: boolean) =>
    act(async () => {
      const c = cron.trim();
      const { recipe: now } = await daemonCall<{ recipe: Recipe }>("get_recipe", { id }); // start from what the daemon has now
      await daemonCall("save_recipe", { ...now, schedule: c ? { cron: c, enabled } : null }); // save_recipe patches by id: null removes the schedule
      return t("settings.saved");
    });
  const runNow = () =>
    act(async () => {
      const v = await daemonCall<{ status: DaemonRun["status"]; row_count: number; error?: string; sink_errors?: string[] }>("run_recipe", { id, browser: "chrome", wait_seconds: 60 });
      const sinks = v.sink_errors?.length ? ` · ${t("recipes.sinkErrors", { errors: v.sink_errors.join("; ") })}` : "";
      return `${t("recipes.ran", { name: recipe!.name, status: t(`status.${v.status}`), count: v.row_count })}${v.error ? ` (${v.error})` : ""}${sinks}`;
    });
  async function remove() {
    try {
      await daemonCall("delete_recipe", { id });
      location.hash = routeHash({ page: "recipes" });
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  const back = (
    <a className="btn btn-ghost back-link" href={routeHash({ page: "recipes" })}>
      <Icon name="back" /> {t("nav.recipes")}
    </a>
  );
  if (bridge === null) return <p className="muted">{t("common.loading")}</p>;
  if (!connected)
    return (
      <div className="page">
        {back}
        <NeedDaemon text={t("recipes.needDaemon")} />
      </div>
    );
  if (!recipe)
    return (
      <div className="page">
        {back}
        {err ? <EmptyState icon="warn" tone="danger" text={err} /> : <p className="muted">{t("common.loading")}</p>}
      </div>
    );
  if(stockOpen) return <div className="page">{back}<StockHistory key={id} id={id} close={()=>{stockReturn.current=true;setStockOpen(false)}}/></div>;
  if(rehearsing) return <div className="page">{back}<Rehearsal key={recipe.id} recipe={recipe} close={()=>{returnFocus.current=true;setRehearsing(false)}}/></div>;
  const words = cron.trim() ? cronWords(cron) : null;
  const urls = recipe.start.urls ?? [];
  return (
    <div className="page">
      {back}
      <header className="page-head">
        <div className="page-title">
          <h1>{recipe.name}</h1>
          <p className="run-meta">
            <Chip>{modeName(recipe.mode)}</Chip>
            {recipe.schedule?.enabled && <Chip tone="accent">{t("recipes.scheduled")}</Chip>}
          </p>
        </div>
        <div className="actions">
          <Button id="open-rehearsal" onClick={()=>setRehearsing(true)}>{t("rehearsal.open")}</Button>
          <Button variant="primary" icon="refresh" disabled={busy || !urls.length} onClick={() => void runNow()}>
            {busy ? t("recipes.running") : t("recipes.runNow")}
          </Button>
          <DeleteButton disabled={busy} onDelete={() => void remove()} />
        </div>
      </header>
      {msg && (
        <p className="muted" role="status">
          {msg}
        </p>
      )}
      {err && (
        <p className="error" role="alert">
          {err}
        </p>
      )}
      <div className="recipe-cards">
        <Card title={t("recipes.settings")}>
          <dl className="facts">
            <dt>{t("recipes.colMode")}</dt>
            <dd>{modeName(recipe.mode)}</dd>
            <dt>{t("recipes.address")}</dt>
            <dd className="mono ellipsis">{urls[0] ? `${urls[0]}${urls.length > 1 ? ` +${urls.length - 1}` : ""}` : t("recipes.urlsAtRun")}</dd>
            <dt>{t("recipes.key")}</dt>
            <dd className="mono">{recipe.key ?? "—"}</dd>
            <dt>{t("recipes.browser")}</dt>
            <dd>{recipe.requiresSession ? t("recipes.browserSession") : t(`browser.${recipe.browser ?? "auto"}`)}</dd>
            <dt>{t("recipes.colSinks")}</dt>
            <dd className="mono">{sinkNames(recipe.sinks)}</dd>
          </dl>
        </Card>
        <Card title={t("recipes.schedule")}>
          <Toggle label={t("recipes.scheduleOn")} checked={!!recipe.schedule?.enabled} disabled={busy || !cron.trim()} onChange={(on) => void saveSchedule(on)} />
          <Field label={t("recipes.cron")} hint={cron.trim() ? (words ?? t("recipes.cronRaw")) : t("recipe.scheduleHint")}>
            <input className="input mono" placeholder="0 8 * * *" value={cron} onChange={(e) => setCron(e.target.value)} />
          </Field>
          <div className="actions">
            <Button disabled={busy || cron.trim() === (recipe.schedule?.cron ?? "")} onClick={() => void saveSchedule(recipe.schedule?.enabled ?? true)}>
              {t("common.save")}
            </Button>
          </div>
          {next.length > 0 && (
            <div>
              <p className="field-label">{t("recipes.nextRuns")}</p>
              <ul className="next-runs">
                {next.map((n) => (
                  <li key={n}>{dateTime(Date.parse(n))}</li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      </div>
      <section className="page">
        <h2>{t("recipes.history")}</h2>
        {recipe.key && <div><Button id="open-stock" onClick={()=>setStockOpen(true)}>{t("stock.open")}</Button></div>}
        {runs.length === 0 ? (
          <p className="muted">{t("recipes.noRuns")}</p>
        ) : (
          <div className="list-scroll">
            <table className="list">
              <thead>
                <tr>
                  <th scope="col">{t("runs.colStarted")}</th>
                  <th scope="col">{t("runs.colSource")}</th>
                  <th scope="col">{t("runs.colStatus")}</th>
                  <th scope="col" className="num">
                    {t("runs.colRows")}
                  </th>
                  <th scope="col" className="num">
                    {t("runs.colDuration")}
                  </th>
                  <th scope="col">{t("recipes.colDiff")}</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => {
                  const item = fromDaemon(r);
                  return (
                    <tr key={r.run_id} onClick={openRow(item.route)}>
                      <td className="list-name">
                        <a href={routeHash(item.route)}>{dateTime(item.started)}</a>
                      </td>
                      <td>
                        <Chip>{t(`source.${item.source}`)}</Chip>
                      </td>
                      <td>
                        <Chip tone={STATUS_TONE[item.status]}>{t(`status.${item.status}`)}</Chip>
                      </td>
                      <td className="num">{num(item.rows)}</td>
                      <td className="num muted">{item.ms === undefined ? "—" : duration(item.ms / 1000)}</td>
                      <td className="muted">{diffs[r.run_id] ?? ""}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
