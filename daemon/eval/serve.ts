/**
 * Subagent eval, step 1: the fixture site and an isolated Hasat for the subagents to call through call.ts. Writes
 * <dir>/state.json and <dir>/tools.md (the tools as an MCP client lists them), prints "ready", runs until killed.
 *   node --experimental-strip-types daemon/eval/serve.ts <dir>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fixtureServer } from "../e2e/fixtures.ts";
import { CLI, isolatedHasat } from "./hasat.ts";

const dir = process.argv[2];
if (!dir) throw new Error("usage: serve.ts <dir>");
mkdirSync(dir, { recursive: true });
const hasat = isolatedHasat();
const fx = await fixtureServer();
writeFileSync(
  join(dir, "state.json"),
  JSON.stringify({
    base: fx.base,
    home: hasat.home,
    port: hasat.port,
    started: Date.now(),
  }),
);

const client = new Client({ name: "hasat-eval", version: "0" });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [CLI, "mcp"],
    env: { ...(process.env as Record<string, string>), ...hasat.env },
  }),
);
const { tools } = await client.listTools();
await client.close();
writeFileSync(
  join(dir, "tools.md"),
  tools
    .map(
      (t) =>
        `### ${t.name}\n\n${t.description}\n\nInput schema: ${JSON.stringify(t.inputSchema)}\n`,
    )
    .join("\n"),
);

const stop = async () => {
  await fx.close();
  await hasat.stop();
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
console.log(`ready ${fx.base}`);
