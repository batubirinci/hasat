import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { RemoteJob, Row } from "@hasat/shared";
import { getRun, scrape, type Deps } from "../src/api";
import type { Hub, HubConn, RunEvent } from "../src/hub";
import { openStore } from "../src/store";

function deps(events: RunEvent[]): Deps {
  const home = mkdtempSync(join(tmpdir(), "hasat-clean-"));
  const store = openStore(join(home, "t.db"));
  const conn = { id: "c1", kind: "headless" } as HubConn;
  const hub = {
    run: (_c: HubConn, _id: string, _job: RemoteJob, on: (e: RunEvent) => void) => setTimeout(() => events.forEach(on), 0),
    pick: () => undefined,
    list: () => [{ id: "c1" }],
  } as unknown as Hub;
  return { cfg: { home, port: 0, token: "t", extensionDir: "" }, store, hub, instance: async () => conn };
}

describe("cleaning_dropped", () => {
  it("json.fields named columns survive duplicate cleaning, and the answer lists what a rule dropped", async () => {
    const rows: Row[] = Array.from({ length: 6 }, (_, i) => ({ objectID: i, id: i, noise: "" }));
    const d = deps([{ type: "rows", startIdx: 0, rows }, { type: "done", status: "completed" }]);
    const r = await scrape(d, { mode: "json", url: "https://hn.test/item.json", json: { fields: [{ name: "id", path: "$.id" }, { name: "objectID", path: "$.objectID" }] } });
    expect(r.columns).toEqual(expect.arrayContaining(["id", "objectID"]));
    expect(r.cleaning_dropped).toEqual([{ column: "noise", rule: "empty" }]);
    expect((await getRun(d, { run_id: r.run_id })).cleaning_dropped).toEqual([{ column: "noise", rule: "empty" }]);
    expect(r.rows[0].id).toBe(0);
  });
});
