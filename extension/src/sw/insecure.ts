/**
 * Chromium treats an https → http redirect as an error page ("Frame with ID 0 is showing error page") and drops the page.
 * The tab's own updates show the http URL it was sent to, and that URL is opened. A fetch cannot find it: in Chrome a
 * redirect: "manual" answer is opaque (status 0, no Location), same-origin or not.
 */

const notes = new Map<number, "insecure_redirect">();

export const tabNote = (id: number) => notes.get(id);

export const setTabNote = (id: number, note: "insecure_redirect" | undefined) => {
  if (note) notes.set(id, note);
  else notes.delete(id);
};

const proto = (u: string) => {
  try {
    return new URL(u).protocol;
  } catch {
    return "";
  }
};

type TabUpdate = { url?: string; pendingUrl?: string };
type Updated = { addListener(l: (id: number, change: TabUpdate, tab: TabUpdate) => void): void; removeListener(l: (id: number, change: TabUpdate, tab: TabUpdate) => void): void };
const watches = new Map<number, { http?: string; stop: () => void }>();

/**
 * While the tab loads startUrl, remember an http URL it was sent to: that is the downgrade, and the caller opens it. from = the page the
 * tab showed before (a lane's last one): Chrome reports it as tab.url until the new page commits, so it is never taken for the target.
 * One watch per tab: a crawl navigates the same tab page after page.
 */
export function watchDowngrade(tabId: number, startUrl: string, from?: string): void {
  watches.get(tabId)?.stop();
  watches.delete(tabId);
  const onUpdated = (chrome.tabs as { onUpdated?: Updated }).onUpdated;
  if (!onUpdated || proto(startUrl) !== "https:") return;
  const listener = (id: number, change: TabUpdate, tab: TabUpdate) => {
    if (id !== tabId) return;
    const http = [change?.pendingUrl, change?.url, tab?.pendingUrl, tab?.url].find((u) => typeof u === "string" && u !== from && proto(u) === "http:");
    const w = watches.get(tabId);
    if (http && w) w.http = http;
  };
  onUpdated.addListener(listener);
  watches.set(tabId, { stop: () => onUpdated.removeListener(listener) });
}

/** The http URL the tab was redirected to, if the watch saw one. Stops the watch. */
export function takeDowngrade(tabId: number): string | undefined {
  const w = watches.get(tabId);
  w?.stop();
  watches.delete(tabId);
  return w?.http;
}

/**
 * Why a tab showed an error page ("Frame with ID 0 is showing error page"): the redirect, the HTTP status, or what a fetch of it met.
 * An https → http redirect is named so the next step does not say to retry. Chrome's fetch names no cause: a DNS or TLS error, a
 * refused or dropped connection are all "Failed to fetch" (a 4 s wait that ran out: "signal timed out").
 */
export async function frameCause(url: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(url, { redirect: "manual", credentials: "omit", signal: AbortSignal.timeout(4_000) });
  } catch (e) {
    return `${url}: ${e instanceof Error ? e.message : String(e)}`;
  }
  const loc = res.headers.get("location");
  if (res.status >= 300 && res.status < 400 && loc) {
    let next = loc;
    try {
      next = new URL(loc, url).href;
    } catch {
      /* keep the header */
    }
    if (proto(url) === "https:" && proto(next) === "http:") return `${url} redirected to ${next} (https to http); Chromium will not show that page`;
    return `${url} redirected (${res.status}) to ${next}`;
  }
  // the status leads, so the code and next step go by it; then the URL: the tab's page may not be the row's or run's (a later page, a redirect's target)
  if (res.status >= 400) return `HTTP ${res.status}: ${url}`;
  // Chrome hides every redirect's target from a fetch: followed once, an error status where it led is said as above (an empty 404 behind a
  // trailing-slash redirect); a dead host or a loop (that fetch fails too), or a page there that answers, stays hidden
  if (res.status === 0 || res.type === "opaqueredirect") {
    const to = await fetch(url, { credentials: "omit", signal: AbortSignal.timeout(4_000) }).catch(() => undefined);
    return to && to.status >= 400 ? `HTTP ${to.status}: ${to.url || url}` : `${url} redirected and the browser hid where`;
  }
  return `${url}: the browser showed an error page`;
}
