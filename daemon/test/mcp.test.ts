import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { captureTimeoutMs, DAEMON_CALL_TIMEOUT_MS, detectTimeoutMs, HUB_WAIT_CAP_MS } from "@hasat/shared";
import type { Config } from "../src/config";
import { buildServer, ensureDaemon, withProgress } from "../src/mcp";

/** A stand-in daemon on a free port that answers /health with body. */
async function daemonAnswering(body: unknown) {
  const s = createServer((_req, res) => res.end(JSON.stringify(body)));
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const cfg = { port: (s.address() as AddressInfo).port } as Config;
  return { cfg, close: () => new Promise((r) => s.close(r)) };
}

describe("ensureDaemon", () => {
  it("uses a running Hasat daemon", async () => {
    const d = await daemonAnswering({ ok: true, name: "hasat" });
    await expect(ensureDaemon(d.cfg)).resolves.toBeUndefined();
    await d.close();
  });

  it("stops with a clear error when an older scraper61 daemon holds the port", async () => {
    const d = await daemonAnswering({ ok: true }); // what scraper61's /health says
    await expect(ensureDaemon(d.cfg)).rejects.toThrow(new RegExp(`older scraper61 daemon is running on port ${d.cfg.port} — run \`node .+ stop\``));
    await d.close();
  });

  it("names the port and how to stop the other process when the port is taken by something that is not Hasat", async () => {
    const s = createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    const cfg = { port: (s.address() as AddressInfo).port } as Config;
    await expect(ensureDaemon(cfg)).rejects.toThrow(new RegExp(`port ${cfg.port} is in use — is another Hasat daemon running\\? \\(run \`node .+ stop\` or \`hasat stop\` in the Hasat folder\\)`));
    await new Promise((r) => s.close(r));
  });
});

/** A stand-in daemon: /health answers hasat, /api/<tool> answers {tool} after delayMs. */
async function slowDaemon(delayMs: number) {
  const calls: string[] = [];
  const s = createServer((req, res) => {
    if (req.url === "/health" || req.url === "/api/mcp_hello" || req.url === "/api/mcp_bye") {
      req.resume();
      return void res.end(JSON.stringify({ ok: true, name: "hasat" }));
    }
    calls.push(req.url ?? "");
    req.resume();
    setTimeout(() => res.end(JSON.stringify({ tool: req.url })), delayMs);
  });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const cfg = { port: (s.address() as AddressInfo).port, token: "t" } as Config;
  return { cfg, calls, close: () => new Promise((r) => s.close(r)) };
}

async function connect(cfg: Config, opts: Parameters<typeof buildServer>[1]) {
  const server = buildServer(cfg, opts);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

describe("withProgress: a notification every few seconds while a long daemon call is pending", () => {
  afterEach(() => vi.useRealTimers());
  const extra = (token?: string | number) => {
    const sent: { method: string; params: { progressToken: string | number; progress: number; message?: string } }[] = [];
    return { sent, extra: { ...(token === undefined ? {} : { _meta: { progressToken: token } }), sendNotification: async (n: never) => void sent.push(n) } };
  };

  it("every 10 s with the client's token: progress counts up, the message says how long, and it stops when the call ends", async () => {
    vi.useFakeTimers();
    const { sent, extra: e } = extra("tok");
    let done!: (v: string) => void;
    const p = withProgress(e, "detect_lists: waiting for the browser", () => new Promise<string>((r) => (done = r)));
    await vi.advanceTimersByTimeAsync(35_000);
    expect(sent.map((n) => n.params.progress)).toEqual([1, 2, 3]);
    expect(sent[0]).toMatchObject({ method: "notifications/progress", params: { progressToken: "tok", message: "detect_lists: waiting for the browser (10 s)" } });
    expect(sent[2].params.message).toContain("(30 s)");
    done("answer");
    expect(await p).toBe("answer");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("no token, no notification; a call that fails clears the timer too", async () => {
    vi.useFakeTimers();
    const { sent, extra: e } = extra();
    const p = withProgress(e, "x", async () => {
      await new Promise((r) => setTimeout(r, 25_000));
      return 1;
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await p).toBe(1);
    expect(sent).toEqual([]);
    const { sent: s2, extra: e2 } = extra(7);
    const failing = withProgress(e2, "x", () => Promise.reject(new Error("boom")));
    await expect(failing).rejects.toThrow("boom");
    expect(vi.getTimerCount()).toBe(0);
    expect(s2).toEqual([]);
  });

  it("a notification that cannot be sent never breaks the call", async () => {
    vi.useFakeTimers();
    const e = { _meta: { progressToken: 1 }, sendNotification: async () => Promise.reject(new Error("closed")) };
    const p = withProgress(e as never, "x", () => new Promise<string>((r) => setTimeout(() => r("ok"), 25_000)));
    await vi.advanceTimersByTimeAsync(26_000);
    expect(await p).toBe("ok");
  });
});

describe("the MCP server's long tools", () => {
  it("detect_lists and capture_api send progress notifications while the daemon works, when the client asked for them; other tools do not", async () => {
    const d = await slowDaemon(150);
    const client = await connect(d.cfg, { progressMs: 25 });
    for (const [name, args] of [["detect_lists", { url: "https://a.test/" }], ["capture_api", { url: "https://a.test/" }]] as const) {
      const got: { progress: number; message?: string }[] = [];
      const r = await client.callTool({ name, arguments: args }, undefined, { onprogress: (p) => got.push(p) });
      expect(JSON.parse((r.content as { text: string }[])[0].text)).toEqual({ tool: `/api/${name}` });
      expect(got.length, name).toBeGreaterThanOrEqual(3);
      expect(got.map((p) => p.progress)).toEqual(got.map((_, i) => i + 1));
      expect(got[0].message).toContain(name);
    }
    const quiet: unknown[] = [];
    await client.callTool({ name: "list_runs", arguments: {} }, undefined, { onprogress: (p) => quiet.push(p) });
    expect(quiet).toEqual([]);
    const noToken = await client.callTool({ name: "detect_lists", arguments: { url: "https://a.test/" } }); // no onprogress: no token, nothing sent
    expect(noToken.isError).toBeFalsy();
    await client.close();
    await d.close();
  });

  it("save_recipe and scrape pass a contacts custom pattern named like a built-in column on to the daemon (it renames it <name>_custom with a warning)", async () => {
    const d = await slowDaemon(0);
    const client = await connect(d.cfg, {});
    const contacts = { customPatterns: [{ name: "mastodon", pattern: "^https://social\\.example/@" }, { name: "pages_scanned", pattern: "x" }] };
    const saved = await client.callTool({ name: "save_recipe", arguments: { name: "C", mode: "contacts", start: { urls: ["https://a.test/"] }, contacts } });
    expect(saved.isError, JSON.stringify(saved.content)).toBeFalsy();
    const scraped = await client.callTool({ name: "scrape", arguments: { mode: "contacts", urls: ["https://a.test/"], contacts } });
    expect(scraped.isError, JSON.stringify(scraped.content)).toBeFalsy();
    expect(d.calls).toEqual(["/api/save_recipe", "/api/scrape"]);
    await client.close();
    await d.close();
  });

  it("a detect_lists candidate's use pasted into scrape or save_recipe reaches the daemon (the MCP schema does not drop it)", async () => {
    const bodies: Record<string, unknown>[] = [];
    const s = createServer((req, res) => {
      if (req.url === "/health" || req.url === "/api/mcp_hello" || req.url === "/api/mcp_bye") {
        req.resume();
        return void res.end(JSON.stringify({ ok: true, name: "hasat" }));
      }
      let b = "";
      req.on("data", (c) => (b += c));
      req.on("end", () => (bodies.push(JSON.parse(b)), res.end("{}")));
    });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    const client = await connect({ port: (s.address() as AddressInfo).port, token: "t" } as Config, {});
    const use = { item: "li.b", candidate: 2 };
    await client.callTool({ name: "scrape", arguments: { url: "https://a.test/", use } });
    await client.callTool({ name: "save_recipe", arguments: { name: "L", mode: "list", start: { urls: ["https://a.test/"] }, use } });
    expect(bodies.map((b) => b.use)).toEqual([use, use]);
    const extra = await client.callTool({ name: "scrape", arguments: { url: "https://a.test/", use: { ...use, container: "ul" } } });
    expect(extra.isError).toBe(true); // use is a candidate's use as it is: container is no part of it
    await client.close();
    await new Promise((r) => s.close(r));
  });

  it("the call to the daemon has its own explicit timeout, not the 300 s the HTTP client would give", async () => {
    const d = await slowDaemon(400);
    const client = await connect(d.cfg, { callTimeoutMs: 80 });
    const r = await client.callTool({ name: "list_runs", arguments: {} });
    expect(r.isError).toBe(true);
    expect((r.content as { text: string }[])[0].text).toMatch(/did not answer within/);
    await client.close();
    await d.close();
  });

  it("tools/list stays under 15k tokens", async () => {
    const client = await connect({ port: 1, token: "t", home: "/tmp" } as Config, {});
    const listed = await client.listTools();
    const json = JSON.stringify(listed);
    const tokens = Math.ceil(json.length / 3.5);
    const stripped = JSON.stringify(listed, (k, v) => (k === "description" ? undefined : v));
    const parts = listed.tools.map((t) => `${t.name} desc=${(t.description ?? "").length} schema=${JSON.stringify(t.inputSchema).length}`).join("\n");
    expect(tokens, `${json.length} chars, without descriptions ${stripped.length} (${Math.ceil(stripped.length / 3.5)} tokens)\n${parts}`).toBeLessThanOrEqual(15_000);
    await client.close();
  });

  it("the daemon call outlasts every hub wait, which stays under it: no silent ceiling at timeout_seconds 120", () => {
    expect(DAEMON_CALL_TIMEOUT_MS).toBeGreaterThan(HUB_WAIT_CAP_MS);
    expect(detectTimeoutMs(120_000)).toBeLessThanOrEqual(HUB_WAIT_CAP_MS);
    expect(captureTimeoutMs(120_000)).toBeLessThanOrEqual(HUB_WAIT_CAP_MS);
    expect(DAEMON_CALL_TIMEOUT_MS).toBeGreaterThan(240_000 + 60_000); // get_run / scrape wait_seconds 240 and a cold start
  });
});
