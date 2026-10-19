import { useEffect, useRef, useState } from "react";
import { DEFAULT_OPTIONS, type DetailsStep, type Field } from "@scraper61/shared";
import { unique } from "../../core/fields";
import { getRows, listTables, type TableMeta } from "../../db";
import type { DetailsJob } from "../../jobs";
import type { PickedField } from "../../messages";
import { FieldChips } from "../edit";
import { activeTab, cancelPick, errMsg, pick } from "../shared";
import { SaveRecipe, type RecipeDraft } from "./SaveRecipe";

const URL_RE = /https?:\/\/[^\s"'<>,]+/g;
export const parseUrls = (s: string) => [...new Set((s.match(URL_RE) ?? []).map((u) => u.replace(/[).,;:'"]+$/, "")))];

export function PageTool({ onRun }: { onRun: (job: DetailsJob) => void }) {
  const [text, setText] = useState("");
  const [tables, setTables] = useState<TableMeta[]>([]);
  const [source, setSource] = useState<{ id: number; columns: string[] } | null>(null);
  const [auto, setAuto] = useState(true);
  const [meta, setMeta] = useState(false);
  const [phone, setPhone] = useState(false);
  const [fields, setFields] = useState<Field[]>([]);
  const [concurrency, setConcurrency] = useState(DEFAULT_OPTIONS.concurrency);
  const [delayMs, setDelayMs] = useState(DEFAULT_OPTIONS.delayMs);
  const [clean, setClean] = useState(true);
  const [hint, setHint] = useState("");
  const [pending, setPending] = useState<number | null>(null); // tab id of a pick in progress
  const [err, setErr] = useState("");
  const pendingRef = useRef<number | null>(null);
  pendingRef.current = pending;
  useEffect(() => () => void (pendingRef.current !== null && cancelPick(pendingRef.current)), []); // leaving the tool must not leave the overlay on the page

  useEffect(() => {
    listTables()
      .then((t) => setTables(t.filter((x) => x.rowCount > 0).sort((a, b) => b.createdAt - a.createdAt)))
      .catch(() => {});
  }, []);

  const urls = parseUrls(text);

  async function useColumn(id: number, col: string) {
    setErr("");
    try {
      const rows = await getRows(id);
      setText(rows.map((r) => r[col]).filter(Boolean).join("\n"));
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  async function chooseTable(id: number) {
    setErr("");
    try {
      const rows = await getRows(id);
      const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((c) => rows.some((r) => /^https?:\/\//.test(r[c] ?? "")));
      setSource({ id, columns: cols });
      if (cols.length === 1) await useColumn(id, cols[0]);
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  async function selectField() {
    setErr("");
    try {
      const t = await activeTab();
      setPending(t.id);
      setHint("Click a field on this page (one of the pages you will extract). Esc cancels.");
      const p = await pick<PickedField>(t.id, "field");
      setFields((cur) => {
        const used = new Set(cur.map((f) => f.name));
        return [...cur, ...p.fields.map((f) => ({ ...f, name: unique(f.name, used) }))];
      });
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setPending(null);
      setHint("");
    }
  }

  const steps: DetailsStep[] = [];
  if (fields.length) steps.push({ kind: "elements", fields });
  if (auto) steps.push({ kind: "action", action: "json_ld" });
  if (meta) steps.push({ kind: "action", action: "page_metadata" });
  if (phone) steps.push({ kind: "action", action: "phone" });
  const ready = urls.length > 0 && steps.length > 0;

  function start() {
    let host = "";
    try {
      host = new URL(urls[0]).hostname;
    } catch {
      // unparsable first URL: fall back to a generic title
    }
    onRun({
      kind: "details",
      title: host ? `Pages · ${host}` : "Pages",
      url: urls[0],
      urls,
      steps,
      options: { ...DEFAULT_OPTIONS, concurrency, delayMs },
      clean,
    });
  }

  const draft = (): RecipeDraft => ({ mode: "details", start: { urls }, details: { steps }, options: { ...DEFAULT_OPTIONS, concurrency, delayMs }, ...(clean ? {} : { cleaning: false as const }) });

  return (
    <div className="card">
      <h3>Page extractor</h3>
      <div>
        1 · URLs <span className="muted">({urls.length})</span>
      </div>
      <textarea rows={5} placeholder="One URL per line" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="row">
        <select value={source?.id ?? ""} onChange={(e) => e.target.value && void chooseTable(Number(e.target.value))}>
          <option value="">From a previous extraction…</option>
          {tables.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} · {t.rowCount} rows
            </option>
          ))}
        </select>
        <label className="button-like">
          <input type="file" accept=".csv,.txt" hidden onChange={(e) => e.target.files?.[0] && void e.target.files[0].text().then((s) => setText(parseUrls(s).join("\n")))} />
          CSV…
        </label>
      </div>
      {source && source.columns.length > 1 && (
        <select key={source.id} defaultValue="" onChange={(e) => e.target.value && void useColumn(source.id, e.target.value)}>
          <option value="">URL column…</option>
          {source.columns.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      )}
      {source && source.columns.length === 0 && <div className="error">That extraction has no URL column.</div>}
      <div>2 · What to extract</div>
      <label className="row">
        <input type="checkbox" style={{ width: "auto" }} checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Automatic (schema.org / JSON-LD)
      </label>
      <label className="row">
        <input type="checkbox" style={{ width: "auto" }} checked={meta} onChange={(e) => setMeta(e.target.checked)} /> Page metadata
      </label>
      <label className="row">
        <input type="checkbox" style={{ width: "auto" }} checked={phone} onChange={(e) => setPhone(e.target.checked)} /> Phone numbers
      </label>
      <button disabled={pending !== null} onClick={selectField}>+ Select element on current page</button>
      {fields.length > 0 && (
        <FieldChips items={fields} onChange={setFields} />
      )}
      <div>3 · Speed</div>
      <label className="row">
        <span style={{ whiteSpace: "nowrap" }}>Parallel tabs</span>
        <input type="number" min={1} max={10} value={concurrency} onChange={(e) => setConcurrency(Math.min(10, Math.max(1, Number(e.target.value) || 1)))} />
      </label>
      <label className="row">
        <span style={{ whiteSpace: "nowrap" }}>Delay (ms)</span>
        <input type="number" min={0} max={10000} step={100} value={delayMs} onChange={(e) => setDelayMs(Math.min(10000, Math.max(0, Number(e.target.value) || 0)))} />
      </label>
      <label className="row">
        <input type="checkbox" style={{ width: "auto" }} checked={clean} onChange={(e) => setClean(e.target.checked)} /> Clean data (drop empty and duplicate columns)
      </label>
      {hint && <div className="muted">{hint}</div>}
      {pending !== null && <button onClick={() => void cancelPick(pending)}>Cancel selection</button>}
      {err && <div className="error">{err}</div>}
      <button className="primary" disabled={!ready} onClick={start}>
        Start extraction · {urls.length} URLs
      </button>
      {ready && <SaveRecipe draft={draft} columns={["_url", ...fields.map((f) => f.name)]} defaultName="Pages" />}
    </div>
  );
}
