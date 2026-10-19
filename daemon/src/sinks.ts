import { createHmac } from "node:crypto";
import { lstatSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import type { Row, SinkRef } from "@scraper61/shared";
import type { SinkDef } from "./config";
import { writeExport } from "./exportfile";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** One run's rows for a sink; base names the files (the recipe's name, slugged). */
export type SinkTarget = { runId: string; rows: Row[]; exportsDir: string; base: string };
const BATCH = 500;
const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");
export const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "run";

/** Writes the rows to one sink and says where they went. Throws on failure; the rows stay in the run either way. */
export async function deliver(def: SinkDef, t: SinkTarget): Promise<string> {
  switch (def.type) {
    case "csv":
    case "json":
    case "jsonl":
    case "xlsx":
      return writeExport(t.rows, def.type, t.exportsDir, `${t.base}-${stamp()}.${def.type}`);
    case "sqlite":
      return toSqlite(t);
    case "webhook":
      return toWebhook(def, t);
  }
}

/** Every sink gets all rows; a failure becomes "<sink>: <error>" and never stops the other sinks. */
export async function deliverAll(named: Record<string, SinkDef>, refs: SinkRef[], t: SinkTarget): Promise<string[]> {
  const errors: string[] = [];
  for (const ref of refs) {
    const label = typeof ref === "string" ? ref : ref.type;
    try {
      const def = typeof ref === "string" ? named[ref] : ref;
      if (!def) throw new Error(`no sink named "${label}" in ~/.scraper61/config.json`);
      await deliver(def, t);
    } catch (e) {
      errors.push(`${label}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return errors;
}

/** One <recipe>.db per recipe in the exports dir; each run appends (run_id, idx, data JSON, scraped_at), never twice. */
function toSqlite(t: SinkTarget): string {
  const root = resolve(t.exportsDir);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!lstatSync(root).isDirectory()) throw new Error(`${root} must be a directory, not a symlink`);
  const file = join(root, `${t.base}.db`);
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (st && !st.isFile()) throw new Error(`${file} is not a regular file`); // a symlink is refused
  const db = new DatabaseSync(file);
  try {
    db.exec("CREATE TABLE IF NOT EXISTS rows (run_id TEXT NOT NULL, idx INTEGER NOT NULL, data TEXT NOT NULL, scraped_at TEXT NOT NULL, PRIMARY KEY (run_id, idx))");
    const insert = db.prepare("INSERT OR IGNORE INTO rows (run_id, idx, data, scraped_at) VALUES (?, ?, ?, ?)");
    const at = new Date().toISOString();
    db.exec("BEGIN");
    t.rows.forEach((r, i) => insert.run(t.runId, i, JSON.stringify(r), at));
    db.exec("COMMIT");
  } finally {
    db.close(); // an uncommitted transaction is rolled back
  }
  return file;
}

/** POSTs {run_id, offset, total, rows} in batches of ≤500. With a secret: x-scraper61-signature: sha256=HMAC(secret, body); the secret is never sent. */
async function toWebhook(def: { url: string; secret?: string }, t: SinkTarget): Promise<string> {
  for (let i = 0; i < Math.max(1, t.rows.length); i += BATCH) {
    const body = JSON.stringify({ run_id: t.runId, offset: i, total: t.rows.length, rows: t.rows.slice(i, i + BATCH) });
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (def.secret) headers["x-scraper61-signature"] = `sha256=${createHmac("sha256", def.secret).update(body).digest("hex")}`;
    // no redirects: a redirect would hand the rows to another host
    const r = await fetch(def.url, { method: "POST", headers, body, redirect: "error", signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status} at offset ${i}`);
  }
  return `${t.rows.length} rows → ${new URL(def.url).origin}`; // the origin only: a URL may carry a token
}
