/**
 * Subagent eval: one Hasat tool call through the isolated MCP server (serve.ts), printed as an MCP client gets it. Each
 * call's real response size is logged to <dir>/<task>.calls.jsonl (a transcript may only hold a cut copy).
 *   node --experimental-strip-types daemon/eval/call.ts <dir> <task> <tool> '<json input>'
 */
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CLI } from "./hasat.ts";

const [dir, task, tool, json = "{}"] = process.argv.slice(2);
if (!tool) throw new Error("usage: call.ts <dir> <task> <tool> '<json input>'");
const s = JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) as {
  home: string;
  port: number;
};
const client = new Client({ name: "hasat-eval", version: "0" });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [CLI, "mcp"],
    env: {
      ...(process.env as Record<string, string>),
      HASAT_HOME: s.home,
      HASAT_PORT: String(s.port),
    },
  }),
);
let text: string;
let isError = false;
try {
  const r = await client.callTool(
    { name: tool, arguments: JSON.parse(json) as Record<string, unknown> },
    undefined,
    { timeout: 300_000 },
  );
  text = (r.content as { type: string; text?: string }[])
    .map((c) => c.text ?? "")
    .join("");
  isError = !!r.isError;
} catch (e) {
  text = e instanceof Error ? e.message : String(e);
  isError = true;
}
await client.close();
appendFileSync(
  join(dir, `${task}.calls.jsonl`),
  `${JSON.stringify({ tool, chars: text.length, error: isError })}\n`,
);
console.log(text);
process.exit(isError ? 1 : 0);
