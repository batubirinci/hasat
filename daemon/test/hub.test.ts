import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { createHub, type RunEvent } from "../src/hub";

class FakeSock extends EventEmitter {
  sent: { type: string; [k: string]: unknown }[] = [];
  send(d: string) {
    this.sent.push(JSON.parse(d));
  }
  close() {
    this.emit("close");
  }
  reply(m: unknown) {
    this.emit("message", Buffer.from(JSON.stringify(m)));
  }
}
const job = { mode: "list", url: "https://a.test", candidate: 0, pagination: { method: "none" }, options: { concurrency: 1, delayMs: 0, jitterPct: 0, timeoutMs: 1000 } } as const;

describe("hub", () => {
  it("welcomes a connection and answers pings", () => {
    const hub = createHub();
    const s = new FakeSock();
    const c = hub.attach(s, "headless", "m");
    expect(s.sent[0]).toEqual({ type: "welcome", instanceId: c.id, mac: "m" });
    s.reply({ type: "ping" });
    expect(s.sent[1]).toEqual({ type: "pong" });
    expect(hub.pick("headless")).toBe(c);
    expect(hub.pick("chrome")).toBeUndefined();
  });

  it("resolves detect from the matching reply and rejects on disconnect", async () => {
    const hub = createHub();
    const s = new FakeSock();
    const c = hub.attach(s, "chrome", "m");
    const p = hub.detect(c, "https://a.test");
    const req = s.sent.find((m) => m.type === "detect")!;
    s.reply({ type: "reply", reqId: req.reqId, ok: true, result: [{ index: 0, count: 3, fields: ["a"], sample: [] }] });
    await expect(p).resolves.toEqual([{ index: 0, count: 3, fields: ["a"], sample: [] }]);
    const p2 = hub.detect(c, "https://b.test");
    s.close();
    await expect(p2).rejects.toThrow(/disconnected/);
  });

  it("takes a reply only from the connection the request went to", async () => {
    const hub = createHub();
    const s1 = new FakeSock();
    const s2 = new FakeSock();
    const c1 = hub.attach(s1, "chrome", "m");
    hub.attach(s2, "headless", "m");
    const p = hub.detect(c1, "https://a.test");
    const req = s1.sent.find((m) => m.type === "detect")!;
    s2.reply({ type: "reply", reqId: req.reqId, ok: true, result: ["spoof"] });
    s1.reply({ type: "reply", reqId: req.reqId, ok: true, result: [] });
    await expect(p).resolves.toEqual([]);
  });

  it("routes run events only from the owning connection and fails runs on disconnect", () => {
    const hub = createHub();
    const owner = new FakeSock();
    const other = new FakeSock();
    const c = hub.attach(owner, "headless", "m");
    hub.attach(other, "chrome", "m");
    const got: RunEvent[] = [];
    hub.run(c, "r1", job, (e) => got.push(e));
    expect(owner.sent.at(-1)).toMatchObject({ type: "run", runId: "r1" });
    other.reply({ type: "rows", runId: "r1", startIdx: 0, rows: [{ x: "spoof" }] });
    owner.reply({ type: "rows", runId: "r1", startIdx: 0, rows: [{ x: "1" }] });
    owner.reply({ type: "progress", runId: "r1", done: 1 });
    expect(got).toEqual([{ type: "rows", startIdx: 0, rows: [{ x: "1" }] }, { type: "progress", done: 1 }]);
    expect(hub.busy("headless")).toBe(true);
    owner.close();
    expect(got.at(-1)).toEqual({ type: "done", status: "failed", error: "browser extension disconnected" });
    expect(hub.busy("headless")).toBe(false);
  });

  describe("a run past MAX_CONCURRENT_RUNS waits in a queue", () => {
    const setup = (n = 5) => {
      const hub = createHub();
      const s = new FakeSock();
      const c = hub.attach(s, "headless", "m");
      const got: Record<string, RunEvent[]> = {};
      const ids = Array.from({ length: n }, (_, i) => `r${i + 1}`);
      for (const id of ids) hub.run(c, id, job, (e) => (got[id] ??= []).push(e));
      const sent = () => s.sent.filter((m) => m.type === "run").map((m) => m.runId);
      const done = (runId: string) => s.reply({ type: "done", runId, status: "completed" });
      return { hub, s, c, got, sent, done };
    };
    const ahead = (n: number): RunEvent => ({ type: "progress", done: 0, message: `queued: ${n} run(s) ahead` });

    it("sends the first 3, tells the others how many runs are ahead, and starts the next as a slot frees", () => {
      const { got, sent, done, s } = setup();
      expect(sent()).toEqual(["r1", "r2", "r3"]);
      expect(got.r4).toEqual([ahead(3)]);
      expect(got.r5).toEqual([ahead(4)]);
      s.reply({ type: "done", runId: "r5", status: "failed" }); // the browser knows nothing of a queued run
      expect(got.r5).toEqual([ahead(4)]);
      done("r2");
      expect(sent()).toEqual(["r1", "r2", "r3", "r4"]);
      expect(got.r4.at(-1)).toEqual({ type: "progress", done: 0 }); // started: the queued message is gone
      expect(got.r5.at(-1)).toEqual(ahead(3));
      s.reply({ type: "rows", runId: "r4", startIdx: 0, rows: [{ x: "1" }] });
      expect(got.r4.at(-1)).toEqual({ type: "rows", startIdx: 0, rows: [{ x: "1" }] });
      done("r1");
      expect(sent().at(-1)).toBe("r5");
      done("r3");
      expect(sent()).toHaveLength(5);
    });

    it("frees the slot even when the listener of a done throws", () => {
      const hub = createHub();
      const s = new FakeSock();
      const c = hub.attach(s, "headless", "m");
      const ended: string[] = [];
      for (const id of ["r1", "r2", "r3"])
        hub.run(c, id, job, (e) => {
          if (e.type === "done") ended.push(id);
          throw new Error("db closed");
        });
      hub.run(c, "r4", job, (e) => e.type === "done" && ended.push("r4"));
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      s.reply({ type: "done", runId: "r1", status: "completed" });
      expect(s.sent.filter((m) => m.type === "run")).toHaveLength(4);
      expect(hub.busy("headless")).toBe(true);
      s.close(); // a closing connection ends every run, though the listener of the first one throws
      expect(ended).toEqual(expect.arrayContaining(["r1", "r2", "r3", "r4"]));
      expect(err).toHaveBeenCalled();
      err.mockRestore();
    });

    it("cancel of a queued run removes it: done cancelled, nothing sent to the browser, never started", () => {
      const { hub, got, sent, done, s } = setup();
      const before = s.sent.length;
      hub.cancel("r4");
      expect(got.r4.at(-1)).toEqual({ type: "done", status: "cancelled" });
      expect(s.sent).toHaveLength(before);
      expect(got.r5.at(-1)).toEqual(ahead(3)); // r5 moved up
      done("r1");
      expect(sent()).toEqual(["r1", "r2", "r3", "r5"]);
      hub.cancel("r2"); // a started run is cancelled by the browser, as before
      expect(s.sent.at(-1)).toEqual({ type: "cancel", runId: "r2" });
    });

    it("a closed connection fails its queued runs like its running ones", () => {
      vi.useFakeTimers();
      try {
        const { got, s } = setup();
        s.close();
        const failed: RunEvent = { type: "done", status: "failed", error: "browser extension disconnected" };
        for (const id of ["r1", "r3", "r4", "r5"]) expect(got[id].at(-1)).toEqual(failed);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it("a run queued for 10 minutes fails, naming the wait; a run started in time keeps no timer", () => {
      vi.useFakeTimers();
      try {
        const { got, sent, done, c, hub } = setup();
        vi.advanceTimersByTime(9 * 60_000);
        done("r1"); // r4 starts in time
        expect(sent().at(-1)).toBe("r4");
        vi.advanceTimersByTime(60_000 - 1);
        expect(got.r4.at(-1)).toEqual({ type: "progress", done: 0 });
        vi.advanceTimersByTime(1);
        expect(got.r4.at(-1)).toEqual({ type: "progress", done: 0 }); // started: no timer left
        expect(got.r5.at(-1)).toEqual({ type: "done", status: "failed", error: "queued for 10 minutes — the browser stayed busy" });
        done("r2");
        expect(sent()).toEqual(["r1", "r2", "r3", "r4"]); // r5 is gone, not started
        expect(c.queue).toEqual([]);
        expect(hub.busy("headless")).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("survives garbage frames and a throwing run listener", () => {
    const hub = createHub();
    const s = new FakeSock();
    const c = hub.attach(s, "headless", "m");
    hub.run(c, "r1", job, () => {
      throw new Error("db closed");
    });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const raw of ["null", "5", '"x"', "{}", '{"type":"reply"}', '{"type":"rows","runId":"r1","rows":null}']) s.emit("message", Buffer.from(raw));
    s.reply({ type: "rows", runId: "r1", startIdx: 0, rows: [] });
    s.reply({ type: "ping" });
    expect(s.sent.at(-1)).toEqual({ type: "pong" });
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("waitFor resolves when a browser attaches and times out otherwise", async () => {
    const hub = createHub();
    const p = hub.waitFor("headless", 1000);
    const c = hub.attach(new FakeSock(), "headless", "m");
    await expect(p).resolves.toBe(c);
    await expect(hub.waitFor("chrome", 20)).rejects.toThrow(/no chrome browser/);
  });

  it("request sends any request type, resolves its reply and times out", async () => {
    const hub = createHub();
    const s = new FakeSock();
    const c = hub.attach(s, "chrome", "m");
    const p = hub.request<{ ok: number }>(c, { type: "capture", url: "https://a.test", actions: [{ type: "scroll" }] });
    const req = s.sent.find((m) => m.type === "capture")!;
    expect(req).toMatchObject({ url: "https://a.test", actions: [{ type: "scroll" }], reqId: expect.any(String) });
    s.reply({ type: "reply", reqId: req.reqId, ok: true, result: { ok: 1 } });
    await expect(p).resolves.toEqual({ ok: 1 });
    await expect(hub.request(c, { type: "capture", url: "https://a.test", actions: [] }, 10)).rejects.toThrow(/capture timed out/);
  });
});
