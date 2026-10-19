import { NET_TAG } from "../core/nethook";

// ISOLATED world, registered next to nethook.js: forwards its records to the service worker, which keeps the capture tab's only.
const w = window as unknown as Record<string, boolean>;
if (!w.__scraper61relay) {
  w.__scraper61relay = true;
  addEventListener("message", (e: MessageEvent) => {
    const d = e.data as Record<string, unknown> | null;
    if (e.source !== window || !d || d[NET_TAG] !== true) return;
    void chrome.runtime.sendMessage({ type: "net", rec: { url: String(d.url), method: String(d.method), status: Number(d.status), body: d.body } }).catch(() => {});
  });
}
