import { beforeEach, describe, expect, it, vi } from "vitest";
import { openMasa } from "../src/ui/shared";

const base = "chrome-extension://x/table.html";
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
    contexts = [{ documentUrl: `${base}?id=3`, tabId: 9, windowId: 1 }];
  });
  it("without an id only focuses an open masa tab (it keeps the run it shows)", async () => {
    await openMasa();
    expect(update).toHaveBeenCalledWith(9, { active: true });
  });
  it("with an id shows that run", async () => {
    await openMasa(5);
    expect(update).toHaveBeenCalledWith(9, { active: true, url: `${base}?id=5` });
    contexts = [];
    await openMasa(5);
    expect(create).toHaveBeenCalledWith({ url: `${base}?id=5` });
  });
  it("never rejects (callers fire and forget)", async () => {
    update.mockRejectedValueOnce(new Error("No tab with id: 9"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(openMasa(5)).resolves.toBeUndefined();
    expect(err).toHaveBeenCalled();
  });
});
