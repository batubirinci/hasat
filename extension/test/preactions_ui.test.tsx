import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { PreAction } from "@hasat/shared";
import { setLang } from "../src/ui/i18n";
import { PreActionsCard } from "../src/ui/sidepanel/PreActionsCard";
import { click, render } from "./render";

function setInput(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const set = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  act(() => {
    set.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("WP1: PreActionsCard Side Panel UI", () => {
  it("adds up to 3 safe pre-actions and removes them cleanly", () => {
    setLang("tr");
    let current: PreAction[] = [];
    const onChange = vi.fn((next: PreAction[]) => {
      current = next;
    });

    const { el, rerender } = render(<PreActionsCard actions={current} onChange={onChange} />);

    const cssInput = el.querySelector<HTMLInputElement>("input[data-preaction-css]")!;
    const addBtn = el.querySelector<HTMLButtonElement>("button[data-preaction-add]")!;
    expect(cssInput).toBeTruthy();
    expect(addBtn).toBeTruthy();

    setInput(cssInput, "button.show-more");
    click(addBtn);
    expect(onChange).toHaveBeenLastCalledWith([{ kind: "click", css: "button.show-more" }]);

    // Rerender with 3 actions — add button should be disabled
    const three: PreAction[] = [
      { kind: "click", css: "button.show-more" },
      { kind: "wait_for", css: ".panel", timeoutMs: 3000 },
      { kind: "scroll_to", css: ".footer" },
    ];
    current = three;
    rerender(<PreActionsCard actions={current} onChange={onChange} />);
    expect(el.querySelector<HTMLButtonElement>("button[data-preaction-add]")!.disabled).toBe(true);

    // Remove the first action
    const removeButtons = el.querySelectorAll<HTMLButtonElement>("button[data-remove-preaction]");
    expect(removeButtons.length).toBe(3);
    click(removeButtons[0]);
    expect(onChange).toHaveBeenLastCalledWith(three.slice(1));
  });

  it("picks a safe element from the page and auto-fills its CSS selector", async () => {
    setLang("tr");
    let current: PreAction[] = [];
    const onChange = vi.fn((next: PreAction[]) => {
      current = next;
    });
    const pickFn = vi.fn(async () => ({
      type: "picked" as const,
      id: "p1",
      kind: "button" as const,
      selector: { candidates: [{ type: "css" as const, value: "button.tab-reviews" }], text: "Yorumlar" },
      text: "Yorumlar",
      destructive: false,
    }));

    const { el } = render(<PreActionsCard actions={current} onChange={onChange} pickElement={pickFn} />);
    const pickBtn = el.querySelector<HTMLButtonElement>("button[data-preaction-pick]")!;
    expect(pickBtn).toBeTruthy();

    await act(async () => {
      pickBtn.click();
    });

    const cssInput = el.querySelector<HTMLInputElement>("input[data-preaction-css]")!;
    expect(cssInput.value).toBe("button.tab-reviews");
    expect(el.querySelector('[role="alert"]')).toBeNull();

    // Adding the picked selector works
    click(el.querySelector<HTMLButtonElement>("button[data-preaction-add]")!);
    expect(onChange).toHaveBeenCalledWith([{ kind: "click", css: "button.tab-reviews" }]);
  });

  it("blocks DESTRUCTIVE / Sign out / Log out elements immediately in TR and EN", async () => {
    const onChange = vi.fn();
    const pickDestructive = vi.fn(async () => ({
      type: "picked" as const,
      id: "p2",
      kind: "button" as const,
      selector: { candidates: [{ type: "css" as const, value: "a.sign-out-link" }], text: "Sign out" },
      text: "Sign out",
      destructive: true,
    }));

    // Turkish alert
    setLang("tr");
    const trView = render(<PreActionsCard actions={[]} onChange={onChange} pickElement={pickDestructive} />);
    await act(async () => {
      trView.el.querySelector<HTMLButtonElement>("button[data-preaction-pick]")!.click();
    });
    expect(trView.el.querySelector<HTMLInputElement>("input[data-preaction-css]")!.value).toBe("");
    const trAlert = trView.el.querySelector('[role="alert"]');
    expect(trAlert?.textContent).toMatch(/Engellendi|Sign out/i);
    expect(onChange).not.toHaveBeenCalled();

    // English alert (even when destructive flag is omitted, text "Log out" is caught)
    setLang("en");
    const pickLogoutText = vi.fn(async () => ({
      type: "picked" as const,
      id: "p3",
      kind: "button" as const,
      selector: { candidates: [{ type: "css" as const, value: "button.menu-item" }], text: "Log out" },
      text: "Log out",
    }));
    const enView = render(<PreActionsCard actions={[]} onChange={onChange} pickElement={pickLogoutText} />);
    await act(async () => {
      enView.el.querySelector<HTMLButtonElement>("button[data-preaction-pick]")!.click();
    });
    const enAlert = enView.el.querySelector('[role="alert"]');
    expect(enAlert?.textContent).toMatch(/Blocked|destructive|Sign out/i);
    expect(enView.el.querySelector<HTMLInputElement>("input[data-preaction-css]")!.value).toBe("");
  });
});
