import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getRun, scrape, toRemoteJob, type Deps } from "../src/api";
import type { Hub, HubConn, RunEvent } from "../src/hub";
import { detectArgs, scrapeArgs } from "../src/schemas";
import { openStore } from "../src/store";

function deps(events: RunEvent[], delayMs = 0): Deps {
  const store = openStore(join(mkdtempSync(join(tmpdir(), "s61-api-")), "t.db"));
  const conn = { id: "c1", kind: "headless" } as HubConn;
  const hub = {
    run: (_c: HubConn, _id: string, _job: unknown, on: (e: RunEvent) => void) => void setTimeout(() => events.forEach(on), delayMs),
    detect: async () => [],
  } as unknown as Hub;
  return { cfg: { home: tmpdir(), port: 0, token: "t", extensionDir: "" }, store, hub, instance: async () => conn };
}

describe("toRemoteJob", () => {
  it("list defaults: candidate 0, no pagination", () => {
    expect(toRemoteJob(scrapeArgs.parse({ url: "https://a.test" }))).toMatchObject({ mode: "list", candidate: 0, pagination: { method: "none" } });
  });
  it("passes the item signature from detect_lists", () => {
    expect(toRemoteJob(scrapeArgs.parse({ url: "https://a.test", item: "div.card" }))).toMatchObject({ candidate: 0, item: "div.card" });
  });
  it("navigate/click_button need next_css", () => {
    expect(() => toRemoteJob(scrapeArgs.parse({ url: "https://a.test", pagination: { method: "navigate" } }))).toThrow(/next_css/);
  });
  it("details default to json_ld unless fields are given", () => {
    expect(toRemoteJob(scrapeArgs.parse({ mode: "details", urls: ["https://a.test/1"] }))).toMatchObject({ mode: "details", actions: ["json_ld"] });
    expect(toRemoteJob(scrapeArgs.parse({ mode: "details", urls: ["https://a.test/1"], fields: [{ name: "t", css: "h1" }] }))).toMatchObject({ actions: [] });
  });
  it("only http(s) URLs reach the browser", () => {
    for (const bad of ["file:///etc/passwd", "chrome://settings", "javascript:alert(1)", "chrome-extension://x/pair.html"]) {
      expect(() => detectArgs.parse({ url: bad })).toThrow(/http/);
      expect(() => scrapeArgs.parse({ url: bad })).toThrow(/http/);
      expect(() => scrapeArgs.parse({ mode: "details", urls: ["https://a.test", bad] })).toThrow(/http/);
    }
    expect(scrapeArgs.parse({ url: "http://127.0.0.1:8080/x" }).url).toBe("http://127.0.0.1:8080/x");
  });
  it("details need urls", () => {
    expect(() => toRemoteJob(scrapeArgs.parse({ mode: "details" }))).toThrow(/urls/);
  });
});

describe("scrape", () => {
  it("stores rows, cleans empty columns and completes", async () => {
    const d = deps([{ type: "rows", startIdx: 0, rows: [{ a: "1", e: "" }, { a: "2", e: "" }] }, { type: "done", status: "completed" }]);
    expect(await scrape(d, { url: "https://a.test" })).toMatchObject({ status: "completed", row_count: 2, columns: ["a"], rows: [{ a: "1" }, { a: "2" }] });
  });

  it("a failure after some rows is partial and keeps the error", async () => {
    const d = deps([{ type: "rows", startIdx: 0, rows: [{ a: "1" }] }, { type: "done", status: "failed", error: "boom" }]);
    expect(await scrape(d, { url: "https://a.test" })).toMatchObject({ status: "partial", row_count: 1, error: "boom" });
  });

  it("returns running after wait_seconds; get_run pages the finished run", async () => {
    const d = deps([{ type: "rows", startIdx: 0, rows: [{ a: "1" }, { a: "2" }, { a: "3" }] }, { type: "done", status: "completed" }], 300);
    const r = await scrape(d, { url: "https://a.test", wait_seconds: 0 });
    expect(r.status).toBe("running");
    await new Promise((res) => setTimeout(res, 400));
    expect(getRun(d, { run_id: r.run_id, offset: 1, limit: 1 })).toMatchObject({ status: "completed", row_count: 3, rows: [{ a: "2" }], next_offset: 2 });
  });
});
