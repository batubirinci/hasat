import { CAPTURE_WINDOW_MS, DEFAULT_DELAYS, leftBehind, type CaptureAction, type CaptureResult, type PageInfo, type RemoteJob, type RunEnd, type UnblockerPolicy } from "@hasat/shared";
import { apiEmptyReason, apiHints, apiRows, summarize, type NetRecord } from "../core/netapi";
import { sleep } from "../core/pool";
import type { Emit } from "../jobs";
import { paginate } from "./list";
import { cssSet, pagingFor } from "./paging";
import { assertHttp, closeTab, inject, navigateTo, openTab, send, waitLoaded } from "./tabs";
import { assertRobots, respectsRobots } from "./robots";
import { CHALLENGE_MS, clearBlockers, passChallenge, unblockerPolicy } from "./unblock";

type Gate = Awaited<ReturnType<typeof passChallenge>>;

const MAX_RECORDS = 200;
const PREFIX = "s61net-";
/** After the last load a capture always gets this long: the replay's own settle (the first requests land after load) and 5 s more, whatever the robots.txt check and the loads cost. */
export const MIN_SETTLE_MS = DEFAULT_DELAYS.pageLoadMs + 5000;
const CAPTURE_MS = CAPTURE_WINDOW_MS; // the actions stop this long after the call started: the daemon's request timeout adds the robots.txt probe and the page load (captureTimeoutMs)
const buffers = new Map<number, NetRecord[]>();
const AWS_WAF = /(?:^|\.)awswaf\.com$/; // the challenge's token calls (token.awswaf.com)
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
};

/** {type: "net"} from the relay: kept only for tabs under capture (other tabs on the same host are ignored). */
export function recordNet(tabId: number | undefined, rec: NetRecord): void {
  const b = tabId === undefined ? undefined : buffers.get(tabId);
  if (b && b.length < MAX_RECORDS) b.push(rec);
}

/** Worker startup: a capture the previous worker died in left its hook registered. */
export async function clearStaleCaptures(): Promise<void> {
  const ids = (await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id).filter((id) => id.startsWith(PREFIX));
  if (ids.length) await chrome.scripting.unregisterContentScripts({ ids });
}

/**
 * Opens url in a background tab with the fetch/XHR hook registered (MAIN world, document_start) for its host only while
 * fn runs; take() drains the JSON responses recorded so far. A redirect to another host hooks that host too and reloads once. A bot check
 * that passes by itself (AWS WAF's, Cloudflare's "Just a moment") is part of the load: on "handle" it gets what timeoutMs left, at most
 * CHALLENGE_MS (stopped with signal); what AWS WAF's challenge fetched (its token calls) is dropped once it passed.
 * ponytail: the registration covers every tab on that host for the duration (recordNet ignores the others); a per-tab hook
 * would need the "debugger" permission.
 */
export async function withCapture<T>(url: string, timeoutMs: number, policy: UnblockerPolicy, signal: AbortSignal | undefined, fn: (tabId: number, take: () => NetRecord[], gate: Gate) => Promise<T>): Promise<T> {
  assertHttp(url);
  const ids: string[] = [];
  const hook = async (u: URL) => {
    const id = `${PREFIX}${crypto.randomUUID()}`;
    const matches = [`${u.protocol}//${u.hostname}/*`]; // no port in a match pattern: it covers every port
    await chrome.scripting.registerContentScripts([
      { id: `${id}-main`, js: ["nethook.js"], matches, runAt: "document_start", world: "MAIN", persistAcrossSessions: false },
      { id: `${id}-relay`, js: ["netrelay.js"], matches, runAt: "document_start", persistAcrossSessions: false },
    ]);
    ids.push(`${id}-main`, `${id}-relay`);
  };
  const host = new URL(url).hostname;
  await hook(new URL(url));
  let tabId: number | undefined;
  try {
    tabId = await openTab("about:blank"); // the buffer exists before the page's first request
    const t = tabId;
    buffers.set(t, []);
    const end = Date.now() + timeoutMs;
    await navigateTo(t, url, timeoutMs);
    const final = (await chrome.tabs.get(t)).url ?? url;
    if (/^https?:/.test(final) && new URL(final).hostname !== host) {
      await hook(new URL(final)); // the page's requests ran unhooked on the redirect target
      buffers.set(t, []);
      await chrome.tabs.reload(t);
      await waitLoaded(t, timeoutMs, final);
    }
    await inject(t);
    const gate = await passChallenge(t, Math.min(CHALLENGE_MS, end - Date.now()), policy, signal);
    if (gate.waitedMs) buffers.set(t, (buffers.get(t) ?? []).filter((r) => !AWS_WAF.test(hostOf(r.url))));
    return await fn(t, () => buffers.get(t)?.splice(0) ?? [], gate);
  } finally {
    if (tabId !== undefined) {
      buffers.delete(tabId);
      await closeTab(tabId);
    }
    await chrome.scripting.unregisterContentScripts({ ids }).catch(() => {});
  }
}

/**
 * capture_api: load the page, replay the actions, summarise the JSON endpoints it called. The actions are capped at budgetMs from the start of
 * the call (the robots.txt check and the page loads count in it) but never end sooner than minSettleMs after the last load: past that the
 * remaining actions are dropped and what was recorded so far is summarised, and the answer says window_cut.
 */
export async function captureRemote(url: string, actions: CaptureAction[], budgetMs = CAPTURE_MS, respectRobots = true, timeoutMs?: number, minSettleMs = MIN_SETTLE_MS): Promise<CaptureResult> {
  assertHttp(url);
  const end = Date.now() + budgetMs; // from the start of the call: the robots.txt check and the page load use the budget up, they are not given on top
  await assertRobots(url, respectRobots);
  // capture_api has no unblocker of its own: the extension's settings say whether a bot check is waited for
  return withCapture(url, timeoutMs ?? Math.min(30000, budgetMs), await unblockerPolicy(), undefined, async (tabId, take, gate) => {
    // the window ends with the budget, but not before the floor after this (the last) load: a slow check and slow loads must not leave the page no time to be seen
    const stop = Math.max(end, Date.now() + minSettleMs);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeUp = new Promise<false>((r) => (timer = setTimeout(() => r(false), Math.max(0, stop - Date.now()))));
    const complete = await Promise.race([replay(tabId, actions, stop), timeUp]).finally(() => clearTimeout(timer));
    const page = await pageOf(tabId);
    const doc = await send<PageInfo>(tabId, { cmd: "pageInfo" }, 5000).catch(() => undefined); // how the document answered; none when it navigated away
    const captcha = gate.left && gate.left.category !== "waf_challenge" ? gate.left.category : undefined; // a captcha the policy left guarding it
    const wall = !!(await send<{ wall?: boolean }>(tabId, { cmd: "signInWall" }, 5000).catch(() => undefined))?.wall;
    const recs = take();
    // only a response that could be JSON counts as content left behind: a big image, font or video is not
    const big = recs.filter((r) => r.skipped === "too_large" && leftBehind(r)).sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0));
    return {
      endpoints: summarize([...recs, ...(await embeddedOf(tabId))], page),
      page_words: page?.text.match(/\p{L}+/gu)?.length ?? 0,
      skipped: { too_large: big.length, not_json: recs.filter((r) => r.skipped === "not_json").length, largest: big[0]?.url },
      public_api_hints: page ? apiHints(page.links, page.url || url) : [],
      ...(doc?.httpStatus ? { page_status: doc.httpStatus } : {}),
      ...(doc?.title ? { page_title: doc.title } : {}),
      ...(doc?.challenge ? { page_challenge: doc.challenge } : {}), // still AWS WAF's bot check after the wait: the verdict is page_blocked
      ...(captcha ? { page_captcha: captcha } : {}), // page_blocked too
      ...(wall ? { page_wall: true as const } : {}), // a sign-in wall: login_required when nothing else showed
      ...(complete ? {} : { window_cut: true as const }),
    };
  });
}

/** The page's embedded data (__NEXT_DATA__, RSC, JSON scripts, JSON-LD) as records; none when the page cannot answer. */
async function embeddedOf(tabId: number): Promise<NetRecord[]> {
  try {
    await inject(tabId); // a click may have navigated
    const recs = await send<NetRecord[]>(tabId, { cmd: "embedded" });
    return Array.isArray(recs) ? recs : []; // a content script from an older build does not know the command
  } catch {
    return [];
  }
}

/** The page as the user would see it after the actions: its URL (page_params), visible text (page_text_match) and links (public_api_hints). */
async function pageOf(tabId: number): Promise<{ url: string; text: string; links: string[] } | undefined> {
  try {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => ({ text: document.body?.innerText ?? "", links: [...document.querySelectorAll("a[href]")].map((a) => (a as HTMLAnchorElement).href).filter((h) => /doc|api|developer|reference|llms/i.test(h)).slice(0, 200) }), // footers hold the docs links: filter before capping
    });
    const res = (r?.result ?? {}) as { text?: string; links?: string[] };
    return { url: (await chrome.tabs.get(tabId)).url ?? "", text: String(res.text ?? ""), links: Array.isArray(res.links) ? res.links : [] };
  } catch {
    return undefined; // a page that navigated away or closed: the endpoints without page matching
  }
}

/** Runs the actions until `end`; whether every one of them ran. */
async function replay(tabId: number, actions: CaptureAction[], end: number): Promise<boolean> {
  await sleep(DEFAULT_DELAYS.pageLoadMs); // the first requests land after load
  for (const a of actions) {
    if (Date.now() >= end) return false; // the window ran out: the tab is closed already
    if (a.type === "wait") await sleep(Math.min(a.ms, 10000));
    else {
      await inject(tabId); // a click may have navigated
      if (a.type === "scroll") await send(tabId, { cmd: "scrollBottom" });
      else await send(tabId, { cmd: "click", target: cssSet(a.css) }).catch(() => {}); // a click that navigates drops the reply
    }
    await sleep(DEFAULT_DELAYS.contentLoadMs);
  }
  return true;
}

/** mode "api": the items of the page's JSON responses that match api.urlPattern, paged like a list (scroll / click / navigate). */
export async function runApi(job: Extract<RemoteJob, { mode: "api" }>, emit: Emit, signal: AbortSignal): Promise<RunEnd | undefined> {
  const policy = await unblockerPolicy(job.unblocker);
  assertHttp(job.url);
  const respect = await respectsRobots(job.respectRobots);
  await assertRobots(job.url, respect, signal);
  return withCapture(job.url, job.options.timeoutMs, policy, signal, async (tabId, take) => {
    await sleep(job.pagination.delays?.pageLoadMs ?? DEFAULT_DELAYS.pageLoadMs); // the first requests land after load
    const pagination = await pagingFor(tabId, job.pagination);
    const seen = new Set<string>(); // embedded data: a scroll re-reads the same document
    const earlier = new Set<string>(); // rows of earlier responses: an overlapping page, or a page that fetched the same thing twice, repeats them
    const all: NetRecord[] = []; // what the page answered, to say why a run made no rows
    let made = 0;
    const counting: Emit = { ...emit, rows: (rows, start) => ((made += rows.length), emit.rows(rows, start)) };
    const read = async () => {
      await clearBlockers(tabId, policy, signal);
      const recs = take();
      all.push(...recs.slice(0, Math.max(0, 200 - all.length)));
      if (job.api.urlPattern.startsWith("embedded:"))
        for (const r of await embeddedOf(tabId)) {
          const k = JSON.stringify(r.body);
          if (seen.has(k)) continue;
          seen.add(k);
          recs.push(r);
        }
      // a record is identified by all of it, but only against other responses: identical items inside one response are separate items
      return recs.flatMap((rec) => {
        const rows = apiRows([rec], job.api);
        const keys = rows.map((r) => JSON.stringify(r));
        const fresh = rows.filter((_, i) => !earlier.has(keys[i]));
        for (const k of keys) earlier.add(k);
        return fresh;
      });
    };
    const stop = await paginate(tabId, pagination, job.options, read, counting, signal, respect);
    if (!made && !signal.aborted) throw new Error(apiEmptyReason(all, job.api));
    return stop ? { stopReason: stop } : undefined;
  });
}
