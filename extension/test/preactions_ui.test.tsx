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
});
