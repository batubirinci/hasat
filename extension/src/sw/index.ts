import { columnsOf } from "../core/arrange";
import { getRows, listTables, updateTable } from "../db";
import type { Job, JobResult } from "../jobs";
import type { NetRecord } from "../core/netapi";
import { bridgeEpoch,bridgeStatus, connectBridge, fromOurPage,pairFromPage, reconnectBridge } from "./bridge";
import { clearStaleCaptures, recordNet } from "./capture";
import { cookieAnswer } from "./cookies";
import { runJob } from "./job";
import { closeOrphanTabs } from "./tabs";

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
// the daemon token and the solver key stay out of content scripts' reach (none of them reads chrome.storage)
void Promise.resolve()
  .then(() => chrome.storage.local.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" }))
  .catch(() => {});

// Daemon bridge: connect now, retry on an alarm (timers die with the worker), reconnect when the token changes.
// The 30-s alarm (Chrome 120+) also wakes the worker, so it exists only while paired.
const ALARM = "scraper61-bridge"; // the pre-Hasat name, kept: Chrome may keep an alarm across an update, and a renamed one would leave it firing
const syncAlarm = () =>
  chrome.storage.local
    .get("daemonToken")
    .then(async ({ daemonToken }) => {
      if (daemonToken) await chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
      else await chrome.alarms.clear(ALARM);
    })
    .catch(() => {});
void connectBridge();
void syncAlarm();
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === ALARM) void connectBridge();
});
chrome.storage.onChanged.addListener((c, area) => {
  if (area !== "local") return;
  if (c.daemonToken) void syncAlarm();
  if (c.daemonToken || c.daemonPort) void reconnectBridge();
});

// Background tabs and network hooks of runs the previous worker was killed in the middle of.
closeOrphanTabs().catch(() => {});
clearStaleCaptures().catch(() => {});

// A freshly started worker cannot own a live job: anything still "running" was orphaned when the old worker died.
listTables()
  .then((ts) =>
    Promise.all(
      ts
        .filter((t) => t.status === "running")
        .map(async (t) => {
          const rows = await getRows(t.id!);
          const columns = columnsOf(rows);
          await updateTable(t.id!, { status: rows.length ? "partial" : "failed", rowCount: rows.length, columns });
        }),
    ),
  )
  .catch(() => {});

const running = new Map<number, { ac: AbortController; tabId?: number }>();
const busyTabs = new Set<number>(); // reserved synchronously so two quick starts on one tab can't both pass
const failed = (error: string): JobResult => ({ finished: true, tableId: 0, status: "failed", count: 0, ms: 0, error });

chrome.runtime.onMessage.addListener((m: { type?: string; tableId?: number; rec?: NetRecord; id?: string; allow?: boolean }, sender, reply) => {
  if (m?.type === "net" && m.rec) return void recordNet(sender.tab?.id, m.rec);
  // only the confirmation window may answer (content scripts message the worker too)
  if (m?.type === "cookieAnswer") return void (sender.url?.startsWith(chrome.runtime.getURL("confirm.html")) && cookieAnswer(String(m.id), m.allow === true));
  if (m?.type === "bridgeStatus") return void reply({ status: bridgeStatus(), ...(fromOurPage(sender)?{epoch:bridgeEpoch()}:{}) });
  if (m?.type === "pairNative") {
    void pairFromPage(sender).then((ok) => reply({ ok }));
    return true; // the reply comes later
  }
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
      const tabId = m.start.kind === "details" ? undefined : m.start.tabId; // the user's tab (list, maps): one run at a time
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
