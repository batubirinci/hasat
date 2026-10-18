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

  const onMove = (e: MouseEvent) => {
    if (e.target instanceof Element) draw(targets(e.target));
  };
  const block = (e: Event) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const onClick = (e: MouseEvent) => {
    block(e);
    if (!(e.target instanceof Element)) return;
    const el = kind === "button" ? clickableOf(e.target) : e.target;
    stop();
    onPick(el);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    stop();
    onCancel();
  };
  const opts = { capture: true } as const;
  addEventListener("mousemove", onMove, opts);
  addEventListener("mousedown", block, opts);
  addEventListener("mouseup", block, opts);
  addEventListener("click", onClick, opts);
  addEventListener("keydown", onKey, opts);

  function stop() {
    removeEventListener("mousemove", onMove, opts);
    removeEventListener("mousedown", block, opts);
    removeEventListener("mouseup", block, opts);
    removeEventListener("click", onClick, opts);
    removeEventListener("keydown", onKey, opts);
    host.remove();
  }
  return stop;
}
