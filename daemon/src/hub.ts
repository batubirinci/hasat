import { randomUUID } from "node:crypto";
import type { Candidate, Instance, RemoteJob, RemoteStatus, Row, ToDaemon, ToExtension } from "@hasat/shared";

/** The subset of a ws WebSocket the hub needs (lets tests use a fake). */
export type Sock = { send(data: string): void; close(code?: number, reason?: string): void; on(event: string, cb: (...args: any[]) => void): unknown };
export type RunEvent =
  | { type: "rows"; startIdx: number; rows: Row[] }
  | { type: "progress"; done: number; total?: number; message?: string }
  | { type: "done"; status: RemoteStatus; error?: string };
export type HubConn = { id: string; kind: Instance; sock: Sock; runs: Set<string> };
type WithoutReqId<T> = T extends unknown ? Omit<T, "reqId"> : never;
/** A request to an extension (detect, capture, cookies); the hub adds the reqId. */
export type Req = WithoutReqId<Extract<ToExtension, { reqId: string }>>;

export function createHub() {
  const conns = new Map<string, HubConn>();
  const pending = new Map<string, { conn: string; resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  const listeners = new Map<string, (e: RunEvent) => void>();
  const waiters: { kind: Instance; resolve: (c: HubConn) => void }[] = [];
  const send = (c: HubConn, m: ToExtension) => c.sock.send(JSON.stringify(m));
  const pick = (kind: Instance) => [...conns.values()].find((c) => c.kind === kind);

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
      listeners.get(runId)?.(event as RunEvent);
      if (m.type === "done") {
        conn.runs.delete(runId);
        listeners.delete(runId);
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
      const conn: HubConn = { id: randomUUID(), kind, sock, runs: new Set() };
      conns.set(conn.id, conn);
      sock.on("message", (raw: unknown) => onMessage(conn, raw));
      sock.on("close", () => {
        conns.delete(conn.id);
        for (const [id, p] of pending)
          if (p.conn === conn.id) {
            clearTimeout(p.timer);
            pending.delete(id);
            p.reject(new Error("browser extension disconnected"));
          }
        for (const runId of conn.runs) {
          listeners.get(runId)?.({ type: "done", status: "failed", error: "browser extension disconnected" });
          listeners.delete(runId);
        }
        conn.runs.clear();
      });
      send(conn, { type: "welcome", instanceId: conn.id, mac });
      for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i].kind === kind) waiters.splice(i, 1)[0].resolve(conn);
      return conn;
    },
    list: () => [...conns.values()].map((c) => ({ id: c.id, kind: c.kind, runs: c.runs.size })),
    pick,
    busy: (kind: Instance) => [...conns.values()].some((c) => c.kind === kind && c.runs.size > 0),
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
    detect: (conn: HubConn, url: string, respectRobots?: false, timeoutMs = 60000) => request<Candidate[]>(conn, { type: "detect", url, ...(respectRobots === false ? { respectRobots } : {}) }, timeoutMs),
    run(conn: HubConn, runId: string, job: RemoteJob, on: (e: RunEvent) => void) {
      conn.runs.add(runId);
      listeners.set(runId, on);
      send(conn, { type: "run", runId, job });
    },
    cancel(runId: string) {
      for (const c of conns.values()) if (c.runs.has(runId)) send(c, { type: "cancel", runId });
    },
  };
}
export type Hub = ReturnType<typeof createHub>;
