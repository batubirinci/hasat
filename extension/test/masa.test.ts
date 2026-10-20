import { beforeEach, describe, expect, it, vi } from "vitest";
import { openMasa } from "../src/ui/shared";

const base = "chrome-extension://x/masa.html";
const update = vi.fn(async () => ({}));
const create = vi.fn(async () => ({}));
let contexts: { documentUrl: string; tabId: number; windowId: number }[] = [];
vi.stubGlobal("chrome", {
  runtime: { getURL: () => base, getContexts: async () => contexts, ContextType: { TAB: "TAB" } },
  tabs: { update, create },
  windows: { update: vi.fn(async () => ({})) },
});

describe("openMasa", () => {
  beforeEach(() => {
    update.mockClear();
    create.mockClear();
    contexts = [{ documentUrl: `${base}#/runs/panel/3`, tabId: 9, windowId: 1 }];
  });
  it("without a route only focuses an open masa tab (it keeps the page it shows)", async () => {
    await openMasa();
    expect(update).toHaveBeenCalledWith(9, { active: true });
  });
  it("with a route shows that page, in the open tab or a new one", async () => {
    await openMasa({ page: "run", source: "panel", id: 5 });
    expect(update).toHaveBeenCalledWith(9, { active: true, url: `${base}#/runs/panel/5` });
    await openMasa({ page: "run", source: "panel", id: 3 });
    expect(update).toHaveBeenLastCalledWith(9, { active: true }); // already there
    contexts = [];
    await openMasa({ page: "connections" });
    expect(create).toHaveBeenCalledWith({ url: `${base}#/connections` });
  });
  it("never rejects (callers fire and forget)", async () => {
    update.mockRejectedValueOnce(new Error("No tab with id: 9"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(openMasa({ page: "runs" })).resolves.toBeUndefined();
    expect(err).toHaveBeenCalled();
  });
});
