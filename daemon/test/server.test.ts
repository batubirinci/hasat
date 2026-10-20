import { createHmac } from "node:crypto";
import { tmpdir } from "node:os";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { EXTENSION_ID } from "@hasat/shared";
import type { Deps } from "../src/api";
import { createHub } from "../src/hub";
import { startServer } from "../src/server";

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

  it("health names the daemon; lists instances only with the bearer token", async () => {
    expect(await (await fetch(url("/health"))).json()).toEqual({ ok: true, name: "hasat" });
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
