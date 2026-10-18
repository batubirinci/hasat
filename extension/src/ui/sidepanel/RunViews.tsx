import { useEffect, useState } from "react";
import { getRows, type TableStatus } from "../../db";
import type { JobProgress, JobResult } from "../../jobs";
import { fmt, IMG, openTable } from "../shared";

export function Progress({ p, t0, onStop }: { p: JobProgress; t0: number; onStop: () => void }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(i);
  }, []);
  const s = Math.max(1, (now - t0) / 1000);
  const pct = p.total ? Math.round((100 * (p.done ?? 0)) / p.total) : null;
  return (
    <div className="card">
      <div className="muted">EXTRACTION IN PROGRESS</div>
      <div className="big">{p.count}</div>
      <div className="muted" style={{ textAlign: "center" }}>ITEMS EXTRACTED</div>
      <div className="stats">
        <div>
          <b>{pct === null ? "—" : `${pct}%`}</b>
          <span className="muted">{p.total ? `${p.done}/${p.total}` : "progress"}</span>
        </div>
        <div>
          <b>{fmt(s)}</b>
          <span className="muted">elapsed</span>
        </div>
        <div>
          <b>{(p.count / s).toFixed(1)}/s</b>
          <span className="muted">rate</span>
        </div>
      </div>
      {p.message && <div className="muted" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.message}</div>}
      <button onClick={onStop}>Stop</button>
    </div>
  );
}

const TITLES: Record<TableStatus, [string, string]> = {
  completed: ["✓", "Extraction complete"],
  partial: ["!", "Extraction partial"],
  cancelled: ["■", "Extraction cancelled"],
  failed: ["✕", "Extraction failed"],
  running: ["…", "Extraction running"],
};

export function Result({ r, onDone }: { r: JobResult; onDone: () => void }) {
  const [thumbs, setThumbs] = useState<string[]>([]);
  useEffect(() => {
    getRows(r.tableId)
      .then((rows) => setThumbs([...new Set(rows.flatMap((x) => Object.values(x)).filter((v) => IMG.test(v)))].slice(0, 8)))
      .catch(() => {});
  }, [r.tableId]);
  const bad = r.status === "failed" || r.status === "cancelled";
  return (
    <div className="card">
      <div style={{ textAlign: "center", fontSize: 40, color: bad ? "var(--danger)" : "var(--accent)" }}>{TITLES[r.status][0]}</div>
      <h3 style={{ textAlign: "center" }}>{TITLES[r.status][1]}</h3>
      <div className="big">{r.count}</div>
      <div className="muted" style={{ textAlign: "center" }}>ITEMS EXTRACTED</div>
      {thumbs.length > 0 && (
        <div className="thumbs">
          {thumbs.map((t) => (
            <img key={t} src={t} alt="" />
          ))}
        </div>
      )}
      <div className="stats">
        <div>
          <b>{r.count}</b>
          <span className="muted">items</span>
        </div>
        <div>
          <b>{fmt(r.ms / 1000)}</b>
          <span className="muted">time</span>
        </div>
        <div>
          <b>{r.status}</b>
          <span className="muted">status</span>
        </div>
      </div>
      {r.error && <div className="error">{r.error}</div>}
      {r.tableId > 0 && (
        <button className="primary" onClick={() => openTable(r.tableId)}>
          View data & export
        </button>
      )}
      <button onClick={onDone}>Done</button>
    </div>
  );
}
