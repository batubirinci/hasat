import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots = new Set<Root>();
// every test starts with nothing mounted: no component of an earlier test keeps polling or subscribing
afterEach(() => {
  act(() => roots.forEach((r) => r.unmount()));
  roots.clear();
});

/** Renders into a fresh container with react-dom (no testing library); returns it and an unmount. */
export function render(ui: ReactElement): { el: HTMLElement; unmount: () => void; rerender: (ui: ReactElement) => void } {
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  roots.add(root);
  act(() => root.render(ui));
  return {
    el,
    rerender: (next) => act(() => root.render(next)),
    unmount: () => {
      act(() => root.unmount());
      roots.delete(root);
      el.remove();
    },
  };
}

export const click = (el: Element | null | undefined) => act(() => void (el as HTMLElement).click());
export const key = (el: Element | null | undefined, k: string) => act(() => void el!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));
export const byText = (root: ParentNode, sel: string, text: string) => [...root.querySelectorAll(sel)].find((e) => e.textContent?.trim() === text);
