import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLang } from "../src/ui/i18n";
import { DiffSummary } from "../src/ui/masa/DiffSummary";
import { render } from "./render";

const fetchMock = vi.fn();
vi.stubGlobal("chrome", { runtime: { sendMessage: async () => ({ status: "connected" }) }, storage: { local: { get: async () => ({ daemonToken: "ab".repeat(32) }) } } });
vi.stubGlobal("fetch", fetchMock);
beforeEach(() => {
  setLang("tr");
  fetchMock.mockReset();
});
afterEach(() => void (document.body.innerHTML = ""));
const settle = () => act(() => new Promise((r) => setTimeout(r, 20)));
const calls = () => fetchMock.mock.calls.map(([u, i]) => [String(u).replace(/^.*\/api\//, ""), JSON.parse(String((i as RequestInit).body))]);
const run = (run_id: string, status: string) => ({ run_id, status, row_count: 1, started_at: "", mode: "list", recipe_id: "rcp_1" });

describe("diff summary", () => {
  it("compares with the recipe's previous completed run and opens into the lists", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      new Response(
        JSON.stringify(
          url.endsWith("/list_runs")
            ? { total: 3, runs: [run("b", "completed"), run("x", "failed"), run("a", "completed")] }
            : { key: "title", counts: { added: 3, removed: 1, changed: 4 }, added: [{ title: "Yeni kahve" }], removed: [{ title: "Eski" }], changed: [{ key: "Latte", changes: { price: { from: "10", to: "12" } } }], truncated: true },
        ),
      ),
    );
    const { el } = render(<DiffSummary run={run("b", "completed")} />);
    await settle();
    expect(calls()).toEqual([
      ["list_runs", { recipe_id: "rcp_1", offset: 0, limit: 200 }],
      ["diff_runs", { run_a: "a", run_b: "b", limit: 50, max_cell_chars: 0, max_response_chars: 0 }],
    ]);
    expect(el.querySelector("summary")?.textContent).toBe("Önceki çalıştırmaya göre: +3 yeni · −1 kalkan · 4 değişti");
    expect([...el.querySelectorAll("h3")].map((h) => h.textContent)).toEqual(["Yeni (3)", "Kalkan (1)", "Değişen (4)"]);
    expect(el.textContent).toContain("price 10 → 12");
    expect(el.textContent).toContain("Listeler ilk 50 kaydı gösteriyor.");
  });

  it("nothing for a run that is not a completed recipe run, or has no earlier completed run, or no key column", async () => {
    expect(render(<DiffSummary run={{ ...run("b", "completed"), recipe_id: undefined }} />).el.innerHTML).toBe("");
    render(<DiffSummary run={run("b", "running")} />);
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith("/list_runs") ? new Response(JSON.stringify({ runs: [run("b", "completed"), run("a", "completed")] })) : new Response(JSON.stringify({ error: "no key column: pass key" }), { status: 400 }),
    );
    const { el } = render(<DiffSummary run={run("b", "completed")} />);
    await settle();
    expect(el.innerHTML).toBe("");
  });
});
