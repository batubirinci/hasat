import { useState } from "react";
import type { Row } from "@hasat/shared";
import { moveItem, reshapeRows } from "../../core/arrange";
import { FieldChips, InlineEdit } from "../edit";
import { t } from "../i18n";
import { Icon } from "../icons";
import { IMG } from "../shared";

/** A preview column: its current name and the key it has in the rows (they differ after a rename until the rows are rewritten). */
export type Col = { name: string; from: string };

/**
 * The editable preview: column chips (drag, rename, delete) above the first `limit` rows. With onRows, rows can also be
 * edited (double-click or Enter on a cell), reordered (drag the handle, or ↑/↓ on it) and deleted; indexes are those of
 * `rows`, so the caller applies the change to its full row list.
 */
export function PreviewGrid<C extends Col>({ cols, rows, limit = 5, onCols, onRows }: { cols: C[]; rows: Row[]; limit?: number; onCols: (next: C[]) => void; onRows?: (next: Row[]) => void }) {
  const [edit, setEdit] = useState<{ i: number; col: Col } | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const shown = reshapeRows(rows.slice(0, limit), cols.map((c) => [c.from, c.name]));
  const reset = () => (setDrag(null), setOver(null));

  function save(i: number, col: Col, v: string) {
    setEdit(null);
    if (onRows && v !== (rows[i][col.from] ?? "")) onRows(rows.map((r, k) => (k === i ? { ...r, [col.from]: v } : r)));
  }

  return (
    <div className="preview">
      <FieldChips items={cols} onChange={onCols} />
      <div className="preview-scroll" role="region" aria-label={t("preview.label")} tabIndex={0}>
        <table>
          <thead>
            <tr>
              {onRows && (
                <th>
                  <span className="sr-only">{t("preview.rowTools")}</span>
                </th>
              )}
              {cols.map((c) => (
                <th key={c.name} className="mono">
                  {c.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r, i) => (
              <tr
                key={i}
                className={drag !== null && over === i && drag !== i ? `drop-${drag < i ? "after" : "before"}` : undefined}
                onDragOver={drag === null ? undefined : (e) => (e.preventDefault(), setOver(i))}
                onDrop={(e) => {
                  e.preventDefault();
                  if (onRows && drag !== null && drag !== i) onRows(moveItem(rows, drag, i));
                  reset();
                }}
              >
                {onRows && (
                  <td className="rowctl">
                    <button
                      type="button"
                      className="chip-btn handle"
                      draggable
                      aria-label={t("preview.moveRow", { n: i + 1 })}
                      title={t("preview.moveRow", { n: i + 1 })}
                      onDragStart={(e) => {
                        setDrag(i);
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", String(i));
                      }}
                      onDragEnd={reset}
                      onKeyDown={(e) => {
                        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                        e.preventDefault();
                        onRows(moveItem(rows, i, e.key === "ArrowUp" ? i - 1 : i + 1));
                      }}
                    >
                      <Icon name="grip" size={14} />
                    </button>
                    <button type="button" className="chip-btn" aria-label={t("preview.deleteRow", { n: i + 1 })} title={t("preview.deleteRow", { n: i + 1 })} onClick={() => onRows(rows.filter((_, k) => k !== i))}>
                      <Icon name="trash" size={14} />
                    </button>
                  </td>
                )}
                {cols.map((c) =>
                  edit?.i === i && edit.col.name === c.name ? (
                    <td key={c.name} className="editing">
                      <InlineEdit value={r[c.name] ?? ""} onSave={(v) => save(i, c, v)} onCancel={() => setEdit(null)} />
                    </td>
                  ) : (
                    <td
                      key={c.name}
                      title={r[c.name]}
                      tabIndex={onRows ? 0 : undefined}
                      onDoubleClick={onRows ? () => setEdit({ i, col: c }) : undefined}
                      onKeyDown={onRows ? (e) => e.key === "Enter" && setEdit({ i, col: c }) : undefined}
                    >
                      {IMG.test(r[c.name] ?? "") ? <img className="thumb" src={r[c.name]} alt="" loading="lazy" /> : r[c.name]}
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
