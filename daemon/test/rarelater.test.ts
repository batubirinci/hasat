import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { RareField, RemoteJob, Row } from "@hasat/shared";
import { getRun, scrape, type Deps } from "../src/api";
import type { HubConn, RunEvent } from "../src/hub";
import { openStore } from "../src/store";

/** A daemon whose browser answers a run with rows and a done that carries rareLater. */
function deps(rows: Row[], rareLater?: unknown, end: object = {}): Deps {
  const home = mkdtempSync(join(tmpdir(), "s61-rl-"));
  const conn = { id: "c1", kind: "headless" } as HubConn;
  const hub = {
    run: (_c: HubConn, _id: string, _job: RemoteJob, on: (e: RunEvent) => void) =>
      setTimeout(() => {
        on({ type: "rows", startIdx: 0, rows });
        on({ type: "done", status: "completed", ...(rareLater ? { rareLater } : {}), ...end } as RunEvent);
      }, 0),
  };
  return { cfg: { home, port: 0, token: "t", extensionDir: "" }, store: openStore(join(home, "t.db")), hub, instance: async () => conn } as unknown as Deps;
}
const leaf = (i: number, css = `span.l${i}`): RareField => ({ name: `leaf_${i}`, css, items: 20 - i });
const rows = Array.from({ length: 30 }, (_, i) => ({ title: `t${i}`, text: "x".repeat(300) }));

describe("fields_rare_later: the leaves of a list run's later pages that never became columns", () => {
  it("are kept on the run and shown in scrape and get_run: the first 10, fields_rare_later_more counting the rest", async () => {
    const later = Array.from({ length: 14 }, (_, i) => leaf(i));
    const d = deps(rows, later);
    const v = await scrape(d, { url: "https://a.test/list", item: "li" });
    expect(v.fields_rare_later).toEqual(later.slice(0, 10));
    expect(v.fields_rare_later_more).toBe(4);
    await expect(getRun(d, { run_id: v.run_id, limit: 0 })).resolves.toMatchObject({ fields_rare_later: later.slice(0, 10), fields_rare_later_more: 4 });
  });

  it("none: no key; a css over 200 characters is never cut, it is counted instead; a malformed entry is dropped at the door", async () => {
    const plain = await scrape(deps(rows), { url: "https://a.test/list", item: "li" });
    expect("fields_rare_later" in plain && plain.fields_rare_later !== undefined).toBe(false);
    const long = leaf(1, `div > ${"span ".repeat(60)}`);
    const v = await scrape(deps(rows, [leaf(0), long, { name: 3 }, null]), { url: "https://a.test/list", item: "li" });
    expect(v.fields_rare_later).toEqual([leaf(0)]);
    expect(v.fields_rare_later_more).toBe(1);
  });

  it("stay inside a small response budget: entries are cut (whole), never the answer over it, never a css", async () => {
    const later = Array.from({ length: 10 }, (_, i) => leaf(i, `div.c${i} > ${"span.x ".repeat(25)}`.trim()));
    const v = await scrape(deps(rows, later), { url: "https://a.test/list", item: "li", max_response_chars: 2000 });
    expect(JSON.stringify(v).length).toBeLessThanOrEqual(2000);
    const shown = v.fields_rare_later ?? [];
    expect(shown.length).toBeLessThan(10);
    for (const f of shown) expect(later).toContainEqual(f); // whole entries, css as it was
    expect(v.fields_rare_later_more).toBe(10 - shown.length);
  });
});

describe("a list run that stopped at a sign-in wall (stopReason login_required)", () => {
  const WALL = 'pagination stopped at a sign-in wall (login_required): the site shows more only to a signed-in user — use browser: "chrome" or use_session: true (the user\'s own Chrome session) if the user agrees';

  it("scrape and get_run say so in the hint, kept on the run", async () => {
    const d = deps(rows, undefined, { stopReason: "login_required" });
    const v = await scrape(d, { url: "https://a.test/list", item: "li" });
    expect(v.hint).toContain(WALL);
    expect((await getRun(d, { run_id: v.run_id, limit: 0 })).hint).toContain(WALL);
  });

  it("a run with no rows says it too, before the no-rows hint", async () => {
    const v = await scrape(deps([], undefined, { stopReason: "login_required" }), { url: "https://a.test/list", item: "li" });
    expect(v.row_count).toBe(0);
    expect(v.hint).toBe(`${WALL}; No rows — call detect_lists to see the lists on this page and pass item`);
  });

  it("none, or one the daemon does not know: no word of it", async () => {
    expect((await scrape(deps(rows), { url: "https://a.test/list", item: "li" })).hint ?? "").not.toContain("sign-in wall");
    expect((await scrape(deps(rows, undefined, { stopReason: "<b>x</b>" }), { url: "https://a.test/list", item: "li" })).hint ?? "").not.toContain("sign-in wall");
  });
});
