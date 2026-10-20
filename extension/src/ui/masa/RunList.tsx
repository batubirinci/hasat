import { useCallback, useEffect, useState } from "react";
import { listTables, type TableStatus } from "../../db";
import { daemonCall, useBridgeStatus } from "../daemon";
import { dateTime, duration, num, t } from "../i18n";
import { Button, Chip, EmptyState, Select } from "../kit";
import { errMsg } from "../shared";
import { STATUS_TONE } from "../sidepanel/RunStep";
import { routeHash } from "./route";
import { filterRuns, fromDaemon, fromPanel, mergeRuns, SOURCES, type DaemonRuns, type RunFilter, type RunItem } from "./runs";

export const PAGE = 50;
const STATUSES: TableStatus[] = ["running", "completed", "partial", "failed", "cancelled"];

/**
 * Çalıştırmalar: this browser's panel runs (IndexedDB) and, when the daemon is connected, its runs a page at a time,
 * newest first, filterable by source and status. Refreshed every 2 s while something runs.
 */
export function RunList() {
  const bridge = useBridgeStatus();
  const connected = bridge === "connected";
  const [panel, setPanel] = useState<RunItem[] | null>(null);
  const [daemon, setDaemon] = useState<RunItem[]>([]);
  const [total, setTotal] = useState(0);
  const [filter, setFilter] = useState<RunFilter>({ source: "all", status: "all" });
  const [err, setErr] = useState("");

  const loadPanel = useCallback(() => listTables().then((ts) => setPanel(ts.map((m) => fromPanel({ ...m, id: m.id! }))), (e: unknown) => setErr(errMsg(e))), []);
  /** A page of daemon runs from offset; offset 0 replaces the first page and keeps what was loaded beyond it. */
  const loadDaemon = useCallback(async (offset: number) => {
    try {
      const r = await daemonCall<DaemonRuns>("list_runs", { offset, limit: PAGE });
      const page = r.runs.map(fromDaemon);
      setTotal(r.total ?? offset + page.length);
      setDaemon((d) => (offset === 0 ? [...page, ...d.slice(PAGE)] : [...d.slice(0, offset), ...page]));
    } catch (e) {
      setErr(errMsg(e));
    }
  }, []);
  useEffect(() => void loadPanel(), [loadPanel]);
  useEffect(() => {
    if (connected) void loadDaemon(0);
    else setDaemon([]);
  }, [connected, loadDaemon]);

  const all = mergeRuns(panel ?? [], daemon);
  const panelRunning = panel?.some((r) => r.status === "running");
  const daemonRunning = daemon.slice(0, PAGE).some((r) => r.status === "running");
  useEffect(() => {
    if (!panelRunning && !daemonRunning) return;
    const i = setInterval(() => {
      if (panelRunning) void loadPanel();
      if (daemonRunning && connected) void loadDaemon(0);
    }, 2000);
    return () => clearInterval(i);
  }, [panelRunning, daemonRunning, connected, loadPanel, loadDaemon]);

  const shown = filterRuns(all, filter);
  return (
    <div className="page">
      <header className="page-head">
        <h1>{t("nav.runs")}</h1>
        <div className="actions">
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
          {t("runs.noDaemon")} <a href={routeHash({ page: "connections" })}>{t("nav.connections")}</a>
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
                <tr key={r.key} onClick={(e) => (e.target as Element).closest("a") || (location.hash = routeHash(r.route))}>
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
