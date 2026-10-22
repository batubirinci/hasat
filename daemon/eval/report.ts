import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "./hasat.ts";
import type { Metrics } from "./metrics.ts";
import type { Task } from "./tasks.ts";

export type Result = {
  task: Task;
  m: Metrics;
  ok: boolean;
  ms: number;
  note?: string;
};

/** daemon/eval/results/<date>-<label>.md: totals of the offline tasks, then one row per task. Returns the file. */
export function writeReport(
  results: Result[],
  o: { label: string; model: string; how: string },
): string {
  const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
    cwd: root,
  })
    .toString()
    .trim();
  const offline = results.filter((r) => !r.task.live);
  const sum = (f: (m: Metrics) => number) =>
    offline.reduce((a, r) => a + f(r.m), 0);
  const cell = (s: string) =>
    s.replace(/\|/g, "\\|").replace(/\n/g, " ").slice(0, 60);
  const day = new Date().toLocaleDateString("sv"); // local YYYY-MM-DD
  const cost = sum((m) => m.cost_usd);
  const usd = (n: number) => (cost ? n.toFixed(2) : "—"); // subagents report no cost
  const md = [
    `# Hasat eval — ${o.label}`,
    "",
    `${day} · commit ${sha} · model ${results.find((r) => r.m.model)?.m.model ?? o.model} · ${results.length} tasks · ${o.how}`,
    "",
    `**Offline:** ${offline.filter((r) => r.ok).length}/${offline.length} correct · Hasat calls ${sum((m) => m.hasat_calls)} · off-Hasat ${sum((m) => m.off_hasat)} · local ${sum((m) => m.local_calls)} · oversize ${sum((m) => m.oversize)} · max response ${Math.max(0, ...offline.map((r) => r.m.max_tool_response_chars))} chars · ${sum((m) => m.tokens)} tokens · $${usd(cost)}`,
    "",
    "| task | kind | ok | Hasat | off | off tools | local | oversize | max resp | tokens | $ | s | answer |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...results.map(
      ({ task: t, m, ok, ms, note }) =>
        `| ${t.id}${t.live ? " (live)" : ""}${note ? ` ⚠ ${note}` : ""} | ${t.kind} | ${ok ? "✓" : "✗"} | ${m.hasat_calls} | ${m.off_hasat} | ${cell([...new Set(m.off_tools)].join(", "))} | ${m.local_calls} | ${m.oversize} | ${m.max_tool_response_chars} | ${m.tokens} | ${usd(m.cost_usd)} | ${Math.round(ms / 1000)} | ${cell(m.answer ?? "—")} |`,
    ),
    "",
  ].join("\n");
  const dir = join(root, "daemon/eval/results");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${day}-${o.label}.md`);
  writeFileSync(file, md);
  return file;
}
