import { useEffect, useRef, useState } from "react";
import { DEFAULT_OPTIONS, type Field, type PaginationMethod, type Row, type SelectorSet } from "@scraper61/shared";
import { reshapeRows } from "../../core/arrange";
import type { ListJob } from "../../jobs";
import type { PickedButton, PickedList } from "../../messages";
import { FieldChips } from "../edit";
import { activeTab, cancelPick, errMsg, pick, type ActiveTab } from "../shared";
import { SaveRecipe, type RecipeDraft } from "./SaveRecipe";

/** A picked field plus the name it had when picked (the key of the sample rows). */
type Edited = Field & { from: string };

const METHODS: { id: PaginationMethod; label: string; hint: string }[] = [
  { id: "none", label: "Single page", hint: "only the items visible now" },
  { id: "scroll", label: "Auto-scroll", hint: "scrolls down to load more items" },
  { id: "navigate", label: "Next page", hint: "clicks a next-page link and follows it" },
  { id: "click_button", label: "Load more", hint: "clicks a 'Load more' button on the same page" },
];

export function Sample({ rows, cols = [...new Set(rows.flatMap((r) => Object.keys(r)))] }: { rows: Row[]; cols?: string[] }) {
  return (
    <div className="sample">
      <table>
        <thead>
          <tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>{cols.map((c) => <td key={c} title={r[c]}>{r[c]}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ListTool({ onRun }: { onRun: (job: ListJob) => void }) {
  const [tab, setTab] = useState<ActiveTab | null>(null);
  const [list, setList] = useState<PickedList | null>(null);
  const [fields, setFields] = useState<Edited[]>([]); // editable copy of list.list.fields; reset on every pick
  const [method, setMethod] = useState<PaginationMethod>("none");
  const [next, setNext] = useState<PickedButton | null>(null);
  const [maxItems, setMaxItems] = useState("");
  const [clean, setClean] = useState(true);
  const [hint, setHint] = useState("");
  const [pending, setPending] = useState<number | null>(null); // tab id of a pick in progress
  const [err, setErr] = useState("");
  const pendingRef = useRef<number | null>(null);
  pendingRef.current = pending;
  useEffect(() => () => void (pendingRef.current !== null && cancelPick(pendingRef.current)), []); // leaving the tool must not leave the overlay on the page

  async function selectList() {
    setErr("");
    try {
      const t = await activeTab();
      setTab(t);
      setPending(t.id);
      setHint("Hover the list on the page and click one item. Esc cancels.");
      const p = await pick<PickedList>(t.id, "list");
      setList(p);
      setFields(p.list.fields.map((f) => ({ ...f, from: f.name })));
      setNext(null);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setPending(null);
      setHint("");
    }
  }

  async function selectNext() {
    setErr("");
    try {
      const t = tab ?? (await activeTab());
      setPending(t.id);
      setHint("Click the next-page / load-more button on the page. Esc cancels.");
      setNext(await pick<PickedButton>(t.id, "button"));
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setPending(null);
      setHint("");
    }
  }

  const needsNext = method === "navigate" || method === "click_button";
  const ready = !!list && !!tab && fields.length > 0 && (!needsNext || !!next);

  const nextSel: SelectorSet | undefined = needsNext ? next?.selector : undefined;
  const options = { ...DEFAULT_OPTIONS, maxItems: Number(maxItems) > 0 ? Math.floor(Number(maxItems)) || undefined : undefined };
  const picked = () => (list ? { ...list.list, fields: fields.map(({ from: _, ...f }) => f) } : null);

  function start() {
    const l = picked();
    if (!l || !tab) return;
    onRun({ kind: "list", title: tab.title || "List", url: tab.url ?? "", tabId: tab.id, list: l, pagination: { method, next: nextSel }, options, clean });
  }

  /** The same extraction as a recipe: the picked list and next button as is. */
  function draft(): RecipeDraft | null {
    const l = picked();
    if (!l || !tab?.url) return null;
    return { mode: "list", start: { urls: [tab.url] }, list: l, pagination: { method, next: nextSel }, options, ...(clean ? {} : { cleaning: false as const }) };
  }

  return (
    <div className="card">
      <h3>List extractor</h3>
      <button disabled={pending !== null} onClick={selectList}>{list ? "Re-select list" : "1 · Select list on page"}</button>
      {list && (
        <>
          <div className="muted">
            {list.count} items · {fields.length} fields · drag to reorder, double-click to rename
          </div>
          <FieldChips items={fields} onChange={setFields} />
          <Sample rows={reshapeRows(list.sample, fields.map((f) => [f.from, f.name]))} cols={fields.map((f) => f.name)} />
        </>
      )}
      <div>2 · More items</div>
      {METHODS.map((m) => (
        <label key={m.id} className="row">
          <input type="radio" style={{ width: "auto" }} checked={method === m.id} onChange={() => setMethod(m.id)} />
          <span>
            <b>{m.label}</b> <span className="muted">{m.hint}</span>
          </span>
        </label>
      ))}
      {needsNext && <button disabled={pending !== null} onClick={selectNext}>{next ? `Button: “${next.text}” — re-select` : "Select the button on page"}</button>}
      <label className="row">
        <span style={{ whiteSpace: "nowrap" }}>Max items</span>
        <input type="number" min={1} placeholder="no limit" value={maxItems} onChange={(e) => setMaxItems(e.target.value)} />
      </label>
      <label className="row">
        <input type="checkbox" style={{ width: "auto" }} checked={clean} onChange={(e) => setClean(e.target.checked)} />
        Clean data (drop empty and duplicate columns)
      </label>
      {hint && <div className="muted">{hint}</div>}
      {pending !== null && <button onClick={() => void cancelPick(pending)}>Cancel selection</button>}
      {err && <div className="error">{err}</div>}
      <button className="primary" disabled={!ready} onClick={start}>
        Start extraction
      </button>
      {ready && <SaveRecipe draft={draft} columns={fields.map((f) => f.name)} defaultName={tab?.title || "List"} />}
    </div>
  );
}
