/**
 * Chromium treats an https → http redirect as an error page ("Frame with ID 0 is showing error page") and drops the page.
 * Following the chain here and opening the http URL avoids that. Default on; HASAT_INSECURE_REDIRECT=0 (or false, or off) leaves the https URL to the browser.
 */

export type OpenTarget = { url: string; note?: "insecure_redirect" };

const notes = new Map<number, "insecure_redirect">();

export const insecureRedirectEnabled = () => {
  const v = typeof process !== "undefined" ? process.env.HASAT_INSECURE_REDIRECT : undefined;
  return v !== "0" && v !== "false" && v !== "off";
};

export const tabNote = (id: number) => notes.get(id);

export const setTabNote = (id: number, note: "insecure_redirect" | undefined) => {
  if (note) notes.set(id, note);
  else notes.delete(id);
};

/** Redirect hops of url (manual, so a downgrade is visible), at most 5. A hop that fails to fetch ends the chain at the last URL. */
export async function redirectChain(url: string, signal?: AbortSignal): Promise<{ final: string; hops: { status: number; to: string }[] }> {
  const hops: { status: number; to: string }[] = [];
  let current = url;
  for (let i = 0; i < 5; i++) {
    let res: Response;
    const limit = AbortSignal.timeout(2_000); // a host that does not answer must not hold the navigation
    try {
      res = await fetch(current, { redirect: "manual", credentials: "omit", signal: signal ? AbortSignal.any([signal, limit]) : limit });
    } catch {
      break;
    }
    if (res.status < 300 || res.status >= 400) break;
    const loc = res.headers.get("location");
    if (!loc) break;
    let next: string;
    try {
      next = new URL(loc, current).href;
    } catch {
      break;
    }
    hops.push({ status: res.status, to: next });
    current = next;
  }
  return { final: current, hops };
}

const proto = (u: string) => {
  try {
    return new URL(u).protocol;
  } catch {
    return "";
  }
};

/** The URL to open: the http address when the chain downgrades https to http and following is on; the URL as asked otherwise. */
export async function urlToOpen(url: string, signal?: AbortSignal): Promise<OpenTarget> {
  if (!insecureRedirectEnabled() || proto(url) !== "https:") return { url };
  const chain = await redirectChain(url, signal);
  let from = url;
  let downgraded = false;
  for (const h of chain.hops) {
    if (proto(from) === "https:" && proto(h.to) === "http:") downgraded = true;
    from = h.to;
  }
  if (!downgraded) return { url };
  // the end of the chain when it stayed on http; otherwise the first http URL, which the browser may follow onward
  const firstHttp = chain.hops.find((h) => proto(h.to) === "http:");
  return { url: proto(chain.final) === "http:" ? chain.final : (firstHttp?.to ?? url), note: "insecure_redirect" };
}

type TabUpdate = { url?: string; pendingUrl?: string };
type Updated = { addListener(l: (id: number, change: TabUpdate, tab: TabUpdate) => void): void; removeListener(l: (id: number, change: TabUpdate, tab: TabUpdate) => void): void };
const watches = new Map<number, { http?: string; stop: () => void }>();

/**
 * Chrome's fetch hides Location on a cross-origin redirect (an opaque response), so the probe above sees nothing.
 * While the tab loads, remember an http URL it was sent to: that is the downgrade, and the caller opens it.
 */
export function watchDowngrade(tabId: number, startUrl: string): void {
  const onUpdated = (chrome.tabs as { onUpdated?: Updated }).onUpdated;
  if (!onUpdated || !insecureRedirectEnabled() || proto(startUrl) !== "https:" || tabNote(tabId)) return;
  const listener = (id: number, change: TabUpdate, tab: TabUpdate) => {
    if (id !== tabId) return;
    const http = [change?.pendingUrl, change?.url, tab?.pendingUrl, tab?.url].find((u) => typeof u === "string" && proto(u) === "http:");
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

const probes = new Map<number, { ac: AbortController; pending: Promise<OpenTarget> }>();

/** Look up the redirect chain without holding the navigation: the page opens at once, and a downgrade found in time is applied after the load. */
export function startProbe(tabId: number, url: string): void {
  probes.get(tabId)?.ac.abort();
  const ac = new AbortController();
  probes.set(tabId, { ac, pending: urlToOpen(url, ac.signal).catch(() => ({ url })) });
}

/**
 * The probe's answer when it already has one. A fetch still waiting is aborted: the page has loaded (or failed) and is not held for it.
 * One turn first, so a probe that resolved while the page loaded is visible.
 */
export async function probeResult(tabId: number): Promise<OpenTarget | undefined> {
  const p = probes.get(tabId);
  if (!p) return;
  await Promise.resolve();
  const result = await Promise.race([p.pending, Promise.resolve(undefined)]);
  probes.delete(tabId);
  if (!result) p.ac.abort();
  return result;
}

/**
 * Why a tab showed an error page ("Frame with ID 0 is showing error page"): the redirect, the HTTP status, or the DNS/TLS error.
 * An https → http redirect is named so the next step does not say to retry.
 */
export async function frameCause(url: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(url, { redirect: "manual", credentials: "omit", signal: AbortSignal.timeout(4_000) });
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (/ENOTFOUND|getaddrinfo|EAI_/i.test(m)) return `${url}: DNS lookup failed (${m})`;
    if (/cert|TLS|SSL|UNABLE_TO_VERIFY/i.test(m)) return `${url}: TLS error (${m})`;
    return `${url}: ${m}`;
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
  if (res.status >= 400) return `${url}: HTTP ${res.status}`;
  if (res.status === 0 || res.type === "opaqueredirect") return `${url} redirected and the browser hid where (often https to http)`;
  return `${url}: the browser showed an error page`;
}

export function stopProbe(tabId: number): void {
  const p = probes.get(tabId);
  probes.delete(tabId);
  p?.ac.abort();
}
