import "./workspace-stable-peer-fixture";
import {settleWorkspace} from "./settle-workspace";
import "fake-indexeddb/auto";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS } from "@hasat/shared";
import { setLang } from "../src/ui/i18n";
import { DeleteButton } from "../src/ui/masa/common";
import { diffWithPrevious } from "../src/ui/masa/DiffSummary";
import { RecipePage } from "../src/ui/masa/RecipePage";
import { Recipes } from "../src/ui/masa/Recipes";
import { byText, click, render } from "./render";

let bridge = "connected";
const fetchMock = vi.fn();
vi.stubGlobal("chrome", { runtime: { sendMessage: async () => ({ status: bridge }) }, storage: { local: { get: async () => ({ daemonToken: "ab".repeat(32) }) } } });
vi.stubGlobal("fetch", fetchMock);
const settle = settleWorkspace;
const calls = (tool: string) => fetchMock.mock.calls.filter(([u]) => String(u).endsWith(`/${tool}`)).map(([, i]) => JSON.parse(String((i as RequestInit).body)));
const type = (input: Element | null, v: string) =>
  act(() => {
    const i = input as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(i, v);
    i.dispatchEvent(new Event("input", { bubbles: true }));
  });
/** A fake daemon: tool name → answer. */
const daemon = (answers: Record<string, unknown>) =>
  fetchMock.mockImplementation(async (url: string) => {
    const tool = String(url).replace(/^.*\/api\//, "");
    return new Response(JSON.stringify(answers[tool] ?? {}));
  });

beforeEach(() => {
  setLang("tr");
  bridge = "connected";
  fetchMock.mockReset();
});
afterEach(() => void (document.body.innerHTML = ""));

const recipe = { kind: "hasat/recipe", schemaVersion: 1, id: "rcp_1", name: "Kahve", mode: "list", start: { urls: ["https://shop.test/kahve"] }, options: DEFAULT_OPTIONS, key: "title", sinks: ["hook", { type: "csv" }], schedule: { cron: "0 8 * * *", enabled: true } };
const run = (run_id: string, status: string, started: string) => ({ run_id, status, source: "schedule", row_count: 3, started_at: started, finished_at: started, mode: "list", recipe_id: "rcp_1", recipe_name: "Kahve" });

describe("Tarifler", () => {
  it("lists recipes with mode, schedule in words, next run, last run and sinks; each opens its page", async () => {
    daemon({
      list_recipes: {
        recipes: [
          { id: "rcp_1", name: "Kahve", mode: "list", schedule: { cron: "0 8 * * *", enabled: true }, next_run: "2026-10-21T05:00:00.000Z", sinks: ["hook", { type: "csv" }], last_run: { run_id: "r", status: "partial", row_count: 3, started_at: "" } },
          { id: "rcp_2", name: "Çay", mode: "details", schedule: { cron: "*/2 * * * * *", enabled: false } },
        ],
      },
    });
    const { el } = render(<Recipes />);
    await settle();
    const [kahve, cay] = [...el.querySelectorAll("tbody tr")].map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent));
    expect(kahve[0]).toBe("Kahve");
    expect(kahve.slice(1, 3)).toEqual(["Liste", "her gün 08:00"]);
    expect(kahve[3]).not.toBe("—");
    expect(kahve[4]).toBe("Kısmen tamamlandı3 satır");
    expect(kahve[5]).toBe("hook, csv");
    expect(cay.slice(1, 5)).toEqual(["Sayfalar", "*/2 * * * * * (kapalı)", "—", "—"]);
    expect(el.querySelector("tbody a")?.getAttribute("href")).toBe("#/recipes/rcp_1");
    expect(byText(el, "button", "İçe aktar")).toBeDefined();
  });

  it("without the daemon: the daemon-needed state", async () => {
    bridge = "unpaired";
    const { el } = render(<Recipes />);
    await settle();
    expect(el.textContent).toContain("Tarifler için daemon gerekli");
    expect(el.querySelector('a[href="#/connections"]')).not.toBeNull();
  });
});

describe("a recipe page", () => {
  it("settings, the schedule in words with the next three runs, its runs with their diffs, Run now", async () => {
    const next = ["2026-10-21T05:00:00.000Z", "2026-10-22T05:00:00.000Z", "2026-10-23T05:00:00.000Z"];
    daemon({
      get_recipe: { recipe, next_runs: next },
      list_runs: { total: 2, runs: [run("b", "completed", "2026-10-20T05:00:00.000Z"), run("a", "completed", "2026-10-19T05:00:00.000Z")] },
      diff_runs: { key: "title", counts: { added: 2, removed: 0, changed: 1 }, added: [], removed: [], changed: [] },
      run_recipe: { status: "completed", row_count: 4 },
    });
    const { el } = render(<RecipePage id="rcp_1" />);
    await settle();
    expect(el.querySelector("h1")?.textContent).toBe("Kahve");
    expect(el.querySelector(".facts")?.textContent).toContain("https://shop.test/kahve");
    expect(el.querySelector(".facts")?.textContent).toContain("hook, csv");
    expect(el.querySelector('[role="switch"]')).toHaveProperty("checked", true);
    expect(el.querySelector(".field-hint")?.textContent).toBe("her gün 08:00");
    expect(el.querySelectorAll(".next-runs li")).toHaveLength(3);
    expect(calls("diff_runs")).toEqual([{ run_a: "a", run_b: "b", limit: 1 }]);
    expect(calls("list_runs")).toHaveLength(1); // the pairs come from the page's own run list
    expect(el.querySelectorAll("tbody tr")[0].textContent).toContain("+2 yeni · 1 değişti");
    expect(el.querySelector("tbody a")?.getAttribute("href")).toBe("#/runs/daemon/b");

    type(el.querySelector(".field input"), "30 9 * * 1-5");
    expect(el.querySelector(".field-hint")?.textContent).toBe("hafta içi her gün 09:30");
    click(byText(el, "button", "Kaydet"));
    await settle();
    expect(calls("save_recipe").at(-1)).toMatchObject({ id: "rcp_1", schedule: { cron: "30 9 * * 1-5", enabled: true } });

    click(byText(el, "button", "Şimdi çalıştır"));
    await settle();
    expect(calls("run_recipe").at(-1)).toEqual({ id: "rcp_1", browser: "chrome", wait_seconds: 60 });
    expect(el.textContent).toContain("Kahve: Tamamlandı, 4 satır");
  });

  it("clearing the cron and pressing Kaydet removes the schedule: save_recipe patches by id, so it is sent as null", async () => {
    daemon({ get_recipe: { recipe, next_runs: [] }, list_runs: { runs: [] } });
    const { el } = render(<RecipePage id="rcp_1" />);
    await settle();
    type(el.querySelector(".field input"), "");
    click(byText(el, "button", "Kaydet"));
    await settle();
    expect(calls("save_recipe").at(-1)).toMatchObject({ id: "rcp_1", schedule: null });
  });

  it("turning the schedule off saves it disabled onto the recipe as it is now (an agent may have changed it); Sil asks twice", async () => {
    const answers: Record<string, unknown> = { get_recipe: { recipe, next_runs: [] }, list_runs: { runs: [] } };
    daemon(answers);
    const { el } = render(<RecipePage id="rcp_1" />);
    await settle();
    answers.get_recipe = { recipe: { ...recipe, name: "Kahve 2", sinks: ["hook"], key: "url" }, next_runs: [] }; // edited over MCP meanwhile
    act(() => void (el.querySelector('[role="switch"]') as HTMLInputElement).click());
    await settle();
    expect(calls("save_recipe").at(-1)).toEqual({ ...recipe, name: "Kahve 2", sinks: ["hook"], key: "url", schedule: { cron: "0 8 * * *", enabled: false } });
    click(byText(el, "button", "Sil"));
    expect(calls("delete_recipe")).toEqual([]);
    click(byText(el, "button", "Gerçekten sil"));
    await settle();
    expect(calls("delete_recipe")).toEqual([{ id: "rcp_1" }]);
    expect(location.hash).toBe("#/recipes");
  });

  it("a load that works again (after the daemon came back) clears the error of the one before", async () => {
    vi.useFakeTimers({toFake:["setTimeout","clearTimeout","setInterval","clearInterval","Date"]});
    try {
      let fail = true;
      fetchMock.mockImplementation(async (url: string) => {
        const tool = String(url).replace(/^.*\/api\//, "");
        if (tool === "get_recipe") return fail ? new Response(JSON.stringify({ error: "gone" }), { status: 500 }) : new Response(JSON.stringify({ recipe, next_runs: [] }));
        return new Response(JSON.stringify({ runs: [] }));
      });
      const { el } = render(<RecipePage id="rcp_1" />);
      const wait = async (ms: number) => {await act(() => vi.advanceTimersByTimeAsync(ms));await settleWorkspace();};
      await wait(50);
      expect(el.textContent).toContain("gone");
      bridge = "connecting";
      await wait(1500);
      [bridge, fail] = ["connected", false];
      await wait(1500);
      expect(el.querySelector("h1")?.textContent).toBe("Kahve");
      expect(el.textContent).not.toContain("gone");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Sil", () => {
  it("disarms after 5 s and when it loses focus", () => {
    vi.useFakeTimers({toFake:["setTimeout","clearTimeout","setInterval","clearInterval","Date"]});
    try {
      const onDelete = vi.fn();
      const { el } = render(<DeleteButton onDelete={onDelete} />);
      const btn = () => el.querySelector("button")!;
      click(btn());
      expect(btn().textContent).toBe("Gerçekten sil");
      act(() => void vi.advanceTimersByTime(5000));
      expect(btn().textContent).toBe("Sil");
      click(btn());
      act(() => void btn().dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
      expect(btn().textContent).toBe("Sil");
      click(btn());
      click(btn());
      expect(onDelete).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a run's diff partner", () => {
  it("is looked for page by page through the recipe's runs", async () => {
    const many = Array.from({ length: 200 }, (_, i) => run(`n${i}`, i === 0 ? "completed" : "failed", "2026-10-20T05:00:00.000Z"));
    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      const tool = String(url).replace(/^.*\/api\//, "");
      const { offset = 0 } = JSON.parse(String(init.body));
      if (tool === "list_runs") return new Response(JSON.stringify({ runs: offset === 0 ? many : offset === 200 ? [many[199], run("old", "completed", "2026-10-01T05:00:00.000Z")] : [] }));
      return new Response(JSON.stringify({ key: "title", counts: { added: 0, removed: 0, changed: 0 }, added: [], removed: [], changed: [] }));
    });
    expect(await diffWithPrevious({ run_id: "n0", recipe_id: "rcp_1", status: "completed" })).not.toBeNull();
    expect(calls("diff_runs")).toEqual([{ run_a: "old", run_b: "n0", limit: 50, max_cell_chars: 0, max_response_chars: 0 }]);
    expect(calls("list_runs").map((a) => a.offset)).toEqual([0, 200]);
  });
});
