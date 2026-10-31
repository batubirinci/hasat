/**
 * Subagent eval, step 1: the fixture site and an isolated Hasat for the subagents to call through call.ts. Writes
 * <dir>/state.json and <dir>/tools.md (the tools as an MCP client lists them), prints "ready", runs until killed.
 *   node --experimental-strip-types daemon/eval/serve.ts <dir>
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fixtureServer } from "../e2e/fixtures.ts";
import { CLI } from "./hasat.ts";

const dir = process.argv[2];
if (!dir) throw new Error("usage: serve.ts <dir>");
mkdirSync(dir, { recursive: true });
if (!existsSync(CLI))
  throw new Error("daemon/dist/cli.mjs is missing — npm run build first");
// a Hasat of the eval's own: its HASAT_HOME and port, never the user's ~/.hasat or 7878
const hasat = {
  home: mkdtempSync(join(tmpdir(), "hasat-eval-")),
  port: 19000 + Math.floor(Math.random() * 2000),
};
const env = { HASAT_HOME: hasat.home, HASAT_PORT: String(hasat.port) };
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
    env: { ...(process.env as Record<string, string>), ...env },
  }),
);
const { tools } = await client.listTools();
const instructions = client.getInstructions(); // what a real MCP client shows its model beside the tools
await client.close();
writeFileSync(
  join(dir, "tools.md"),
  (instructions ? `## Server instructions\n\n${instructions}\n\n` : "") +
    tools
      .map(
        (t) =>
          `### ${t.name}\n\n${t.description}\n\nInput schema: ${JSON.stringify(t.inputSchema)}\n`,
      )
      .join("\n"),
);

const stop = async () => {
  await fx.close();
  const token = existsSync(join(hasat.home, "token"))
    ? readFileSync(join(hasat.home, "token"), "utf8").trim()
    : "";
  await fetch(`http://127.0.0.1:${hasat.port}/api/shutdown`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  }).catch(() => {});
  await new Promise((r) => setTimeout(r, 2000)); // the daemon closes Chromium before exiting
  rmSync(hasat.home, { recursive: true, force: true, maxRetries: 5 });
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
console.log(`ready ${fx.base}`);
