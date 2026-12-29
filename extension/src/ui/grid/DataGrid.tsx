import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { cellText, type Row } from "@hasat/shared";
import { insertAt, mergeColumns, moveItem } from "../../core/arrange";
import { InlineEdit } from "../edit";
import { t } from "../i18n";
import { Icon } from "../icons";
import { IMG } from "../shared";

// ponytail: "1.299,00"-style EU numbers sort as text-ish; add locale parsing if users ask
const toNumber = (s: string) => (/^\D{0,3}-?[\d.,]+\D{0,4}$/.test(s.trim()) ? parseFloat(s.replace(/[^\d.-]/g, "")) : NaN);
export function compare(a: string, b: string): number {
  const x = toNumber(a);
  const y = toNumber(b);
  return !isNaN(x) && !isNaN(y) ? x - y : a.localeCompare(b);
}

/** How the grid's owner stores an edit (a panel run: IndexedDB). Without it the grid is read-only. */
export type GridEdit = {
  /** all rows and columns after a cell edit, rename, column or row delete, row move or undo */
  save(columns: string[], rows: Row[]): void;
  /** a pure column reorder (rows are keyed by name, so they need no rewrite) */
  reorder(columns: string[]): void;
};

type CellProps = { v: string; editing: boolean; onEdit?: () => void; onSave: (v: string) => void; onCancel: () => void };
function Cell({ v, editing, onEdit, onSave, onCancel }: CellProps) {
  if (editing)
    return (
      <div className="td editing" role="cell">
        <InlineEdit value={v} onSave={onSave} onCancel={onCancel} />
      </div>
    );
  // a double-click on a link cell would otherwise also open it twice; the first click still does (ponytail: add an explicit edit button if that annoys)
  const link = (e: MouseEvent) => e.detail > 1 && e.preventDefault();
  const props = {
    className: "td",
    role: "cell",
    title: v,
    onDoubleClick: onEdit,
    ...(onEdit ? { tabIndex: 0, onKeyDown: (e: KeyboardEvent) => e.key === "Enter" && e.target === e.currentTarget && onEdit() } : {}),
  };
  if (IMG.test(v))
    return (
      <div {...props}>
        <img src={v} alt="" loading="lazy" />
        <a href={v} target="_blank" rel="noreferrer" onClick={link}>
          {v}
        </a>
      </div>
    );
  if (/^https?:\/\//.test(v))
    return (
      <div {...props}>
        <a href={v} target="_blank" rel="noreferrer" onClick={link}>
          {v}
        </a>
      </div>
    );
  return <div {...props}>{v}</div>;
}

type Undo = { row: Row; index: number };

/**
 * The masa's data grid (once the table page): sort (click a column), search, and with `edit` column drag / Alt+←/→, rename,
 * delete, cell edit (double-click or Enter), row reorder (drag the handle or ↑/↓ on it) and row delete with undo.
 * `actions` gets the rows as shown (searched and sorted), for export.
 */
export function DataGrid({ columns, rows, edit, readOnlyNote, actions }: { columns: string[]; rows: Row[]; edit?: GridEdit; readOnlyNote?: string; actions?: (shown: Row[]) => ReactNode }) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ col: string; dir: 1 | -1 } | null>(null);
  const [editing, setEditing] = useState<{ row: Row; col: string } | null>(null); // the row object itself, so it survives sort/search
  const [renaming, setRenaming] = useState<string | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null); // last deleted row only
  const [dragCol, setDragCol] = useState<string | null>(null);
  const [overCol, setOverCol] = useState<string | null>(null);
  const [dragRow, setDragRow] = useState<number | null>(null);
  const [overRow, setOverRow] = useState<number | null>(null);
  const [gallery, setGallery] = useState(false);
  const [merging, setMerging] = useState(false);
  const [mA, setMA] = useState("");
  const [mB, setMB] = useState("");
  const [mSep, setMSep] = useState(" ");
  const [mName, setMName] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const refocus = useRef<number | null>(null); // a row moved with ↑/↓: rows are keyed by index, so its handle is the one at the new index

  const shown = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const r = ql ? rows.filter((x) => columns.some((c) => cellText(x[c]).toLowerCase().includes(ql))) : rows;
    return sort ? [...r].sort((a, b) => sort.dir * compare(cellText(a[sort.col]), cellText(b[sort.col]))) : r;
  }, [rows, columns, q, sort]);
  const v = useVirtualizer({ count: shown.length, getScrollElement: () => scroller.current, estimateSize: () => 34, overscan: 20 });
  useLayoutEffect(() => {
    const i = refocus.current;
    refocus.current = null; // the move's new rows are here (or it was not stored)
    if (i === null) return;
    v.scrollToIndex(i);
    scroller.current?.querySelector<HTMLElement>(`.tr[aria-rowindex="${i + 2}"] .handle`)?.focus();
  }, [rows]);
  const grid = { gridTemplateColumns: `${edit ? 104 : 64}px repeat(${columns.length}, 220px)` };

  function save(cols: string[], data: Row[], deleted: Undo | null = null) {
    setEditing(null);
    setUndo(deleted);
    edit?.save(cols, data);
  }
  const filtered = q.trim() !== "" || sort !== null;
  const canReorder = !!edit && !filtered; // only then shown[i] === rows[i]
  function commitCell(row: Row, col: string, val: string) {
    setEditing(null);
    if (val !== (row[col] ?? "")) save(columns, rows.map((r) => (r === row ? { ...r, [col]: val } : r)));
  }
  function removeRow(row: Row) {
    const index = rows.indexOf(row);
    if (index >= 0) save(columns, rows.filter((r) => r !== row), { row, index });
  }
  function rename(c: string, raw: string) {
    setRenaming(null);
    const n = raw.trim();
    if (!n || n === c || columns.includes(n)) return;
    save(columns.map((x) => (x === c ? n : x)), rows.map((r) => Object.fromEntries(columns.map((k) => [k === c ? n : k, r[k] ?? ""]))));
  }
  function remove(c: string) {
    if (!confirm(t("grid.confirmDeleteCol", { name: c }))) return;
    const cols = columns.filter((x) => x !== c);
    save(cols, rows.map((r) => Object.fromEntries(cols.map((k) => [k, r[k] ?? ""]))));
  }
  const moveCol = (c: string, to: number) => edit?.reorder(moveItem(columns, columns.indexOf(c), to));
  const sortBy = (c: string) => setSort((s) => (s?.col === c ? { col: c, dir: s.dir === 1 ? -1 : 1 } : { col: c, dir: 1 }));

  const imgCol = useMemo(() => columns.find((c) => shown.some((r) => IMG.test(cellText(r[c])))), [columns, shown]);
  const labelCol = useMemo(() => columns.find((c) => c !== imgCol && !/url|href|image|src/i.test(c)) ?? columns.find((c) => c !== imgCol), [columns, imgCol]);

  function openMerge() {
    setMA(columns[0] ?? "");
    setMB(columns[1] ?? "");
    setMSep(" ");
    setMName(`${columns[0] ?? "col"}_${columns[1] ?? "2"}`);
    setMerging(true);
  }
  function applyMerge() {
    if (!mA || !mB || mA === mB || !mName.trim()) return;
    const next = mergeColumns(columns, rows, [mA, mB], mName.trim(), mSep);
    save(next.columns, next.rows);
    setMerging(false);
  }

  return (
    <div className="grid-wrap">
      <div className="grid-toolbar">
        <label className="grid-search">
          <Icon name="search" />
          <input className="input" type="search" placeholder={t("grid.search")} aria-label={t("grid.search")} value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <span className="muted" role="status">
          {filtered && shown.length !== rows.length ? t("grid.countOf", { shown: shown.length, count: rows.length }) : t("home.rows", { count: rows.length })}
        </span>
        {readOnlyNote && <span className="muted">{readOnlyNote}</span>}
        {edit && filtered && <span className="muted">{t("grid.clearToReorder")}</span>}
        {undo && (
          <span className="muted">
            {t("grid.rowDeleted")}{" "}
            <button type="button" className="btn btn-ghost" onClick={() => save(columns, insertAt(rows, undo.index, undo.row))}>
              <Icon name="undo" /> {t("grid.undo")}
            </button>
          </span>
        )}
        <span className="grow" />
        {edit && columns.length >= 2 && (
          <button type="button" className="btn btn-ghost" onClick={() => (merging ? setMerging(false) : openMerge())}>
            {t("grid.merge")}
          </button>
        )}
        {imgCol && (
          <button type="button" className="btn btn-ghost" onClick={() => setGallery((g) => !g)}>
            {gallery ? t("grid.table") : t("grid.gallery")}
          </button>
        )}
        {actions?.(shown)}
      </div>
      {merging && edit && (
        <div className="grid-toolbar" role="region" aria-label={t("grid.merge")}>
          <select className="input" value={mA} onChange={(e) => setMA(e.target.value)}>
            {columns.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <input className="input" style={{ width: "4em" }} value={mSep} onChange={(e) => setMSep(e.target.value)} aria-label="Separator" />
          <select className="input" value={mB} onChange={(e) => setMB(e.target.value)}>
            {columns.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <input className="input" placeholder={t("grid.mergeName")} value={mName} onChange={(e) => setMName(e.target.value)} />
          <button type="button" className="btn btn-primary" disabled={!mA || !mB || mA === mB || !mName.trim()} onClick={applyMerge}>
            {t("grid.mergeApply")}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => setMerging(false)}>
            {t("common.cancel")}
          </button>
        </div>
      )}
      {gallery && imgCol ? (
        <div className="gallery-grid" role="region" aria-label={t("grid.gallery")} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))", gap: 12, padding: 12 }}>
          {shown
            .map((r, i) => ({ url: cellText(r[imgCol]), cap: labelCol ? cellText(r[labelCol]) : `#${i + 1}`, i }))
            .filter((x) => IMG.test(x.url))
            .map((x) => (
              <a key={`${x.i}-${x.url}`} href={x.url} target="_blank" rel="noreferrer" style={{ display: "flex", flexDirection: "column", gap: 6, padding: 8, border: "1px solid var(--border)", borderRadius: 8, textDecoration: "none", color: "inherit" }}>
                <img src={x.url} alt={x.cap} loading="lazy" style={{ width: "100%", height: 140, objectFit: "cover", borderRadius: 6 }} />
                <span style={{ fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={x.cap}>
                  {x.cap}
                </span>
              </a>
            ))}
        </div>
      ) : (
      <div className="tbl" ref={scroller} role="table" aria-rowcount={shown.length + 1} aria-colcount={columns.length + 1} tabIndex={-1}>
        <div className="tr th" role="row" style={grid}>
          <div className="td" role="columnheader">
            #
          </div>
          {columns.map((c, ci) => (
            <div
              className={`td gh${overCol === c && dragCol !== null && dragCol !== c ? ` drop-${columns.indexOf(dragCol) < ci ? "after" : "before"}` : ""}`}
              key={c}
              role="columnheader"
              aria-sort={sort?.col === c ? (sort.dir === 1 ? "ascending" : "descending") : undefined}
              draggable={!!edit && renaming === null}
              onDragStart={(e) => {
                setDragCol(c);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", c);
              }}
              onDragOver={dragCol === null ? undefined : (e) => (e.preventDefault(), setOverCol(c))}
              onDrop={(e) => {
                e.preventDefault();
                if (dragCol !== null && dragCol !== c) moveCol(dragCol, ci);
                setDragCol(null);
                setOverCol(null);
              }}
              onDragEnd={() => (setDragCol(null), setOverCol(null))}
            >
              {renaming === c ? (
                <InlineEdit value={c} onSave={(n) => rename(c, n)} onCancel={() => setRenaming(null)} />
              ) : (
                <>
                  <button
                    type="button"
                    className="gh-sort mono"
                    title={edit ? t("grid.colHintEdit") : t("grid.colHint")}
                    onClick={() => sortBy(c)}
                    onDoubleClick={edit ? () => setRenaming(c) : undefined}
                    onKeyDown={(e) => {
                      if (!edit || !e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
                      e.preventDefault();
                      moveCol(c, e.key === "ArrowLeft" ? ci - 1 : ci + 1);
                    }}
                  >
                    <span className="ellipsis">{c}</span>
                    {sort?.col === c && <Icon name={sort.dir === 1 ? "up" : "down"} size={14} />}
                  </button>
                  {edit && (
                    <>
                      <button type="button" className="chip-btn" aria-label={t("chips.rename", { name: c })} title={t("chips.rename", { name: c })} onClick={() => setRenaming(c)}>
                        <Icon name="edit" size={14} />
                      </button>
                      <button type="button" className="chip-btn" aria-label={t("grid.deleteCol", { name: c })} title={t("grid.deleteCol", { name: c })} onClick={() => remove(c)}>
                        <Icon name="close" size={14} />
                      </button>
                    </>
                  )}
                </>
              )}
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
                role="row"
                aria-rowindex={i + 2}
                style={{ ...grid, position: "absolute", top: 0, left: 0, height: vi.size, transform: `translateY(${vi.start}px)` }}
                onDragOver={canReorder && dragRow !== null ? (e) => (e.preventDefault(), setOverRow(i)) : undefined}
                onDrop={(e) => {
                  e.preventDefault();
                  if (canReorder && dragRow !== null && dragRow !== i) save(columns, moveItem(rows, dragRow, i));
                  setDragRow(null);
                  setOverRow(null);
                }}
              >
                <div className="td rowctl" role="cell">
                  {canReorder && (
                    <button
                      type="button"
                      className="chip-btn handle"
                      draggable
                      aria-label={t("preview.moveRow", { n: i + 1 })}
                      title={t("preview.moveRow", { n: i + 1 })}
                      onDragStart={(e) => {
                        setDragRow(i);
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", String(i));
                        const tr = e.currentTarget.closest(".tr");
                        if (tr) e.dataTransfer.setDragImage(tr, 0, 0);
                      }}
                      onDragEnd={() => (setDragRow(null), setOverRow(null))}
                      onKeyDown={(e) => {
                        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                        e.preventDefault();
                        const to = Math.min(Math.max(e.key === "ArrowUp" ? i - 1 : i + 1, 0), rows.length - 1);
                        if (to === i) return;
                        refocus.current = to;
                        save(columns, moveItem(rows, i, to));
                      }}
                    >
                      <Icon name="grip" size={14} />
                    </button>
                  )}
                  <span className="muted">{i + 1}</span>
                  {edit && (
                    <button type="button" className="chip-btn" aria-label={t("preview.deleteRow", { n: i + 1 })} title={t("preview.deleteRow", { n: i + 1 })} onClick={() => removeRow(r)}>
                      <Icon name="trash" size={14} />
                    </button>
                  )}
                </div>
                {columns.map((c) => (
                  <Cell
                    key={c}
                    v={cellText(r[c])}
                    editing={editing?.row === r && editing.col === c}
                    onEdit={edit ? () => setEditing({ row: r, col: c }) : undefined}
                    onSave={(val) => commitCell(r, c, val)}
                    onCancel={() => setEditing(null)}
                  />
                ))}
              </div>
            );
          })}
        </div>
      </div>
      )}
    </div>
  );
}
