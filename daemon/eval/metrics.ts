/**
 * What one subagent did, from its transcript (one JSON event per line, an assistant message's content blocks as separate
 * lines of one message id): the numbers the agent-feedback roadmap tracks per Hasat version. Response sizes come from
 * call.ts's log, not from here (subagents.ts).
 */
export type Metrics = {
  tool_calls: number;
  hasat_calls: number;
  /** the agent getting web data around Hasat: WebFetch, a fetching tool, a shell command that touches the network */
  off_hasat: number;
  off_tools: string[];
  /** other non-Hasat calls: reading, parsing, computing over what Hasat returned (a sign of untyped or oversized output) */
  local_calls: number;
  /** Hasat answers over the 24k budget (set from call.ts's log) */
  oversize: number;
  max_tool_response_chars: number;
  turns: number;
  /** input + cache read + cache creation + output */
  tokens: number;
  answer: string | null;
  model?: string;
  /** first to last timestamp */
  seconds?: number;
};

type Block = {
  type: string;
  name?: string;
  text?: string;
  input?: { command?: string; file_path?: string; message?: string };
};
type Usage = Record<string, number>;
type Event = {
  type: string;
  timestamp?: string;
  message?: {
    id?: string;
    model?: string;
    content?: Block[] | string;
    usage?: Usage;
  };
};

/** Not the agent's own move: the subagent Reads its task prompt, or hands its final report back (SubagentHandback). */
const isHarness = (b: Block) =>
  (b.name === "Read" && !!b.input?.file_path?.endsWith(".prompt.md")) ||
  b.name === "SubagentHandback";
/** ponytail: a keyword heuristic for "this shell command fetches from the web"; refine if local scripts trip it. */
const NET = /\bcurl\b|\bwget\b|urllib|requests\.|fetch\(|https?:\/\//;
const isOff = (b: Block) =>
  /fetch|search/i.test(b.name ?? "") ||
  (b.name === "Bash" && NET.test(b.input?.command ?? ""));
/** A Hasat call: call.ts through Bash, however the agent spells the path (or a Hasat MCP tool). */
const isHasat = (b: Block) =>
  !!b.name?.startsWith("mcp__hasat__") ||
  (b.name === "Bash" && /(^|[\s/])call\.ts\b/.test(b.input?.command ?? ""));
const tokensOf = (u: Usage) =>
  (u.input_tokens ?? 0) +
  (u.cache_read_input_tokens ?? 0) +
  (u.cache_creation_input_tokens ?? 0) +
  (u.output_tokens ?? 0);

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
    answer: null,
  };
  const usage = new Map<string, Usage>(); // per message id: its last line has the final output count
  const times: number[] = [];
  let lastText = "";
  for (const l of lines) {
    let e: Event;
    try {
      e = JSON.parse(l) as Event;
    } catch {
      continue; // a partial last line
    }
    if (e.timestamp) times.push(Date.parse(e.timestamp));
    if (e.type !== "assistant") continue;
    m.model ??= e.message?.model;
    if (e.message?.id && e.message.usage)
      usage.set(e.message.id, e.message.usage);
    for (const b of Array.isArray(e.message?.content)
      ? e.message.content
      : []) {
      if (b.type === "text" && b.text) lastText = b.text;
      if (b.name === "SubagentHandback" && b.input?.message)
        lastText = b.input.message; // the final report comes as this tool's input
      if (b.type !== "tool_use" || isHarness(b)) continue;
      m.tool_calls++;
      if (isHasat(b)) m.hasat_calls++;
      else if (isOff(b)) {
        m.off_hasat++;
        m.off_tools.push(b.name ?? "?");
      } else m.local_calls++;
    }
  }
  m.turns = usage.size;
  m.tokens = [...usage.values()].reduce((a, u) => a + tokensOf(u), 0);
  m.answer =
    [...lastText.matchAll(/^ANSWER:\s*(.+)$/gm)].at(-1)?.[1].trim() ?? null;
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
