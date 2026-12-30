import "fake-indexeddb/auto";
import { beforeEach, test, expect, vi } from "vitest";
import { createTable, addRows, getRows, getTable, updateTable } from "../src/db";
import { readCatalog } from "../src/ui/masa/catalogRead";
import type { RunItem } from "../src/ui/masa/runs";
import { daemonCall } from "../src/ui/daemon";
vi.mock("../src/ui/daemon", () => ({ daemonCall: vi.fn() }));
const call = vi.mocked(daemonCall);
beforeEach(() => call.mockReset());
function item(id: number | string, n: number): RunItem {
  return {
    key: String(id),
    source: typeof id === "string" ? "mcp" : "panel",
    route: typeof id === "string" ? { page: "run", source: "daemon", id } : { page: "run", source: "panel", id },
    name: "Synthetic",
    rows: n,
    status: "completed",
    started: 0,
  };
}
test("metadata and rows are one read-only IDB snapshot; count mismatch and unfinished fail", async () => {
  const id = await createTable({
    name: "Synthetic",
    kind: "list",
    url: "",
    createdAt: 1,
    columns: ["title"],
    rowCount: 1,
    status: "completed",
  });
  await addRows(id, 0, [{ title: "X" }]);
  const before = await getTable(id);
  expect(await readCatalog(item(id, 1))).toEqual([{ title: "X" }]);
  expect(await getRows(id)).toEqual([{ title: "X" }]);
  expect(await getTable(id)).toEqual(before);
  await expect(readCatalog(item(id, 2))).rejects.toThrow("incomplete");
  await updateTable(id, { status: "partial" });
  await expect(readCatalog(item(id, 1))).rejects.toThrow("incomplete");
});
test("reads two actual-format daemon pages read-only, preserving the final row", async () => {
  call
    .mockResolvedValueOnce({ run_id: "x", status: "completed", row_count: 2, rows: [{ title: "A" }], next_offset: 1 })
    .mockResolvedValueOnce({ run_id: "x", status: "completed", row_count: 2, rows: [{ title: "B" }], next_offset: null });
  expect(await readCatalog(item("x", 2))).toEqual([{ title: "A" }, { title: "B" }]);
  expect(call.mock.calls.map(([op, q]) => [op, (q as { offset?: number })?.offset])).toEqual([
    ["get_run", 0],
    ["get_run", 1],
  ]);
});
test("invalid offset, disappearing last page, changed ID, and oversized catalogs fail closed", async () => {
  const pg = { run_id: "x", status: "completed", row_count: 2, rows: [{ title: "A" }], next_offset: null };
  for (const patch of [{ next_offset: 0 }, { next_offset: 2 }, {}, { run_id: "y" }, { status: "running" }, { row_count: 1 }]) {
    call.mockResolvedValueOnce({ ...pg, ...patch });
    await expect(readCatalog(item("x", 2))).rejects.toThrow("incomplete");
  }
  await expect(readCatalog(item("x", 5001))).rejects.toThrow("catalog-limit");
});
