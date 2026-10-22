/**
 * What one agent session did: the numbers the agent-feedback roadmap tracks per Hasat version. Reads a
 * `claude -p --output-format stream-json` stream (run.ts) or a subagent's transcript (subagents.ts): both are one JSON
 * event per line, assistant content blocks as separate lines of one message id.
 */
export type Metrics = {
  tool_calls: number;
  hasat_calls: number;
  /** the agent getting web data around Hasat: WebFetch, a fetching tool, a shell command that touches the network */
  off_hasat: number;
  off_tools: string[];
  /** other non-Hasat calls: reading, parsing, computing over what Hasat returned (a sign of untyped or oversized output) */
  local_calls: number;
  /** tool results Claude Code cut or dumped to a file for being too large (subagents.ts: Hasat results over the 24k budget) */
  oversize: number;
  max_tool_response_chars: number;
  turns: number;
  /** input + cache read + cache creation + output */
  tokens: number;
  cost_usd: number;
  answer: string | null;
  /** the model the session ran (an alias like "sonnet" resolves per CLI version) */
  model?: string;
  /** first to last timestamp (transcripts) */
  seconds?: number;
  error?: string;
};

type Block = {
  type: string;
  id?: string;
  tool_use_id?: string;
  name?: string;
  text?: string;
  input?: { command?: string; file_path?: string };
  content?: string | { type: string; text?: string }[];
};
type Usage = Record<string, number>;
type Event = {
  type: string;
  subtype?: string;
  model?: string;
  timestamp?: string;
  message?: {
    id?: string;
    model?: string;
    content?: Block[] | string;
    usage?: Usage;
  };
  result?: string;
  num_turns?: number;
  total_cost_usd?: number;
  usage?: Usage;
};

/** Harness calls, not the agent leaving Hasat: ToolSearch loads the deferred Hasat tools; a subagent Reads its task prompt. */
const isHarness = (b: Block) =>
  b.name === "ToolSearch" ||
  (b.name === "Read" && !!b.input?.file_path?.endsWith(".prompt.md"));
/** ponytail: a keyword heuristic for "this shell command fetches from the web"; refine if local scripts trip it. */
const NET = /\bcurl\b|\bwget\b|urllib|requests\.|fetch\(|https?:\/\//;
const isOff = (b: Block) =>
  /fetch|search/i.test(b.name ?? "") ||
  (b.name === "Bash" && NET.test(b.input?.command ?? ""));
const OVERSIZE = /exceeds maximum allowed tokens|output too large|saved to:/i;
/** A Hasat call: its MCP tool, or call.ts through Bash (the subagent eval), however the agent spells the path. */
const isHasat = (b: Block) =>
  !!b.name?.startsWith("mcp__hasat__") ||
  (b.name === "Bash" && /(^|[\s/])call\.ts\b/.test(b.input?.command ?? ""));
const tokensOf = (u: Usage) =>
  (u.input_tokens ?? 0) +
  (u.cache_read_input_tokens ?? 0) +
  (u.cache_creation_input_tokens ?? 0) +
  (u.output_tokens ?? 0);
const lastAnswer = (text: string) =>
  [...text.matchAll(/^ANSWER:\s*(.+)$/gm)].at(-1)?.[1].trim() ?? null;

export function measure(lines: string[]): Metrics {
  const m: Metrics = {
    tool_calls: 0,
    hasat_calls: 0,
    off_hasat: 0,
    off_tools: [],
    local_calls: 0,
    oversize: 0,
    max_tool_response_chars: 0,
    turns: 0,
    tokens: 0,
    cost_usd: 0,
    answer: null,
  };
  const usage = new Map<string, Usage>(); // per message id: its last line has the final output count
  const times: number[] = [];
  const harness = new Set<string>(); // tool_use ids whose results are not Hasat's or the agent's (the task prompt)
  let lastText = "";
  let result: Event | undefined;
  for (const l of lines) {
    let e: Event;
    try {
      e = JSON.parse(l) as Event;
    } catch {
      continue; // a partial last line of a killed session
    }
    if (e.timestamp) times.push(Date.parse(e.timestamp));
    if (e.type === "system" && e.subtype === "init") m.model = e.model;
    const blocks = Array.isArray(e.message?.content) ? e.message.content : [];
    if (e.type === "assistant") {
      m.model ??= e.message?.model;
      if (e.message?.id && e.message.usage)
        usage.set(e.message.id, e.message.usage);
      for (const b of blocks) {
        if (b.type === "text" && b.text) lastText = b.text;
        if (b.type !== "tool_use") continue;
        m.tool_calls++;
        if (isHasat(b)) m.hasat_calls++;
        else if (isHarness(b)) harness.add(b.id ?? "");
        else if (isOff(b)) {
          m.off_hasat++;
          m.off_tools.push(b.name ?? "?");
        } else m.local_calls++;
      }
    }
    if (e.type === "user")
      for (const b of blocks.filter(
        (b) => b.type === "tool_result" && !harness.has(b.tool_use_id ?? ""),
      )) {
        const text =
          typeof b.content === "string"
            ? b.content
            : (b.content ?? []).map((c) => c.text ?? "").join("");
        m.max_tool_response_chars = Math.max(
          m.max_tool_response_chars,
          text.length,
        );
        if (OVERSIZE.test(text)) m.oversize++;
      }
    if (e.type === "result") result = e;
  }
  if (result) {
    m.turns = result.num_turns ?? 0;
    m.cost_usd = result.total_cost_usd ?? 0;
    m.tokens = tokensOf(result.usage ?? {});
    m.answer = lastAnswer(result.result ?? "");
    if (
      /failed to authenticate|invalid api key|credit balance/i.test(
        result.result ?? "",
      )
    )
      m.error = (result.result ?? "").slice(0, 200);
  } else {
    m.turns = usage.size;
    m.tokens = [...usage.values()].reduce((a, u) => a + tokensOf(u), 0);
    m.answer = lastAnswer(lastText);
  }
  if (times.length > 1)
    m.seconds = Math.round((Math.max(...times) - Math.min(...times)) / 1000);
  return m;
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, "");
export const check = (answer: string | null, expect: string | RegExp) =>
  answer !== null &&
  (typeof expect === "string"
    ? norm(answer) === norm(expect)
    : expect.test(answer));
