import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TableMeta } from "../src/db";
import { setLang } from "../src/ui/i18n";
import { shopifyInfo } from "../src/core/shopify";
import { liveProbes, RecentRuns, reprobe, ThisPage, ToolGrid } from "../src/ui/sidepanel/Home";
import { byText, click, render } from "./render";

vi.mock("../src/core/shopify", () => ({ shopifyInfo: vi.fn() }));

beforeEach(() => setLang("tr"));
afterEach(() => (document.body.innerHTML = ""));

describe("home", () => {
  it("the tool grid has the seven tools, named in the UI language", () => {
    const onOpen = vi.fn();
    const { el } = render(<ToolGrid onOpen={onOpen} />);
    expect([...el.querySelectorAll(".tool-tile")].map((b) => b.textContent)).toEqual(["Liste", "Sayfalar", "İletişim", "Metin", "Görseller", "Shopify", "Maps"]);
    click(byText(el, ".tool-tile", "Görseller"));
    expect(onOpen).toHaveBeenCalledWith("images");
  });
  it("Bu sayfada: a list offer with its item count and next-page note opens the List tool", () => {
    const onOpen = vi.fn();
    const { el } = render(<ThisPage suggestion={{ kind: "list", count: 24, next: true }} onOpen={onOpen} />);
    expect(el.textContent).toContain("Bu sayfada");
    expect(el.textContent).toContain("Liste · 24 öğe");
    expect(el.textContent).toContain("Sonraki sayfa ya da “Daha fazla” düğmesi var");
    click(el.querySelector(".btn-primary"));
    expect(onOpen).toHaveBeenCalledWith("list");
  });
  it("Bu sayfada: non-http pages say so; no suggestion renders nothing", () => {
    expect(render(<ThisPage suggestion={{ kind: "unsupported" }} onOpen={() => {}} />).el.textContent).toContain("Bu sayfada çalışamıyorum.");
    expect(render(<ThisPage suggestion={{ kind: "none" }} onOpen={() => {}} />).el.innerHTML).toBe("");
  });
  it("recent runs: status as dot + label, name and rows; empty state", () => {
    const runs: TableMeta[] = [{ id: 7, name: "Dizüstüler", url: "https://shop.test/", kind: "list", createdAt: 1, columns: [], rowCount: 117, status: "completed" }];
    const { el } = render(<RecentRuns runs={runs} />);
    expect(el.querySelector(".dot")?.getAttribute("aria-label")).toBe("Tamamlandı");
    expect(el.querySelector(".run-row")?.textContent).toContain("Dizüstüler");
    expect(el.querySelector(".run-row")?.textContent).toContain("117 satır");
    expect(render(<RecentRuns runs={[]} />).el.textContent).toContain("Henüz çalıştırma yok");
  });
  it("an aborted (late) Shopify check is not cached: the next probe asks the store again", async () => {
    const info = vi.mocked(shopifyInfo);
    info.mockResolvedValueOnce(null); // what shopifyInfo returns when its fetch was aborted
    const ac = new AbortController();
    ac.abort();
    expect(await liveProbes(1).shopify("https://late.test", ac.signal)).toBeNull();
    info.mockResolvedValueOnce({ name: "Geç", domain: "", products: null, collections: null, currency: "", location: "" });
    expect(await liveProbes(1).shopify("https://late.test", new AbortController().signal)).toMatchObject({ name: "Geç" });
    expect(info).toHaveBeenCalledTimes(2);
    // a finished check is kept
    expect(await liveProbes(1).shopify("https://late.test", new AbortController().signal)).toMatchObject({ name: "Geç" });
    expect(info).toHaveBeenCalledTimes(2);
  });
  it("re-probes on a finished load and on any URL change of the active tab (in-page navigation too)", () => {
    const tab = { active: true } as chrome.tabs.Tab;
    expect(reprobe({ status: "complete" }, tab)).toBe(true);
    expect(reprobe({ url: "https://shop.test/?page=2" }, tab)).toBe(true);
    expect(reprobe({ status: "loading" }, tab)).toBe(false);
    expect(reprobe({ url: "https://shop.test/" }, { active: false } as chrome.tabs.Tab)).toBe(false);
  });
});
