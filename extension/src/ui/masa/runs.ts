import type { TableMeta, TableStatus } from "../../db";
import { t } from "../i18n";
import type { Route } from "./route";

/** Where a run came from: this browser's side panel, an agent over MCP, a recipe run on request, or a recipe's schedule. */
export type Source = "panel" | "mcp" | "recipe" | "schedule";
export const SOURCES: Source[] = ["panel", "mcp", "recipe", "schedule"];

/** One run of the daemon's list_runs answer. */
export type DaemonRun = {
  run_id: string;
  status: TableStatus;
  source?: Exclude<Source, "panel">;
  row_count: number;
  started_at: string;
  finished_at?: string;
  mode: string;
  url?: string;
  url_count?: number;
  recipe_id?: string;
  recipe_name?: string;
};
export type DaemonRuns = { runs: DaemonRun[]; total?: number };

/** A row of the masa's run list, from either store. */
export type RunItem = { key: string; source: Source; route: Route; name: string; status: TableStatus; rows: number; started: number; ms?: number; recipeId?: string };

const MODE_TOOL = { list: "list", details: "pages", contacts: "contacts", text: "text", images: "images", shopify: "shopify", maps: "maps" } as const;
/** A daemon mode by its tool name in the UI language; modes without a panel tool (api, crawl) as they are. */
export const modeName = (mode: string): string => (Object.hasOwn(MODE_TOOL, mode) ? t(`tool.${MODE_TOOL[mode as keyof typeof MODE_TOOL]}`) : mode);

function host(url?: string): string {
  try {
    return url ? new URL(url).host : "";
  } catch {
    return url ?? "";
  }
}

export const fromPanel = (m: TableMeta & { id: number }): RunItem => ({
  key: `p${m.id}`,
  source: "panel",
  route: { page: "run", source: "panel", id: m.id },
  name: m.name,
  status: m.status,
  rows: m.rowCount,
  started: m.createdAt,
  ms: m.status === "running" ? undefined : m.ms,
});

/** A daemon run: named after its recipe, else "<tool> · <host>" (+N for more URLs). A daemon older than the masa sends no source. */
export function fromDaemon(r: DaemonRun): RunItem {
  const started = Date.parse(r.started_at);
  const more = (r.url_count ?? 0) > 1 ? ` +${(r.url_count ?? 0) - 1}` : "";
  return {
    key: `d${r.run_id}`,
    source: r.source ?? (r.recipe_id ? "recipe" : "mcp"),
    route: { page: "run", source: "daemon", id: r.run_id },
    name: r.recipe_name ?? [modeName(r.mode), host(r.url) + more].filter(Boolean).join(" · "),
    status: r.status,
    rows: r.row_count,
    started,
    ms: r.finished_at ? Date.parse(r.finished_at) - started : undefined,
    recipeId: r.recipe_id,
  };
}

/** Runs from several lists (both stores, or pages of one) in one list by key, newest first; a later list's copy of a run wins. */
export const mergeRuns = (...lists: RunItem[][]): RunItem[] => [...new Map(lists.flat().map((r) => [r.key, r])).values()].sort((a, b) => b.started - a.started);

export type RunFilter = { source: Source | "all"; status: TableStatus | "all"; q?: string };
export const filterRuns = (runs: RunItem[], f: RunFilter): RunItem[] => {
  const q = f.q?.trim().toLocaleLowerCase();
  return runs.filter((r) => (f.source === "all" || r.source === f.source) && (f.status === "all" || r.status === f.status) && (!q || r.name.toLocaleLowerCase().includes(q)));
};

/** "+3 yeni · −1 kalkan · 4 değişti": the non-zero parts of a diff_runs answer's counts; "Değişiklik yok" when all are zero. */
export function diffSummary(c: { added: number; removed: number; changed: number }): string {
  const parts = [c.added && t("diff.added", { count: c.added }), c.removed && t("diff.removed", { count: c.removed }), c.changed && t("diff.changed", { count: c.changed })].filter(Boolean);
  return parts.length ? parts.join(" · ") : t("diff.none");
}

/** The recipe's completed run before this one, in list_runs' answer for the recipe (newest first): what a diff compares against. */
export function previousCompleted(runs: DaemonRun[], runId: string): DaemonRun | undefined {
  const i = runs.findIndex((r) => r.run_id === runId);
  return i < 0 ? undefined : runs.slice(i + 1).find((r) => r.status === "completed");
}
