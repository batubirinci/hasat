import { DEFAULT_PORT, type Recipe } from "@scraper61/shared";

/** True once the bridge has verified the daemon (mutual HMAC): only then does the panel send it the token over HTTP. */
export const daemonConnected = (): Promise<boolean> =>
  chrome.runtime.sendMessage({ type: "bridgeStatus" }).then(
    (r: { status?: string } | undefined) => r?.status === "connected",
    () => false,
  );

/** Calls a daemon tool over its local HTTP API (extension pages are exempt from CORS through the host permission). */
export async function daemonCall<T = unknown>(tool: string, args: object = {}): Promise<T> {
  if (!(await daemonConnected())) throw new Error("Not connected to the daemon — pair it in the DAEMON tab.");
  const { daemonToken, daemonPort } = await chrome.storage.local.get(["daemonToken", "daemonPort"]);
  const r = await fetch(`http://127.0.0.1:${Number(daemonPort) || DEFAULT_PORT}/api/${tool}`, {
    method: "POST",
    headers: { authorization: `Bearer ${daemonToken}`, "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  const body = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
  return body;
}

/** "Save as recipe" without a daemon: a .recipe.json download (import it in RECIPES later). */
export function downloadRecipe(r: Recipe): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(r, null, 2)], { type: "application/json" }));
  a.download = `${r.name.replace(/[^\w.-]+/g, "_") || "recipe"}.recipe.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
