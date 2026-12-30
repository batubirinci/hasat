import type { DetailsStep, PageInfo, Row } from "@hasat/shared";
import { concreteList, findNextButton, pageLists } from "../core/autodetect";
import { findList } from "../core/detect";
import { pageContacts } from "../core/contacts";
import { norm } from "../core/dom";
import { columnKinds, extractRow, readList } from "../core/extract";
import { autoFields, checkCss, fieldsForElement } from "../core/fields";
import { embeddedHint, embeddedRecords } from "../core/embedded";
import { collectImages } from "../core/images";
import { mapsFeed, mapsPlace } from "../core/maps";
import { resolve, selectorSetFor } from "../core/selectors";
import { addColumns, automaticExtract, pageMetadata, phones } from "../core/structured";
import { PENDING_EVENT } from "../core/nethook";
import { mainTextPage } from "../core/text";
import { isDestructiveElement, runPreActions } from "../core/preactions";
import { signInWall, unblockPage, wafPage } from "../core/unblock";
import { waitForContent } from "../core/wait";
import type { ContentMsg, PickCancelled, Picked, PickKind } from "../messages";
import { clickableOf, startPick } from "./picker";
import { sniffPlainXml } from "./pageinfo";
import { probePage } from "./probe";

declare global {
  interface Window {
    __hasat?: boolean;
  }
}

let current: { kind: PickKind; id: string; stop: () => void } | null = null;
// requests in flight in the page (countPending, MAIN world) and when that last changed: an infinite list still loading
let pending = 0;
let pendingAt = Date.now();
const isDisabled = (el: Element) => !!el.closest('[disabled],[aria-disabled="true"],.disabled');
const notify = (m: Picked | PickCancelled) => void chrome.runtime.sendMessage(m).catch(() => {});

function cancelCurrent() {
  if (!current) return;
  const { kind, id, stop } = current;
  current = null;
  stop();
  notify({ type: "picked", id, kind, cancelled: true });
}

function picked(kind: PickKind, id: string, el: Element): Picked | PickCancelled {
  if (kind === "button") {
    const b = clickableOf(el);
    return { type: "picked", id, kind, selector: selectorSetFor(b, { button: true }), text: norm(b.textContent), destructive: isDestructiveElement(b) };
  }
  if (kind === "field") return { type: "picked", id, kind, fields: fieldsForElement(el) };
  const l = findList(el);
  if (!l) return { type: "picked", id, kind, cancelled: true, error: "No repeating list found here — click a different item." };
  const fields = autoFields(l.items);
  return {
    type: "picked",
    id,
    kind,
    list: { container: selectorSetFor(l.container), item: l.item, fields },
    count: l.items.length,
    sample: l.items.slice(0, 3).map((i) => extractRow(i, fields)),
  };
}

async function extractPage(steps: DetailsStep[]): Promise<{ row: Row; pageWords?: number }> {
  for (const s of steps) if (s.kind === "elements") checkCss(s.fields, "details"); // fail fast, before waiting for the page
  await waitForContent(document, 8000, 400, 2);
  const row: Row = {};
  let pageWords: number | undefined;
  for (const s of steps) {
    // an empty value never replaces one that is not, and json_ld's own-property columns never replace a CSS field or an earlier column
    if (s.kind === "elements") addColumns(row, extractRow(document, s.fields));
    else if (s.kind === "text") {
      const t = mainTextPage(document, s.options);
      addColumns(row, t.row);
      pageWords = t.pageWords;
    } else if (s.action === "json_ld") addColumns(row, automaticExtract(document), true);
    else if (s.action === "page_metadata") addColumns(row, pageMetadata(document));
    else if (s.action === "google_maps") addColumns(row, mapsPlace(document));
    else addColumns(row, phones(document));
  }
  return { row, pageWords };
}

/** The document's HTTP status (Chrome >= 109; absent for pages served from cache without one) and URL after redirects; challenge = it is AWS WAF's bot check. */
function pageInfo(): PageInfo {
  const nav = performance.getEntriesByType("navigation")[0] as (PerformanceNavigationTiming & { responseStatus?: number }) | undefined;
  const sniffed = sniffPlainXml(document);
  const httpStatus = nav?.responseStatus || undefined;
  return { httpStatus, finalUrl: location.href, contentType: document.contentType, ...(sniffed ? { sniffed } : {}), title: document.title, ...(wafPage(document, httpStatus) === "challenge" ? { challenge: "waf_challenge" as const } : {}), embedded: embeddedHint(document) };
}

async function handle(m: ContentMsg): Promise<unknown> {
  switch (m.cmd) {
    case "pick": {
      const { kind, id, lang } = m;
      cancelCurrent();
      current = {
        kind,
        id,
        stop: startPick(
          kind,
          (el) => {
            current = null;
            try {
              notify(picked(kind, id, el));
            } catch (e) {
              notify({ type: "picked", id, kind, cancelled: true, error: e instanceof Error ? e.message : String(e) });
            }
          },
          () => {
            current = null;
            notify({ type: "picked", id, kind, cancelled: true });
          },
          lang,
        ),
      };
      return { ok: true };
    }
    case "pickBestList": {
      const best = pageLists(document).lists[0];
      if (!best) return { error: "No repeating list found on this page." };
      return { type: "picked", id: "best", kind: "list", list: best.list, count: best.count, sample: best.sample };
    }
    case "cancelPick":
      cancelCurrent();
      return { ok: true };
    case "extractList":
      if (m.list.fields !== "auto") checkCss(m.list.fields);
      return readList(document, m.list, m.grow, m.withSource === true);
    case "listKinds":
      return { kinds: columnKinds(document, m.list) };
    case "scrollBottom": {
      // Incremental scroll triggers IntersectionObserver sentinels near the end of product grids (e.g. Trendyol)
      // that jumping straight to the footer can skip past.
      const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      const midY = Math.min(maxY, Math.max(window.scrollY + Math.round(window.innerHeight * 0.85), Math.round(maxY * 0.72)));
      if (midY > window.scrollY && midY < maxY) {
        window.scrollTo(0, midY);
        window.dispatchEvent(new Event("scroll"));
        document.dispatchEvent(new Event("scroll"));
        await new Promise((r) => setTimeout(r, 180));
      }
      window.scrollTo(0, document.documentElement.scrollHeight);
      // background tabs don't render, so the browser never fires "scroll"; sites that listen for it need a nudge
      window.dispatchEvent(new Event("scroll"));
      document.dispatchEvent(new Event("scroll"));
      return { ok: true };
    }
    case "netIdle":
      return { pending, idleMs: Date.now() - pendingAt };
    case "click": {
      const el = resolve(document, m.target, { strict: true });
      if (!(el instanceof HTMLElement) || isDisabled(el)) return { ok: false };
      el.scrollIntoView({ block: "center" });
      el.click();
      return { ok: true };
    }
    case "preActions":
      return runPreActions(document, m.actions);
    case "detectLists": {
      await waitForContent(document, 8000, 400, 2);
      return pageLists(document, m.item);
    }
    case "findNext": {
      let container: Element | null = null;
      try {
        container = m.container ? document.querySelector(m.container) : null;
      } catch {
        // bad selector: search the whole page
      }
      return { next: findNextButton(document, container) };
    }
    case "links":
      return { links: [...document.querySelectorAll("a[href]")].map((a) => (a as HTMLAnchorElement).href) };
    case "resolveList":
      await waitForContent(document, 8000, 400, 2);
      return { list: concreteList(document, m.list) };
    case "extractPage":
      return extractPage(m.steps);
    case "pageInfo":
      return pageInfo();
    case "embedded":
      return embeddedRecords(document);
    case "contacts":
      await waitForContent(document, 8000, 400, 2);
      return pageContacts(document, m.options);
    case "images":
      await waitForContent(document, 8000, 400, 2);
      return { images: await collectImages(document) };
    case "mapsFeed":
      await waitForContent(document, 8000, 400, 2); // the feed renders after load
      return mapsFeed(document);
    case "unblock":
      return unblockPage(document, m.policy);
    case "probe":
      return probePage(document); // the page as it is now; the panel gives the whole probe 3 s
    case "signInWall":
      return { wall: signInWall(document) };
  }
}

// executeScript re-injects this file before every command; register the listener once per page
if (!window.__hasat) {
  window.__hasat = true;
  addEventListener(PENDING_EVENT, (e) => {
    pending = Math.max(0, Number((e as CustomEvent).detail) || 0);
    pendingAt = Date.now();
  });
  chrome.runtime.onMessage.addListener((m: ContentMsg, _sender, reply) => {
    handle(m).then(reply, (e: unknown) => reply({ error: e instanceof Error ? e.message : String(e) }));
    return true;
  });
}
