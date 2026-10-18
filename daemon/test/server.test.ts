import { createHmac } from "node:crypto";
import { tmpdir } from "node:os";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { EXTENSION_ID } from "@scraper61/shared";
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
});
