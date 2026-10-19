import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { clean, DEFAULT_OPTIONS, type DetailsAction, type RemoteJob, type RemoteStatus, type Row } from "@scraper61/shared";
import type { Config } from "./config";
import { writeExport } from "./exportfile";
import type { Hub, HubConn } from "./hub";
import { detectArgs, exportArgs, getRunArgs, runIdArgs, scrapeArgs, type ScrapeArgs } from "./schemas";
import type { Store } from "./store";

export type Deps = { cfg: Config; store: Store; hub: Hub; instance(browser: "auto" | "chrome" | "headless"): Promise<HubConn> };

const progress = new Map<string, { done: number; total?: number; message?: string }>();
const MAX_RESPONSE_BYTES = 1_000_000; // rows per response; the rest via next_offset
const EMPTY_HINT = "No rows — call detect_lists to see the lists on this page and pass item";

export function toRemoteJob(a: ScrapeArgs): RemoteJob {
  const options = { ...DEFAULT_OPTIONS, ...(a.concurrency ? { concurrency: a.concurrency } : {}), ...(a.max_items ? { maxItems: a.max_items } : {}) };
  if (a.mode === "details") {
    const urls = a.urls ?? (a.url ? [a.url] : []);
    if (!urls.length) throw new Error("details mode needs urls (or url)");
    const actions: DetailsAction[] = a.actions ?? (a.fields?.length ? [] : ["json_ld"]);
    return { mode: "details", urls, fields: a.fields, actions, options };
  }
  if (!a.url) throw new Error("list mode needs url");
  const p = a.pagination ?? { method: "none" as const };
  if ((p.method === "navigate" || p.method === "click_button") && !p.next_css)
    throw new Error(`pagination.next_css is required for method "${p.method}" — or use method "auto" to detect the next/load-more control`);
  return { mode: "list", url: a.url, candidate: a.candidate ?? 0, item: a.item, fields: a.fields, pagination: { method: p.method, nextCss: p.next_css, maxPages: p.max_pages }, options };
}

function finish(d: Deps, runId: string, status: RemoteStatus, error: string | undefined, doClean: boolean) {
  const n = d.store.countRows(runId);
  if (doClean && n) d.store.replaceRows(runId, clean(d.store.rows(runId)).rows);
  d.store.finishRun(runId, status === "failed" && n > 0 ? "partial" : status, error ?? null);
}

function view(d: Deps, runId: string, offset: number, limit: number) {
  const r = d.store.getRun(runId);
  if (!r) throw new Error(`unknown run_id ${runId}`);
  const rowCount = r.status === "running" ? d.store.countRows(runId) : r.row_count;
  const rows: Row[] = [];
  let bytes = 0;
  let truncated: true | undefined;
  for (const row of d.store.rows(runId, offset, limit)) {
    bytes += Buffer.byteLength(JSON.stringify(row));
    if (rows.length && bytes > MAX_RESPONSE_BYTES) {
      truncated = true;
      break;
    }
    rows.push(row);
  }
  const listMode = (JSON.parse(r.spec) as { mode?: string }).mode !== "details";
  return {
    run_id: runId,
    status: r.status,
    browser: r.browser,
    row_count: rowCount,
    error: r.error ?? undefined,
    progress: progress.get(runId),
    columns: [...new Set(rows.flatMap((x) => Object.keys(x)))],
    rows,
    next_offset: offset + rows.length < rowCount ? offset + rows.length : null,
    truncated,
    hint: listMode && rowCount === 0 && r.status !== "running" && r.status !== "cancelled" ? EMPTY_HINT : undefined,
  };
}

export async function detectLists(d: Deps, raw: unknown) {
  const a = detectArgs.parse(raw);
  const conn = await d.instance(a.browser ?? "auto");
  return { url: a.url, browser: conn.kind, candidates: await d.hub.detect(conn, a.url) };
}

export async function scrape(d: Deps, raw: unknown) {
  const a = scrapeArgs.parse(raw);
  const job = toRemoteJob(a);
  const conn = await d.instance(a.browser ?? "auto");
  const runId = randomUUID();
  d.store.createRun(runId, conn.kind, JSON.stringify(a));
  const finished = new Promise<void>((resolve) =>
    d.hub.run(conn, runId, job, (e) => {
      if (e.type === "rows") d.store.addRows(runId, e.startIdx, e.rows);
      else if (e.type === "progress") progress.set(runId, e);
      else {
        finish(d, runId, e.status, e.error, a.clean ?? true);
        progress.delete(runId);
        resolve();
      }
    }),
  );
  await Promise.race([finished, new Promise((r) => setTimeout(r, (a.wait_seconds ?? 25) * 1000).unref())]);
  return view(d, runId, 0, 20);
}

export function getRun(d: Deps, raw: unknown) {
  const a = getRunArgs.parse(raw);
  return view(d, a.run_id, a.offset, a.limit);
}

export function exportRun(d: Deps, raw: unknown) {
  const a = exportArgs.parse(raw);
  if (!d.store.getRun(a.run_id)) throw new Error(`unknown run_id ${a.run_id}`);
  const rows = d.store.rows(a.run_id);
  const path = writeExport(rows, a.format, join(d.cfg.home, "exports"), a.path ?? `${a.run_id}.${a.format}`);
  return { run_id: a.run_id, format: a.format, path, rows: rows.length };
}

/** The latest 20 runs: lets an agent recover a run_id it lost (client timeout, new session). */
export function listRuns(d: Deps, _raw: unknown) {
  return {
    runs: d.store.listRuns(20).map((r) => {
      const spec = JSON.parse(r.spec) as { mode?: string; url?: string; urls?: string[] };
      return {
        run_id: r.id,
        status: r.status,
        row_count: r.status === "running" ? d.store.countRows(r.id) : r.row_count,
        started_at: new Date(r.started_at).toISOString(),
        mode: spec.mode ?? "list",
        url: spec.url ?? spec.urls?.[0],
        url_count: spec.urls?.length,
      };
    }),
  };
}

/** Asks the browser running it to stop; the run ends as cancelled (rows so far are kept). */
export function cancelRun(d: Deps, raw: unknown) {
  const a = runIdArgs.parse(raw);
  const v = view(d, a.run_id, 0, 20);
  if (v.status === "running") d.hub.cancel(a.run_id);
  return v;
}

export const TOOLS: Record<string, (d: Deps, raw: unknown) => unknown> = {
  detect_lists: detectLists,
  scrape,
  get_run: getRun,
  export_run: exportRun,
  list_runs: listRuns,
  cancel_run: cancelRun,
};
