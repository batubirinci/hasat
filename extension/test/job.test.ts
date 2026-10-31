import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, type Field, type Row } from "@hasat/shared";
import { getRows, getTable } from "../src/db";
import type { Emit } from "../src/jobs";

// the runners send these rows as they are: what is tested is the cleaning after them
let sent: Row[] = [];
const send = async (_job: unknown, emit: Emit) => emit.rows(sent, 0);
vi.mock("../src/sw/list", () => ({ runList: (job: unknown, emit: Emit) => send(job, emit) }));
vi.mock("../src/sw/details", () => ({ runDetails: (job: unknown, emit: Emit) => send(job, emit) }));
vi.mock("../src/sw/remote", () => ({ runMode: async () => {} }));
import { runJob } from "../src/sw/job";

const field = (name: string): Field => ({ name, selector: null, attr: "text", type: "text" });
const container = { candidates: [{ type: "css" as const, value: "ul" }] };

describe("a side-panel run's cleaning keeps the columns picked in the panel, as the daemon's run of the saved recipe does", () => {
  it("a list: a picked column empty in every row, a picked duplicate and a picked echo stay", async () => {
    sent = [1, 2, 3, 4, 5].map((i) => ({ title: `T${i}`, badge: "", title_again: `T${i}`, reviews: `${i} reviews`, n: `${i}` }));
    const fields = ["title", "badge", "title_again", "reviews", "n"].map(field);
    const r = await runJob(
      { kind: "list", title: "t", url: "https://a.test/l", tabId: 1, list: { container, item: "li", fields }, pagination: { method: "none" }, options: DEFAULT_OPTIONS, clean: true },
      () => {},
      new AbortController().signal,
    );
    expect(await getRows(r.tableId)).toEqual(sent);
    expect((await getTable(r.tableId))?.columns).toEqual(["title", "title_again", "reviews", "n", "badge"]);
  });

  it("details: an elements step's picked column empty on every page stays; an action's empty column is still cleaned away", async () => {
    sent = [{ _url: "https://a.test/p", title: "T", badge: "", brand: "", _status: "ok" }];
    const r = await runJob(
      { kind: "details", title: "t", url: "https://a.test/p", urls: ["https://a.test/p"], steps: [{ kind: "elements", fields: ["title", "badge"].map(field) }, { kind: "action", action: "json_ld" }], options: DEFAULT_OPTIONS, clean: true },
      () => {},
      new AbortController().signal,
    );
    expect(await getRows(r.tableId)).toEqual([{ _url: "https://a.test/p", title: "T", badge: "", _status: "ok" }]);
  });
});
