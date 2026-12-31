import { DEFAULT_PORT, MAX_CONCURRENT_RUNS, NATIVE_HOST, type RunEnd, type ToDaemon, type ToExtension } from "@hasat/shared";
import { captureRemote } from "./capture";
import { askCookies } from "./cookies";
import { hmac } from "./hmac";
import { detectRemote, runRemote } from "./remote";

export type BridgeStatus = "unpaired" | "connecting" | "connected" | "unauthorized";

let ws: WebSocket | null = null;
let status: BridgeStatus = "unpaired";
let connectionEpoch:string|undefined;
/** Ephemeral UI invalidation witness only; not a token, DB identity or authentication input. */
export const bridgeEpoch=()=>status==="connected"?connectionEpoch:undefined;
let backoff = 1000;
const runs = new Map<string, AbortController>();
// session storage, not just `status`: the keep-alive alarm restarts the worker, which would otherwise retry a rejected token
const REJECTED = "bridgeUnauthorized";
function reject(): void {
  status = "unauthorized";
  void chrome.storage.session.set({ [REJECTED]: true }).catch(() => {});
  void pairNative(); // the token may have been rotated; a new one clears the rejection (storage change), the same one changes nothing
}
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const bridgeStatus = (): BridgeStatus => status;

let pairing: Promise<boolean> | null = null;
let triedNative = false;
/**
 * Asks the native host (`hasat install-native`) for the daemon's token and port and stores them when they differ;
 * the storage change reconnects. True when the host answered with a valid pairing. No host / any error → false.
 * `explicit` = the user's "Pair automatically" button; otherwise an Unpair (autoPairOff) made meanwhile wins.
 */
export const pairNative = (explicit = false): Promise<boolean> =>
  explicit ? askNative(true) : (pairing ??= askNative(false).finally(() => (pairing = null)));

/**
 * A message from one of our own pages — the side panel, or a masa tab (which has sender.tab too). Content scripts message
 * the worker as well; they carry the web page's URL and origin, never ours.
 */
export function fromOurPage(sender: chrome.runtime.MessageSender): boolean {
  const base = chrome.runtime.getURL("");
  return !!sender.url?.startsWith(base) && (sender.origin === undefined || `${sender.origin}/` === base);
}

/** "Pair automatically" (the masa's Bağlantılar): our pages only. Clears a stale rejection. */
export async function pairFromPage(sender: chrome.runtime.MessageSender): Promise<boolean> {
  if (!fromOurPage(sender)) return false;
  const ok = await pairNative(true);
  if (ok) await reconnectBridge(); // the same token as before changes no storage, so nothing else would retry it
  return ok;
}

async function askNative(explicit: boolean): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const { daemonToken, daemonPort, instance } = await chrome.storage.local.get(["daemonToken", "daemonPort", "instance"]);
    // paired by the daemon that launched it (pair.html). Belt and braces: headless Chromium could not reach the host anyway,
    // its --user-data-dir has no NativeMessagingHosts dir.
    if (instance === "headless") return false;
    const r = (await Promise.race([
      chrome.runtime.sendNativeMessage(NATIVE_HOST, { type: "pair" }),
      new Promise((_, no) => (timer = setTimeout(() => no(new Error("native host timeout")), 5000))),
    ])) as { token?: unknown; port?: unknown } | null;
    const { token, port } = r ?? {};
    if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return false;
    if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return false;
    if (token === daemonToken && port === (Number(daemonPort) || DEFAULT_PORT)) return true;
    if (!explicit && (await chrome.storage.local.get(["autoPairOff"])).autoPairOff) return false; // the user unpaired while the host answered
    await chrome.storage.local.set({ daemonToken: token, daemonPort: port });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Connects to the local daemon if paired; safe to call repeatedly (alarm, startup, storage change). */
export async function connectBridge(): Promise<void> {
  if (ws || status === "unauthorized") return;
  const [{ daemonToken, daemonPort, instance, autoPairOff }, rejected] = await Promise.all([
    chrome.storage.local.get(["daemonToken", "daemonPort", "instance", "autoPairOff"]),
    chrome.storage.session.get(REJECTED),
  ]);
  if (typeof daemonToken !== "string" || !daemonToken) {
    status = "unpaired";
    // once per worker start (not per alarm tick); a stored token reconnects through the storage change. autoPairOff = the user unpaired.
    // Headless never gets here usefully: pair.html stores its token, and its profile has no NativeMessagingHosts.
    if (!triedNative && !autoPairOff) {
      triedNative = true;
      void pairNative();
    }
    return;
  }
  if (rejected[REJECTED]) return void (status = "unauthorized");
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
    if (!m || typeof m !== "object") return;
    if (trusted) return void handle(m, out);
    if (m.type === "challenge" && !expected && typeof m.nonce === "string") {
      const [mac, daemonMac] = await Promise.all([hmac(daemonToken, `ext|${m.nonce}`), hmac(daemonToken, `daemon|${m.nonce}`)]);
      expected = daemonMac; // set before hello goes out, so the welcome can be checked synchronously
      out({ type: "hello", mac, instance: instance === "headless" ? "headless" : "chrome", version: chrome.runtime.getManifest().version });
    } else if (m.type === "welcome") {
      if (expected && m.mac === expected) {
        trusted = true;
        connectionEpoch=crypto.randomUUID();
        status = "connected";
        backoff = 1000;
      } else {
        reject(); // not our daemon (or a different token): never talk to it again until the token changes
        sock.close();
      }
    }
  };
  sock.onclose = (e) => {
    clearInterval(ping);
    if (ws === sock) ws = null;
    for (const ac of runs.values()) ac.abort();
    runs.clear();
    if (e.code === 4401 || status === "unauthorized") return reject(); // wrong token or untrusted daemon: wait until a new token is saved
    status = "connecting";
    setTimeout(() => void connectBridge(), backoff);
    backoff = Math.min(backoff * 2, 30000);
  };
}

/** Token or port changed: forget a rejection, drop the socket and connect again (onclose schedules the reconnect). */
export async function reconnectBridge(): Promise<void> {
  backoff = 1000;
  status = "connecting";
  await chrome.storage.session.remove(REJECTED).catch(() => {});
  if (ws) ws.close();
  else void connectBridge();
}

/** Answers a daemon request with its result or its error. */
async function reply(out: (m: ToDaemon) => void, reqId: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    out({ type: "reply", reqId, ok: true, result: await fn() });
  } catch (e) {
    out({ type: "reply", reqId, ok: false, error: errorText(e) });
  }
}

async function handle(m: ToExtension, out: (m: ToDaemon) => void): Promise<void> {
  if (m.type === "cancel") runs.get(m.runId)?.abort();
  else if (m.type === "detect") await reply(out, m.reqId, () => detectRemote(m.url, m.respectRobots ?? true, m.timeoutMs));
  else if (m.type === "capture") await reply(out, m.reqId, () => captureRemote(m.url, m.actions, undefined, m.respectRobots ?? true, m.timeoutMs));
  else if (m.type === "cookies") await reply(out, m.reqId, () => askCookies(m.url));
  else if (m.type === "run") {
    if (runs.has(m.runId)) return out({ type: "done", runId: m.runId, status: "failed", error: "duplicate run id" });
    if (runs.size >= MAX_CONCURRENT_RUNS) return out({ type: "done", runId: m.runId, status: "failed", error: "busy: too many concurrent runs" });
    const ac = new AbortController();
    runs.set(m.runId, ac);
    try {
      const end = await runRemote(m.runId, m.job, out, ac.signal);
      out({ type: "done", runId: m.runId, status: ac.signal.aborted ? "cancelled" : "completed", ...end });
    } catch (e) {
      const end = (e as { runEnd?: RunEnd } | null)?.runEnd; // a list run that failed part way: what it grew and left, for its partial rows
      out({ type: "done", runId: m.runId, status: ac.signal.aborted ? "cancelled" : "failed", ...(ac.signal.aborted ? {} : { error: errorText(e) }), ...end }); // a cancelled run says nothing of how it was cut off
    } finally {
      runs.delete(m.runId);
    }
  }
}
