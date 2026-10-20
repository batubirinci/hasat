import "fake-indexeddb/auto";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_OPTIONS } from "@hasat/shared";
import { addRows, createTable, getRows, getTable, replaceRows } from "../src/db";
import type { JobResult } from "../src/jobs";
import { setLang } from "../src/ui/i18n";
import { RunStep } from "../src/ui/sidepanel/RunStep";
import { key, render } from "./render";

beforeEach(() => setLang("tr"));
afterEach(() => (document.body.innerHTML = ""));

const result = (tableId: number): JobResult => ({ finished: true, tableId, status: "completed", count: 8, ms: 1000, error: "" });
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await act(() => new Promise((r) => setTimeout(r, 5)));
  expect(ok()).toBe(true);
};

describe("run step", () => {
  it("first rows: shows 5, and a preview edit applies to the rows as they are now (a change made elsewhere since loading survives)", async () => {
    const id = await createTable({ name: "t", url: "u", kind: "list", createdAt: 1, columns: ["a"], rowCount: 8, status: "completed" });
    await addRows(id, 0, Array.from({ length: 8 }, (_, i) => ({ a: `r${i}` })));
    const { el } = render(<RunStep run={{ running: false, result: result(id) }} onStop={() => {}} onAgain={() => {}} onHome={() => {}} />);
    await until(() => el.querySelectorAll("tbody tr").length > 0);
    expect(el.querySelectorAll("tbody tr")).toHaveLength(5);

    // "another tab" (the masa) edits row 2 and row 7 after the panel loaded
    const now = await getRows(id);
    await replaceRows(id, now.map((r, i) => (i === 2 || i === 7 ? { a: `${r.a}-masa` } : r)));

    key(el.querySelector('button[aria-label^="1. satırı taşı"]'), "ArrowDown");
    await until(() => el.querySelector("tbody tr")?.textContent?.includes("r1") ?? false);
    expect((await getRows(id)).map((r) => r.a)).toEqual(["r1", "r0", "r2-masa", "r3", "r4", "r5", "r6", "r7-masa"]);
    expect(el.querySelectorAll("tbody tr")[2].textContent).toContain("r2-masa");
  });
  it("when the run ends and Stop goes away, focus moves to the outcome heading", () => {
    const { el, rerender } = render(<RunStep run={{ running: true, progress: { progress: true, count: 0 }, t0: Date.now() }} onStop={() => {}} onAgain={() => {}} onHome={() => {}} />);
    (el.querySelector(".btn-danger") as HTMLElement).focus();
    rerender(<RunStep run={{ running: false, result: { ...result(0), status: "cancelled" } }} onStop={() => {}} onAgain={() => {}} onHome={() => {}} />);
    expect(document.activeElement?.tagName).toBe("H3");
    expect(document.activeElement?.textContent).toBe("Durduruldu");
  });
  it("keeps the tool's recipe draft on the finished run, for the masa's Tarif yap", async () => {
    const id = await createTable({ name: "t", url: "u", kind: "list", createdAt: 1, columns: ["a"], rowCount: 0, status: "completed" });
    const draft = { mode: "text" as const, start: { urls: ["https://shop.test/a"] }, options: DEFAULT_OPTIONS };
    render(<RunStep run={{ running: false, result: result(id) }} recipe={{ draft: () => draft, columns: ["a"], defaultName: "Metin" }} onStop={() => {}} onAgain={() => {}} onHome={() => {}} />);
    for (let i = 0; i < 50 && !(await getTable(id))?.recipe; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
    expect((await getTable(id))?.recipe).toEqual(draft);
  });
});
