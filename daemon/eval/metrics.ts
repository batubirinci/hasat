/** What one `claude -p --output-format stream-json` session did: the numbers the agent-feedback roadmap tracks per Hasat version. */
export type Metrics = {
  tool_calls: number;
  hasat_calls: number;
  /** calls to tools other than Hasat's (Bash, WebFetch, Read…): the agent working around Hasat. Denied in the eval, still counted */
  off_hasat: number;
  off_tools: string[];
  /** tool results Claude Code cut or dumped to a file for being too large (the real size never reaches the stream) */
  oversize: number;
  max_tool_response_chars: number;
  turns: number;
  /** input + cache read + cache creation + output */
  tokens: number;
  cost_usd: number;
  answer: string | null;
  /** the model the session ran (an alias like "sonnet" resolves per CLI version) */
  model?: string;
  error?: string;
};

type Block = { type: string; name?: string; text?: string; content?: string | { type: string; text?: string }[] };
type Event = { type: string; subtype?: string; model?: string; message?: { content?: Block[] | string }; result?: string; num_turns?: number; total_cost_usd?: number; usage?: Record<string, number> };

/** Harness tools that are not the agent leaving Hasat: ToolSearch loads the deferred Hasat tools. */
const HARNESS = new Set(["ToolSearch"]);
const OVERSIZE = /exceeds maximum allowed tokens|output too large|saved to:/i;

export function measure(lines: string[]): Metrics {
  const m: Metrics = { tool_calls: 0, hasat_calls: 0, off_hasat: 0, off_tools: [], oversize: 0, max_tool_response_chars: 0, turns: 0, tokens: 0, cost_usd: 0, answer: null };
  for (const l of lines) {
    let e: Event;
    try {
      e = JSON.parse(l) as Event;
    } catch {
      continue; // a partial last line of a killed session
    }
    if (e.type === "system" && e.subtype === "init") m.model = e.model;
    const blocks = Array.isArray(e.message?.content) ? e.message.content : [];
    if (e.type === "assistant")
      for (const b of blocks.filter((b) => b.type === "tool_use")) {
        m.tool_calls++;
        if (b.name?.startsWith("mcp__hasat__")) m.hasat_calls++;
        else if (!HARNESS.has(b.name ?? "")) {
          m.off_hasat++;
          m.off_tools.push(b.name ?? "?");
        }
      }
    if (e.type === "user")
      for (const b of blocks.filter((b) => b.type === "tool_result")) {
        const text = typeof b.content === "string" ? b.content : (b.content ?? []).map((c) => c.text ?? "").join("");
        m.max_tool_response_chars = Math.max(m.max_tool_response_chars, text.length);
        if (OVERSIZE.test(text)) m.oversize++;
      }
    if (e.type === "result") {
      const u = e.usage ?? {};
      m.turns = e.num_turns ?? 0;
      m.cost_usd = e.total_cost_usd ?? 0;
      m.tokens = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0);
      const text = e.result ?? "";
      m.answer = [...text.matchAll(/^ANSWER:\s*(.+)$/gm)].at(-1)?.[1].trim() ?? null;
      if (/failed to authenticate|invalid api key|credit balance/i.test(text)) m.error = text.slice(0, 200);
    }
  }
  return m;
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, "");
export const check = (answer: string | null, expect: string | RegExp) => answer !== null && (typeof expect === "string" ? norm(answer) === norm(expect) : expect.test(answer));
