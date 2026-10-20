import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS } from "@hasat/shared";
import { setLang } from "../src/ui/i18n";
import { RecipePage } from "../src/ui/masa/RecipePage";
import { Recipes } from "../src/ui/masa/Recipes";
import { byText, click, render } from "./render";

let bridge = "connected";
const fetchMock = vi.fn();
vi.stubGlobal("chrome", { runtime: { sendMessage: async () => ({ status: bridge }) }, storage: { local: { get: async () => ({ daemonToken: "ab".repeat(32) }) } } });
vi.stubGlobal("fetch", fetchMock);
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));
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

  it("turning the schedule off saves it disabled; Sil asks twice", async () => {
    daemon({ get_recipe: { recipe, next_runs: [] }, list_runs: { runs: [] } });
    const { el } = render(<RecipePage id="rcp_1" />);
    await settle();
    act(() => void (el.querySelector('[role="switch"]') as HTMLInputElement).click());
    await settle();
    expect(calls("save_recipe").at(-1)).toMatchObject({ schedule: { cron: "0 8 * * *", enabled: false } });
    click(byText(el, "button", "Sil"));
    expect(calls("delete_recipe")).toEqual([]);
    click(byText(el, "button", "Gerçekten sil"));
    await settle();
    expect(calls("delete_recipe")).toEqual([{ id: "rcp_1" }]);
    expect(location.hash).toBe("#/recipes");
  });
});
