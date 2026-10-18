import { findList } from "../core/detect";
import type { PickKind } from "../messages";

export const clickableOf = (el: Element): Element => el.closest("a,button,[role=button],input[type=button],input[type=submit]") ?? el;

const LABEL: Record<PickKind, string> = {
  list: "scraper61 · click one item of the list · Esc to cancel",
  button: "scraper61 · click the Next / Load more button · Esc to cancel",
  field: "scraper61 · click a field to extract · Esc to cancel",
};

/** Highlights what a click would select; returns a stop() that removes all listeners and the overlay. */
export function startPick(kind: PickKind, onPick: (el: Element) => void, onCancel: () => void): () => void {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647";
  const shadow = host.attachShadow({ mode: "open" });
  const label = document.createElement("div");
  label.style.cssText = "position:fixed;left:12px;bottom:12px;background:#0b0f14;color:#22d3a6;font:600 13px system-ui;padding:8px 12px;border-radius:8px";
  label.textContent = LABEL[kind];
  shadow.append(label);
  document.documentElement.append(host);

  const boxes: HTMLDivElement[] = [];
  const draw = (els: Element[]) => {
    const list = els.slice(0, 300);
    while (boxes.length < list.length) {
      const b = document.createElement("div");
      b.style.cssText = "position:fixed;border:2px solid #22d3a6;background:rgba(34,211,166,.12);border-radius:4px;pointer-events:none";
      shadow.append(b);
      boxes.push(b);
    }
    boxes.forEach((b, i) => {
      const el = list[i];
      if (!el) return void (b.style.display = "none");
      const r = el.getBoundingClientRect();
      Object.assign(b.style, { display: "block", left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    });
  };
  const targets = (el: Element): Element[] => (kind === "list" ? findList(el)?.items ?? [el] : kind === "button" ? [clickableOf(el)] : [el]);

  // composedPath()[0] sees through open shadow roots, where e.target is retargeted to the host
  const targetOf = (e: Event): Element | null => {
    const t = e.composedPath()[0] ?? e.target;
    return t instanceof Element ? t : null;
  };
  let raf = 0;
  let hovered: Element | null = null;
  const onMove = (e: MouseEvent) => {
    hovered = targetOf(e);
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
    const t = targetOf(e);
    if (!t) return;
    const el = kind === "button" ? clickableOf(t) : t;
    stop();
    onPick(el);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    stop();
    onCancel();
  };
  const opts = { capture: true } as const;
  const BLOCKED = ["mousedown", "mouseup", "pointerdown", "pointerup", "touchstart"] as const;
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
