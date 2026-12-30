import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { cellText, type Row } from "@hasat/shared";
import { cellProof, keepSources } from "../../core/cellSource";
import { applyColumnFilters, insertAt, mergeColumns, moveItem, type ColumnFilter } from "../../core/arrange";
import { formatImageFilename } from "../../core/images";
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

type CellProps = { v: string; editing: boolean; onEdit?: () => void; onSave: (v: string) => void; onCancel: () => void; onSource: (opener:HTMLButtonElement)=>void };
function Cell({ v, editing, onEdit, onSave, onCancel, onSource }: CellProps) {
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
  const inspect = <button type="button" className="cell-source-button" aria-label={t("source.open")} title={t("source.open")} onClick={e=>onSource(e.currentTarget)}><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M8 7v4m0-7v1"/></svg></button>;
  if (IMG.test(v))
    return (
      <div {...props}>
        {inspect}<img src={v} alt="" loading="lazy" />
        <a href={v} target="_blank" rel="noreferrer" onClick={link}>
          {v}
        </a>
      </div>
    );
  if (/^https?:\/\//.test(v))
    return (
      <div {...props}>
        {inspect}<a href={v} target="_blank" rel="noreferrer" onClick={link}>
          {v}
        </a>
      </div>
    );
  return <div {...props} onClick={e=>{if(!onEdit && e.target===e.currentTarget)e.currentTarget.querySelector("button")?.click();}}>{inspect}{v}</div>;
}

type Undo = { row: Row; index: number };

/**
 * The masa's data grid (once the table page): sort (click a column), search, column quick-filters, and with `edit` column drag / Alt+←/→, rename,
 * delete, cell edit (double-click or Enter), row reorder (drag the handle or ↑/↓ on it) and row delete with undo.
 * `actions` gets the rows as shown (searched, filtered and sorted), for export.
 */
export function DataGrid({ columns, rows, edit, readOnlyNote, actions }: { columns: string[]; rows: Row[]; edit?: GridEdit; readOnlyNote?: string; actions?: (shown: Row[]) => ReactNode }) {
  const [source,setSource]=useState<{row:Row;col:string}|null>(null);
  const opener=useRef<HTMLButtonElement|null>(null), closeButton=useRef<HTMLButtonElement|null>(null), inspector=useRef<HTMLElement|null>(null);
  const closeSource=()=>{setSource(null);opener.current?.focus();};
  useLayoutEffect(()=>{if(source){closeButton.current?.focus({preventScroll:true});inspector.current?.scrollIntoView?.({block:"nearest",inline:"nearest"});}},[source]);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ col: string; dir: 1 | -1 } | null>(null);
  const [filtering, setFiltering] = useState(false);
  const [fCol, setFCol] = useState(columns[0] ?? "");
  const [fNonEmpty, setFNonEmpty] = useState(false);
  const [fContains, setFContains] = useState("");
  const [fMin, setFMin] = useState("");
  const [fMax, setFMax] = useState("");
  const [editing, setEditing] = useState<{ row: Row; col: string } | null>(null); // the row object itself, so it survives sort/search
  const [renaming, setRenaming] = useState<string | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null); // last deleted row only
  const [dragCol, setDragCol] = useState<string | null>(null);
  const [overCol, setOverCol] = useState<string | null>(null);
  const [dragRow, setDragRow] = useState<number | null>(null);
  const [overRow, setOverRow] = useState<number | null>(null);
  const [gallery, setGallery] = useState(false);
  const [selectedImgs, setSelectedImgs] = useState<Set<string>>(() => new Set());
  const [imgTemplate, setImgTemplate] = useState("{index}-{name}");
  const [merging, setMerging] = useState(false);
  const [mA, setMA] = useState("");
  const [mB, setMB] = useState("");
  const [mSep, setMSep] = useState(" ");
  const [mName, setMName] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const refocus = useRef<number | null>(null); // a row moved with ↑/↓: rows are keyed by index, so its handle is the one at the new index

  const activeFilterCol = fCol && columns.includes(fCol) ? fCol : (columns[0] ?? "");
  const colFilter: ColumnFilter = useMemo(
    () => ({
      col: activeFilterCol,
      nonEmpty: fNonEmpty || undefined,
      contains: fContains.trim() || undefined,
      min: fMin.trim() !== "" && Number.isFinite(Number(fMin)) ? Number(fMin) : undefined,
      max: fMax.trim() !== "" && Number.isFinite(Number(fMax)) ? Number(fMax) : undefined,
    }),
    [activeFilterCol, fNonEmpty, fContains, fMin, fMax],
  );
  const hasColFilter = Boolean(colFilter.nonEmpty || colFilter.contains || colFilter.min !== undefined || colFilter.max !== undefined);

  const shown = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const afterSearch = ql ? rows.filter((x) => columns.some((c) => cellText(x[c]).toLowerCase().includes(ql))) : rows;
    const afterCol = hasColFilter ? applyColumnFilters(afterSearch, [colFilter]) : afterSearch;
    return sort ? [...afterCol].sort((a, b) => sort.dir * compare(cellText(a[sort.col]), cellText(b[sort.col]))) : afterCol;
  }, [rows, columns, q, sort, hasColFilter, colFilter]);
  const opened=source && !gallery && columns.includes(source.col) && shown.includes(source.row) ? source : null;
  const sourceData=opened ? cellProof(opened.row,opened.col) : undefined;
  useLayoutEffect(()=>{ if(source && !opened)setSource(null); },[source,opened]);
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
  const filtered = q.trim() !== "" || sort !== null || hasColFilter;
  const canReorder = !!edit && !filtered; // only then shown[i] === rows[i]
  function commitCell(row: Row, col: string, val: string) {
    setEditing(null);
    if (val !== (row[col] ?? "")) save(columns, rows.map((r) => (r === row ? keepSources(r, { ...r, [col]: val }) : r)));
  }
  function removeRow(row: Row) {
    const index = rows.indexOf(row);
    if (index >= 0) save(columns, rows.filter((r) => r !== row), { row, index });
  }
  function rename(c: string, raw: string) {
    setRenaming(null);
    const n = raw.trim();
    if (!n || n === c || columns.includes(n)) return;
    save(columns.map((x) => (x === c ? n : x)), rows.map((r) => keepSources(r, Object.fromEntries(columns.map((k) => [k === c ? n : k, r[k] ?? ""])))));
  }
  function remove(c: string) {
    if (!confirm(t("grid.confirmDeleteCol", { name: c }))) return;
    const cols = columns.filter((x) => x !== c);
    save(cols, rows.map((r) => keepSources(r, Object.fromEntries(cols.map((k) => [k, r[k] ?? ""])))));
  }
  const moveCol = (c: string, to: number) => edit?.reorder(moveItem(columns, columns.indexOf(c), to));
  const sortBy = (c: string) => setSort((s) => (s?.col === c ? { col: c, dir: s.dir === 1 ? -1 : 1 } : { col: c, dir: 1 }));

  const imgCol = useMemo(() => columns.find((c) => shown.some((r) => IMG.test(cellText(r[c])))), [columns, shown]);
  const labelCol = useMemo(() => columns.find((c) => c !== imgCol && !/url|href|image|src/i.test(c)) ?? columns.find((c) => c !== imgCol), [columns, imgCol]);
  const galleryItems = useMemo(
    () =>
      imgCol
        ? shown
            .map((r, i) => ({ key: `${i}-${cellText(r[imgCol])}`, url: cellText(r[imgCol]), cap: labelCol ? cellText(r[labelCol]) : `#${i + 1}`, row: r, i }))
            .filter((x) => IMG.test(x.url))
        : [],
    [shown, imgCol, labelCol],
  );

  function toggleImg(k: string) {
    setSelectedImgs((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  }

  async function downloadSelectedImages() {
    const chosen = galleryItems.filter((x) => selectedImgs.has(x.key));
    if (!chosen.length) return;
    if (typeof chrome !== "undefined" && chrome.permissions?.request) {
      await Promise.resolve(chrome.permissions.request({ permissions: ["downloads"] })).catch(() => false);
    }
    for (let idx = 0; idx < chosen.length; idx++) {
      const item = chosen[idx];
      const filename = formatImageFilename(imgTemplate.trim() || "{index}-{name}", item.row, idx, item.url);
      if (typeof chrome !== "undefined" && chrome.downloads?.download) {
        await Promise.resolve(chrome.downloads.download({ url: item.url, filename: `hasat/${filename}` })).catch(() => {});
      }
    }
  }

  function clearColFilter() {
    setFNonEmpty(false);
    setFContains("");
    setFMin("");
    setFMax("");
  }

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
      {opened && <section ref={inspector} className="source-inspector" role="region" aria-label={t("source.title")} onKeyDown={e=>{if(e.key==="Escape"){e.preventDefault();closeSource();}}}>
        <div><strong>{t("source.title")}</strong> <span className="muted">{t("source.position",{ row:shown.indexOf(opened.row)+1, field:columns.indexOf(opened.col)+1 })}</span>{sourceData ? <p><span>{t(`source.${sourceData[2]}`)}: <b data-source-label>{sourceData[1]}</b></span> · <q data-source-quote>{cellText(opened.row[opened.col])}</q></p> : <p data-source-unavailable>{t("source.none")}</p>}</div>
        <button ref={closeButton} type="button" className="btn btn-ghost" onClick={closeSource}>{t("source.close")}</button>
      </section>}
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
        {columns.length > 0 && (
          <button type="button" className="btn btn-ghost" data-grid-filter-toggle onClick={() => setFiltering((f) => !f)}>
            {t("grid.filter")}
          </button>
        )}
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
      {filtering && columns.length > 0 && (
        <div className="grid-toolbar" role="region" aria-label={t("grid.filter")}>
          <select className="input" data-filter-col value={activeFilterCol} onChange={(e) => setFCol(e.target.value)}>
            {columns.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}>
            <input type="checkbox" data-filter-nonempty checked={fNonEmpty} onChange={(e) => setFNonEmpty(e.target.checked)} />
            {t("grid.filterNonEmpty")}
          </label>
          <input className="input" data-filter-contains placeholder={t("grid.filterContains")} value={fContains} onChange={(e) => setFContains(e.target.value)} />
          <input className="input" type="number" style={{ width: "6em" }} data-filter-min placeholder={t("grid.filterMin")} value={fMin} onChange={(e) => setFMin(e.target.value)} />
          <input className="input" type="number" style={{ width: "6em" }} data-filter-max placeholder={t("grid.filterMax")} value={fMax} onChange={(e) => setFMax(e.target.value)} />
          {hasColFilter && (
            <button type="button" className="btn btn-ghost" onClick={clearColFilter}>
              {t("grid.filterClear")}
            </button>
          )}
        </div>
      )}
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
        <div role="region" aria-label={t("grid.gallery")}>
          <div className="grid-toolbar">
            <button type="button" className="btn btn-ghost" onClick={() => setSelectedImgs(new Set(galleryItems.map((x) => x.key)))}>
              {t("grid.gallerySelectAll")}
            </button>
            <button type="button" className="btn btn-ghost" disabled={selectedImgs.size === 0} onClick={() => setSelectedImgs(new Set())}>
              {t("grid.galleryClearSel")}
            </button>
            <input
              className="input mono"
              data-gallery-template
              aria-label={t("grid.galleryTemplate")}
              placeholder="{index}-{name}"
              value={imgTemplate}
              onChange={(e) => setImgTemplate(e.target.value)}
            />
            <button type="button" className="btn btn-primary" data-gallery-download disabled={selectedImgs.size === 0} onClick={() => void downloadSelectedImages()}>
              {t("grid.galleryDownload", { count: galleryItems.filter((x) => selectedImgs.has(x.key)).length })}
            </button>
          </div>
          <div className="gallery-grid" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))", gap: 12, padding: 12 }}>
            {galleryItems.map((x) => {
              const checked = selectedImgs.has(x.key);
              return (
                <div
                  key={x.key}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                    padding: 8,
                    border: checked ? "2px solid var(--accent, #2563eb)" : "1px solid var(--border)",
                    borderRadius: 8,
                  }}
                >
                  <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, cursor: "pointer" }}>
                    <input type="checkbox" data-gallery-check checked={checked} onChange={() => toggleImg(x.key)} />
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={x.cap}>
                      {x.cap}
                    </span>
                  </label>
                  <a href={x.url} target="_blank" rel="noreferrer" style={{ textDecoration: "none", color: "inherit" }}>
                    <img src={x.url} alt={x.cap} loading="lazy" style={{ width: "100%", height: 140, objectFit: "cover", borderRadius: 6 }} />
                  </a>
                </div>
              );
            })}
          </div>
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
                    onSource={button=>{opener.current=button;setSource({row:r,col:c});}}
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
