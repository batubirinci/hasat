import { randomUUID } from "node:crypto";
import { MAX_CONCURRENT_RUNS, detectTimeoutMs, type DetectReply, type Instance, type RemoteJob, type RemoteStatus, type Row, type RunEnd, type ToDaemon, type ToExtension } from "@hasat/shared";

/** The subset of a ws WebSocket the hub needs (lets tests use a fake). */
export type Sock = { send(data: string): void; close(code?: number, reason?: string): void; on(event: string, cb: (...args: any[]) => void): unknown };
export type RunEvent =
  | { type: "rows"; startIdx: number; rows: Row[] }
  | { type: "progress"; done: number; total?: number; message?: string }
  | ({ type: "done"; status: RemoteStatus; error?: string } & RunEnd);
/** runs = the runs the browser has been sent (at most MAX_CONCURRENT_RUNS); queue = the ones waiting for a slot, oldest first. */
export type HubConn = { id: string; kind: Instance; sock: Sock; runs: Set<string>; queue: { runId: string; job: RemoteJob; timer: NodeJS.Timeout }[] };
type WithoutReqId<T> = T extends unknown ? Omit<T, "reqId"> : never;
/** A request to an extension (detect, capture, cookies); the hub adds the reqId. */
export type Req = WithoutReqId<Extract<ToExtension, { reqId: string }>>;

const QUEUE_TIMEOUT_MS = 10 * 60_000;
const DISCONNECTED = "browser extension disconnected";
const ahead = (n: number): RunEvent => ({ type: "progress", done: 0, message: `queued: ${n} run(s) ahead` });

export function createHub() {
  const conns = new Map<string, HubConn>();
  const pending = new Map<string, { conn: string; resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  const listeners = new Map<string, (e: RunEvent) => void>();
  const waiters: { kind: Instance; resolve: (c: HubConn) => void }[] = [];
  const send = (c: HubConn, m: ToExtension) => c.sock.send(JSON.stringify(m));
  const pick = (kind: Instance) => [...conns.values()].find((c) => c.kind === kind);
  /** Tells a listener (not always the run's: see run). A failing listener (store write) is logged, not thrown: the other runs of a closing connection must still end, the queue must still move, and a timer must not crash the daemon. */
  const notify = (on: ((e: RunEvent) => void) | undefined, runId: string, e: RunEvent) => {
    try {
      on?.(e);
    } catch (err) {
      console.error(`hasat: run ${runId} was not told of its ${e.type}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const end = (runId: string, e: Extract<RunEvent, { type: "done" }>) => {
    const on = listeners.get(runId);
    listeners.delete(runId);
    notify(on, runId, e);
  };
  const start = (conn: HubConn, runId: string, job: RemoteJob) => {
    conn.runs.add(runId);
    send(conn, { type: "run", runId, job });
  };
  /** Takes a run out of the queue (and its timer); false when it is not queued. */
  function unqueue(conn: HubConn, runId: string): boolean {
    const i = conn.queue.findIndex((q) => q.runId === runId);
    if (i >= 0) clearTimeout(conn.queue.splice(i, 1)[0].timer);
    return i >= 0;
  }
  /**
   * Starts queued runs while a slot is free; those still waiting hear how many runs are ahead of them. A run is started before
   * anyone is told: a listener that cancels from inside its notification (which pumps again) finds the slots and the queue as
   * they are, so the nested call cannot start more than the free slots hold. The loops re-read both each turn.
   */
  function pump(conn: HubConn) {
    while (conn.queue.length && conn.runs.size < MAX_CONCURRENT_RUNS) {
      const q = conn.queue.shift()!;
      clearTimeout(q.timer);
      start(conn, q.runId, q.job);
      notify(listeners.get(q.runId), q.runId, { type: "progress", done: 0 }); // no longer queued
    }
    for (let i = 0; i < conn.queue.length; i++) notify(listeners.get(conn.queue[i].runId), conn.queue[i].runId, ahead(conn.runs.size + i));
  }

  /** Never throws: a bad frame or a failing listener (store write) must not take the daemon down. */
  function onMessage(conn: HubConn, raw: unknown) {
    try {
      handle(conn, JSON.parse(String(raw)));
    } catch (e) {
      console.error(`hasat: dropped a message from the ${conn.kind} extension: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  function handle(conn: HubConn, m: ToDaemon) {
    if (!m || typeof m !== "object") return;
    if (m.type === "ping") return send(conn, { type: "pong" });
    if (m.type === "reply") {
      const p = pending.get(m.reqId);
      if (!p || p.conn !== conn.id) return; // only the connection the request went to may answer it
      pending.delete(m.reqId);
      clearTimeout(p.timer);
      if (m.ok) p.resolve(m.result);
      else p.reject(new Error(m.error ?? "extension error"));
      return;
    }
    if (m.type === "rows" || m.type === "progress" || m.type === "done") {
      if (!conn.runs.has(m.runId)) return; // only the connection that owns the run may report on it
      const { runId, ...event } = m;
      try {
        listeners.get(runId)?.(event as RunEvent);
      } finally {
        if (m.type === "done") {
          conn.runs.delete(runId);
          listeners.delete(runId);
          pump(conn); // a failing listener must not keep the slot
        }
      }
    }
  }

  /** Sends a request and resolves with the extension's reply; rejects on an error reply, a timeout or a disconnect. */
  function request<T>(conn: HubConn, m: Req, timeoutMs = 60000): Promise<T> {
    const reqId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(reqId);
        reject(new Error(`${m.type} timed out`));
      }, timeoutMs);
      pending.set(reqId, { conn: conn.id, resolve: resolve as (v: unknown) => void, reject, timer });
      send(conn, { ...m, reqId } as ToExtension);
    });
  }

  return {
    /** mac = the daemon's handshake proof, sent in the welcome. */
    attach(sock: Sock, kind: Instance, mac: string): HubConn {
      const conn: HubConn = { id: randomUUID(), kind, sock, runs: new Set(), queue: [] };
      conns.set(conn.id, conn);
      sock.on("message", (raw: unknown) => onMessage(conn, raw));
      sock.on("close", () => {
        conns.delete(conn.id);
        for (const [id, p] of pending)
          if (p.conn === conn.id) {
            clearTimeout(p.timer);
            pending.delete(id);
            p.reject(new Error(DISCONNECTED));
          }
        for (const runId of conn.runs) end(runId, { type: "done", status: "failed", error: DISCONNECTED });
        conn.runs.clear();
        for (const q of conn.queue.splice(0)) {
          clearTimeout(q.timer);
          end(q.runId, { type: "done", status: "failed", error: DISCONNECTED });
        }
      });
      send(conn, { type: "welcome", instanceId: conn.id, mac });
      for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i].kind === kind) waiters.splice(i, 1)[0].resolve(conn);
      return conn;
    },
    list: () => [...conns.values()].map((c) => ({ id: c.id, kind: c.kind, runs: c.runs.size, queued: c.queue.length })),
    pick,
    busy: (kind: Instance) => [...conns.values()].some((c) => c.kind === kind && c.runs.size > 0),
    /** A request still waiting for its browser's answer (detect_lists, capture_api, a session's cookies). */
    requesting: () => pending.size > 0,
    waitFor(kind: Instance, timeoutMs: number): Promise<HubConn> {
      const now = pick(kind);
      if (now) return Promise.resolve(now);
      return new Promise((resolve, reject) => {
        const w = {
          kind,
          resolve: (c: HubConn) => {
            clearTimeout(t);
            resolve(c);
          },
        };
        const t = setTimeout(() => {
          waiters.splice(waiters.indexOf(w), 1);
          reject(new Error(`no ${kind} browser connected within ${timeoutMs} ms`));
        }, timeoutMs);
        waiters.push(w);
      });
    },
    request,
    /** respectRobots false: the user takes responsibility (the extension follows robots.txt otherwise) */
    /** loadMs: the page load's timeout (the extension's default 30 s); the reply is waited for as long as the robots.txt probe, the load and the work can take (detectTimeoutMs) */
    detect: (conn: HubConn, url: string, respectRobots?: false, loadMs?: number) =>
      request<DetectReply>(conn, { type: "detect", url, ...(respectRobots === false ? { respectRobots } : {}), ...(loadMs ? { timeoutMs: loadMs } : {}) }, detectTimeoutMs(loadMs)),
    /** Starts the run, or queues it when the connection already has MAX_CONCURRENT_RUNS (the extension would refuse it as busy). */
    run(conn: HubConn, runId: string, job: RemoteJob, on: (e: RunEvent) => void) {
      if (!conns.has(conn.id)) return notify(on, runId, { type: "done", status: "failed", error: DISCONNECTED }); // closed: ws drops a send to it and the run would hang
      listeners.set(runId, on);
      if (conn.runs.size < MAX_CONCURRENT_RUNS) return start(conn, runId, job);
      const timer = setTimeout(() => {
        if (!unqueue(conn, runId)) return;
        end(runId, { type: "done", status: "failed", error: "queued for 10 minutes — the browser stayed busy" });
        pump(conn);
      }, QUEUE_TIMEOUT_MS);
      timer.unref();
      const n = conn.runs.size + conn.queue.length;
      conn.queue.push({ runId, job, timer });
      notify(on, runId, ahead(n)); // queued first: a listener that throws or cancels here finds the run where it is
    },
    /** A started run is cancelled by its browser (which then ends it); a queued one ends here, cancelled. */
    cancel(runId: string) {
      for (const c of conns.values()) {
        if (c.runs.has(runId)) send(c, { type: "cancel", runId });
        else if (unqueue(c, runId)) {
          end(runId, { type: "done", status: "cancelled" });
          pump(c);
        }
      }
    },
  };
}
export type Hub = ReturnType<typeof createHub>;
