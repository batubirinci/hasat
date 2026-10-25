/// <reference types="node" />
import { createHmac } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// robots.txt is its own test (robotsfetch.test.ts): here every page is allowed, without a network fetch
vi.mock("../src/sw/robots", () => ({
  assertRobots: async () => {},
  robotsCheck: async () => ({ allowed: true }),
  respectsRobots: async (j?: boolean) => j ?? true,
  politeOptions: async (o: unknown) => o,
}));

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

  it("a run that is cancelled ends cancelled with no error text, whatever it threw on the way out (an aborted robots.txt check)", async () => {
    const { ws } = await fresh();
    await ws.recv({ type: "challenge", nonce: "n4" });
    await ws.recv({ type: "welcome", instanceId: "i", mac: mac("daemon|n4") });
    runRemote.mockImplementationOnce((...a: unknown[]) => new Promise<void>((_, no) => (a[3] as AbortSignal).addEventListener("abort", () => no(new DOMException("This operation was aborted", "AbortError")))));
    await ws.recv({ type: "run", runId: "x", job: {} });
    await ws.recv({ type: "cancel", runId: "x" });
    const done = ws.sent.filter((m) => m.type === "done" && m.runId === "x");
    expect(done).toEqual([{ type: "done", runId: "x", status: "cancelled" }]);
    expect("error" in done[0]).toBe(false);
    // a failure of a run that was not cancelled keeps its error
    runRemote.mockImplementationOnce(async () => {
      throw new Error("boom");
    });
    await ws.recv({ type: "run", runId: "y", job: {} });
    expect(ws.sent.filter((m) => m.type === "done" && m.runId === "y")).toEqual([{ type: "done", runId: "y", status: "failed", error: "boom" }]);
  });

  it("a run's end carries what the run left for the daemon (a list's later rare leaves) in its done message", async () => {
    const { ws } = await fresh();
    await ws.recv({ type: "challenge", nonce: "n5" });
    await ws.recv({ type: "welcome", instanceId: "i", mac: mac("daemon|n5") });
    const rareLater = [{ name: "badge", css: "span.sale", items: 3 }];
    runRemote.mockImplementationOnce(async () => ({ rareLater }) as never);
    await ws.recv({ type: "run", runId: "z", job: {} });
    expect(ws.sent.filter((m) => m.type === "done" && m.runId === "z")).toEqual([{ type: "done", runId: "z", status: "completed", rareLater }]);
    runRemote.mockImplementationOnce(async () => undefined as never);
    await ws.recv({ type: "run", runId: "w", job: {} });
    expect(ws.sent.filter((m) => m.type === "done" && m.runId === "w")).toEqual([{ type: "done", runId: "w", status: "completed" }]);
  });

  it("a run that fails part way still sends what it left (grown columns, later rare leaves) with its failed done", async () => {
    const { ws } = await fresh();
    await ws.recv({ type: "challenge", nonce: "n6" });
    await ws.recv({ type: "welcome", instanceId: "i", mac: mac("daemon|n6") });
    const runEnd = { grown: ["badge"], rareLater: [{ name: "note", css: "span.note", items: 3, of: 50 }] };
    runRemote.mockImplementationOnce(async () => {
      throw Object.assign(new Error("page load timeout after 30 s"), { runEnd });
    });
    await ws.recv({ type: "run", runId: "p", job: {} });
    expect(ws.sent.filter((m) => m.type === "done" && m.runId === "p")).toEqual([{ type: "done", runId: "p", status: "failed", error: "page load timeout after 30 s", ...runEnd }]);
  });

  it("answers capture requests with a reply", async () => {
    const { ws } = await fresh();
    await ws.recv({ type: "challenge", nonce: "n3" });
    await ws.recv({ type: "welcome", instanceId: "i", mac: mac("daemon|n3") });
    await ws.recv({ type: "capture", reqId: "q1", url: "https://a.test", actions: [] });
    expect(ws.sent.at(-1)).toEqual({ type: "reply", reqId: "q1", ok: true, result: [{ url_pattern: "https://a.test/api" }] });
  });
});

describe("native pairing", () => {
  const NEW = "ef".repeat(32);
  let local: Record<string, unknown>;
  let native: ReturnType<typeof vi.fn>;
  async function boot(stored: Record<string, unknown>, answer: () => Promise<unknown>) {
    vi.resetModules();
    FakeWS.all = [];
    session = {};
    local = { ...stored };
    native = vi.fn(answer);
    vi.stubGlobal("WebSocket", FakeWS);
    vi.stubGlobal("chrome", {
      runtime: { getManifest: () => ({ version: "t" }), sendNativeMessage: native, getURL: (p: string) => `chrome-extension://ext/${p}` },
      storage: {
        local: {
          get: async (ks: string[]) => Object.fromEntries(ks.map((k) => [k, local[k]])),
          set: async (o: Record<string, unknown>) => void Object.assign(local, o),
        },
        session: {
          get: async (k: string) => ({ [k]: session[k] }),
          set: async (o: Record<string, unknown>) => void Object.assign(session, o),
          remove: async (k: string) => void delete session[k],
        },
      },
    });
    const b = await import("../src/sw/bridge");
    await b.connectBridge();
    await tick();
    return b;
  }
  afterAll(() => void vi.unstubAllGlobals());

  it("unpaired: asks the host once per worker start and stores its token and port", async () => {
    const b = await boot({}, async () => ({ token: NEW, port: 17878 }));
    expect(native).toHaveBeenCalledWith("io.hasat.daemon", { type: "pair" });
    expect(local).toMatchObject({ daemonToken: NEW, daemonPort: 17878 });
    delete local.daemonToken;
    await b.connectBridge(); // an alarm tick / storage change in the same worker: no second host start
    expect(native).toHaveBeenCalledTimes(1);
    expect(FakeWS.all.length).toBe(0); // connecting is left to the storage change
  });

  it("no host installed: stays unpaired, does not throw", async () => {
    const b = await boot({}, async () => Promise.reject(new Error("Specified native messaging host not found.")));
    expect(b.bridgeStatus()).toBe("unpaired");
    expect(await b.pairNative()).toBe(false);
    expect(local.daemonToken).toBeUndefined();
  });

  it("the headless instance never asks the host", async () => {
    const b = await boot({ instance: "headless" }, async () => ({ token: NEW, port: 7878 }));
    expect(await b.pairNative()).toBe(false);
    expect(native).not.toHaveBeenCalled();
  });

  it("after the user unpaired, a worker start does not pair again by itself; the button does", async () => {
    const b = await boot({ autoPairOff: true }, async () => ({ token: NEW, port: 7878 }));
    expect(native).not.toHaveBeenCalled();
    expect(await b.pairNative(true)).toBe(true);
    expect(local.daemonToken).toBe(NEW);
  });

  it("an Unpair while an automatic pairing is in flight wins; the button still pairs", async () => {
    let answer: (v: unknown) => void = () => {};
    const b = await boot({}, () => new Promise((r) => (answer = r)));
    expect(native).toHaveBeenCalledTimes(1);
    local.autoPairOff = true; // the Unpair button
    answer({ token: NEW, port: 7878 });
    await tick();
    expect(local.daemonToken).toBeUndefined();
    const explicit = b.pairNative(true);
    await tick();
    answer({ token: NEW, port: 7878 });
    expect(await explicit).toBe(true);
    expect(local.daemonToken).toBe(NEW);
  });

  it("Pair automatically: only from our pages (side panel, masa tab), never a content script; it clears a stale rejection", async () => {
    const b = await boot({ daemonToken: TOKEN }, async () => ({ token: TOKEN, port: 7878 }));
    FakeWS.all[0].onclose?.({ code: 4401 });
    await tick();
    expect(b.bridgeStatus()).toBe("unauthorized");
    native.mockClear();
    const refused = [
      { tab: { id: 1 }, url: "https://evil.test/", origin: "https://evil.test" }, // a content script
      { tab: { id: 1 }, url: "https://evil.test/#chrome-extension://ext/", origin: "https://evil.test" },
      { url: "chrome-extension://other/masa.html", origin: "chrome-extension://other" },
      { url: "chrome-extension://ext/masa.html", origin: "https://evil.test" },
      {},
    ];
    for (const sender of refused) expect(await b.pairFromPage(sender as chrome.runtime.MessageSender), JSON.stringify(sender)).toBe(false);
    expect(native).not.toHaveBeenCalled();
    expect(await b.pairFromPage({ url: "chrome-extension://ext/sidepanel.html", origin: "chrome-extension://ext" })).toBe(true);
    await tick();
    expect(b.bridgeStatus()).toBe("connecting");
    expect(FakeWS.all.length).toBe(2);
    // the masa is an extension page in a tab
    expect(await b.pairFromPage({ tab: { id: 2 } as chrome.tabs.Tab, url: "chrome-extension://ext/masa.html#/connections", origin: "chrome-extension://ext" })).toBe(true);
  });

  it("ignores a malformed answer", async () => {
    for (const bad of [{ token: "XYZ", port: 7878 }, { token: NEW, port: 0 }, { token: NEW, port: "7878" }, null, { error: "unknown caller" }]) {
      const b = await boot({}, async () => bad);
      expect(await b.pairNative()).toBe(false);
      expect(local.daemonToken).toBeUndefined();
    }
  });

  it("a rejected token: takes a rotated one from the host, stays unauthorized when the host has the same", async () => {
    const b = await boot({ daemonToken: TOKEN }, async () => ({ token: NEW, port: 7878 }));
    const ws = FakeWS.all[0];
    ws.onclose?.({ code: 4401 });
    await tick();
    expect(b.bridgeStatus()).toBe("unauthorized");
    expect(local.daemonToken).toBe(NEW);

    const b2 = await boot({ daemonToken: TOKEN }, async () => ({ token: TOKEN, port: 7878 }));
    const set = vi.spyOn(chrome.storage.local, "set");
    FakeWS.all[0].onclose?.({ code: 4401 });
    await tick();
    expect(native).toHaveBeenCalledTimes(1);
    expect(set).not.toHaveBeenCalled();
    expect(b2.bridgeStatus()).toBe("unauthorized");
  });
});
