import type { Job, JobResult } from "../jobs";
import { runJob } from "./job";

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

// The run continues if the panel closes; results land in IndexedDB either way.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "job") return;
  const ac = new AbortController();
  let open = true;
  port.onDisconnect.addListener(() => (open = false));
  const post = (m: unknown) => {
    if (open) port.postMessage(m);
  };
  port.onMessage.addListener((m: { start?: Job; cancel?: boolean }) => {
    if (m.cancel) ac.abort();
    else if (m.start) {
      runJob(m.start, post, ac.signal).then(post, (e: unknown) =>
        post({ finished: true, tableId: 0, status: "failed", count: 0, ms: 0, error: String(e) } satisfies JobResult),
      );
    }
  });
});
