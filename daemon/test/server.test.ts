import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { EXTENSION_ID } from "@hasat/shared";
import type { Deps } from "../src/api";
import { createHub, type Hub, type HubConn, type RunEvent } from "../src/hub";
import { startServer } from "../src/server";
import { openStore } from "../src/store";

const TOKEN = "ab".repeat(32);
const port = 19000 + Math.floor(Math.random() * 2000);
const hub = createHub();
const mac = (msg: string) => createHmac("sha256", TOKEN).update(msg).digest("hex");
let server: { close(): Promise<void> };

beforeAll(async () => {
  const d = { cfg: { home: tmpdir(), port, token: TOKEN, extensionDir: "" }, store: {}, hub, instance: async () => null } as unknown as Deps;
  server = await startServer(d, () => {});
});
afterAll(() => server.close());

/** Connects as the extension; resolves messages in order and the close code. */
function connect() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ext`, { origin: `chrome-extension://${EXTENSION_ID}` });
  const inbox: Record<string, string>[] = [];
  const waiting: ((m: Record<string, string>) => void)[] = [];
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw));
    const w = waiting.shift();
    if (w) w(m);
    else inbox.push(m);
  });
  const closed = new Promise<number>((r) => ws.on("close", (code) => r(code)));
  const next = () => new Promise<Record<string, string>>((r) => (inbox.length ? r(inbox.shift()!) : waiting.push(r)));
  return { ws, next, closed };
}

describe("extension handshake", () => {
  it("challenge → hello with the extension mac → welcome with the daemon mac", async () => {
    const c = connect();
    const ch = await c.next();
    expect(ch).toMatchObject({ type: "challenge" });
    expect(ch.nonce).toMatch(/^[a-f0-9]{64}$/);
    c.ws.send(JSON.stringify({ type: "hello", mac: mac(`ext|${ch.nonce}`), instance: "headless", version: "t" }));
    const w = await c.next();
    expect(w).toMatchObject({ type: "welcome", mac: mac(`daemon|${ch.nonce}`) });
    expect(hub.list().some((x) => x.id === w.instanceId && x.kind === "headless")).toBe(true);
    c.ws.close();
    await c.closed;
  });

  it("closes 4401 on a wrong mac or a raw token", async () => {
    for (const hello of [(n: string) => ({ type: "hello", mac: mac(`daemon|${n}`), instance: "chrome", version: "t" }), () => ({ type: "hello", token: TOKEN, instance: "chrome", version: "t" })]) {
      const c = connect();
      const ch = await c.next();
      c.ws.send(JSON.stringify(hello(ch.nonce)));
      expect(await c.closed).toBe(4401);
    }
  });

  it("closes 4401 on a non-hex mac and keeps running", async () => {
    const c = connect();
    await c.next();
    c.ws.send(JSON.stringify({ type: "hello", mac: "é".repeat(64), instance: "chrome", version: "t" }));
    expect(await c.closed).toBe(4401);
    expect((await fetch(`http://127.0.0.1:${port}/health`)).ok).toBe(true);
  });
});

describe("http", () => {
  const url = (p: string) => `http://127.0.0.1:${port}${p}`;
  const auth = { authorization: `Bearer ${TOKEN}` };

  it("health names the daemon and its boot (an MCP client tells a restarted daemon again); lists instances only with the bearer token", async () => {
    expect(await (await fetch(url("/health"))).json()).toEqual({ ok: true, name: "hasat", boot: expect.stringMatching(/^[0-9a-f]{16}$/) });
    expect(await (await fetch(url("/health"), { headers: auth })).json()).toMatchObject({ ok: true, name: "hasat", instances: expect.any(Array) });
    expect((await fetch(`http://localhost:${port}/health`)).status).toBe(200);
  });

  it("rejects a foreign Host header (DNS rebinding)", async () => {
    // fetch forbids overriding Host: use node:http
    const { request } = await import("node:http");
    const status = await new Promise<number>((r) =>
      request({ host: "127.0.0.1", port, path: "/health", headers: { host: `evil.test:${port}` } }, (res) => r(res.statusCode!)).end(),
    );
    expect(status).toBe(403);
  });

  it("bearer check: wrong, non-hex or missing token is 401", async () => {
    for (const authorization of [`Bearer ${"cd".repeat(32)}`, `Bearer ${"é".repeat(64)}`, "Bearer ", TOKEN, ""]) {
      expect((await fetch(url("/api/nope"), { method: "POST", headers: { authorization } })).status).toBe(401);
    }
    expect((await fetch(url("/api/nope"), { method: "POST", headers: auth })).status).toBe(404);
  });

  it("answers the masa's daemon_info; only real tool names reach a handler", async () => {
    const r = await fetch(url("/api/daemon_info"), { method: "POST", headers: auth });
    expect(await r.json()).toEqual({ sinks: [], proxy: false });
    for (const name of ["constructor", "__proto__", "hasownproperty"]) expect((await fetch(url(`/api/${name}`), { method: "POST", headers: auth })).status, name).toBe(404);
  });
});

describe("the daemon exits after the last MCP client disconnects", () => {
  const idlePort = 21000 + Math.floor(Math.random() * 2000);
  const auth = { authorization: `Bearer ${TOKEN}` };
  const recipes: { schedule?: { enabled?: boolean } }[] = [];
  let shut = 0;
  let idleServer: { close(): Promise<void> };
  const prev = process.env.HASAT_IDLE_EXIT_MIN;
  const post = (path: string) => fetch(`http://127.0.0.1:${idlePort}/api/${path}`, { method: "POST", headers: auth });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  beforeAll(async () => {
    process.env.HASAT_IDLE_EXIT_MIN = "0.001"; // 60 ms
    const d = {
      cfg: { home: mkdtempSync(join(tmpdir(), "hasat-idle-")), port: idlePort, token: TOKEN, extensionDir: "" },
      store: { listRecipes: () => recipes },
      hub: createHub(),
      instance: async () => null,
    } as unknown as Deps;
    idleServer = await startServer(d, () => {
      shut++;
    });
  });
  afterAll(async () => {
    if (prev === undefined) delete process.env.HASAT_IDLE_EXIT_MIN;
    else process.env.HASAT_IDLE_EXIT_MIN = prev;
    await idleServer.close();
  });

  it("stays up with no MCP client, while one remains, and while a schedule is enabled; then exits", async () => {
    await wait(150);
    expect(shut).toBe(0); // the masa can run a daemon that no MCP client has touched
    expect(await (await post("mcp_hello")).json()).toMatchObject({ clients: 1 });
    expect(await (await post("mcp_hello")).json()).toMatchObject({ clients: 2 });
    expect(await (await post("mcp_bye")).json()).toMatchObject({ clients: 1 });
    await wait(150);
    expect(shut).toBe(0);
    recipes.push({ schedule: { enabled: true } });
    expect(await (await post("mcp_bye")).json()).toMatchObject({ clients: 0 });
    await wait(150);
    expect(shut).toBe(0);
    recipes.length = 0;
    await post("mcp_hello");
    await post("mcp_bye");
    await wait(30);
    await post("mcp_hello"); // a client came back: the wait is cancelled
    await wait(150);
    expect(shut).toBe(0);
    await post("mcp_bye");
    await wait(150);
    expect(shut).toBe(1);
  });

  it("a goodbye an earlier daemon counted is not this one's; a call (the masa's) starts the wait again", async () => {
    const before = shut;
    const boot = ((await (await fetch(`http://127.0.0.1:${idlePort}/health`)).json()) as { boot: string }).boot;
    expect(await (await post("mcp_hello")).json()).toMatchObject({ clients: 1 });
    const bye = (b: string) => fetch(`http://127.0.0.1:${idlePort}/api/mcp_bye`, { method: "POST", headers: auth, body: JSON.stringify({ boot: b }) });
    expect(await (await bye("0123456789abcdef")).json()).toMatchObject({ clients: 1 });
    expect(await (await bye(boot)).json()).toMatchObject({ clients: 0 });
    for (let i = 0; i < 6; i++) {
      await wait(30);
      await post("list_runs"); // answers an error here (no store), but it is use
    }
    expect(shut).toBe(before);
    await wait(150);
    expect(shut).toBe(before + 1);
  });

  it("HASAT_IDLE_EXIT_MIN 0, or more than a timer can wait, never exits", async () => {
    const before = shut;
    for (const v of ["0", "100000"]) {
      process.env.HASAT_IDLE_EXIT_MIN = v;
      await post("mcp_hello");
      await post("mcp_bye");
      await wait(100);
    }
    process.env.HASAT_IDLE_EXIT_MIN = "0.001";
    expect(shut).toBe(before);
  });
});

describe("the idle exit waits for what a run does after it ends", () => {
  it("a recipe run's sinks delivered after the last MCP client left are not cut", async () => {
    const hook = createServer((req, res) => {
      req.resume();
      setTimeout(() => res.end("{}"), 600);
    });
    await new Promise<void>((r) => hook.listen(0, "127.0.0.1", r));
    const port2 = 23000 + Math.floor(Math.random() * 2000);
    const home = mkdtempSync(join(tmpdir(), "hasat-idle-sinks-"));
    const conn = { id: "c1", kind: "headless" } as HubConn;
    const hub = {
      run: (_c: HubConn, _id: string, _job: unknown, on: (e: RunEvent) => void) => setTimeout(() => (on({ type: "rows", startIdx: 0, rows: [{ title: "a" }] }), on({ type: "done", status: "completed" })), 10),
      busy: () => false,
      requesting: () => false,
      list: () => [],
      pick: () => undefined,
    } as unknown as Hub;
    const sinks = { hook: { type: "webhook", url: `http://127.0.0.1:${(hook.address() as AddressInfo).port}/hook` } };
    const d = { cfg: { home, port: port2, token: TOKEN, extensionDir: "", sinks }, store: openStore(join(home, "t.db")), hub, instance: async () => conn } as unknown as Deps;
    let shut = 0;
    const prev = process.env.HASAT_IDLE_EXIT_MIN;
    process.env.HASAT_IDLE_EXIT_MIN = "0.001";
    const s = await startServer(d, () => void shut++);
    try {
      const call = (tool: string, body: object) => fetch(`http://127.0.0.1:${port2}/api/${tool}`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<{ recipe: { id: string } }>);
      await call("mcp_hello", {});
      const { recipe } = await call("save_recipe", { name: "Hook", mode: "details", start: { urls: ["https://a.test/1"] }, sinks: ["hook"] });
      await call("run_recipe", { id: recipe.id, wait_seconds: 0 });
      await call("mcp_bye", {});
      await new Promise((r) => setTimeout(r, 300));
      expect(shut).toBe(0); // the webhook is still taking the rows
      await new Promise((r) => setTimeout(r, 1800));
      expect(shut).toBe(1);
      // a call still being answered (a sitemap that answers slowly) holds the exit too
      await call("mcp_hello", {});
      await call("mcp_bye", {});
      const slow = call("discover_urls", { url: `http://127.0.0.1:${(hook.address() as AddressInfo).port}/`, source: "sitemap" });
      await new Promise((r) => setTimeout(r, 400));
      expect(shut).toBe(1);
      await slow;
      await new Promise((r) => setTimeout(r, 1500));
      expect(shut).toBe(2);
    } finally {
      if (prev === undefined) delete process.env.HASAT_IDLE_EXIT_MIN;
      else process.env.HASAT_IDLE_EXIT_MIN = prev;
      await s.close();
      await new Promise((r) => hook.close(r));
    }
  }, 15_000);
});
