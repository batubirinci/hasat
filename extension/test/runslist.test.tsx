import "./workspace-stable-peer-fixture";
import {settleWorkspace} from "./settle-workspace";
import "fake-indexeddb/auto";
import { act } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTable } from "../src/db";
import { setLang } from "../src/ui/i18n";
import { RunList } from "../src/ui/masa/RunList";
import { byText, click, render } from "./render";

let bridge = "connected";
const fetchMock = vi.fn();
vi.stubGlobal("chrome", { runtime: { sendMessage: async () => ({ status: bridge }) }, storage: { local: { get: async () => ({ daemonToken: "ab".repeat(32) }) } } });
vi.stubGlobal("fetch", fetchMock);
const settle = settleWorkspace;
const daemonLinks = (el: HTMLElement) => [...el.querySelectorAll<HTMLAnchorElement>('tbody a[href^="#/runs/daemon/"]')].map((a) => a.getAttribute("href"));
const names = (el: HTMLElement) => [...el.querySelectorAll("tbody .list-name")].map((td) => td.textContent);
const choose = (sel: Element, v: string) =>
  act(() => {
    (sel as HTMLSelectElement).value = v;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  });
const daemonRun = (run_id: string, started: number, source: string) => ({ run_id, status: "completed", source, row_count: 2, started_at: new Date(started).toISOString(), mode: "list", url: `https://${run_id}.test/` });

beforeAll(async () => {
  await createTable({ name: "Panel eski", url: "u", kind: "list", createdAt: 1_000, columns: [], rowCount: 4, status: "completed", ms: 3000 });
  await createTable({ name: "Panel yeni", url: "u", kind: "list", createdAt: 5_000, columns: [], rowCount: 1, status: "failed", ms: 500 });
});
beforeEach(() => {
  setLang("tr");
  bridge = "connected";
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (_u: string, init: RequestInit) => {
    const { offset } = JSON.parse(String(init.body));
    const runs = offset === 0 ? [daemonRun("mcp", 6_000, "mcp"), daemonRun("tarif", 3_000, "recipe")] : [daemonRun("eski", 500, "schedule")];
    return new Response(JSON.stringify({ total: 3, runs }));
  });
});
afterEach(() => void (document.body.innerHTML = ""));

describe("Çalıştırmalar", () => {
  it("panel and daemon runs in one list, newest first, with source, status, rows and duration; pages with Daha fazla", async () => {
    const { el } = render(<RunList />);
    await settle();
    expect(names(el)).toEqual(["Liste · mcp.test", "Panel yeni", "Liste · tarif.test", "Panel eski"]);
    const first = el.querySelector("tbody tr")!;
    expect([...first.querySelectorAll(".tag")].map((c) => c.textContent)).toEqual(["MCP", "Tamamlandı"]);
    expect(el.querySelectorAll("tbody tr")[1].textContent).toContain("Başarısız");
    expect(el.querySelectorAll("tbody tr")[3].querySelector("a")?.getAttribute("href")).toMatch(/^#\/runs\/panel\/\d+$/);
    expect(el.querySelectorAll("tbody tr")[0].querySelector("a")?.getAttribute("href")).toBe("#/runs/daemon/mcp");

    click(byText(el, "button", "Daha fazla yükle (1 kaldı)"));
    await settle();
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)![1].body))).toEqual({ offset: 2, limit: 50 });
    expect(names(el).at(-1)).toBe("Liste · eski.test");
    expect(byText(el, "button", "Daha fazla yükle (0 kaldı)")).toBeUndefined();
  });

  it("filters by source and by status", async () => {
    const { el } = render(<RunList />);
    await settle();
    const [source, status] = el.querySelectorAll("select");
    choose(source, "panel");
    expect(names(el)).toEqual(["Panel yeni", "Panel eski"]);
    choose(status, "failed");
    expect(names(el)).toEqual(["Panel yeni"]);
    choose(source, "mcp");
    expect(el.textContent).toContain("Bu filtrelere uyan çalıştırma yok.");
  });

  it("a run that starts between two page loads: no run twice, none missing", async () => {
    const store = Array.from({ length: 60 }, (_, i) => daemonRun(`r${60 - i}`, 100_000 + (60 - i) * 1000, "mcp"));
    fetchMock.mockImplementation(async (_u: string, init: RequestInit) => {
      const { offset, limit } = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ total: store.length, runs: store.slice(offset, offset + limit) }));
    });
    const { el } = render(<RunList />);
    await settle();
    expect(daemonLinks(el)).toHaveLength(50);
    store.unshift(daemonRun("yeni", 999_000, "mcp"));
    click([...el.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Daha fazla yükle")));
    await settle();
    const links = daemonLinks(el);
    expect(new Set(links).size).toBe(links.length);
    expect(links.sort()).toEqual(store.map((r) => `#/runs/daemon/${r.run_id}`).filter((h) => h !== "#/runs/daemon/yeni").sort());
  });

  it("every 2 s: new panel runs show up, a running daemon run is followed even beyond the first page, loaded pages stay; a lost daemon keeps them", async () => {
    const store = Array.from({ length: 60 }, (_, i) => daemonRun(`r${60 - i}`, 100_000 + (60 - i) * 1000, "mcp"));
    store[55].status = "running";
    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      const a = JSON.parse(String(init.body));
      if (String(url).endsWith("/get_run")) return new Response(JSON.stringify({ ...store.find((r) => r.run_id === a.run_id), rows: [], next_offset: null }));
      return new Response(JSON.stringify({ total: store.length, runs: store.slice(a.offset, a.offset + a.limit) }));
    });
    const { el } = render(<RunList />);
    await settle();
    click(byText(el, "button", "Daha fazla yükle (10 kaldı)"));
    await settle();
    expect(daemonLinks(el)).toHaveLength(60);
    store[55].status = "completed";
    await createTable({ name: "Panel taze", url: "u", kind: "list", createdAt: 7_000, columns: [], rowCount: 0, status: "completed" });
    await act(() => new Promise((r) => setTimeout(r, 2100)));
    expect(daemonLinks(el)).toHaveLength(60);
    expect(fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/get_run")).map(([, i]) => JSON.parse(String((i as RequestInit).body)).run_id)).toEqual(["r5"]);
    expect(el.querySelector('a[href="#/runs/daemon/r5"]')?.closest("tr")?.textContent).toContain("Tamamlandı");
    expect(names(el)).toContain("Panel taze");

    bridge = "connecting";
    await act(() => new Promise((r) => setTimeout(r, 1600)));
    expect(daemonLinks(el)).toHaveLength(60);
    expect(el.textContent).toContain("şimdiye kadar yüklenen çalıştırmalar gösteriliyor");
  }, 10_000);

  it("without the daemon: panel runs only, and where to pair it", async () => {
    bridge = "unpaired";
    const { el } = render(<RunList />);
    await settle();
    expect(names(el)).toEqual(expect.arrayContaining(["Panel yeni", "Panel eski"]));
    expect(el.textContent).toContain("daemon eşleştirilince burada görünür");
    expect(el.querySelector('a[href="#/connections"]')).not.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
