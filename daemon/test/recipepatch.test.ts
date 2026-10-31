import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { importRecipe, saveRecipe, type Deps } from "../src/api";
import type { Config } from "../src/config";
import { createHub } from "../src/hub";
import { buildServer } from "../src/mcp";
import { startServer } from "../src/server";
import { openStore } from "../src/store";

// save_recipe the way an agent calls it: the MCP client, the SDK's parse of the tool's schema, the daemon's HTTP API, the store
const home = mkdtempSync(join(tmpdir(), "s61-patch-"));
const cfg: Config = { home, port: 21000 + Math.floor(Math.random() * 2000), token: "cd".repeat(32), extensionDir: "" };
const store = openStore(join(home, "t.db"));
const d = { cfg, store, hub: createHub(), instance: async () => null } as unknown as Deps;
let http: { close(): Promise<void> };
let client: Client;

beforeAll(async () => {
  http = await startServer(d, () => {});
  const server = buildServer(cfg);
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
});
afterAll(async () => {
  await client.close();
  await http.close();
});

const save = async (args: Record<string, unknown>) => {
  const r = await client.callTool({ name: "save_recipe", arguments: args });
  const text = (r.content as { text: string }[])[0].text;
  if (r.isError) throw new Error(text);
  return JSON.parse(text);
};
const details = { id: "rcp_p", name: "Pages", mode: "details", start: { urls: ["https://a.test/1", "https://a.test/2"] }, options: { maxItems: 40, delayMs: 5000, concurrency: 1 }, sinks: [{ type: "csv" }] };

describe("save_recipe over MCP patches by id", () => {
  it("{id, schedule} changes the schedule only: the start urls, options and sinks stay", async () => {
    await save(details);
    const r = await save({ id: "rcp_p", schedule: { cron: "0 9 * * *", enabled: true } });
    expect(r.changed).toEqual(["schedule"]);
    expect(store.getRecipe("rcp_p")).toMatchObject({ start: { urls: details.start.urls }, options: { maxItems: 40, delayMs: 5000, concurrency: 1 }, sinks: [{ type: "csv" }], schedule: { cron: "0 9 * * *", enabled: true } });
  });

  it("{id, sinks: null} removes the sinks only; a new recipe still needs name and mode", async () => {
    const r = await save({ id: "rcp_p", sinks: null });
    expect(r.changed).toEqual(["sinks"]);
    expect(store.getRecipe("rcp_p")).toMatchObject({ start: { urls: details.start.urls }, schedule: { cron: "0 9 * * *", enabled: true } });
    expect(store.getRecipe("rcp_p")!.sinks).toBeUndefined();
    await expect(save({ id: "rcp_new", start: { urls: ["https://a.test/1"] } })).rejects.toThrow(/name|mode/);
  });

  it("tools/list asks for no field: a patch is valid as it is", async () => {
    const { tools } = await client.listTools();
    expect((tools.find((t) => t.name === "save_recipe")!.inputSchema as { required?: string[] }).required ?? []).toEqual([]);
  });
});

describe("whole recipes", () => {
  it("import_recipe of a file whose id exists replaces that recipe: nothing the file leaves out stays", () => {
    saveRecipe(d, { ...details, id: "rcp_i", respectRobots: false, robotsReason: "the user allowed it", schedule: { cron: "0 8 * * *", enabled: true } });
    importRecipe(d, { json: JSON.stringify({ kind: "hasat/recipe", schemaVersion: 1, id: "rcp_i", name: "New", mode: "details", start: { urls: ["https://b.test/1"] } }) });
    const r = store.getRecipe("rcp_i")!;
    expect(r).toMatchObject({ name: "New", start: { urls: ["https://b.test/1"] } });
    expect([r.sinks, r.schedule, r.respectRobots, r.robotsReason, r.options.maxItems]).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
});
