import { useEffect, useState } from "react";
import { deleteTable, listTables, type TableMeta } from "../../db";

export function TableList() {
  const [tables, setTables] = useState<TableMeta[]>([]);
  const load = () => listTables().then((t) => setTables(t.sort((a, b) => b.createdAt - a.createdAt)));
  useEffect(() => {
    void load();
  }, []);
  return (
    <div className="app">
      <h3>scraper61 · Data</h3>
      {tables.length === 0 && <p className="muted">No extractions yet.</p>}
      {tables.map((t) => (
        <div className="card row" key={t.id}>
          <div style={{ flex: 1 }}>
            <b>{t.name}</b>
            <div className="muted">
              {t.rowCount} rows · {new Date(t.createdAt).toLocaleString()} · {t.status}
            </div>
          </div>
          <button onClick={() => (location.search = `?id=${t.id}`)}>Open</button>
          <button
            onClick={async () => {
              if (!confirm(`Delete “${t.name}”?`)) return;
              await deleteTable(t.id!);
              await load();
            }}
          >
            Delete
          </button>
        </div>
      ))}
    </div>
  );
}
