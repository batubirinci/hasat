import { useEffect, useState, type ReactNode } from "react";
import type { Row } from "@hasat/shared";
import {coherentPairedRead} from "../workspace-peer";
import { daemonCall } from "../daemon";
import { t } from "../i18n";
import { Icon } from "../icons";
import { diffSummary, previousCompleted, type DaemonRun, type DaemonRuns } from "./runs";

/** diff_runs' answer. */
export type Diff = {
  key: string;
  counts: { added: number; removed: number; changed: number };
  added: Row[];
  removed: Row[];
  changed: { key: string; changes: Record<string, { from: string; to: string }>; price_delta?: number; price_pct_change?: number | null }[];
  delta_feed?: {
    summary: { added: number; removed: number; changed: number; price_drops: number; price_increases: number; avg_price_pct_change: number | null };
    price_changes: { key: string; column: string; from: number; to: number; price_delta: number; price_pct_change: number | null; direction: "down" | "up" }[];
  };
  truncated?: true;
};
const LIMIT = 50;
const PAGE = 200; // list_runs' maximum
const PAGES = 5;

const badgeStyle = (bg: string, fg: string) => ({
  display: "inline-block",
  padding: "1px 6px",
  borderRadius: 999,
  fontSize: 11,
  fontWeight: 600,
  background: bg,
  color: fg,
  marginLeft: 6,
});

/**
 * diff_runs between a completed recipe run and the recipe's completed run before it, looked for a page of the recipe's
 * runs at a time (up to 1000 back); null when there is none (or no key column).
 */
export async function diffWithPrevious(run: { run_id: string; recipe_id?: string; status: string }, limit = LIMIT,read=daemonCall): Promise<Diff | null> {
  if (!run.recipe_id || run.status !== "completed") return null;
  const runs = new Map<string, DaemonRun>(); // by id: a run started meanwhile shifts the pages, repeating one
  let prev: DaemonRun | undefined;
  for (let page = 0; page < PAGES && !prev; page++) {
    const r = await read<DaemonRuns>("list_runs", { recipe_id: run.recipe_id, offset: page * PAGE, limit: PAGE });
    for (const x of r.runs) if (!runs.has(x.run_id)) runs.set(x.run_id, x);
    prev = previousCompleted([...runs.values()], run.run_id);
    if (r.runs.length < PAGE) break;
  }
  // a recipe without a key column has no diff: diff_runs says so, and that is not an error worth showing; whole values: the budget is for agents
  return prev ? read<Diff>("diff_runs", { run_a: prev.run_id, run_b: run.run_id, limit, max_cell_chars: 0, max_response_chars: 0 }).catch(() => null) : null;
}

/** Under a recipe run's grid: "+3 yeni · −1 kalkan · 4 değişti" since the previous completed run, opening into the lists. */
export function DiffSummary({run,revision}:{revision?:string;run: { run_id: string; recipe_id?: string; status: string } }) {
  const [diff, setDiff] = useState<Diff | null>(null);
  useEffect(() => {
    let alive = true;
    setDiff(null);
    const request=revision?coherentPairedRead((rev,_,read)=>rev===revision?diffWithPrevious(run,LIMIT,read):Promise.resolve(null)).then(x=>x.value):diffWithPrevious(run);
    request.then((d) => alive && setDiff(d), () => {});
    return () => {
      alive = false;
    };
  }, [run.run_id, run.status,revision]); // the run object is a new one on every refresh
  if (!diff) return null;
  const label = (r: Row) => r[diff.key] || Object.values(r).find(Boolean) || "—";
  const priceByKey = new Map((diff.delta_feed?.price_changes ?? []).map((p) => [p.key, p]));
  const lists: [string, ReactNode[]][] = [
    [
      t("diff.addedList", { count: diff.counts.added }),
      diff.added.map((r, idx) => (
        <span key={idx}>
          {label(r)}
          <span data-badge="added" style={badgeStyle("#dcfce7", "#166534")}>
            +
          </span>
        </span>
      )),
    ],
    [
      t("diff.removedList", { count: diff.counts.removed }),
      diff.removed.map((r, idx) => (
        <span key={idx}>
          {label(r)}
          <span data-badge="removed" style={badgeStyle("#fee2e2", "#991b1b")}>
            −
          </span>
        </span>
      )),
    ],
    [
      t("diff.changedList", { count: diff.counts.changed }),
      diff.changed.map((c) => {
        const pc = priceByKey.get(c.key);
        const delta = c.price_delta ?? pc?.price_delta;
        const pct = c.price_pct_change ?? pc?.price_pct_change;
        const isDown = delta !== undefined && delta < 0;
        const isUp = delta !== undefined && delta > 0;
        return (
          <>
            <span className="ellipsis">{c.key}</span>
            {isDown && (
              <span data-badge="price-down" style={badgeStyle("#dcfce7", "#166534")}>
                ↓ {pct !== null && pct !== undefined ? `${pct}%` : delta}
              </span>
            )}
            {isUp && (
              <span data-badge="price-up" style={badgeStyle("#fef3c7", "#92400e")}>
                ↑ {pct !== null && pct !== undefined ? `+${pct}%` : `+${delta}`}
              </span>
            )}
            {Object.entries(c.changes).map(([col, ch]) => (
              <span key={col} className="diff-change">
                <span className="mono">{col}</span> {ch.from || "—"} → {ch.to || "—"}
              </span>
            ))}
          </>
        );
      }),
    ],
  ];
  return (
    <details className="card diff">
      <summary>
        <strong>{t("diff.title")}</strong> <span>{diffSummary(diff.counts)}</span>
        <Icon name="chevron" size={14} />
      </summary>
      {lists.map(
        ([title, items]) =>
          items.length > 0 && (
            <section key={title}>
              <h3>{title}</h3>
              <ul className="diff-list">
                {items.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            </section>
          ),
      )}
      {diff.truncated && <p className="muted">{t("diff.truncated", { limit: LIMIT })}</p>}
    </details>
  );
}
