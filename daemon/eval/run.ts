/**
 * Hasat agent eval: each task is a fresh `claude -p` session whose only allowed tools are Hasat's, against the offline
 * fixture site and an isolated daemon (its own HASAT_HOME and port: the user's data and daemon are never touched).
 * Writes daemon/eval/results/<date>-<label>.md; raw stream-json goes to --out (default: a temp dir).
 * Without a CLI login or API key, run the same tasks as subagents of a Claude Code session: see subagents.ts.
 *   npm run eval -- --label baseline [--model sonnet] [--only id,id] [--live] [--budget 3]
 */
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { fixtureServer } from "../e2e/fixtures.ts";
import { CLI, isolatedHasat, root } from "./hasat.ts";
import { check, measure } from "./metrics.ts";
import { writeReport, type Result } from "./report.ts";
import { TASKS } from "./tasks.ts";

const { values: o } = parseArgs({
  options: {
    label: { type: "string", default: "run" },
    model: { type: "string", default: "sonnet" },
    only: { type: "string" },
    live: { type: "boolean", default: false },
    budget: { type: "string", default: "3" },
    out: { type: "string" },
  },
});
const TIMEOUT_MS = 15 * 60_000;

const only = o.only?.split(",");
const tasks = TASKS.filter((t) =>
  only ? only.includes(t.id) : o.live || !t.live,
);
if (!tasks.length) throw new Error(`no task matches --only ${o.only}`);
const hasat = isolatedHasat();
const work = mkdtempSync(join(tmpdir(), "hasat-eval-cwd-")); // an empty cwd: no project settings, nothing to read
const out = o.out ?? mkdtempSync(join(tmpdir(), "hasat-eval-raw-"));
mkdirSync(out, { recursive: true });
const mcpConfig = join(hasat.home, "mcp.json");
writeFileSync(
  mcpConfig,
  JSON.stringify({
    mcpServers: {
      hasat: { command: process.execPath, args: [CLI, "mcp"], env: hasat.env },
    },
  }),
);

// A session started from inside Claude Code (or its desktop app) must not look like a child of it nor go through its API
// proxy: no CLAUDE* / ANTHROPIC_BASE_URL. Auth: the CLI's login, or an API key from ANTHROPIC_API_KEY or KEY_FILE.
const KEY_FILE = join(homedir(), ".config/hasat-eval/anthropic_api_key");
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([k]) => !k.startsWith("CLAUDE") && k !== "ANTHROPIC_BASE_URL",
  ),
) as Record<string, string>;
if (!env.ANTHROPIC_API_KEY && existsSync(KEY_FILE))
  env.ANTHROPIC_API_KEY = readFileSync(KEY_FILE, "utf8").trim();

function session(prompt: string): Promise<string[]> {
  // prettier-ignore
  const args = [
    "-p", prompt,
    "--output-format", "stream-json", "--verbose",
    "--model", o.model,
    "--max-budget-usd", o.budget,
    "--strict-mcp-config", "--mcp-config", mcpConfig,
    "--setting-sources", "project",
    "--allowedTools", "mcp__hasat__*",
    "--disallowedTools", "Skill",
    "--append-system-prompt-file", join(root, "skill/SKILL.md"),
    "--no-session-persistence",
  ];
  return new Promise((resolve) => {
    const p = spawn("claude", args, {
      cwd: work,
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    let buf = "";
    p.stdout.on("data", (c: Buffer) => (buf += c.toString("utf8")));
    const timer = setTimeout(() => p.kill("SIGTERM"), TIMEOUT_MS);
    p.on("close", () => {
      clearTimeout(timer);
      resolve(buf.split("\n").filter(Boolean));
    });
  });
}

const SUFFIX =
  "\n\nUse the Hasat tools (their instructions are in your system prompt). Finish with one line: ANSWER: <value>";
const results: Result[] = [];
const fx = await fixtureServer();
try {
  for (const task of tasks) {
    fx.reset();
    const t0 = Date.now();
    const lines = await session(task.prompt(fx.base) + SUFFIX);
    writeFileSync(join(out, `${task.id}.jsonl`), lines.join("\n"));
    const m = measure(lines);
    if (m.error)
      throw new Error(
        `claude: ${m.error} — log in with \`claude auth login\`, or put an API key in ANTHROPIC_API_KEY or ${KEY_FILE}, then rerun`,
      );
    const r = {
      task,
      m,
      ok: check(m.answer, task.expect),
      ms: Date.now() - t0,
    };
    results.push(r);
    console.log(
      `${r.ok ? "✓" : "✗"} ${task.id}: hasat ${m.hasat_calls}, off ${m.off_hasat}, oversize ${m.oversize}, ${m.tokens} tok, $${m.cost_usd.toFixed(2)} — ${m.answer ?? "(no answer)"}`,
    );
  }
} finally {
  await fx.close();
  await hasat.stop();
  rmSync(work, { recursive: true, force: true });
}
console.log(
  `\n${writeReport(results, { label: o.label, model: o.model, how: `claude -p, raw: ${out}` })}`,
);
