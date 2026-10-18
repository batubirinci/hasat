import { DEFAULT_PORT, type ToDaemon, type ToExtension } from "@scraper61/shared";
import { detectRemote, runRemote } from "./remote";

export type BridgeStatus = "unpaired" | "connecting" | "connected" | "unauthorized";

let ws: WebSocket | null = null;
let status: BridgeStatus = "unpaired";
let backoff = 1000;
const runs = new Map<string, AbortController>();
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const bridgeStatus = (): BridgeStatus => status;

/** Connects to the local daemon if paired; safe to call repeatedly (alarm, startup, storage change). */
export async function connectBridge(): Promise<void> {
  if (ws) return;
  const { daemonToken, daemonPort, instance } = await chrome.storage.local.get(["daemonToken", "daemonPort", "instance"]);
  if (typeof daemonToken !== "string" || !daemonToken) {
    status = "unpaired";
    return;
  }
  if (ws) return; // a concurrent call connected while we awaited storage
  status = "connecting";
  const sock = new WebSocket(`ws://127.0.0.1:${Number(daemonPort) || DEFAULT_PORT}/ext`);
  ws = sock;
  const out = (m: ToDaemon) => {
    if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify(m));
  };
  let ping: ReturnType<typeof setInterval> | undefined;
  sock.onopen = () => {
    out({ type: "hello", token: daemonToken, instance: instance === "headless" ? "headless" : "chrome", version: chrome.runtime.getManifest().version });
    ping = setInterval(() => out({ type: "ping" }), 20000); // WebSocket traffic keeps the MV3 worker alive (Chrome 116+)
  };
  sock.onmessage = (e) => void handle(JSON.parse(String(e.data)) as ToExtension, out);
  sock.onclose = (e) => {
    clearInterval(ping);
    if (ws === sock) ws = null;
    for (const ac of runs.values()) ac.abort();
    runs.clear();
    if (e.code === 4401) {
      status = "unauthorized"; // wrong token: wait until a new one is saved
      return;
    }
    status = "connecting";
    setTimeout(() => void connectBridge(), backoff);
    backoff = Math.min(backoff * 2, 30000);
  };
}

/** Token or port changed: drop the socket and connect again (onclose schedules the reconnect). */
export function reconnectBridge(): void {
  backoff = 1000;
  if (ws) ws.close();
  else void connectBridge();
}

async function handle(m: ToExtension, out: (m: ToDaemon) => void): Promise<void> {
  if (m.type === "welcome") {
    status = "connected";
    backoff = 1000;
  } else if (m.type === "cancel") runs.get(m.runId)?.abort();
  else if (m.type === "detect") {
    try {
      out({ type: "reply", reqId: m.reqId, ok: true, result: await detectRemote(m.url) });
    } catch (e) {
      out({ type: "reply", reqId: m.reqId, ok: false, error: errorText(e) });
    }
  } else if (m.type === "run") {
    const ac = new AbortController();
    runs.set(m.runId, ac);
    try {
      await runRemote(m.runId, m.job, out, ac.signal);
      out({ type: "done", runId: m.runId, status: ac.signal.aborted ? "cancelled" : "completed" });
    } catch (e) {
      out({ type: "done", runId: m.runId, status: ac.signal.aborted ? "cancelled" : "failed", error: errorText(e) });
    } finally {
      runs.delete(m.runId);
    }
  }
}
