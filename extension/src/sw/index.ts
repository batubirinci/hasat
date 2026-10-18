import { getRows, listTables, updateTable } from "../db";
import type { Job, JobResult } from "../jobs";
import { runJob } from "./job";

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

// A freshly started worker cannot own a live job: anything still "running" was orphaned when the old worker died.
listTables()
  .then((ts) =>
    Promise.all(
      ts
        .filter((t) => t.status === "running")
        .map(async (t) => {
          const rows = await getRows(t.id!);
          const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
          await updateTable(t.id!, { status: rows.length ? "partial" : "failed", rowCount: rows.length, columns });
        }),
    ),
  )
  .catch(() => {});

const running = new Map<number, { ac: AbortController; tabId?: number }>();
const busyTabs = new Set<number>(); // reserved synchronously so two quick starts on one tab can't both pass
const failed = (error: string): JobResult => ({ finished: true, tableId: 0, status: "failed", count: 0, ms: 0, error });

chrome.runtime.onMessage.addListener((m: { type?: string; tableId?: number }, _sender, reply) => {
  if (m?.type !== "cancelJob") return;
  running.get(m.tableId ?? -1)?.ac.abort();
  reply({ ok: true });
});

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
      const tabId = m.start.kind === "list" ? m.start.tabId : undefined;
      if (tabId !== undefined && busyTabs.has(tabId)) return post(failed("This tab already has a running extraction. Stop it or wait for it to finish."));
      if (tabId !== undefined) busyTabs.add(tabId);
      let id = -1;
      runJob(m.start, post, ac.signal, (t) => running.set((id = t), { ac, tabId }))
        .then(post, (e: unknown) => post(failed(String(e))))
        .finally(() => {
          running.delete(id);
          if (tabId !== undefined) busyTabs.delete(tabId);
        });
    }
  });
});
