import { useEffect, useState, type ReactNode } from "react";
import type { Row } from "@hasat/shared";
import { daemonCall } from "../daemon";
import { t } from "../i18n";
import { diffSummary, previousCompleted, type DaemonRuns } from "./runs";

/** diff_runs' answer. */
export type Diff = {
  key: string;
  counts: { added: number; removed: number; changed: number };
  added: Row[];
  removed: Row[];
  changed: { key: string; changes: Record<string, { from: string; to: string }> }[];
  truncated?: true;
};
const LIMIT = 50;

/** diff_runs between a completed recipe run and the recipe's completed run before it; null when there is none (or no key column). */
export async function diffWithPrevious(run: { run_id: string; recipe_id?: string; status: string }, limit = LIMIT): Promise<Diff | null> {
  if (!run.recipe_id || run.status !== "completed") return null;
  const { runs } = await daemonCall<DaemonRuns>("list_runs", { recipe_id: run.recipe_id, limit: 200 });
  const prev = previousCompleted(runs, run.run_id);
  // a recipe without a key column has no diff: diff_runs says so, and that is not an error worth showing
  return prev ? daemonCall<Diff>("diff_runs", { run_a: prev.run_id, run_b: run.run_id, limit }).catch(() => null) : null;
}

/** Under a recipe run's grid: "+3 yeni · −1 kalkan · 4 değişti" since the previous completed run, opening into the lists. */
export function DiffSummary({ run }: { run: { run_id: string; recipe_id?: string; status: string } }) {
  const [diff, setDiff] = useState<Diff | null>(null);
  useEffect(() => {
    let alive = true;
    diffWithPrevious(run).then((d) => alive && setDiff(d), () => {});
    return () => {
      alive = false;
    };
  }, [run.run_id, run.status]); // the run object is a new one on every refresh
  if (!diff) return null;
  const label = (r: Row) => r[diff.key] || Object.values(r).find(Boolean) || "—";
  const lists: [string, ReactNode[]][] = [
    [t("diff.addedList", { count: diff.counts.added }), diff.added.map(label)],
    [t("diff.removedList", { count: diff.counts.removed }), diff.removed.map(label)],
    [
      t("diff.changedList", { count: diff.counts.changed }),
      diff.changed.map((c) => (
        <>
          <span className="ellipsis">{c.key}</span>
          {Object.entries(c.changes).map(([col, ch]) => (
            <span key={col} className="diff-change">
              <span className="mono">{col}</span> {ch.from || "—"} → {ch.to || "—"}
            </span>
          ))}
        </>
      )),
    ],
  ];
  return (
    <details className="card diff">
      <summary>
        <strong>{t("diff.title")}</strong> <span>{diffSummary(diff.counts)}</span>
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
