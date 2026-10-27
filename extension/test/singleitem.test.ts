import { describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, type RemoteJob, type Row, type ToDaemon } from "@hasat/shared";
import { columnKinds, readList, type ConcreteList } from "../src/core/extract";
import { pageLists } from "../src/core/autodetect";

vi.mock("../src/sw/robots", () => ({ assertRobots: async () => {}, robotsCheck: async () => ({ allowed: true }), respectsRobots: async () => true, politeOptions: async (o: unknown) => o }));
import { runRemote } from "../src/sw/remote";

const one = `<ul class="books"><li class="book"><a href="/b/1">Only Book</a><span class="price">£10.00</span></li></ul>`;
const none = `<ul class="books"><li class="other">Nothing here</li></ul>`;

/** One list run over these pages, detected the way the content script does. */
async function runOver(site: Record<string, string>, item: string): Promise<Row[]> {
  let at = "";
  const send = async (_t: number, m: { cmd: string; list?: ConcreteList; grow?: boolean; item?: string }) => {
    document.body.innerHTML = site[at];
    if (m.cmd === "detectLists") return pageLists(document, m.item);
    if (m.cmd === "extractList") return readList(document, m.list!, m.grow);
    if (m.cmd === "listKinds") return { kinds: columnKinds(document, m.list!) };
    if (m.cmd === "pageInfo") return { httpStatus: 200, title: "Books" };
    if (m.cmd === "signInWall") return { wall: false };
    return {};
  };
  vi.stubGlobal("chrome", {
    tabs: { create: async (o: { url: string }) => ((at = o.url), { id: 1 }), get: async () => ({ status: "complete" }), remove: async () => {}, sendMessage: send },
    scripting: { executeScript: async () => [] },
    storage: { session: { set: async () => {}, remove: async () => {} }, local: { get: async () => ({}) } },
  });
  const out: ToDaemon[] = [];
  const urls = Object.keys(site);
  const job: RemoteJob = { mode: "list", url: urls[0], urls, candidate: 0, item, pagination: { method: "none" }, options: { ...DEFAULT_OPTIONS, delayMs: 0 } };
  await runRemote("r", job, (m) => out.push(m), new AbortController().signal);
  vi.unstubAllGlobals();
  return out.flatMap((m) => (m.type === "rows" ? m.rows : [])).map(({ _fetched_at: _, ...r }) => r as Row);
}

describe("an explicit item css is applied directly", () => {
  it("a page with one matching item is one row, not an empty list", async () => {
    const rows = await runOver({ "https://books.test/one": one }, "li.book");
    expect(rows.some((r) => r._status)).toBe(false);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0])).toContain("Only Book");
  });

  it("a page whose item css matches nothing is no_match, not an empty list", async () => {
    const rows = await runOver({ "https://books.test/none": none }, "li.book");
    expect(rows).toHaveLength(1);
    expect(rows[0]._status).not.toBe("empty");
    expect(rows[0]._reason).toBe("no_match");
  });
});
