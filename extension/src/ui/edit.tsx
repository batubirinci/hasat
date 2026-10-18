import { useRef, useState } from "react";
import { moveItem } from "../core/arrange";
import { unique } from "../core/fields";

/** Text input that saves on Enter/blur and cancels on Esc; exactly one of onSave/onCancel fires. */
export function InlineEdit({ value, onSave, onCancel, className }: { value: string; onSave: (v: string) => void; onCancel: () => void; className?: string }) {
  const done = useRef(false); // unmounting after Esc must not turn into a blur-save
  const finish = (save: boolean, v: string) => {
    if (done.current) return;
    done.current = true;
    if (save) onSave(v);
    else onCancel();
  };
  return (
    <input
      autoFocus
      className={className}
      defaultValue={value}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(true, e.currentTarget.value);
        else if (e.key === "Escape") finish(false, "");
      }}
      onBlur={(e) => finish(true, e.currentTarget.value)}
    />
  );
}

/** Field chips with rename (double-click or ✎), delete (×) and drag-to-reorder. Names stay non-empty and unique. */
export function FieldChips<T extends { name: string }>({ items, onChange }: { items: T[]; onChange: (next: T[]) => void }) {
  const [editing, setEditing] = useState<number | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const reset = () => (setDrag(null), setOver(null));

  function rename(i: number, v: string) {
    setEditing(null);
    const n = v.trim();
    if (!n || n === items[i].name) return;
    const used = new Set(items.filter((_, k) => k !== i).map((f) => f.name));
    onChange(items.map((f, k) => (k === i ? { ...f, name: unique(n, used) } : f)));
  }

  return (
    <div className="chips">
      {items.map((f, i) => (
        <span
          className={`chip${over === i && drag !== null && drag !== i ? ` drop-${drag < i ? "after" : "before"}` : ""}`}
          key={f.name}
          draggable={editing === null}
          title="Drag to reorder · double-click to rename"
          onDragStart={(e) => {
            setDrag(i);
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", f.name);
          }}
          onDragOver={(e) => drag !== null && (e.preventDefault(), setOver(i))}
          onDrop={(e) => {
            e.preventDefault();
            if (drag !== null && drag !== i) onChange(moveItem(items, drag, i));
            reset();
          }}
          onDragEnd={reset}
        >
          {editing === i ? (
            <InlineEdit value={f.name} onSave={(v) => rename(i, v)} onCancel={() => setEditing(null)} />
          ) : (
            <>
              <span onDoubleClick={() => setEditing(i)}>{f.name}</span>
              <button className="chip-btn" title="Rename" onClick={() => setEditing(i)}>✎</button>
              <button className="chip-btn" title="Remove" onClick={() => onChange(items.filter((_, k) => k !== i))}>×</button>
            </>
          )}
        </span>
      ))}
    </div>
  );
}
