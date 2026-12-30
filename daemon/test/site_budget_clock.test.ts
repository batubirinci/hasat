import { createRequire } from "node:module";
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
import { expect, it } from "vitest";
import { createTrafficLedger, TRAFFIC_DAY } from "../src/site_budget";

it("samples the wall clock only after SQLite has acquired each write transaction, and keeps real rollback fail-closed", () => {
  const raw = new DatabaseSync(":memory:");
  raw.exec("CREATE TABLE runs(recipe_id TEXT,status TEXT)");
  const events: string[] = [];
  // Run real SQLite, instrument only ordering of the wall-clock sample and acquisition.
  const db = new Proxy(raw, { get(target, key) {
    if (key === "exec") return (sql: string) => { target.exec(sql); events.push(sql); };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  let now = 2 * TRAFFIC_DAY;
  const ledger = createTrafficLedger(db, () => { events.push("clock"); return now; });
  const host = "catalog.test", url = new URL("https://" + host);
  const write = (fn: () => unknown) => {
    events.length = 0; fn();
    expect(events).toEqual(["BEGIN IMMEDIATE", "clock", "COMMIT"]);
  };
  try {
    write(() => ledger.configure(host, 10));
    write(() => expect(ledger.reserve(url)).toEqual({allowed:true}));
    now--;
    expect(() => ledger.configure(host, 10)).toThrow(/clock moved backwards/);
    expect(() => ledger.reserve(url)).toThrow(/clock moved backwards/);
    expect(() => ledger.retire(host)).toThrow(/clock moved backwards/);
    expect(ledger.status()[0]).toMatchObject({used:1,clockBlocked:true});
    now += TRAFFIC_DAY + 1;
    write(() => ledger.retire(host));
    expect(ledger.status()).toEqual([]);
  } finally { raw.close(); }
});
