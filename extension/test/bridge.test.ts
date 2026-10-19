/// <reference types="node" />
import { createHmac } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const TOKEN = "cd".repeat(32);
const mac = (msg: string) => createHmac("sha256", TOKEN).update(msg).digest("hex");
const tick = () => new Promise((r) => setTimeout(r, 0));

class FakeWS {
  static OPEN = 1;
  static all: FakeWS[] = [];
  readyState = 1;
  sent: Record<string, any>[] = [];
  onopen?: () => void;
  onmessage?: (e: { data: string }) => unknown;
  onclose?: (e: { code: number }) => void;
  constructor(public url: string) {
    FakeWS.all.push(this);
  }
  send(d: string) {
    this.sent.push(JSON.parse(d));
  }
  close() {
    this.readyState = 3;
    this.onclose?.({ code: 1005 });
  }
  async recv(m: unknown) {
    await this.onmessage?.({ data: JSON.stringify(m) });
    await tick();
  }
}

const runRemote = vi.fn((..._a: unknown[]) => new Promise<void>(() => {}));
vi.mock("../src/sw/remote", () => ({ detectRemote: vi.fn(async () => []), runRemote: (...a: unknown[]) => runRemote(...a) }));
vi.mock("../src/sw/capture", () => ({ captureRemote: vi.fn(async (url: string) => [{ url_pattern: `${url}/api` }]) }));

let session: Record<string, unknown>;
async function fresh() {
  vi.resetModules();
  FakeWS.all = [];
  session = {};
  vi.stubGlobal("WebSocket", FakeWS);
  vi.stubGlobal("chrome", {
    runtime: { getManifest: () => ({ version: "t" }) },
    storage: {
      local: { get: async () => ({ daemonToken: TOKEN }) },
      session: {
        get: async (k: string) => ({ [k]: session[k] }),
        set: async (o: Record<string, unknown>) => void Object.assign(session, o),
        remove: async (k: string) => void delete session[k],
      },
    },
  });
  const b = await import("../src/sw/bridge");
  await b.connectBridge();
  return { b, ws: FakeWS.all[0] };
}

describe("bridge handshake", () => {
  beforeEach(() => void runRemote.mockClear()); // a function returned from a hook would run as its teardown
  afterAll(() => void vi.unstubAllGlobals());

  it("answers the challenge with a mac, ignores commands before a valid welcome, rejects a bad one for good", async () => {
    const { b, ws } = await fresh();
    await ws.recv({ type: "challenge", nonce: "n1" });
    expect(ws.sent).toEqual([{ type: "hello", mac: mac("ext|n1"), instance: "chrome", version: "t" }]);
    expect(JSON.stringify(ws.sent)).not.toContain(TOKEN);
    await ws.recv({ type: "run", runId: "r", job: {} });
    expect(runRemote).not.toHaveBeenCalled();
    await ws.recv({ type: "welcome", instanceId: "i", mac: "f".repeat(64) });
    expect(b.bridgeStatus()).toBe("unauthorized");
    expect(ws.readyState).toBe(3);
    // a restarted worker remembers the rejection (session storage) and does not retry
    await b.connectBridge();
    vi.resetModules();
    const b2 = await import("../src/sw/bridge");
    await b2.connectBridge();
    expect(FakeWS.all.length).toBe(1);
    expect(b2.bridgeStatus()).toBe("unauthorized");
    // a new token clears it
    await b2.reconnectBridge();
    await tick();
    expect(FakeWS.all.length).toBe(2);
  });

  it("after a valid welcome: runs jobs, refuses duplicate run ids and more than 3 at once, drops junk", async () => {
    const { b, ws } = await fresh();
    await ws.recv({ type: "challenge", nonce: "n2" });
    await ws.recv({ type: "welcome", instanceId: "i", mac: mac("daemon|n2") });
    expect(b.bridgeStatus()).toBe("connected");
    await ws.onmessage?.({ data: "not json" });
    await ws.recv(null);
    await ws.recv({ type: "bogus" });
    for (const id of ["a", "a", "b", "c", "d"]) await ws.recv({ type: "run", runId: id, job: {} });
    expect(runRemote).toHaveBeenCalledTimes(3);
    expect(ws.sent.filter((m) => m.type === "done")).toEqual([
      { type: "done", runId: "a", status: "failed", error: "duplicate run id" },
      { type: "done", runId: "d", status: "failed", error: "busy: too many concurrent runs" },
    ]);
  });

  it("answers capture requests with a reply", async () => {
    const { ws } = await fresh();
    await ws.recv({ type: "challenge", nonce: "n3" });
    await ws.recv({ type: "welcome", instanceId: "i", mac: mac("daemon|n3") });
    await ws.recv({ type: "capture", reqId: "q1", url: "https://a.test", actions: [] });
    expect(ws.sent.at(-1)).toEqual({ type: "reply", reqId: "q1", ok: true, result: [{ url_pattern: "https://a.test/api" }] });
  });
});
