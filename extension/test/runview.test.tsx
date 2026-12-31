import "./workspace-stable-peer-fixture";
import {settleWorkspace} from "./settle-workspace";
import "fake-indexeddb/auto";
import { act } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS } from "@hasat/shared";
import { addRows, createTable, getRows, getTable } from "../src/db";
import { setLang } from "../src/ui/i18n";
import * as browserFiles from "../src/ui/shared";
import { RunView } from "../src/ui/masa/RunView";
import { byText, click, key, render } from "./render";

let bridge = "connected";
const fetchMock = vi.fn();
vi.stubGlobal("chrome", {
  runtime: { sendMessage: async () => ({ status: bridge }) },
  storage: { local: { get: async () => ({ daemonToken: "ab".repeat(32) }) } },
});
vi.stubGlobal("fetch", fetchMock);
beforeAll(() => {
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600); // the grid's virtualizer needs a height
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1000);
});
beforeEach(() => {
  setLang("tr");
  bridge = "connected";
  fetchMock.mockReset();
});
afterEach(() => void (document.body.innerHTML = ""));

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await act(() => new Promise((r) => setTimeout(r, 5)));
  expect(ok()).toBe(true);
};
const body = (r: unknown) => new Response(JSON.stringify(r));
const UUID = "0b6f1c2e-8d4a-4c3b-9e1f-2a3b4c5d6e7f";

describe("run view — panel run", () => {
  it("title, status, source and rows; a cell edit is saved to IndexedDB; Sil asks twice, then goes back to the list", async () => {
    const id = await createTable({ name: "Dizüstüler", url: "https://shop.test/", kind: "list", createdAt: Date.now(), columns: ["name"], rowCount: 2, status: "completed", ms: 4000 });
    await addRows(id, 0, [{ name: "a" }, { name: "b" }]);
    const { el } = render(<RunView route={{ page: "run", source: "panel", id }} />);
    await until(() => el.querySelectorAll(".tr:not(.th)").length === 2);
    expect(el.querySelector("h1")?.textContent).toBe("Dizüstüler");
    expect([...el.querySelectorAll(".run-meta .tag")].map((c) => c.textContent)).toEqual(["Tamamlandı", "Panel"]);
    expect(el.querySelector(".run-meta")?.textContent).toContain("2 satır");
    expect(byText(el, "button", "Tarif yap")).toBeUndefined(); // no recipe draft kept on this run

    act(() => void el.querySelectorAll(".tr:not(.th) .td")[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    const input = el.querySelector(".td.editing input") as HTMLInputElement;
    input.value = "A";
    key(input, "Enter");
    await act(() => new Promise((r) => setTimeout(r, 30))); // the write is queued
    expect(await getRows(id)).toEqual([{ name: "A" }, { name: "b" }]);

    click(byText(el, "button", "Sil"));
    click(byText(el, "button", "Gerçekten sil"));
    await until(() => location.hash === "#/runs");
    expect(await getTable(id)).toBeUndefined();
  });

  it("a running run is read only and says why; a run with a kept recipe draft offers Tarif yap", async () => {
    const running = await createTable({ name: "r", url: "u", kind: "list", createdAt: 1, columns: ["a"], rowCount: 0, status: "running" });
    const v = render(<RunView route={{ page: "run", source: "panel", id: running }} />);
    await until(() => v.el.textContent?.includes("Düzenleme, çalıştırma bitince açılır.") ?? false);
    expect(byText(v.el, "button", "Durdur")).toBeDefined();
    expect(byText(v.el, "button", "Sil")).toBeUndefined();
    v.unmount();

    const id = await createTable({ name: "t", url: "u", kind: "list", createdAt: 1, columns: ["a"], rowCount: 0, status: "completed", recipe: { mode: "list", start: { urls: ["https://shop.test/"] }, options: DEFAULT_OPTIONS } });
    const { el } = render(<RunView route={{ page: "run", source: "panel", id }} />);
    await until(() => !!byText(el, "button", "Tarif yap"));
  });
});

describe("run view — daemon run", () => {
  it("read only, every page of rows via get_run, named after its recipe, with the way to it", async () => {
    const summary = { run_id: UUID, status: "completed", source: "schedule", row_count: 3, started_at: new Date().toISOString(), mode: "list", recipe_id: "rcp_1", recipe_name: "Kahve" };
    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.endsWith("/list_runs")) return body({ runs: [summary] }); // the diff summary's lookup: no earlier run
      const a = JSON.parse(String(init.body));
      return body(a.offset === 0 ? { ...summary, rows: [{ n: "1" }, { n: "2" }], next_offset: 2 } : { ...summary, rows: [{ n: "3" }], next_offset: null });
    });
    const { el } = render(<RunView route={{ page: "run", source: "daemon", id: UUID }} />);
    await until(() => el.querySelectorAll(".tr:not(.th)").length === 3);
    expect(fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/get_run")).map(([u, i]) => [String(u).replace(/^.*\/api\//, ""), JSON.parse(String((i as RequestInit).body)).offset])).toEqual([
      ["get_run", 0],
      ["get_run", 2],
    ]);
    expect(el.querySelector("h1")?.textContent).toBe("Kahve");
    expect([...el.querySelectorAll(".run-meta .tag")].map((c) => c.textContent)).toEqual(["Tamamlandı", "Zamanlama"]);
    expect(el.textContent).toContain("Salt okunur — bu çalıştırma daemon'da tutuluyor.");
    expect(el.querySelector(".handle, .td[tabindex]")).toBeNull();
    expect(byText(el, "a", "Tarife git")?.getAttribute("href")).toBe("#/recipes/rcp_1");
  });

  it("while running, a refresh reads only the rows after those it has (a failed one says so until the next works); when the run ends, it is read once more from the start", async () => {
    vi.useFakeTimers({toFake:["setTimeout","clearTimeout","setInterval","clearInterval","Date"]});
    try {
      const summary = { run_id: UUID, status: "running", source: "mcp", row_count: 2, started_at: new Date().toISOString(), mode: "list", url: "https://shop.test/" };
      const answers: (() => Response)[] = [
        () => body({ ...summary, rows: [{ n: "1" }, { n: "2" }], next_offset: null }),
        () => new Response(JSON.stringify({ error: "busy" }), { status: 500 }),
        () => body({ ...summary, row_count: 3, rows: [{ n: "3" }], next_offset: null }),
        () => body({ ...summary, status: "completed", row_count: 3, rows: [], next_offset: null }),
        () => body({ ...summary, status: "completed", row_count: 3, rows: [{ n: "1!" }, { n: "2" }, { n: "3" }], next_offset: null }),
      ];
      fetchMock.mockImplementation(async (url: string) => (url.endsWith("/get_run") ? answers.shift()!() : body({ runs: [] })));
      const { el } = render(<RunView route={{ page: "run", source: "daemon", id: UUID }} />);
      const wait = async (ms: number) => {await act(() => vi.advanceTimersByTimeAsync(ms));await settleWorkspace();};
      const cellsOf = () => [...el.querySelectorAll(".tr:not(.th)")].map((r) => r.querySelectorAll(".td")[1]?.textContent);
      await wait(50);
      expect(cellsOf()).toEqual(["1", "2"]);
      await wait(3000);
      expect(el.querySelector("[role=alert]")?.textContent).toBe("busy");
      expect(cellsOf()).toEqual(["1", "2"]);
      await wait(3000);
      expect(cellsOf()).toEqual(["1", "2", "3"]);
      expect(el.querySelector("[role=alert]")).toBeNull();
      await wait(3000);
      expect(cellsOf()).toEqual(["1!", "2", "3"]);
      await wait(9000); // finished: no more refreshes
      const offsets = fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/get_run")).map(([, i]) => JSON.parse(String((i as RequestInit).body)).offset);
      expect(offsets).toEqual([0, 2, 2, 3, 0]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("without a connected daemon: the daemon-needed state pointing at Bağlantılar", async () => {
    bridge = "unpaired";
    const { el } = render(<RunView route={{ page: "run", source: "daemon", id: UUID }} />);
    await until(() => el.textContent?.includes("Bunun için daemon gerekli") ?? false);
    expect(el.querySelector('a[href="#/connections"]')).not.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Masa daemon export pagination", () => {
  it.each(["complete", "failed", "short"] as const)("never saves a 500-row prefix as a full CSV (tail: %s)", async (tail) => {
    const rows = Array.from({ length: 501 }, (_, i) => ({ seq: i, value: "data-" + i }));
    const summary = { run_id: UUID, status: "completed", row_count: rows.length, started_at: "2026-12-28T00:00:00Z", mode: "list" };
    let resolveTail!: (response: Response) => void;
    const second = new Promise<Response>((resolve) => { resolveTail = resolve; });
    const offsets: number[] = [];
    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      if (!url.endsWith("/get_run")) return body({ runs: [] });
      const { offset } = JSON.parse(String(init.body));
      offsets.push(offset);
      return offset === 0 ? body({ ...summary, rows: rows.slice(0, 500), next_offset: 500 }) : second;
    });

    // Stub only the browser's file-save boundary; use the real RunView, DataGrid and CSV encoder.
    const save = vi.spyOn(browserFiles, "download").mockImplementation(() => {});
    try {
      const { el } = render(<RunView route={{ page: "run", source: "daemon", id: UUID }} />);
      await until(() => offsets.includes(500) && !!el.querySelector(".tr:not(.th)"));
      const tryCSV = () => {
        const button = byText(el, "button", "CSV");
        if (button) click(button);
      };
      tryCSV();
      expect(save.mock.calls.length, "file saved while the last page was pending").toBe(0);
      await act(async () => resolveTail(tail === "failed"
        ? new Response(JSON.stringify({error: "fixture read failure"}), {status: 503})
        : body({ ...summary, rows: tail === "short" ? [] : rows.slice(500), next_offset: null })));
      await settleWorkspace();
      tryCSV();
      if (tail === "complete") {
        expect(save).toHaveBeenCalledTimes(1);
        expect(save.mock.calls[0][1]).toBe("\uFEFFseq,value\r\n" + rows.map(r => r.seq + "," + r.value).join("\r\n"));
      } else {
        expect(save).not.toHaveBeenCalled();
      }
      expect(offsets).toEqual([0, 500]);
    } finally {
      save.mockRestore();
    }
  });
});
