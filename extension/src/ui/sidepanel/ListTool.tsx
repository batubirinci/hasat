import { useState } from "react";
import { DEFAULT_OPTIONS, type PaginationMethod, type Row, type SelectorSet } from "@scraper61/shared";
import type { ListJob } from "../../jobs";
import type { PickedButton, PickedList } from "../../messages";
import { activeTab, errMsg, pick, type ActiveTab } from "../shared";

const METHODS: { id: PaginationMethod; label: string; hint: string }[] = [
  { id: "none", label: "Single page", hint: "only the items visible now" },
  { id: "scroll", label: "Auto-scroll", hint: "scrolls down to load more items" },
  { id: "navigate", label: "Next page", hint: "clicks a next-page link and follows it" },
  { id: "click_button", label: "Load more", hint: "clicks a 'Load more' button on the same page" },
];

export function Sample({ rows }: { rows: Row[] }) {
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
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
  const [method, setMethod] = useState<PaginationMethod>("none");
  const [next, setNext] = useState<PickedButton | null>(null);
  const [maxItems, setMaxItems] = useState("");
  const [clean, setClean] = useState(true);
  const [hint, setHint] = useState("");
  const [err, setErr] = useState("");

  async function selectList() {
    setErr("");
    try {
      const t = await activeTab();
      setTab(t);
      setHint("Hover the list on the page and click one item. Esc cancels.");
      setList(await pick<PickedList>(t.id, "list"));
      setNext(null);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setHint("");
    }
  }

  async function selectNext() {
    setErr("");
    try {
      const t = tab ?? (await activeTab());
      setHint("Click the next-page / load-more button on the page. Esc cancels.");
      setNext(await pick<PickedButton>(t.id, "button"));
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setHint("");
    }
  }

  const needsNext = method === "navigate" || method === "click_button";
  const ready = !!list && !!tab && (!needsNext || !!next);

  function start() {
    if (!list || !tab) return;
    const nextSel: SelectorSet | undefined = needsNext ? next?.selector : undefined;
    onRun({
      kind: "list",
      title: tab.title || "List",
      url: tab.url ?? "",
      tabId: tab.id,
      list: list.list,
      pagination: { method, next: nextSel },
      options: { ...DEFAULT_OPTIONS, maxItems: maxItems ? Number(maxItems) : undefined },
      clean,
    });
  }

  return (
    <div className="card">
      <h3>List extractor</h3>
      <button onClick={selectList}>{list ? "Re-select list" : "1 · Select list on page"}</button>
      {list && (
        <>
          <div className="muted">
            {list.count} items · {list.list.fields.length} fields
          </div>
          <div className="chips">
            {list.list.fields.map((f) => (
              <span className="chip" key={f.name}>{f.name}</span>
            ))}
          </div>
          <Sample rows={list.sample} />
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
      {needsNext && <button onClick={selectNext}>{next ? `Button: “${next.text}” — re-select` : "Select the button on page"}</button>}
      <label className="row">
        <span style={{ whiteSpace: "nowrap" }}>Max items</span>
        <input type="number" min={1} placeholder="no limit" value={maxItems} onChange={(e) => setMaxItems(e.target.value)} />
      </label>
      <label className="row">
        <input type="checkbox" style={{ width: "auto" }} checked={clean} onChange={(e) => setClean(e.target.checked)} />
        Clean data (drop empty, duplicate and constant columns)
      </label>
      {hint && <div className="muted">{hint}</div>}
      {err && <div className="error">{err}</div>}
      <button className="primary" disabled={!ready} onClick={start}>
        Start extraction
      </button>
    </div>
  );
}
