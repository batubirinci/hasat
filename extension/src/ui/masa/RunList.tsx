import { useCallback, useEffect, useState } from "react";
import { listTables, type TableStatus } from "../../db";
import { daemonCall, useBridgeStatus } from "../daemon";
import { dateTime, duration, num, t } from "../i18n";
import { Button, Chip, EmptyState, Select, STATUS_TONE } from "../kit";
import { errMsg } from "../shared";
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
  const [panel, setPanel] = useState<RunItem[] | null>(null);
  const [daemon, setDaemon] = useState<RunItem[]>([]); // kept when the daemon drops for a moment
  const [total, setTotal] = useState(0);
  const [filter, setFilter] = useState<RunFilter>({ source: "all", status: "all" });
  const [err, setErr] = useState("");

  const loadPanel = useCallback(() => listTables().then((ts) => setPanel(ts.map((m) => fromPanel({ ...m, id: m.id! }))), (e: unknown) => setErr(errMsg(e))), []);
  /**
   * A page of daemon runs from offset, merged in by key: a run that started since the last page shifts the pages by one,
   * and the merge drops the run it repeats. Resolves with the page's run ids (none when it failed).
   */
  const loadDaemon = useCallback(async (offset: number): Promise<Set<string>> => {
    try {
      const r = await daemonCall<DaemonRuns>("list_runs", { offset, limit: PAGE });
      setTotal(r.total ?? offset + r.runs.length);
      setDaemon((d) => mergeRuns(d, r.runs.map(fromDaemon)));
      setErr("");
      return new Set(r.runs.map((x) => x.run_id));
    } catch (e) {
      setErr(errMsg(e));
      return new Set();
    }
  }, []);
  /** The first page again, and the running runs beyond it one by one. */
  const refreshDaemon = useCallback(
    async (running: string[]) => {
      const seen = await loadDaemon(0);
      const rest = await Promise.all(running.filter((id) => !seen.has(id)).map((run_id) => daemonCall<DaemonRun>("get_run", { run_id, limit: 1 }).then(fromDaemon, () => null)));
      setDaemon((d) => mergeRuns(d, rest.filter((r) => r !== null)));
    },
    [loadDaemon],
  );
  useEffect(() => void loadPanel(), [loadPanel]);
  useEffect(() => void (connected && loadDaemon(0)), [connected, loadDaemon]);

  const all = mergeRuns(panel ?? [], daemon);
  const running = daemon
    .filter((r) => r.status === "running")
    .map((r) => r.key.slice(1))
    .join(" "); // a string: the timer below restarts only when the set changes
  useEffect(() => {
    const i = setInterval(() => {
      void loadPanel();
      if (running && connected) void refreshDaemon(running.split(" "));
    }, 2000);
    return () => clearInterval(i);
  }, [running, connected, loadPanel, refreshDaemon]);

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
          {err}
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
      {panel === null ? (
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
        <Button onClick={() => void loadDaemon(daemon.length)}>{t("runs.more", { count: total - daemon.length })}</Button>
      )}
    </div>
  );
}
