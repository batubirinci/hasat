import "fake-indexeddb/auto";
import {settleWorkspace} from "./settle-workspace";
import { act } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTable } from "../src/db";
import { setLang } from "../src/ui/i18n";
import { App } from "../src/ui/masa/App";
import { render } from "./render";

vi.stubGlobal("chrome", {
  runtime: { sendMessage: async () => ({ status: "unpaired" }), getManifest: () => ({ version: "1.0.0" }) },
  storage: { local: { get: async () => ({}), set: async () => {} } },
});
const settle = settleWorkspace;
const go = (hash: string) =>
  act(() => {
    location.hash = hash;
    dispatchEvent(new HashChangeEvent("hashchange"));
  });
const type = (input: Element | null, v: string) =>
  act(() => {
    const i = input as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(i, v);
    i.dispatchEvent(new Event("input", { bubbles: true }));
  });

beforeAll(() => createTable({ name: "Kahve fiyatları", url: "u", kind: "list", createdAt: 1, columns: [], rowCount: 3, status: "completed" }));
beforeEach(() => setLang("tr"));
afterEach(() => void (document.body.innerHTML = ""));

describe("masa shell", () => {
  it("header, the four nav sections, and the page of the hash; the current section is marked", async () => {
    await go("#/runs");
    const { el } = render(<App />);
    await settle();
    expect(el.querySelector(".wordmark")?.textContent).toBe("hasat masası");
    const nav = [...el.querySelectorAll(".mnav a")];
    expect(nav.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Çalıştırmalar", "#/runs"],
      ["Tarifler", "#/recipes"],
      ["Bağlantılar", "#/connections"],
      ["Ayarlar", "#/settings"],
    ]);
    expect(el.querySelector('.mnav [aria-current="page"]')?.textContent).toBe("Çalıştırmalar");
    expect(el.querySelector("main h1")?.textContent).toBe("Çalıştırmalar");

    await go("#/settings");
    await settle();
    expect(el.querySelector('.mnav [aria-current="page"]')?.textContent).toBe("Ayarlar");
    expect(document.activeElement).toBe(el.querySelector("main"));
    await go("#/runs/panel/999");
    await settle();
    expect(el.querySelector('.mnav [aria-current="page"]')?.textContent).toBe("Çalıştırmalar");
    expect(el.textContent).toContain("Bu çalıştırma bulunamadı");
  });

  it("the header search finds runs by name and links to them", async () => {
    const { el } = render(<App />);
    const input = el.querySelector(".msearch input")!;
    act(() => void (input as HTMLInputElement).focus());
    type(input, "kahve");
    await settle();
    const hit = el.querySelector(".msearch-results a");
    expect(hit?.textContent).toContain("Kahve fiyatları");
    expect(hit?.getAttribute("href")).toMatch(/^#\/runs\/panel\/\d+$/);
    type(input, "zzz");
    expect(el.querySelector(".msearch-results")?.textContent).toBe("Bir şey bulunamadı.");
  });
});
