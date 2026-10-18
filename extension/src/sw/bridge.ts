import { DEFAULT_PORT, type ToDaemon, type ToExtension } from "@scraper61/shared";
import { hmac } from "./hmac";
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
  // mutual auth (protocol.ts): until the daemon proves it knows the token, nothing it sends is acted on
  let expected = ""; // the daemon's welcome mac for our nonce
  let trusted = false;
  sock.onopen = () => {
    ping = setInterval(() => out({ type: "ping" }), 20000); // WebSocket traffic keeps the MV3 worker alive (Chrome 116+)
  };
  sock.onmessage = async (e) => {
    let m: ToExtension;
    try {
      m = JSON.parse(String(e.data));
    } catch {
      return;
    }
    if (trusted) return void handle(m, out);
    if (m.type === "challenge" && !expected && typeof m.nonce === "string") {
      const [mac, daemonMac] = await Promise.all([hmac(daemonToken, `ext|${m.nonce}`), hmac(daemonToken, `daemon|${m.nonce}`)]);
      expected = daemonMac; // set before hello goes out, so the welcome can be checked synchronously
      out({ type: "hello", mac, instance: instance === "headless" ? "headless" : "chrome", version: chrome.runtime.getManifest().version });
    } else if (m.type === "welcome") {
      if (expected && m.mac === expected) {
        trusted = true;
        status = "connected";
        backoff = 1000;
      } else {
        status = "unauthorized"; // not our daemon (or a different token): never talk to it again until the token changes
        sock.close();
      }
    }
  };
  sock.onclose = (e) => {
    clearInterval(ping);
    if (ws === sock) ws = null;
    for (const ac of runs.values()) ac.abort();
    runs.clear();
    if (e.code === 4401 || status === "unauthorized") {
      status = "unauthorized"; // wrong token or untrusted daemon: wait until a new token is saved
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
  if (m.type === "cancel") runs.get(m.runId)?.abort();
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
