import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { exportRun, type Deps } from "../src/api";
import { openStore } from "../src/store";

const WARN = "1 rows → sheet Data (the sheet's header changed while delivering: …)";
vi.mock("../src/sinks", async (orig) => {
  const m = await orig<typeof import("../src/sinks")>();
  return { ...m, deliver: async () => Promise.reject(new m.DeliveredWithWarning(WARN)) };
});

describe("export_run to a sink that delivered with a warning (the Sheets header changed under it)", () => {
  it("answers the warning as its result, not as a failure to retry (the rows are in the sheet)", async () => {
    const home = mkdtempSync(join(tmpdir(), "s61-xw-"));
    const store = openStore(join(home, "t.db"));
    store.createRun("11111111-1111-4111-8111-111111111111", "headless", JSON.stringify({ mode: "list" }));
    store.addRows("11111111-1111-4111-8111-111111111111", 0, [{ a: "1" }]);
    const d = { cfg: { home, sinks: { sheet: { type: "sheets", serviceAccountFile: "/x.json", spreadsheetId: "s", sheet: "Data" } } }, store } as unknown as Deps;
    await expect(exportRun(d, { run_id: "11111111-1111-4111-8111-111111111111", sink: "sheet" })).resolves.toEqual({ run_id: "11111111-1111-4111-8111-111111111111", sink: "sheet", result: WARN, rows: 1 });
  });
});
