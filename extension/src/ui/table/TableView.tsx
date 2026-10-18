import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import * as XLSX from "xlsx";
import type { Row } from "@scraper61/shared";
import { insertAt, moveItem } from "../../core/arrange";
import { toCSV, toJSON, toTSV } from "../../core/export";
import { getRows, getTable, replaceRows, updateTable, type TableMeta } from "../../db";
import { InlineEdit } from "../edit";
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

type CellProps = { v: string; editing: boolean; onEdit?: () => void; onSave: (v: string) => void; onCancel: () => void };
function Cell({ v, editing, onEdit, onSave, onCancel }: CellProps) {
  if (editing)
    return (
      <div className="td editing">
        <InlineEdit value={v} onSave={onSave} onCancel={onCancel} />
      </div>
    );
  // a double-click on a link cell would otherwise also open it twice; the first click still does (ponytail: add an explicit edit button if that annoys)
  const link = (e: MouseEvent) => e.detail > 1 && e.preventDefault();
  if (IMG.test(v))
    return (
      <div className="td" title={v} onDoubleClick={onEdit}>
        <img src={v} alt="" loading="lazy" />
        <a href={v} target="_blank" rel="noreferrer" onClick={link}>{v}</a>
      </div>
    );
  if (/^https?:\/\//.test(v))
    return (
      <div className="td" title={v} onDoubleClick={onEdit}>
        <a href={v} target="_blank" rel="noreferrer" onClick={link}>{v}</a>
      </div>
    );
  return <div className="td" title={v} onDoubleClick={onEdit}>{v}</div>;
}

type Undo = { row: Row; index: number };

export function TableView({ id }: { id: number }) {
  const [meta, setMeta] = useState<TableMeta | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ col: string; dir: 1 | -1 } | null>(null);
  const [note, setNote] = useState("");
  const [missing, setMissing] = useState(false);
  const [edit, setEdit] = useState<{ row: Row; col: string } | null>(null); // the row object itself, so it survives sort/search
  const [undo, setUndo] = useState<Undo | null>(null); // last deleted row only
  const [dragCol, setDragCol] = useState<string | null>(null);
  const [overCol, setOverCol] = useState<string | null>(null);
  const [dragRow, setDragRow] = useState<number | null>(null);
  const [overRow, setOverRow] = useState<number | null>(null);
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
  const grid = { gridTemplateColumns: `92px repeat(${columns.length}, 220px)` };

  /** Rewrites all rows + columns. State updates first so a follow-up edit sees the new row objects; a failed write re-reads the DB. */
  async function save(cols: string[], data: Row[], deleted: Undo | null = null) {
    setEdit(null);
    setUndo(deleted);
    setMeta((m) => (m ? { ...m, columns: cols, rowCount: data.length } : m));
    setRows(data);
    try {
      await replaceRows(id, data);
      await updateTable(id, { columns: cols, rowCount: data.length });
    } catch (e) {
      setNote(`Not saved: ${errMsg(e)}`);
      try {
        const m = await getTable(id);
        if (m) setMeta(m);
        setRows(await getRows(id));
      } catch {
        // DB unreachable: the note above is all we can show
      }
    }
  }
  async function reorderColumns(cols: string[]) {
    const prev = meta;
    setMeta((m) => (m ? { ...m, columns: cols } : m));
    try {
      await updateTable(id, { columns: cols }); // rows are keyed by name, so a pure reorder needs no row rewrite
    } catch (e) {
      setNote(`Not saved: ${errMsg(e)}`);
      setMeta(prev);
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
  const running = meta?.status === "running"; // the job's final write would overwrite any edit
  const filtered = q.trim() !== "" || sort !== null;
  const canReorder = !running && !filtered; // only then shown[i] === rows[i]
  function commitCell(row: Row, col: string, val: string) {
    setEdit(null);
    if (val === (row[col] ?? "")) return;
    void save(columns, rows.map((r) => (r === row ? { ...r, [col]: val } : r)));
  }
  function removeRow(row: Row) {
    const index = rows.indexOf(row);
    if (running || index < 0) return;
    void save(columns, rows.filter((r) => r !== row), { row, index });
  }
  function undoDelete() {
    if (undo) void save(columns, insertAt(rows, undo.index, undo.row));
  }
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
        {running && <span className="muted">Editing is available once the run finishes.</span>}
        {!running && filtered && <span className="muted">clear sort/search to reorder rows</span>}
        {undo && (
          <span className="muted">
            Row deleted ·{" "}
            <a href="#" onClick={(e) => (e.preventDefault(), undoDelete())}>Undo</a>
          </span>
        )}
        {note && <span className="muted">{note}</span>}
      </div>
      <div className="tbl" ref={scroller}>
        <div className="tr th" style={grid}>
          <div className="td">#</div>
          {columns.map((c) => (
            <div
              className={`td${overCol === c && dragCol !== null && dragCol !== c ? ` drop-${columns.indexOf(dragCol) < columns.indexOf(c) ? "after" : "before"}` : ""}`}
              key={c}
              title="Click to sort · double-click to rename · drag to reorder"
              draggable={!running}
              onDragStart={(e) => {
                setDragCol(c);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", c);
              }}
              onDragOver={dragCol === null ? undefined : (e) => (e.preventDefault(), setOverCol(c))}
              onDrop={(e) => {
                e.preventDefault();
                const from = dragCol === null ? -1 : columns.indexOf(dragCol);
                if (from >= 0 && dragCol !== c) void reorderColumns(moveItem(columns, from, columns.indexOf(c)));
                setDragCol(null);
                setOverCol(null);
              }}
              onDragEnd={() => (setDragCol(null), setOverCol(null))}
            >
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
            const i = vi.index;
            const r = shown[i];
            const side = canReorder && dragRow !== null && overRow === i && dragRow !== i ? ` drop-${dragRow < i ? "after" : "before"}` : "";
            return (
              <div
                key={vi.key}
                className={`tr${side}`}
                style={{ ...grid, position: "absolute", top: 0, left: 0, height: vi.size, transform: `translateY(${vi.start}px)` }}
                onDragOver={canReorder && dragRow !== null ? (e) => (e.preventDefault(), setOverRow(i)) : undefined}
                onDrop={(e) => {
                  e.preventDefault();
                  if (canReorder && dragRow !== null && dragRow !== i) void save(columns, moveItem(rows, dragRow, i));
                  setDragRow(null);
                  setOverRow(null);
                }}
              >
                <div className="td muted rowctl">
                  {canReorder && (
                    <span
                      className="handle"
                      title="Drag to reorder"
                      draggable
                      onDragStart={(e) => {
                        setDragRow(i);
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", String(i));
                        const tr = e.currentTarget.closest(".tr");
                        if (tr) e.dataTransfer.setDragImage(tr, 0, 0);
                      }}
                      onDragEnd={() => (setDragRow(null), setOverRow(null))}
                    >
                      ⋮⋮
                    </span>
                  )}
                  <span>{i + 1}</span>
                  {!running && <button className="chip-btn" title="Delete row" onClick={() => removeRow(r)}>×</button>}
                </div>
                {columns.map((c) => (
                  <Cell
                    key={c}
                    v={r[c] ?? ""}
                    editing={edit?.row === r && edit.col === c}
                    onEdit={running ? undefined : () => setEdit({ row: r, col: c })}
                    onSave={(val) => commitCell(r, c, val)}
                    onCancel={() => setEdit(null)}
                  />
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
