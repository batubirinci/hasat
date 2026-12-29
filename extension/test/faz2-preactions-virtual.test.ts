import { describe, expect, it } from "vitest";
import { MAX_PRE_ACTIONS, runPreActions } from "../src/core/preactions";
import { scrollIdentified } from "../src/sw/list";

describe("Faz 2: safe pre_actions", () => {
  it("executes safe click/wait_for/scroll_to actions up to MAX_PRE_ACTIONS and blocks DESTRUCTIVE clicks", async () => {
    let tabClicked = false;
    let logoutClicked = false;
    document.body.innerHTML = `
      <button id="specs-tab">Show specs</button>
      <button id="logout-btn">Sign out</button>
      <div id="details">Specs content</div>
    `;
    document.getElementById("specs-tab")!.addEventListener("click", () => {
      tabClicked = true;
    });
    document.getElementById("logout-btn")!.addEventListener("click", () => {
      logoutClicked = true;
    });

    const report = await runPreActions(document, [
      { kind: "click", css: "#specs-tab" },
      { kind: "click", css: "#logout-btn" },
      { kind: "wait_for", css: "#details", timeoutMs: 300 },
      { kind: "scroll_to", css: "#details" }, // 4th action exceeds MAX_PRE_ACTIONS (3) and is ignored
    ]);

    expect(MAX_PRE_ACTIONS).toBe(3);
    expect(tabClicked).toBe(true);
    expect(logoutClicked).toBe(false);
    expect(report.executed).toBe(2);
    expect(report.skipped).toEqual([{ index: 1, kind: "click", reason: "destructive_refused" }]);
  });
});

describe("Faz 2: virtualized scroll identity matching (scrollIdentified)", () => {
  it("identifies rows by unique data-id or sku columns even without an href link", () => {
    const isId = scrollIdentified([
      { name: "id", selector: null, attr: "data-id", type: "text" },
      { name: "title", selector: null, attr: "text", type: "text" },
    ]);
    const window1 = [
      { id: "p-101", title: "Jacket A" },
      { id: "p-102", title: "Jacket B" },
    ];
    expect(isId(window1[0], window1)).toBe(true);
    // Identical constant id across all rows does NOT identify anything
    const bad = [
      { id: "same", title: "A" },
      { id: "same", title: "B" },
    ];
    expect(isId(bad[0], bad)).toBe(false);
  });
});
