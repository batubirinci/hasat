import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BLOCKER_CATEGORIES } from "@hasat/shared";
import { setLang } from "../src/ui/i18n";
import { SettingsView } from "../src/ui/sidepanel/SettingsView";
import { byText, click, render } from "./render";

const set = vi.fn(async (_v: object) => {});
vi.stubGlobal("chrome", {
  storage: { local: { get: async () => ({ daemonToken: "ab".repeat(32) }), set } },
  runtime: { sendMessage: async () => ({ status: "connected" }) },
});
const flush = () => act(() => new Promise((r) => setTimeout(r, 5)));
const choose = (sel: HTMLSelectElement, v: string) =>
  act(() => {
    sel.value = v;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  });

beforeEach(() => {
  setLang("tr");
  set.mockClear();
});
afterEach(() => void (document.body.innerHTML = ""));

describe("settings", () => {
  it("the language is saved with the other settings (switching it reloads the panel, so it must not drop unsaved changes)", async () => {
    const { el } = render(<SettingsView />);
    await flush();
    const [lang, , firstBlocker] = el.querySelectorAll("select");
    choose(firstBlocker as HTMLSelectElement, "error");
    choose(lang as HTMLSelectElement, "en");
    expect(set).not.toHaveBeenCalled();
    click(byText(el, "button", "Kaydet"));
    await flush();
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ lang: "en", unblocker: expect.objectContaining({ [BLOCKER_CATEGORIES[0]]: "error" }) }));
  });
});
