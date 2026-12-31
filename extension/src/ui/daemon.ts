import {observeBridgeEpoch} from "../workspace-events";
import { useEffect, useState } from "react";
import { DEFAULT_PORT, type Recipe } from "@hasat/shared";
import type { BridgeStatus } from "../sw/bridge";
import { t } from "./i18n";
import { download } from "./shared";

const listeners = new Set<(s: BridgeStatus) => void>();
let timer: ReturnType<typeof setInterval> | undefined;
const poll = () =>
  chrome.runtime.sendMessage({ type: "bridgeStatus" }).then(
    (r: {status?:BridgeStatus;epoch?:string}|undefined)=>{if(r?.status==="connected")observeBridgeEpoch(r.epoch);listeners.forEach(f=>f(r?.status??"unpaired"));},
    () => listeners.forEach((f) => f("unpaired")),
  );

/**
 * The service worker's daemon bridge status, polled (it changes without an event a page could listen to) by one timer
 * shared by every component on the page; null until the first answer. A new subscriber asks at once.
 */
export function useBridgeStatus(): BridgeStatus | null {
  const [status, setStatus] = useState<BridgeStatus | null>(null);
  useEffect(() => {
    listeners.add(setStatus);
    timer ??= setInterval(poll, 1500);
    void poll();
    return () => {
      listeners.delete(setStatus);
      if (listeners.size) return;
      clearInterval(timer);
      timer = undefined;
    };
  }, []);
  return status;
}

/** True once the bridge has verified the daemon (mutual HMAC): only then does the panel send it the token over HTTP. */
export const daemonConnected = (): Promise<boolean> =>
  chrome.runtime.sendMessage({ type: "bridgeStatus" }).then(
    (r: { status?: string } | undefined) => r?.status === "connected",
    () => false,
  );

/** Calls a daemon tool over its local HTTP API (extension pages are exempt from CORS through the host permission). */
export async function daemonCall<T = unknown>(tool: string, args: object = {}, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  if (!(await daemonConnected())) throw new Error(t("err.noDaemon"));
  signal?.throwIfAborted();
  const { daemonToken, daemonPort } = await chrome.storage.local.get(["daemonToken", "daemonPort"]);
  signal?.throwIfAborted();
  const r = await fetch(`http://127.0.0.1:${Number(daemonPort) || DEFAULT_PORT}/api/${tool}`, {
    method: "POST",
    headers: { authorization: `Bearer ${daemonToken}`, "content-type": "application/json" },
    body: JSON.stringify(args),
    ...(signal ? { signal } : {}),
  });
  const body = (await r.json().catch(() => ({}))) as T & { error?: string };
  const stamp=r.headers?.get?.("X-Hasat-Workspace-Generation")??null;
  if (!r.ok) throw tagReply(new Error(body.error ?? `HTTP ${r.status}`),stamp);
  return tagReply(body,stamp);
}

/** "Save as recipe" without a daemon: a .recipe.json download (import it in Recipes later). */
export function downloadRecipe(r: Recipe): void {
  download(`${r.name.replace(/[^\w.-]+/g, "_") || "recipe"}.recipe.json`, JSON.stringify(r, null, 2), "application/json");
}

/** Out-of-band provenance, scoped to this response object. Never add fields to payloads,
 * serialize the binding into workspace files, or use it to authorize a request. */
const responsePeers=new WeakMap<object,string>();
function tagReply<T>(result:T,header:string|null):T{
 if(result!==null&&typeof result==="object"&&header)responsePeers.set(result,header);return result;
}
export function responsePeer(value:unknown){return value!==null&&typeof value==="object"?responsePeers.get(value):undefined;}
