import {generationFor,workspaceTransfer} from "./workspace_transfer";
import { stockHistory } from "./stock_history";
import { createTrafficLedger } from "./site_budget";
import { createRequire } from "node:module";
import { SITE_DOWN, type RareField, type Recipe, type Row, type StopReason } from "@hasat/shared";

// loaded via require: Vite 5 (vitest 2) doesn't know node:sqlite and strips the "node:" prefix on a static import
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export type RunStatus = "running" | "completed" | "partial" | "failed" | "cancelled";
export type RunRecord = {
  id: string;
  status: RunStatus;
  browser: string;
  started_at: number;
  finished_at: number | null;
  row_count: number;
  error: string | null;
  spec: string;
  recipe_id: string | null;
  /** JSON string[] of failed sink deliveries */
  sink_errors: string | null;
  /** JSON: per join, the other run_id and its matched / unmatched / duplicate_keys / skipped_columns counts */
  join_stats: string | null;
  /** JSON ColumnsChanged: an automatic list recipe run's data columns against the recipe's previous completed run's, when they differ */
  columns_changed: string | null;
  /** JSON DataColumns of an automatic list recipe run (run_recipe without urls, or its schedule); null when none */
  data_columns: string | null;
  /** JSON RareField[]: a list run's leaves of later pages that never became columns (the extension's rareLater); null when none */
  rare_later: string | null;
  /** why a list run's pagination ended, when its page said (StopReason: login_required); null when it did not */
  stop_reason: string | null;
  /** JSON CleaningDrop[]: columns automatic cleaning removed, and the rule; null when none */
  cleaning_dropped: string | null;
};
/** columns = the data columns as extracted (not _, before cleaning and derived columns) the run started with; grown = the ones it grew on later pages. */
export type DataColumns = { columns: string[]; grown: string[] };
/** Ten names of each at most; the _more counts the rest. */
export type ColumnsChanged = { added: string[]; removed: string[]; added_more?: number; removed_more?: number };

/** What decides a recipe's columns: mode, start urls, the list (item / candidate, picked list, fields) and its pagination. */
const listSpec = (r: Recipe) => JSON.stringify([r.mode, r.start?.urls, r.item, r.candidate, r.list, r.fields, r.pagination]);

export function openStore(file: string) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, status TEXT NOT NULL, browser TEXT NOT NULL, started_at INTEGER NOT NULL,
      finished_at INTEGER, row_count INTEGER NOT NULL DEFAULT 0, error TEXT, spec TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS rows (run_id TEXT NOT NULL, idx INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (run_id, idx));
    CREATE TABLE IF NOT EXISTS recipes (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL);`);
  // databases created by Phase 2 lack the Phase-3 run columns
  const cols = (db.prepare("PRAGMA table_info(runs)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("recipe_id")) db.exec("ALTER TABLE runs ADD COLUMN recipe_id TEXT");
  if (!cols.includes("sink_errors")) db.exec("ALTER TABLE runs ADD COLUMN sink_errors TEXT");
  if (!cols.includes("join_stats")) db.exec("ALTER TABLE runs ADD COLUMN join_stats TEXT");
  if (!cols.includes("columns_changed")) db.exec("ALTER TABLE runs ADD COLUMN columns_changed TEXT");
  if (!cols.includes("data_columns")) db.exec("ALTER TABLE runs ADD COLUMN data_columns TEXT");
  if (!cols.includes("rare_later")) db.exec("ALTER TABLE runs ADD COLUMN rare_later TEXT");
  if (!cols.includes("stop_reason")) db.exec("ALTER TABLE runs ADD COLUMN stop_reason TEXT");
  if (!cols.includes("cleaning_dropped")) db.exec("ALTER TABLE runs ADD COLUMN cleaning_dropped TEXT");
  // when a recipe's list (mode, start urls, item / candidate, list, fields, pagination) last changed: what columns_changed compares from
  if (!(db.prepare("PRAGMA table_info(recipes)").all() as { name: string }[]).some((c) => c.name === "list_changed_at")) db.exec("ALTER TABLE recipes ADD COLUMN list_changed_at INTEGER");
  // recipes saved before the rename to Hasat (CASE, not AND: SQLite may evaluate AND terms in any order, and a malformed row throws)
  db.exec(`UPDATE recipes SET data = json_set(data, '$.kind', 'hasat/recipe') WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END = 'scraper61/recipe'`);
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
  // Where each column of a run first appears: row * 1e6 + its place in the row. Kept as rows are added, so the columns of a run
  // are all of them however long it is; a run this process did not write (an older one) is scanned once, when first asked.
  const places = new Map<string, Map<string, number>>();
  const note = (runId: string, idx: number, r: Row) => {
    const m = places.get(runId);
    if (m) Object.keys(r).forEach((k, p) => m.set(k, Math.min(m.get(k) ?? Infinity, idx * 1_000_000 + p)));
  };
  const placesOf = (runId: string) => {
    let m = places.get(runId);
    if (!m) {
      places.set(runId, (m = new Map()));
      for (let at = 0; ; at += 2000) {
        const chunk = db.prepare("SELECT idx, data FROM rows WHERE run_id = ? ORDER BY idx LIMIT 2000 OFFSET ?").all(runId, at) as { idx: number; data: string }[];
        for (const r of chunk) note(runId, Number(r.idx), JSON.parse(r.data));
        if (chunk.length < 2000) break;
      }
    }
    return m;
  };
  /** The columns' types are read from the first rows and the row each later column first appears in. */
  const SAMPLE = 5000;
  const countRows = (runId: string) => Number((db.prepare("SELECT count(*) AS n FROM rows WHERE run_id = ?").get(runId) as { n: number }).n);
  const rows = (runId: string, offset = 0, limit = -1): Row[] =>
    (db.prepare("SELECT data FROM rows WHERE run_id = ? ORDER BY idx LIMIT ? OFFSET ?").all(runId, limit, offset) as { data: string }[]).map((r) => JSON.parse(r.data));

  return {
    traffic: createTrafficLedger(db),
    stockHistory: (id:string, product:string|number|null, now=Date.now()) => stockHistory(db,id,product,now),
    workspaceGeneration: () => generationFor(db),
    workspaceTransfer: (raw:unknown) => workspaceTransfer(db,raw,id=>places.delete(id)),
    /** Call only once this daemon owns the port: then nothing else can be running, and anything still "running" was orphaned. */
    recoverOrphans() {
      db.prepare(
        `UPDATE runs SET row_count = (SELECT count(*) FROM rows WHERE run_id = runs.id),
           status = CASE WHEN (SELECT count(*) FROM rows WHERE run_id = runs.id) > 0 THEN 'partial' ELSE 'failed' END,
           finished_at = ?, error = coalesce(error, 'daemon restarted during the run') WHERE status = 'running'`,
      ).run(Date.now());
    },
    createRun(id: string, browser: string, spec: string, recipeId: string | null = null) {
      db.prepare("INSERT INTO runs (id, status, browser, started_at, spec, recipe_id) VALUES (?, 'running', ?, ?, ?, ?)").run(id, browser, Date.now(), spec, recipeId);
      places.set(id, new Map());
    },
    addRows(runId: string, startIdx: number, batch: Row[]) {
      tx(() => batch.forEach((r, k) => insert.run(runId, startIdx + k, JSON.stringify(r))));
      batch.forEach((r, k) => note(runId, startIdx + k, r));
    },
    replaceRows(runId: string, all: Row[]) {
      tx(() => {
        db.prepare("DELETE FROM rows WHERE run_id = ?").run(runId);
        all.forEach((r, k) => insert.run(runId, k, JSON.stringify(r)));
      });
      places.set(runId, new Map());
      all.forEach((r, k) => note(runId, k, r));
    },
    rows,
    /** The run's rows one at a time, in order, with their place (idx): a pass over a long run never holds it all (a view's where and sort). */
    *eachRow(runId: string): Generator<{ idx: number; row: Row }> {
      for (const r of db.prepare("SELECT idx, data FROM rows WHERE run_id = ? ORDER BY idx").iterate(runId)) {
        const { idx, data } = r as { idx: number; data: string };
        yield { idx: Number(idx), row: JSON.parse(data) };
      }
    },
    /** The rows at these places, in this order (a sorted view's page). */
    rowsAt(runId: string, idxs: number[]): Row[] {
      const at = new Map<number, Row>();
      const read = db.prepare("SELECT idx, data FROM rows WHERE run_id = ? AND idx IN (SELECT value FROM json_each(?))");
      for (let i = 0; i < idxs.length; i += 10_000)
        for (const r of read.all(runId, JSON.stringify(idxs.slice(i, i + 10_000))) as { idx: number; data: string }[]) at.set(Number(r.idx), JSON.parse(r.data));
      return idxs.map((i) => at.get(i)!);
    },
    countRows,
    /** Rows per _status (page-visiting modes), or per value of another column of ours (_reason); {} when the run's rows have none (list, api, shopify, maps, older runs). */
    quality(runId: string, column: "_status" | "_reason" = "_status"): Record<string, number> {
      const rs = db
        .prepare("SELECT json_extract(data, ?) AS s, count(*) AS n FROM rows WHERE run_id = ? GROUP BY s HAVING s IS NOT NULL AND s != ''")
        .all(`$.${column}`, runId) as { s: string; n: number }[];
      return Object.fromEntries(rs.map((r) => [r.s, Number(r.n)]));
    },
    /**
     * A list run over several pages (rows with _source_url): its pages per status — a page's row of its own (empty, robots_disallowed,
     * partial…) says it, else ok (cleaning leaves "" in the other rows) — how many, the first 5 that are not ok, the ones a sign-in wall
     * stopped (the first 5) and the first page with a data row (it decided the columns). Nothing for any other run.
     */
    sources(runId: string): { quality: Record<string, number>; pages: number; notOk: string[]; walls: string[]; columnsFrom?: string } {
      const rs = db
        .prepare(
          `SELECT u, coalesce(s, 'ok') AS s, d, w FROM (SELECT json_extract(data, '$._source_url') AS u, max(nullif(json_extract(data, '$._status'), '')) AS s, min(idx) AS i,
             min(CASE WHEN nullif(json_extract(data, '$._status'), '') IS NULL THEN idx END) AS d,
             max(instr(coalesce(json_extract(data, '$._warning'), '') || coalesce(json_extract(data, '$._error'), ''), 'login_required') > 0) AS w
           FROM rows WHERE run_id = ? AND json_extract(data, '$._source_url') IS NOT NULL GROUP BY u) ORDER BY i`,
        )
        .all(runId) as { u: string; s: string; d: number | null; w: number }[];
      const quality: Record<string, number> = {};
      for (const r of rs) quality[r.s] = (quality[r.s] ?? 0) + 1;
      const first = rs.filter((r) => r.d !== null).sort((a, b) => a.d! - b.d!)[0];
      return { quality, pages: rs.length, notOk: rs.filter((r) => r.s !== "ok").slice(0, 5).map((r) => r.u), walls: rs.filter((r) => r.w).slice(0, 5).map((r) => r.u), columnsFrom: first?.u };
    },
    /** The one _source_url every row of the run carries, or undefined when the run has none, several, or a row without one. */
    uniformSource(runId: string): string | undefined {
      const r = db
        .prepare(
          `SELECT count(*) AS n, count(DISTINCT json_extract(data, '$._source_url')) AS d,
             min(json_extract(data, '$._source_url')) AS u,
             sum(json_extract(data, '$._source_url') IS NULL) AS missing FROM rows WHERE run_id = ?`,
        )
        .get(runId) as { n: number; d: number; u: string | null; missing: number | null };
      return Number(r.n) > 0 && Number(r.missing) === 0 && Number(r.d) === 1 && r.u ? r.u : undefined;
    },
    /**
     * The JSON type of each column that holds something besides text: number, boolean, null, or mixed. Empty text and
     * null do not count when the column has other values (a field one item lacks).
     * ponytail: read from the first 5000 rows and, for a column that first appears later, the row it appears in; a type that shows only later is not seen.
     */
    columnTypes(runId: string): Record<string, string> {
      const late = [...new Set([...placesOf(runId).values()].map((at) => Math.floor(at / 1_000_000)).filter((i) => i >= SAMPLE))];
      const rs = db
        .prepare(
          `SELECT j.key AS k, j.type AS t FROM (SELECT data FROM rows WHERE run_id = ? AND (idx IN (SELECT idx FROM rows WHERE run_id = ? ORDER BY idx LIMIT ${SAMPLE}) OR idx IN (SELECT value FROM json_each(?)))) r, json_each(r.data) j WHERE NOT (j.type = 'text' AND j.atom = '') GROUP BY k, t`,
        )
        .all(runId, runId, JSON.stringify(late)) as { k: string; t: string }[];
      const NAME: Record<string, string> = { integer: "number", real: "number", true: "boolean", false: "boolean", text: "string", null: "null", array: "json", object: "json" };
      const types = new Map<string, Set<string>>();
      for (const r of rs) types.set(r.k, (types.get(r.k) ?? new Set()).add(NAME[r.t] ?? r.t));
      const out: Record<string, string> = {};
      for (const [k, ts] of types) {
        if (ts.size > 1) ts.delete("null");
        const t = ts.size === 1 ? [...ts][0] : "mixed";
        if (t !== "string") out[k] = t;
      }
      return out;
    },
    /** The columns of the run in the order they first appear (row, then place in the row), every row counted. */
    columns(runId: string): string[] {
      return [...placesOf(runId)].sort((a, b) => a[1] - b[1]).map(([k]) => k);
    },
    /**
     * How many of the run's rows are robots.txt that did not answer (not a page it disallows: the pages may be fine), and how many a host
     * that answered neither robots.txt nor its root (rows _status error).
     */
    robotsUnreachable(runId: string): { robots: number; site: number } {
      const r = db
        .prepare(
          `SELECT coalesce(sum(json_extract(data, '$._status') = 'robots_disallowed' AND json_extract(data, '$._error') LIKE 'robots.txt unreachable%'), 0) AS robots,
             coalesce(sum(json_extract(data, '$._status') = 'error' AND instr(json_extract(data, '$._error'), ?) > 0), 0) AS site FROM rows WHERE run_id = ?`,
        )
        .get(SITE_DOWN, runId) as { robots: number; site: number };
      return { robots: Number(r.robots), site: Number(r.site) };
    },
    /** The first row's _error when the run has rows and every one of them failed, else undefined. */
    allFailed(runId: string): string | undefined {
      // an _error cleaning left blank is no error (the rows of a run cleaned already: a retry's merge)
      const ok = Number((db.prepare("SELECT count(*) AS n FROM rows WHERE run_id = ? AND nullif(json_extract(data, '$._error'), '') IS NULL").get(runId) as { n: number }).n);
      if (ok || !countRows(runId)) return undefined;
      return (db.prepare("SELECT json_extract(data, '$._error') AS e FROM rows WHERE run_id = ? ORDER BY idx LIMIT 1").get(runId) as { e: string }).e;
    },
    finishRun(id: string, status: RunStatus, error: string | null) {
      db.prepare("UPDATE runs SET status = ?, error = ?, finished_at = ?, row_count = ? WHERE id = ?").run(status, error, Date.now(), countRows(id), id);
    },
    setSinkErrors(id: string, errors: string[]) {
      db.prepare("UPDATE runs SET sink_errors = ? WHERE id = ?").run(errors.length ? JSON.stringify(errors) : null, id);
    },
    setJoinStats(id: string, stats: object[]) {
      db.prepare("UPDATE runs SET join_stats = ? WHERE id = ?").run(JSON.stringify(stats), id);
    },
    setColumnsChanged(id: string, c: ColumnsChanged) {
      db.prepare("UPDATE runs SET columns_changed = ? WHERE id = ?").run(JSON.stringify(c), id);
    },
    setRareLater(id: string, rare: RareField[]) {
      db.prepare("UPDATE runs SET rare_later = ? WHERE id = ?").run(JSON.stringify(rare), id);
    },
    setStopReason(id: string, reason: StopReason) {
      db.prepare("UPDATE runs SET stop_reason = ? WHERE id = ?").run(reason, id);
    },
    setCleaningDropped(id: string, dropped: { column: string; rule: string }[]) {
      db.prepare("UPDATE runs SET cleaning_dropped = ? WHERE id = ?").run(dropped.length ? JSON.stringify(dropped) : null, id);
    },
    setDataColumns(id: string, c: DataColumns) {
      db.prepare("UPDATE runs SET data_columns = ? WHERE id = ?").run(JSON.stringify(c), id);
    },
    /**
     * The data columns of the recipe's latest completed run on start url `url` (a list over several pages: the key of its pages, urls_key) that has some, finished by `before` and started at or
     * after `since` (when the recipe's list last changed), other than runId; undefined when there is none.
     */
    previousDataColumns(recipeId: string, runId: string, url: string | undefined, before: number, since: number): DataColumns | undefined {
      const r = db
        .prepare(
          "SELECT data_columns AS c FROM runs WHERE recipe_id = ? AND id != ? AND status = 'completed' AND data_columns IS NOT NULL AND coalesce(json_extract(spec, '$.urls_key'), json_extract(spec, '$.url')) IS ? AND finished_at <= ? AND started_at >= ? ORDER BY finished_at DESC, rowid DESC LIMIT 1",
        )
        .get(recipeId, runId, url ?? null, before, since) as { c: string } | undefined;
      return r && (JSON.parse(r.c) as DataColumns);
    },
    getRun(id: string): RunRecord | undefined {
      return db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as unknown as RunRecord | undefined;
    },
    /** Newest first, a page at a time; recipeId = only that recipe's runs. */
    listRuns(limit: number, offset = 0, recipeId?: string): RunRecord[] {
      const [where, args] = recipeId ? ["WHERE recipe_id = ?", [recipeId]] : ["", []];
      return db.prepare(`SELECT * FROM runs ${where} ORDER BY started_at DESC, rowid DESC LIMIT ? OFFSET ?`).all(...args, limit, offset) as unknown as RunRecord[];
    },
    countRuns(recipeId?: string): number {
      const [where, args] = recipeId ? ["WHERE recipe_id = ?", [recipeId]] : ["", []];
      return Number((db.prepare(`SELECT count(*) AS n FROM runs ${where}`).get(...args) as { n: number }).n);
    },
    /** A recipe's runs, newest first, optionally of one status. */
    recipeRuns(recipeId: string, limit: number, status?: RunStatus): RunRecord[] {
      const where = status ? "recipe_id = ? AND status = ?" : "recipe_id = ?";
      const args = status ? [recipeId, status, limit] : [recipeId, limit];
      return db.prepare(`SELECT * FROM runs WHERE ${where} ORDER BY started_at DESC, rowid DESC LIMIT ?`).all(...args) as unknown as RunRecord[];
    },
    /** A save that changes the list (listSpec) moves list_changed_at; a new name, a schedule, sinks or the same recipe again do not. */
    saveRecipe(r: Recipe) {
      const now = Date.now();
      const old = db.prepare("SELECT data, coalesce(list_changed_at, updated_at) AS t FROM recipes WHERE id = ?").get(r.id) as { data: string; t: number } | undefined;
      const same = old && listSpec(JSON.parse(old.data) as Recipe) === listSpec(r);
      db.prepare("INSERT OR REPLACE INTO recipes (id, data, updated_at, list_changed_at) VALUES (?, ?, ?, ?)").run(r.id, JSON.stringify(r), now, same ? Number(old.t) : now);
    },
    /** When the recipe's list last changed (ms; a recipe saved before this was kept: its last save), undefined when there is no such recipe. */
    recipeListChangedAt(id: string): number | undefined {
      const r = db.prepare("SELECT coalesce(list_changed_at, updated_at) AS t FROM recipes WHERE id = ?").get(id) as { t: number } | undefined;
      return r && Number(r.t);
    },
    getRecipe(id: string): Recipe | undefined {
      const r = db.prepare("SELECT data FROM recipes WHERE id = ?").get(id) as { data: string } | undefined;
      return r && (JSON.parse(r.data) as Recipe);
    },
    listRecipes(): Recipe[] {
      return (db.prepare("SELECT data FROM recipes ORDER BY updated_at DESC, rowid DESC").all() as { data: string }[]).map((r) => JSON.parse(r.data) as Recipe);
    },
    deleteRecipe(id: string): boolean {
      return Number(db.prepare("DELETE FROM recipes WHERE id = ?").run(id).changes) > 0;
    },
    close: () => db.close(),
  };
}
export type Store = ReturnType<typeof openStore>;
