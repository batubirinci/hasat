import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import * as XLSX from "xlsx";
import type { Row } from "@scraper61/shared";
import { toCSV, toJSON, toTSV } from "../../core/export";
import { getRows, getTable, replaceRows, updateTable, type TableMeta } from "../../db";
import { errMsg, IMG } from "../shared";

function download(name: string, data: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ponytail: "1.299,00"-style EU numbers sort as text-ish; add locale parsing if users ask
const num = (s: string) => (/^\D{0,3}-?[\d.,]+\D{0,4}$/.test(s.trim()) ? parseFloat(s.replace(/[^\d.-]/g, "")) : NaN);
function compare(a: string, b: string): number {
  const x = num(a);
  const y = num(b);
  return !isNaN(x) && !isNaN(y) ? x - y : a.localeCompare(b);
}

function Cell({ v }: { v: string }) {
  if (IMG.test(v))
    return (
      <div className="td" title={v}>
        <img src={v} alt="" loading="lazy" />
        <a href={v} target="_blank" rel="noreferrer">{v}</a>
      </div>
    );
  if (/^https?:\/\//.test(v))
    return (
      <div className="td" title={v}>
        <a href={v} target="_blank" rel="noreferrer">{v}</a>
      </div>
    );
  return <div className="td" title={v}>{v}</div>;
}

export function TableView({ id }: { id: number }) {
  const [meta, setMeta] = useState<TableMeta | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ col: string; dir: 1 | -1 } | null>(null);
  const [note, setNote] = useState("");
  const [missing, setMissing] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void (async () => {
      try {
        const m = await getTable(id);
        if (!m) return setMissing(true);
        setMeta(m);
        setRows(await getRows(id));
      } catch (e) {
        setNote(errMsg(e));
        setMissing(true);
      }
    })();
  }, [id]);

  const columns = useMemo(() => (meta?.columns.length ? meta.columns : [...new Set(rows.flatMap((r) => Object.keys(r)))]), [meta, rows]);
  const shown = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const r = ql ? rows.filter((x) => columns.some((c) => (x[c] ?? "").toLowerCase().includes(ql))) : rows;
    return sort ? [...r].sort((a, b) => sort.dir * compare(a[sort.col] ?? "", b[sort.col] ?? "")) : r;
  }, [rows, columns, q, sort]);
  const v = useVirtualizer({ count: shown.length, getScrollElement: () => scroller.current, estimateSize: () => 34, overscan: 20 });
  const grid = { gridTemplateColumns: `56px repeat(${columns.length}, minmax(160px, 1fr))` };

  async function save(cols: string[], data: Row[]) {
    try {
      await replaceRows(id, data);
      await updateTable(id, { columns: cols, rowCount: data.length });
      setMeta((m) => (m ? { ...m, columns: cols, rowCount: data.length } : m));
      setRows(data);
    } catch (e) {
      setNote(errMsg(e));
    }
  }
  /** Runs an export/copy action and shows its failure in the toolbar note instead of swallowing it. */
  async function attempt(f: () => unknown) {
    setNote("");
    try {
      await f();
    } catch (e) {
      setNote(errMsg(e));
    }
  }
  const running = meta?.status === "running"; // the job's final write would overwrite column edits
  function rename(c: string) {
    if (running) return;
    const n = prompt("Rename column", c)?.trim();
    if (!n || n === c || columns.includes(n)) return;
    void save(columns.map((x) => (x === c ? n : x)), rows.map((r) => Object.fromEntries(columns.map((k) => [k === c ? n : k, r[k] ?? ""]))));
  }
  function remove(c: string) {
    if (running) return;
    if (!confirm(`Delete column “${c}”?`)) return;
    const cols = columns.filter((x) => x !== c);
    void save(cols, rows.map((r) => Object.fromEntries(cols.map((k) => [k, r[k] ?? ""]))));
  }

  const base = (meta?.name ?? "data").replace(/[^\w.-]+/g, "_").slice(0, 60) || "data";
  function exportXlsx() {
    const ws = XLSX.utils.json_to_sheet(shown.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? ""]))), { header: columns });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "data");
    XLSX.writeFile(wb, `${base}.xlsx`);
  }
  async function copy() {
    await navigator.clipboard.writeText(toTSV(columns, shown));
    setNote(`Copied ${shown.length} rows`);
  }

  if (!meta)
    return (
      <div className="app">
        <a href="table.html">← All data</a>
        <p className={missing ? "error" : "muted"}>{missing ? note || "Table not found" : "Loading…"}</p>
      </div>
    );
  return (
    <div className="app">
      <div className="toolbar">
        <a href="table.html">← All data</a>
        <b>{meta.name}</b>
        <span className="muted">
          {shown.length}/{rows.length} rows · {meta.status}
        </span>
        <input placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button onClick={() => void attempt(() => download(`${base}.csv`, toCSV(columns, shown), "text/csv;charset=utf-8"))}>CSV</button>
        <button onClick={() => void attempt(exportXlsx)}>Excel</button>
        <button onClick={() => void attempt(() => download(`${base}.json`, toJSON(columns, shown), "application/json"))}>JSON</button>
        <button onClick={() => void attempt(copy)}>Copy</button>
        {running && <span className="muted">Rename/delete column is available once the run finishes.</span>}
        {note && <span className="muted">{note}</span>}
      </div>
      <div className="tbl" ref={scroller}>
        <div className="tr th" style={grid}>
          <div className="td">#</div>
          {columns.map((c) => (
            <div className="td" key={c} title="Click to sort · double-click to rename">
              <span
                style={{ cursor: "pointer" }}
                onClick={() => setSort((s) => (s?.col === c ? { col: c, dir: s.dir === 1 ? -1 : 1 } : { col: c, dir: 1 }))}
                onDoubleClick={() => rename(c)}
              >
                {c}
                {sort?.col === c ? (sort.dir === 1 ? " ↑" : " ↓") : ""}
              </span>{" "}
              {!running && <a href="#" title="Delete column" onClick={(e) => (e.preventDefault(), remove(c))}>×</a>}
            </div>
          ))}
        </div>
        <div style={{ height: v.getTotalSize(), position: "relative" }}>
          {v.getVirtualItems().map((vi) => {
            const r = shown[vi.index];
            return (
              <div key={vi.key} className="tr" style={{ ...grid, position: "absolute", top: 0, left: 0, height: vi.size, transform: `translateY(${vi.start}px)` }}>
                <div className="td muted">{vi.index + 1}</div>
                {columns.map((c) => (
                  <Cell key={c} v={r[c] ?? ""} />
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
