import { netRecord } from "../core/netapi";
import { NET_TAG } from "../core/nethook";

// ISOLATED world, registered next to nethook.js: forwards its records to the service worker, which keeps the capture tab's only.
const w = window as unknown as Record<string, boolean>;
if (!w.__scraper61relay) {
  w.__scraper61relay = true;
  addEventListener("message", (e: MessageEvent) => {
    const d = e.data as Record<string, unknown> | null;
    if (e.source !== window || !d || d[NET_TAG] !== true) return;
    const rec = netRecord(d); // the page can post look-alikes: JSON objects/arrays ≤ 1 MB only
    if (rec) void chrome.runtime.sendMessage({ type: "net", rec }).catch(() => {});
  });
}
