import { clean } from "../core/clean";
import { addRows, createTable, getRows, replaceRows, updateTable, type TableStatus } from "../db";
import type { Emit, Job, JobProgress, JobResult } from "../jobs";
import { runDetails } from "./details";
import { runList } from "./list";

export async function runJob(job: Job, post: (m: JobProgress) => void, signal: AbortSignal): Promise<JobResult> {
  const t0 = Date.now();
  const tableId = await createTable({ name: job.title, url: job.url, kind: job.kind, createdAt: t0, columns: [], rowCount: 0, status: "running" });
  let count = 0;
  const emit: Emit = {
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
    else await runDetails(job, emit, signal);
    if (signal.aborted) status = "cancelled";
  } catch (e) {
    status = count ? "partial" : "failed";
    error = e instanceof Error ? e.message : String(e);
  }
  const raw = await getRows(tableId);
  const out = job.clean ? clean(raw) : { rows: raw, columns: [...new Set(raw.flatMap((r) => Object.keys(r)))] };
  await replaceRows(tableId, out.rows);
  const ms = Date.now() - t0;
  await updateTable(tableId, { columns: out.columns, rowCount: out.rows.length, status, ms });
  return { finished: true, tableId, status, count: out.rows.length, ms, error };
}
