/**
 * The eval without a CLI login or API key: a Claude Code session runs each task as a subagent named eval-<task id>,
 * which calls the isolated Hasat (serve.ts) through call.ts. Its transcript is measured afterwards.
 *   node --experimental-strip-types daemon/eval/subagents.ts prompts <dir>          → <dir>/<task id>.prompt.md, offline tasks
 *   (with --live: all; the subagent is told to Read its file: a prompt too large to pass through the parent)
 *   node --experimental-strip-types daemon/eval/subagents.ts report <dir> <label>     → daemon/eval/results/<date>-<label>.md
 */
import {
  existsSync,
  globSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { root } from "./hasat.ts";
import { check, measure } from "./metrics.ts";
import { writeReport, type Result } from "./report.ts";
import { TASKS } from "./tasks.ts";

/** The roadmap's response budget (~8k tokens): a Hasat result over it counts as oversize. */
const BUDGET = 24_000;
const [cmd, dir, arg] = process.argv.slice(2);
if (
  !dir ||
  (cmd !== "prompts" && cmd !== "report") ||
  (cmd === "report" && !arg)
)
  throw new Error(
    "usage: subagents.ts prompts <dir> [--live] | report <dir> <label>",
  );
const state = JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) as {
  base: string;
  started: number;
};

if (cmd === "prompts") {
  for (const task of TASKS.filter((t) => arg === "--live" || !t.live)) {
    const call = `node --experimental-strip-types ${join(root, "daemon/eval/call.ts")} ${dir} ${task.id}`;
    writeFileSync(
      join(dir, `${task.id}.prompt.md`),
      [
        "You have Hasat, a web data extraction tool, as the tools listed below. Call one from Bash like this — the last argument is the tool's JSON input:",
        "",
        `    ${call} <tool> '<json input>'`,
        "",
        "It runs that Hasat MCP tool and prints its result exactly as an MCP client receives it. Never use an mcp__hasat__* tool: those belong to another Hasat installation.",
        "",
        `<hasat-tools>\n${readFileSync(join(dir, "tools.md"), "utf8")}</hasat-tools>`,
        "",
        `<hasat-skill>\n${readFileSync(join(root, "skill/SKILL.md"), "utf8")}</hasat-skill>`,
        "",
        `Task: ${task.prompt(state.base)}`,
        "",
        "Finish your last message with one line: ANSWER: <value>",
      ].join("\n"),
    );
  }
  console.log(`prompts in ${dir}`);
} else {
  // this run's subagents: their meta names the task, newer than serve.ts's start
  const metas = globSync(
    join(homedir(), ".claude/projects/*/*/subagents/*.meta.json"),
  )
    .filter((f) => statSync(f).mtimeMs >= state.started)
    .map((f) => ({
      f,
      name: (JSON.parse(readFileSync(f, "utf8")) as { name?: string }).name,
    }));
  const results: Result[] = [];
  for (const task of TASKS) {
    const meta = metas
      .filter((x) => x.name === `eval-${task.id}`)
      .sort((a, b) => statSync(b.f).mtimeMs - statSync(a.f).mtimeMs)[0];
    if (!meta) continue;
    const text = readFileSync(
      meta.f.replace(/\.meta\.json$/, ".jsonl"),
      "utf8",
    );
    const m = measure(text.split("\n").filter(Boolean));
    const log = join(dir, `${task.id}.calls.jsonl`);
    const calls = existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as { chars: number; whole?: boolean })
      : [];
    // Hasat's real response sizes: a subagent can pipe a call through head or a parser, an MCP client cannot
    const budgeted = calls.filter((c) => !c.whole); // whole-data calls are over the budget on purpose
    m.max_tool_response_chars = Math.max(0, ...budgeted.map((c) => c.chars));
    m.oversize = budgeted.filter((c) => c.chars > BUDGET).length;
    const whole = calls.length - budgeted.length;
    const live = text.includes('"name":"mcp__hasat__');
    results.push({
      task,
      m,
      ok: check(m.answer, task.expect),
      ms: (m.seconds ?? 0) * 1000,
      note:
        [
          live && "used the live Hasat MCP",
          whole && `${whole} whole-data call${whole > 1 ? "s" : ""}`,
        ]
          .filter(Boolean)
          .join(", ") || undefined,
    });
  }
  if (!results.length)
    throw new Error(
      "no eval-<task id> subagent transcript since serve.ts started",
    );
  console.log(
    writeReport(results, {
      label: arg,
      model: "subagent",
      how: "Claude Code subagents (call.ts → isolated Hasat MCP)",
    }),
  );
}
