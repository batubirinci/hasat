import { DEFAULT_TEXT, type DetailsStep, type Row } from "@hasat/shared";
import { concreteList, detectLists, findNextButton } from "../core/autodetect";
import { findList } from "../core/detect";
import { pageContacts } from "../core/contacts";
import { norm } from "../core/dom";
import { extractList, extractRow } from "../core/extract";
import { autoFields, checkCss, fieldsForElement } from "../core/fields";
import { collectImages } from "../core/images";
import { mapsFeed, mapsPlace } from "../core/maps";
import { resolve, selectorSetFor } from "../core/selectors";
import { automaticExtract, pageMetadata, phones } from "../core/structured";
import { mainText } from "../core/text";
import { unblockPage } from "../core/unblock";
import { waitForContent } from "../core/wait";
import type { ContentMsg, PageFacts, PickCancelled, Picked, PickKind } from "../messages";
import { clickableOf, startPick } from "./picker";

declare global {
  interface Window {
    __hasat?: boolean;
  }
}

let current: { kind: PickKind; id: string; stop: () => void } | null = null;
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
    return { type: "picked", id, kind, selector: selectorSetFor(b, { button: true }), text: norm(b.textContent) };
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

async function extractPage(steps: DetailsStep[]): Promise<Row> {
  for (const s of steps) if (s.kind === "elements") checkCss(s.fields); // fail fast, before waiting for the page
  await waitForContent(document, 8000, 400, 2);
  const row: Row = {};
  for (const s of steps) {
    if (s.kind === "elements") Object.assign(row, extractRow(document, s.fields));
    else if (s.kind === "text") Object.assign(row, mainText(document, s.options));
    else if (s.action === "json_ld") Object.assign(row, automaticExtract(document));
    else if (s.action === "page_metadata") Object.assign(row, pageMetadata(document));
    else if (s.action === "google_maps") Object.assign(row, mapsPlace(document));
    else Object.assign(row, phones(document));
  }
  return row;
}

async function handle(m: ContentMsg): Promise<unknown> {
  switch (m.cmd) {
    case "pick": {
      const { kind, id } = m;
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
        ),
      };
      return { ok: true };
    }
    case "cancelPick":
      cancelCurrent();
      return { ok: true };
    case "extractList":
      if (m.list.fields !== "auto") checkCss(m.list.fields);
      return { rows: extractList(document, m.list) };
    case "scrollBottom":
      window.scrollTo(0, document.documentElement.scrollHeight);
      // background tabs don't render, so the browser never fires "scroll"; sites that listen for it need a nudge
      window.dispatchEvent(new Event("scroll"));
      document.dispatchEvent(new Event("scroll"));
      return { ok: true };
    case "click": {
      const el = resolve(document, m.target, { strict: true });
      if (!(el instanceof HTMLElement) || isDisabled(el)) return { ok: false };
      el.scrollIntoView({ block: "center" });
      el.click();
      return { ok: true };
    }
    case "detectLists":
      await waitForContent(document, 8000, 400, 2);
      return { lists: detectLists(document) };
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
      return { row: await extractPage(m.steps) };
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
    case "probe": {
      // the page as it is now (no waiting): the panel gives the whole probe 3 s
      const [best] = detectLists(document, 1);
      const container = best ? resolve(document, best.list.container) : null;
      const facts: PageFacts = {
        // ponytail: theme-asset markers only; a headless (Hydrogen) store without them is not suggested — the Shopify tool still works
        shopify: !!document.querySelector('link[href*="cdn.shopify.com"],script[src*="cdn.shopify.com"],meta[name="shopify-digital-wallet"],meta[name="shopify-checkout-api-token"]'),
        list: best ? { count: best.count, next: !!findNextButton(document, container) } : null,
        words: Number(mainText(document, { ...DEFAULT_TEXT, includeMetadata: false }).word_count),
      };
      return facts;
    }
  }
}

// executeScript re-injects this file before every command; register the listener once per page
if (!window.__hasat) {
  window.__hasat = true;
  chrome.runtime.onMessage.addListener((m: ContentMsg, _sender, reply) => {
    handle(m).then(reply, (e: unknown) => reply({ error: e instanceof Error ? e.message : String(e) }));
    return true;
  });
}
