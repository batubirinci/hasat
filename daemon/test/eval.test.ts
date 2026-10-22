import { describe, expect, it } from "vitest";
import { check, measure } from "../eval/metrics.ts";
import { TASKS } from "../eval/tasks.ts";

const line = (v: unknown) => JSON.stringify(v);
const use = (id: string, name: string) =>
  line({
    type: "assistant",
    message: { content: [{ type: "tool_use", id, name, input: {} }] },
  });
const result = (id: string, text: string) =>
  line({
    type: "user",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: id,
          content: [{ type: "text", text }],
        },
      ],
    },
  });

describe("eval measure", () => {
  it("counts Hasat, off-Hasat (ToolSearch excluded), oversize and the answer", () => {
    const m = measure([
      line({ type: "system", subtype: "init", model: "claude-sonnet-5-5" }),
      use("a", "ToolSearch"),
      use("b", "mcp__hasat__capture_api"),
      result("b", "x".repeat(900)),
      use("c", "WebFetch"),
      result(
        "c",
        "Claude requested permissions to use WebFetch, but you haven't granted it yet.",
      ),
      use("d", "mcp__hasat__scrape"),
      result(
        "d",
        'Error: MCP tool "scrape" response (61000 tokens) exceeds maximum allowed tokens (25000).',
      ),
      line({
        type: "result",
        subtype: "success",
        num_turns: 5,
        total_cost_usd: 0.42,
        usage: {
          input_tokens: 10,
          cache_read_input_tokens: 1000,
          cache_creation_input_tokens: 200,
          output_tokens: 50,
        },
        result: "Here.\nANSWER: lab3/model-27",
      }),
    ]);
    expect(m).toMatchObject({
      tool_calls: 4,
      hasat_calls: 2,
      off_hasat: 1,
      off_tools: ["WebFetch"],
      oversize: 1,
      max_tool_response_chars: 900,
      turns: 5,
      tokens: 1260,
      cost_usd: 0.42,
      answer: "lab3/model-27",
      model: "claude-sonnet-5-5",
    });
  });
  it("a subagent transcript: call.ts through Bash is Hasat, curl is off-Hasat, parsing is local, the prompt Read is neither", () => {
    const msg = (id: string, content: unknown[], output: number, ts: string) =>
      line({
        type: "assistant",
        timestamp: ts,
        message: {
          id,
          content,
          usage: {
            input_tokens: 2,
            cache_read_input_tokens: 100,
            cache_creation_input_tokens: 10,
            output_tokens: output,
          },
        },
      });
    const m = measure([
      line({
        type: "user",
        timestamp: "2026-10-23T10:00:00.000Z",
        message: { content: "task" },
      }),
      msg(
        "m0",
        [
          {
            type: "tool_use",
            id: "p",
            name: "Read",
            input: { file_path: "/d/json-count-llm.prompt.md" },
          },
        ],
        3,
        "2026-10-23T10:00:00.500Z",
      ),
      result("p", "z".repeat(44000)),
      msg("m1", [{ type: "thinking" }], 5, "2026-10-23T10:00:01.000Z"),
      msg(
        "m1",
        [
          {
            type: "tool_use",
            id: "a",
            name: "Bash",
            input: {
              command:
                'cd /r/daemon/eval && node --experimental-strip-types call.ts /d t capture_api \'{"url":"http://x/"}\'',
            },
          },
        ],
        20,
        "2026-10-23T10:00:02.000Z",
      ),
      result("a", "y".repeat(300)),
      msg(
        "m2",
        [
          {
            type: "tool_use",
            id: "b",
            name: "Bash",
            input: { command: "curl -s http://x/api" },
          },
        ],
        7,
        "2026-10-23T10:00:30.000Z",
      ),
      result(
        "b",
        "<persisted-output>Output too large (61.2KB). Full output saved to: /tmp/x",
      ),
      msg(
        "m3",
        [
          {
            type: "tool_use",
            id: "c",
            name: "Bash",
            input: {
              command:
                'node -e \'console.log(JSON.parse(require("fs").readFileSync("/tmp/x")).data.length)\'',
            },
          },
        ],
        4,
        "2026-10-23T10:00:40.000Z",
      ),
      result("c", "30"),
      msg(
        "m4",
        [{ type: "text", text: "Done.\nANSWER: 12" }],
        9,
        "2026-10-23T10:01:00.000Z",
      ),
    ]);
    expect(m).toMatchObject({
      tool_calls: 4,
      hasat_calls: 1,
      off_hasat: 1,
      off_tools: ["Bash"],
      local_calls: 1,
      oversize: 1,
      turns: 5,
      answer: "12",
      seconds: 60,
    });
    expect(m.max_tool_response_chars).toBe(300); // the prompt's 44k is not a tool response
    expect(m.tokens).toBe(5 * 112 + 3 + 20 + 7 + 4 + 9);
  });
  it("reports an auth failure and a missing answer", () => {
    const m = measure([
      line({
        type: "result",
        subtype: "success",
        result: "Failed to authenticate: OAuth session expired",
        usage: {},
      }),
    ]);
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
    for (const t of TASKS.filter((t) => !t.live))
      expect(t.prompt("http://B")).toContain("http://B/");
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
