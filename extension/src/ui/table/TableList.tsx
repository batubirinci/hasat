import { useEffect, useState } from "react";
import { deleteTable, listTables, type TableMeta } from "../../db";
import { errMsg } from "../shared";

export function TableList() {
  const [tables, setTables] = useState<TableMeta[]>([]);
  const [err, setErr] = useState("");
  const load = () =>
    listTables()
      .then((t) => (setTables(t.sort((a, b) => b.createdAt - a.createdAt)), setErr("")))
      .catch((e: unknown) => setErr(errMsg(e)));
  useEffect(() => {
    void load();
  }, []);
  const anyRunning = tables.some((t) => t.status === "running");
  useEffect(() => {
    if (!anyRunning) return;
    const i = setInterval(() => void load(), 2000); // a cancelled run finishes asynchronously
    return () => clearInterval(i);
  }, [anyRunning]);
  return (
    <div className="app">
      <h3>scraper61 · Data</h3>
      {err && <p className="error">{err}</p>}
      {tables.length === 0 && !err && <p className="muted">No extractions yet.</p>}
      {tables.map((t) => (
        <div className="card row" key={t.id}>
          <div style={{ flex: 1 }}>
            <b>{t.name}</b>
            <div className="muted">
              {t.rowCount} rows · {new Date(t.createdAt).toLocaleString()} · {t.status}
            </div>
          </div>
          {t.status === "running" && (
            <button onClick={() => void chrome.runtime.sendMessage({ type: "cancelJob", tableId: t.id }).catch(() => {}).then(load)}>Cancel</button>
          )}
          <button onClick={() => (location.search = `?id=${t.id}`)}>Open</button>
          {t.status !== "running" && (
            <button
              onClick={async () => {
                if (!confirm(`Delete “${t.name}”?`)) return;
                try {
                  await deleteTable(t.id!);
                } catch (e) {
                  setErr(errMsg(e));
                }
                await load();
              }}
            >
              Delete
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
