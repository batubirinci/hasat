import { cellText } from "@hasat/shared";
import { transferProof } from "../core/cellSource";
import { columnsOf } from "../core/arrange";
import { clean } from "../core/clean";
import { addRows, createTable, getRows, replaceRows, updateTable, type TableStatus } from "../db";
import type { Emit, Job, JobProgress, JobResult } from "../jobs";
import { runDetails } from "./details";
import { runList } from "./list";
import { runMode } from "./remote";

/** The columns picked in the panel (a list's fields, a details run's elements steps): cleaning keeps them, as the daemon keeps a saved recipe's. */
const picked = (job: Job): string[] =>
  job.kind === "list" ? job.list.fields.map((f) => f.name) : job.kind === "details" ? job.steps.flatMap((s) => (s.kind === "elements" ? s.fields.map((f) => f.name) : [])) : [];

export async function runJob(job: Job, post: (m: JobProgress) => void, signal: AbortSignal, onTable?: (tableId: number) => void): Promise<JobResult> {
  const t0 = Date.now();
  const kind = job.kind === "mode" ? job.job.mode : job.kind;
  const tableId = await createTable({ name: job.title, url: job.url, kind, createdAt: t0, columns: [], rowCount: 0, status: "running" });
  onTable?.(tableId);
  let count = 0;
  const emit: Emit = {
    ...(job.kind==="list" ? {captureSources:true} : {}),
    async rows(rows, startIdx) {
      await addRows(tableId, startIdx, rows); // committed before progress is reported: a crash keeps them
      count += rows.length;
    },
    progress(done, total, message) {
      post({ progress: true, count, done, total, message });
    },
  };
  let status: TableStatus = "completed";
  let error = "";
  try {
    if (job.kind === "list") await runList(job, emit, signal);
    else if (job.kind === "mode") await runMode(job.job, emit, signal, job.tabId);
    else await runDetails(job, emit, signal);
    if (signal.aborted) status = "cancelled";
  } catch (e) {
    status = signal.aborted ? "cancelled" : count ? "partial" : "failed";
    error = e instanceof Error ? e.message : String(e);
  }
  try {
    const raw = await getRows(tableId);
    if (status !== "cancelled" && job.kind !== "list" && raw.length && raw.every((r) => r._error)) {
      status = "failed";
      error = cellText(raw[0]._error);
    }
    const out = job.clean ? clean(raw, { ...clean.defaults, keep: new Set(picked(job)) }, transferProof) : { rows: raw, columns: columnsOf(raw) };
    await replaceRows(tableId, out.rows);
    const ms = Date.now() - t0;
    await updateTable(tableId, { columns: out.columns, rowCount: out.rows.length, status, ms });
    return { finished: true, tableId, status, count: out.rows.length, ms, error };
  } catch (e) {
    const ms = Date.now() - t0;
    await updateTable(tableId, { status: "failed", ms }).catch(() => {}); // never leave the table "running"
    return { finished: true, tableId, status: "failed", count, ms, error: e instanceof Error ? e.message : String(e) };
  }
}
