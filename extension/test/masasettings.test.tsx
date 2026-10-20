import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BLOCKER_CATEGORIES } from "@hasat/shared";
import { setLang } from "../src/ui/i18n";
import { Connections } from "../src/ui/masa/Connections";
import { Settings } from "../src/ui/masa/Settings";
import { byText, click, render } from "./render";

const set = vi.fn(async (_v: object) => {});
const sendMessage = vi.fn(async (m: { type: string }) => (m.type === "pairNative" ? { ok: true } : { status: "connected" }));
const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify({ sinks: [{ name: "hook", type: "webhook" }, { name: "db", type: "postgres" }], proxy: true })));
vi.stubGlobal("chrome", {
  storage: { local: { get: async () => ({ daemonToken: "ab".repeat(32), daemonPort: 7999 }), set, remove: async () => {} } },
  runtime: { sendMessage, getManifest: () => ({ version: "1.0.0" }) },
});
vi.stubGlobal("fetch", fetchMock);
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
    const { el } = render(<Settings />);
    await flush();
    const [lang, , firstBlocker] = el.querySelectorAll("select");
    choose(firstBlocker as HTMLSelectElement, "error");
    choose(lang as HTMLSelectElement, "en");
    expect(set).not.toHaveBeenCalled();
    click(byText(el, "button", "Kaydet"));
    await flush();
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ lang: "en", unblocker: expect.objectContaining({ [BLOCKER_CATEGORIES[0]]: "error" }) }));
  });
  it("ends with About: version and licences", async () => {
    const { el } = render(<Settings />);
    await flush();
    const about = [...el.querySelectorAll(".card")].pop()!;
    expect(about.querySelector("h3")?.textContent).toBe("Hakkında");
    expect(about.textContent).toContain("Hasat 1.0.0 · MIT lisansı");
    expect(about.querySelector('a[href="fonts/OFL.txt"]')).not.toBeNull();
  });
});

describe("connections", () => {
  it("daemon status and port, automatic pairing, the sinks by name and type, the proxy as configured or not", async () => {
    const { el } = render(<Connections />);
    await flush();
    await flush();
    expect(el.textContent).toContain("Yerel daemon'a bağlı");
    expect(el.textContent).toContain("127.0.0.1:7999");
    expect([...el.querySelectorAll(".sinks li")].map((li) => li.textContent)).toEqual(["hookwebhook", "dbpostgres"]);
    expect(el.textContent).toContain("Ayarlı");
    expect(String(fetchMock.mock.calls[0][0])).toBe("http://127.0.0.1:7999/api/daemon_info");
    click(byText(el, "button", "Otomatik eşleştir"));
    await flush();
    expect(sendMessage).toHaveBeenCalledWith({ type: "pairNative" });
    expect(el.textContent).toContain("Anahtar ve port yerel yardımcıdan alındı.");
  });
});
