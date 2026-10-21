import "fake-indexeddb/auto";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONTACTS, DEFAULT_OPTIONS, DEFAULT_SHOPIFY, DEFAULT_TEXT, type Field } from "@hasat/shared";
import type { FoundImage } from "../src/core/images";
import { setLang } from "../src/ui/i18n";
import { ListTool } from "../src/ui/sidepanel/ListTool";
import { ContactsTool, ImagesTool, MapsTool, ShopifyTool, TextTool } from "../src/ui/sidepanel/ModeTools";
import { PageTool } from "../src/ui/sidepanel/PageTool";
import { byText, click, render } from "./render";

// The job each tool sends on Run must keep the pre-redesign shape (git show 382d27c:extension/src/ui/sidepanel/*Tool*.tsx).

vi.mock("../src/core/shopify", () => ({ shopifyInfo: vi.fn(async () => ({ name: "Kahve", domain: "kahve.myshopify.com", products: 3, collections: 1, currency: "TRY", location: "" })) }));

const tab = { id: 4, url: "https://shop.test/laptops", title: "Laptops", active: true };
const field: Field = { name: "price", selector: { candidates: [{ css: ".price", score: 1 }] } as never, attr: "text", type: "price" };
const list = { container: { candidates: [] }, item: "li.card", fields: [field] };
const images: FoundImage[] = [{ url: "https://shop.test/a.jpg", width: 800, height: 600, alt: "a", source: "img" }];
let picked: object = {};
const listeners = new Set<(m: unknown, s: unknown) => void>();
vi.stubGlobal("chrome", {
  tabs: {
    query: async () => [tab],
    sendMessage: async (_id: number, m: { cmd: string; id?: string }) => {
      // a microtask, not a timer: a timer can fire after flush()'s 5 ms act() window on a loaded machine, so the picked step never renders
      if (m.cmd === "pick") queueMicrotask(() => listeners.forEach((l) => l({ type: "picked", id: m.id, ...picked }, { tab: { id: tab.id } })));
      return m.cmd === "images" ? { images } : {};
    },
  },
  scripting: { executeScript: async () => [] },
  runtime: { onMessage: { addListener: (l: never) => listeners.add(l), removeListener: (l: never) => listeners.delete(l) }, sendMessage: async () => ({}) },
});

const flush = () => act(() => new Promise((r) => setTimeout(r, 5)));
const press = async (root: ParentNode, text: string) => {
  const b = byText(root, "button", text) as HTMLButtonElement | undefined;
  expect(b, text).toBeTruthy();
  expect(b!.disabled, `${text} disabled`).toBe(false);
  click(b);
  await flush();
};
const typeIn = (el: Element, v: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
const tool = async (Tool: typeof ListTool) => {
  const onRun = vi.fn();
  const { el } = render(<Tool run={null} onRun={onRun} onStop={() => {}} onHome={() => {}} />);
  await flush();
  return { el, onRun };
};

beforeEach(() => setLang("en"));
afterEach(() => (document.body.innerHTML = ""));

describe("tool jobs keep their pre-redesign shape", () => {
  it("List", async () => {
    picked = { kind: "list", list, count: 24, sample: [{ price: "1" }] };
    const { el, onRun } = await tool(ListTool);
    await press(el, "Select the list");
    await press(el, "Run");
    expect(onRun).toHaveBeenCalledWith({ kind: "list", title: "Laptops", url: tab.url, tabId: 4, list, pagination: { method: "none", next: undefined }, options: { ...DEFAULT_OPTIONS, maxItems: undefined }, clean: true });
  });
  it("Pages (and its file button is a real button)", async () => {
    picked = { kind: "field", fields: [field] };
    const { el, onRun } = await tool(PageTool);
    expect(byText(el, "button", "From a CSV or text file")?.tagName).toBe("BUTTON");
    typeIn(el.querySelector("textarea")!, "https://a.test/1\nhttps://a.test/2");
    await press(el, "Next");
    await press(el, "Select a field on this page");
    await press(el, "Run · 2 URLs");
    expect(onRun).toHaveBeenCalledWith({
      kind: "details",
      title: "Pages · a.test",
      url: "https://a.test/1",
      urls: ["https://a.test/1", "https://a.test/2"],
      steps: [{ kind: "elements", fields: [field] }, { kind: "action", action: "json_ld" }],
      options: { ...DEFAULT_OPTIONS, concurrency: DEFAULT_OPTIONS.concurrency, delayMs: DEFAULT_OPTIONS.delayMs },
      clean: true,
    });
  });
  it("Contacts", async () => {
    const { el, onRun } = await tool(ContactsTool);
    await press(el, "Next");
    await press(el, "Run · 1 URL");
    expect(onRun).toHaveBeenCalledWith({ kind: "mode", title: "Contacts · shop.test", url: tab.url, job: { mode: "contacts", urls: [tab.url], contacts: DEFAULT_CONTACTS, options: DEFAULT_OPTIONS }, clean: false, tabId: undefined });
  });
  it("Text", async () => {
    const { el, onRun } = await tool(TextTool);
    await press(el, "Next");
    await press(el, "Run · 1 URL");
    expect(onRun).toHaveBeenCalledWith({ kind: "details", title: "Text · shop.test", url: tab.url, urls: [tab.url], steps: [{ kind: "text", options: DEFAULT_TEXT }], options: DEFAULT_OPTIONS, clean: false });
  });
  it("Shopify", async () => {
    const { el, onRun } = await tool(ShopifyTool);
    await press(el, "Find the store");
    await press(el, "Run");
    expect(onRun).toHaveBeenCalledWith({ kind: "mode", title: "Shopify · shop.test", url: "https://shop.test", job: { mode: "shopify", url: "https://shop.test", shopify: DEFAULT_SHOPIFY, options: { ...DEFAULT_OPTIONS, maxItems: undefined } }, clean: false, tabId: undefined });
  });
  it("Maps", async () => {
    const maps = "https://www.google.com/maps/search/kahve";
    tab.url = maps;
    try {
      const { el, onRun } = await tool(MapsTool);
      await press(el, "Next");
      await press(el, "Run");
      expect(onRun).toHaveBeenCalledWith({ kind: "mode", title: "Maps · Laptops", url: maps, job: { mode: "maps", url: maps, options: { ...DEFAULT_OPTIONS, maxItems: 100 } }, clean: false, tabId: 4 });
    } finally {
      tab.url = "https://shop.test/laptops";
    }
  });
  it("Images", async () => {
    const { el, onRun } = await tool(ImagesTool);
    await press(el, "Scan this page");
    await press(el, "Put in a table");
    expect(onRun).toHaveBeenCalledWith({ kind: "mode", title: "Images · shop.test", url: tab.url, job: { mode: "images", urls: [tab.url], options: DEFAULT_OPTIONS }, clean: false, tabId: undefined });
  });
});
