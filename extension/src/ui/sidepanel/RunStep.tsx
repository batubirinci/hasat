import { useEffect, useState } from "react";
import type { Row } from "@hasat/shared";
import { reshapeRows } from "../../core/arrange";
import { toCSV } from "../../core/export";
import { getRows, getTable, replaceRows, updateTable, type TableStatus } from "../../db";
import type { Job, JobProgress, JobResult } from "../../jobs";
import { duration, num, t } from "../i18n";
import { Icon, type IconName } from "../icons";
import { Button, Card, type Tone } from "../kit";
import { errMsg, openMasa } from "../shared";
import { PreviewGrid } from "./PreviewGrid";
import { SaveRecipe, type RecipeDraft } from "./SaveRecipe";

/** The panel's one run: live progress until the result arrives. */
export type RunState = { running: true; progress: JobProgress; t0: number } | { running: false; result: JobResult };
/** What every tool flow gets from the panel. */
export type ToolProps = { run: RunState | null; onRun: (job: Job) => void; onStop: () => void; onHome: () => void };
export type RecipeOffer = { draft: () => RecipeDraft | null; columns: string[]; defaultName: string };

export const STATUS_TONE: Record<TableStatus, Tone> = { completed: "ok", partial: "warn", running: "warn", failed: "danger", cancelled: "neutral" };
const STATUS_ICON: Record<TableStatus, IconName> = { completed: "ok", partial: "warn", running: "spinner", failed: "fail", cancelled: "stop" };

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <b>{value}</b>
      <span>{label}</span>
    </div>
  );
}

function Live({ p, t0, onStop }: { p: JobProgress; t0: number; onStop: () => void }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(i);
  }, []);
  const pages = p.total ? `${num(p.done ?? 0)} / ${num(p.total)}` : "—";
  return (
    <Card title={t("run.running")}>
      <p className="sr-only" aria-live="polite">
        {t("run.liveText", { count: p.count, pages })}
      </p>
      <div className="stats">
        <Stat label={t("run.rows")} value={num(p.count)} />
        <Stat label={t("run.pages")} value={pages} />
        <Stat label={t("run.elapsed")} value={duration((now - t0) / 1000)} />
      </div>
      {p.total ? (
        <div className="meter" aria-hidden="true">
          <span style={{ width: `${Math.round((100 * (p.done ?? 0)) / p.total)}%` }} />
        </div>
      ) : null}
      {p.message && <p className="muted ellipsis">{p.message}</p>}
      <Button variant="danger" icon="stop" onClick={onStop}>
        {t("run.stop")}
      </Button>
    </Card>
  );
}

/** The first rows of a finished run, editable in place; every change is written back to the run (IndexedDB). */
function FirstRows({ id }: { id: number }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [cols, setCols] = useState<string[]>([]);
  const [name, setName] = useState("data");
  const [note, setNote] = useState("");
  useEffect(() => {
    void (async () => {
      try {
        const [m, r] = await Promise.all([getTable(id), getRows(id)]);
        setCols(m?.columns.length ? m.columns : [...new Set(r.flatMap((x) => Object.keys(x)))]);
        if (m) setName(m.name);
        setRows(r);
      } catch (e) {
        setNote(errMsg(e));
        setRows([]);
      }
    })();
  }, [id]);

  async function save(nextCols: string[], data: Row[]) {
    setCols(nextCols);
    setRows(data);
    setNote("");
    try {
      await replaceRows(id, data);
      await updateTable(id, { columns: nextCols, rowCount: data.length });
    } catch (e) {
      setNote(t("run.notSaved", { error: errMsg(e) }));
    }
  }
  function csv() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([toCSV(cols, rows ?? [])], { type: "text/csv;charset=utf-8" }));
    a.download = `${name.replace(/[^\w.-]+/g, "_").slice(0, 60) || "data"}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  if (!rows) return <p className="muted">{t("common.loading")}</p>;
  if (!rows.length) return note ? <p className="error">{note}</p> : null;
  return (
    <Card
      title={t("run.firstRows")}
      actions={
        <Button icon="download" onClick={csv}>
          CSV
        </Button>
      }
    >
      <PreviewGrid
        cols={cols.map((c) => ({ name: c, from: c }))}
        rows={rows}
        onCols={(next) => void save(next.map((c) => c.name), reshapeRows(rows, next.map((c) => [c.from, c.name])))}
        onRows={(next) => void save(cols, next)}
      />
      <p className="muted">{t("run.editHint")}</p>
      {note && <p className="error">{note}</p>}
    </Card>
  );
}

/** Step 3 of every tool: live progress and Stop, then the outcome, the first rows and the actions. */
export function RunStep({ run, onStop, recipe, onAgain, onHome }: { run: RunState | null; onStop: () => void; recipe?: RecipeOffer; onAgain: () => void; onHome: () => void }) {
  if (!run) return null;
  if (run.running) return <Live p={run.progress} t0={run.t0} onStop={onStop} />;
  const r = run.result;
  return (
    <>
      <Card>
        <div className={`outcome tone-${STATUS_TONE[r.status]}`} role="status">
          <Icon name={STATUS_ICON[r.status]} size={22} />
          <strong>{t(`status.${r.status}` as const)}</strong>
        </div>
        <div className="stats">
          <Stat label={t("run.rows")} value={num(r.count)} />
          <Stat label={t("run.elapsed")} value={duration(r.ms / 1000)} />
        </div>
        {r.error && <p className="error">{r.error}</p>}
        <div className="actions">
          {r.tableId > 0 && (
            <Button variant="primary" icon="masa" onClick={() => void openMasa(r.tableId)}>
              {t("run.openInMasa")}
            </Button>
          )}
          {recipe && r.tableId > 0 && <SaveRecipe {...recipe} />}
        </div>
      </Card>
      {r.tableId > 0 && <FirstRows id={r.tableId} />}
      <div className="actions">
        <Button icon="back" onClick={onAgain}>
          {t("run.again")}
        </Button>
        <Button variant="ghost" onClick={onHome}>
          {t("run.done")}
        </Button>
      </div>
    </>
  );
}
