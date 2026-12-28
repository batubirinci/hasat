import { findList } from "../core/detect";
import type { PickKind } from "../messages";

export const clickableOf = (el: Element): Element => el.closest("a,button,[role=button],input[type=button],input[type=submit]") ?? el;

type PickerLang = "tr" | "en";

const LABELS: Record<PickerLang, Record<PickKind, string>> = {
  en: {
    list: "Hasat · click one item of the list · Esc to cancel",
    button: "Hasat · click the Next / Load more button · Esc to cancel",
    field: "Hasat · click a field to extract · Esc to cancel",
  },
  tr: {
    list: "Hasat · listeden bir öğeye tıklayın · Esc iptal",
    button: "Hasat · Sonraki / Daha fazla düğmesine tıklayın · Esc iptal",
    field: "Hasat · çıkarılacak alana tıklayın · Esc iptal",
  },
};

function defaultPickerLang(): PickerLang {
  try {
    const ui = typeof chrome !== "undefined" ? chrome.i18n?.getUILanguage?.() : undefined;
    if (ui?.toLowerCase().startsWith("tr")) return "tr";
  } catch {
    // ignore outside extension context
  }
  return "en";
}

function listHoverLabel(lang: PickerLang, count: number): string {
  if (count < 2) return LABELS[lang].list;
  return lang === "tr" ? `Hasat · ${count} öğe bulundu · seçmek için tıklayın · Esc iptal` : `Hasat · ${count} items found · click to select · Esc to cancel`;
}

/** Highlights what a click would select; returns a stop() that removes all listeners and the overlay. */
export function startPick(kind: PickKind, onPick: (el: Element) => void, onCancel: () => void, lang: PickerLang = defaultPickerLang()): () => void {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647";
  const shadow = host.attachShadow({ mode: "open" });
  const label = document.createElement("div");
  label.style.cssText = "position:fixed;left:12px;bottom:12px;z-index:2;background:#0b0f14;color:#22d3a6;font:600 13px system-ui;padding:8px 12px;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.35)";
  label.textContent = LABELS[lang][kind];
  shadow.append(label);
  document.documentElement.append(host);

  const boxes: HTMLDivElement[] = [];
  const draw = (els: Element[]) => {
    const list = els.slice(0, 300);
    while (boxes.length < list.length) {
      const b = document.createElement("div");
      b.style.cssText = "position:fixed;z-index:1;border:2px solid #22d3a6;background:rgba(34,211,166,.12);border-radius:4px;pointer-events:none";
      shadow.append(b);
      boxes.push(b);
    }
    boxes.forEach((b, i) => {
      const el = list[i];
      if (!el) return void (b.style.display = "none");
      const r = el.getBoundingClientRect();
      Object.assign(b.style, { display: "block", left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    });
    if (kind === "list") label.textContent = listHoverLabel(lang, els.length);
  };
  // the inner node is only used to draw the highlight
  const targets = (inner: Element): Element[] => (kind === "list" ? findList(outerOf(inner))?.items ?? [inner] : kind === "button" ? [clickableOf(inner)] : [inner]);

  // composedPath()[0] sees through open shadow roots, where e.target is retargeted to the host
  const innerOf = (e: Event): Element | null => {
    const t = e.composedPath()[0] ?? e.target;
    return t instanceof Element ? t : null;
  };
  // detection and selectors only work in the light DOM: lift a node in a shadow tree to its outermost host
  const outerOf = (el: Element): Element => {
    for (let r = el.getRootNode(); r instanceof ShadowRoot; r = el.getRootNode()) el = r.host;
    return el;
  };
  let raf = 0;
  let hovered: Element | null = null;
  const onMove = (e: MouseEvent) => {
    hovered = innerOf(e);
    raf ||= requestAnimationFrame(() => {
      raf = 0;
      if (hovered) draw(targets(hovered));
    });
  };
  const block = (e: Event) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const onClick = (e: MouseEvent) => {
    block(e);
    const t = innerOf(e);
    if (!t) return;
    const o = outerOf(t);
    const el = kind === "button" ? clickableOf(o) : o;
    stop();
    onPick(el);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    stop();
    onCancel();
  };
  const opts = { capture: true } as const;
  const BLOCKED = ["mousedown", "mouseup", "pointerdown", "pointerup"] as const; // not touchstart: cancelling it suppresses the synthesized click
  addEventListener("mousemove", onMove, opts);
  for (const t of BLOCKED) addEventListener(t, block, { capture: true, passive: false });
  addEventListener("click", onClick, opts);
  addEventListener("keydown", onKey, opts);

  function stop() {
    cancelAnimationFrame(raf);
    removeEventListener("mousemove", onMove, opts);
    for (const t of BLOCKED) removeEventListener(t, block, opts);
    removeEventListener("click", onClick, opts);
    removeEventListener("keydown", onKey, opts);
    host.remove();
  }
  return stop;
}
