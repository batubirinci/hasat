import { describe, expect, it } from "vitest";
import { check, measure } from "../eval/metrics.ts";
import { TASKS } from "../eval/tasks.ts";

const line = (v: unknown) => JSON.stringify(v);
const use = (id: string, name: string) => line({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input: {} }] } });
const result = (id: string, text: string) => line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }] }] } });

describe("eval measure", () => {
  it("counts Hasat, off-Hasat (ToolSearch excluded), oversize and the answer", () => {
    const m = measure([
      line({ type: "system", subtype: "init", model: "claude-sonnet-5-5" }),
      use("a", "ToolSearch"),
      use("b", "mcp__hasat__capture_api"),
      result("b", "x".repeat(900)),
      use("c", "Bash"),
      result("c", "Claude requested permissions to use Bash, but you haven't granted it yet."),
      use("d", "mcp__hasat__scrape"),
      result("d", 'Error: MCP tool "scrape" response (61000 tokens) exceeds maximum allowed tokens (25000).'),
      line({ type: "result", subtype: "success", num_turns: 5, total_cost_usd: 0.42, usage: { input_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200, output_tokens: 50 }, result: "Here.\nANSWER: lab3/model-27" }),
    ]);
    expect(m).toMatchObject({ tool_calls: 4, hasat_calls: 2, off_hasat: 1, off_tools: ["Bash"], oversize: 1, max_tool_response_chars: 900, turns: 5, tokens: 1260, cost_usd: 0.42, answer: "lab3/model-27", model: "claude-sonnet-5-5" });
  });
  it("reports an auth failure and a missing answer", () => {
    const m = measure([line({ type: "result", subtype: "success", result: "Failed to authenticate: OAuth session expired", usage: {} })]);
    expect(m.answer).toBeNull();
    expect(m.error).toMatch(/authenticate/);
  });
  it("check: case/space-insensitive strings, regexes", () => {
    expect(check(" Lab3/Model-27 ", "lab3/model-27")).toBe(true);
    expect(check("12", "13")).toBe(false);
    expect(check("permaslug", /permaslug/i)).toBe(true);
    expect(check(null, /./)).toBe(false);
  });
});

describe("eval tasks", () => {
  it("24 tasks, 18 offline, unique ids, every offline task names the fixture base", () => {
    expect(TASKS).toHaveLength(24);
    expect(TASKS.filter((t) => !t.live)).toHaveLength(18);
    expect(new Set(TASKS.map((t) => t.id)).size).toBe(24);
    for (const t of TASKS.filter((t) => !t.live)) expect(t.prompt("http://B")).toContain("http://B/");
  });
  it("expected answers come from the fixture data", () => {
    const by = Object.fromEntries(TASKS.map((t) => [t.id, t.expect]));
    expect(by["ssr-next-top"]).toBe("lab3/model-27");
    expect(by["json-count-llm"]).toBe("12");
    expect(by["shapes-counts"]).toBe("image=12,llm=12,video=6");
    expect(by["ssr-jsonld-cheapest"]).toBe("Desk 6");
    expect(by["ssr-script-json-top"]).toBe("Foxes");
  });
});
