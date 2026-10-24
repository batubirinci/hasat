import { afterEach, describe, expect, it, vi } from "vitest";
import type { Field, Row } from "@hasat/shared";

vi.mock("../src/sw/unblock", () => ({ unblockerPolicy: async () => ({}), clearBlockers: async () => {} }));
import { runList } from "../src/sw/list";
import type { ConcreteList } from "../src/core/extract";

const field = (name: string): Field => ({ name, selector: null, attr: "text", type: "text" });
const list = (fields: Field[]): ConcreteList => ({ container: { candidates: [{ type: "css", value: ".list" }] }, item: "div.quote", fields, auto: true });

afterEach(() => vi.unstubAllGlobals());

describe("runList keeps the fields a read grew", () => {
  it("the next read is asked with the grown fields, and their count", async () => {
    const asked: { fields: string[]; grown?: number }[] = [];
    const grown = [field("a"), field("tag_6")];
    const reads = [
      { rows: [{ a: "1", tag_6: "x" }], fields: grown, grown: 1 }, // page 1 had an item with a sixth tag
      { rows: [{ a: "1", tag_6: "x" }, { a: "2" }] }, // later reads: nothing more to grow
      { rows: [{ a: "1", tag_6: "x" }, { a: "2" }, { a: "3" }] },
    ];
    vi.stubGlobal("chrome", {
      scripting: { executeScript: async () => [] },
      tabs: {
        sendMessage: async (_: number, m: { cmd: string; list?: ConcreteList }) => {
          if (m.cmd === "netIdle") return { pending: 0, idleMs: 9999 };
          if (m.cmd !== "extractList") return { ok: true };
          asked.push({ fields: m.list!.fields.map((f) => f.name), grown: m.list!.grown });
          return reads[asked.length - 1];
        },
      },
    });
    const rows: Row[] = [];
    const emit = { rows: async (r: Row[]) => void rows.push(...r), progress: () => {} };
    const job = { kind: "list" as const, title: "", url: "https://a.test", tabId: 1, list: list([field("a")]), pagination: { method: "scroll" as const, maxPages: 3, delays: { contentLoadMs: 1 } }, options: { concurrency: 1, delayMs: 0, jitterPct: 0, timeoutMs: 200 }, clean: false };
    await runList(job, emit as never, new AbortController().signal);
    expect(asked).toEqual([{ fields: ["a"], grown: undefined }, { fields: ["a", "tag_6"], grown: 1 }, { fields: ["a", "tag_6"], grown: 1 }]);
    expect(rows).toEqual([{ a: "1", tag_6: "x" }, { a: "2" }, { a: "3" }]);
  });
});
