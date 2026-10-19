import { createRequire } from "node:module";
import type { Row } from "@scraper61/shared";

// loaded via require: Vite 5 (vitest 2) doesn't know node:sqlite and strips the "node:" prefix on a static import
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export type RunStatus = "running" | "completed" | "partial" | "failed" | "cancelled";
export type RunRecord = { id: string; status: RunStatus; browser: string; started_at: number; finished_at: number | null; row_count: number; error: string | null; spec: string };

export function openStore(file: string) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, status TEXT NOT NULL, browser TEXT NOT NULL, started_at INTEGER NOT NULL,
      finished_at INTEGER, row_count INTEGER NOT NULL DEFAULT 0, error TEXT, spec TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS rows (run_id TEXT NOT NULL, idx INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (run_id, idx));`);
  const insert = db.prepare("INSERT OR REPLACE INTO rows (run_id, idx, data) VALUES (?, ?, ?)");
  const tx = (fn: () => void) => {
    db.exec("BEGIN");
    try {
      fn();
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };
  const countRows = (runId: string) => Number((db.prepare("SELECT count(*) AS n FROM rows WHERE run_id = ?").get(runId) as { n: number }).n);
  const rows = (runId: string, offset = 0, limit = -1): Row[] =>
    (db.prepare("SELECT data FROM rows WHERE run_id = ? ORDER BY idx LIMIT ? OFFSET ?").all(runId, limit, offset) as { data: string }[]).map((r) => JSON.parse(r.data));

  return {
    /** Call only once this daemon owns the port: then nothing else can be running, and anything still "running" was orphaned. */
    recoverOrphans() {
      db.prepare(
        `UPDATE runs SET row_count = (SELECT count(*) FROM rows WHERE run_id = runs.id),
           status = CASE WHEN (SELECT count(*) FROM rows WHERE run_id = runs.id) > 0 THEN 'partial' ELSE 'failed' END,
           finished_at = ?, error = coalesce(error, 'daemon restarted during the run') WHERE status = 'running'`,
      ).run(Date.now());
    },
    createRun(id: string, browser: string, spec: string) {
      db.prepare("INSERT INTO runs (id, status, browser, started_at, spec) VALUES (?, 'running', ?, ?, ?)").run(id, browser, Date.now(), spec);
    },
    addRows(runId: string, startIdx: number, batch: Row[]) {
      tx(() => batch.forEach((r, k) => insert.run(runId, startIdx + k, JSON.stringify(r))));
    },
    replaceRows(runId: string, all: Row[]) {
      tx(() => {
        db.prepare("DELETE FROM rows WHERE run_id = ?").run(runId);
        all.forEach((r, k) => insert.run(runId, k, JSON.stringify(r)));
      });
    },
    rows,
    countRows,
    finishRun(id: string, status: RunStatus, error: string | null) {
      db.prepare("UPDATE runs SET status = ?, error = ?, finished_at = ?, row_count = ? WHERE id = ?").run(status, error, Date.now(), countRows(id), id);
    },
    getRun(id: string): RunRecord | undefined {
      return db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as unknown as RunRecord | undefined;
    },
    listRuns(limit: number): RunRecord[] {
      return db.prepare("SELECT * FROM runs ORDER BY started_at DESC, rowid DESC LIMIT ?").all(limit) as unknown as RunRecord[];
    },
    close: () => db.close(),
  };
}
export type Store = ReturnType<typeof openStore>;
