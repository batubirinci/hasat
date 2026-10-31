import { describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, type RemoteJob, type Row, type ToDaemon } from "@hasat/shared";
import { columnKinds, readList, type ConcreteList } from "../src/core/extract";
import { pageLists } from "../src/core/autodetect";

vi.mock("../src/sw/robots", () => ({ assertRobots: async () => {}, robotsCheck: async () => ({ allowed: true }), respectsRobots: async () => true, politeOptions: async (o: unknown) => o }));
import { runRemote } from "../src/sw/remote";

const one = `<ul class="books"><li class="book"><a href="/b/1">Only Book</a><span class="price">£10.00</span></li></ul>`;
const none = `<ul class="books"><li class="other">Nothing here</li></ul>`;

/** One list run over these pages, detected the way the content script does; info = a page's own pageInfo answer. */
async function runOver(site: Record<string, string>, item: string, info: Record<string, object> = {}): Promise<Row[]> {
  let at = "";
  const send = async (_t: number, m: { cmd: string; list?: ConcreteList; grow?: boolean; item?: string }) => {
    document.body.innerHTML = site[at];
    if (m.cmd === "detectLists") return pageLists(document, m.item);
    if (m.cmd === "extractList") return readList(document, m.list!, m.grow);
    if (m.cmd === "listKinds") return { kinds: columnKinds(document, m.list!) };
    if (m.cmd === "pageInfo") return { httpStatus: 200, title: "Books", ...info[at] };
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
  // one page at a time: the fake tab shows the page last opened
  const job: RemoteJob = { mode: "list", url: urls[0], urls, candidate: 0, item, pagination: { method: "none" }, options: { ...DEFAULT_OPTIONS, delayMs: 0, concurrency: 1 } };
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

  it("a page whose item css matches nothing is a page without the list (empty), and its reason says the css matched nothing", async () => {
    const rows = await runOver({ "https://books.test/none": none }, "li.book");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ _status: "empty", _reason: "no_match", _error: expect.stringContaining("list li.book not found on page") });
  });

  it("a css that selects a candidate's items and more (a nav menu's li) is not read: the error names the candidate", async () => {
    const nav = `<ul class="nav">${["Home", "Laptops", "Phones", "Tablets", "About"].map((t) => `<li><a href="/${t}">${t}</a></li>`).join("")}</ul>`;
    const grid = `<ul class="grid">${[1, 2, 3, 4].map((i) => `<li class="product"><a href="/p/${i}">Laptop ${i}</a><span class="price">$${i}00</span></li>`).join("")}</ul>`;
    const rows = await runOver({ "https://shop.test/a": nav + grid, "https://shop.test/b": nav + grid }, "li");
    expect(JSON.stringify(rows)).not.toContain("Home");
    expect(rows[0]).toMatchObject({ _status: "empty", _error: expect.stringContaining("did you mean li.product (4 items)?") });
  });

  it("a 404 page, or one whose list is embedded JSON, says so rather than no_match", async () => {
    const rows = await runOver({ "https://books.test/one": one, "https://books.test/gone": none, "https://books.test/spa": none }, "li.book", {
      "https://books.test/gone": { httpStatus: 404 },
      "https://books.test/spa": { embedded: { count: 12, url_pattern: "https://books.test/spa", items_path: "$.props.books" } },
    });
    expect(rows[1]).toMatchObject({ _source_url: "https://books.test/gone", _error: "HTTP 404" });
    expect(rows[1]._reason).not.toBe("no_match");
    expect(rows[2]).toMatchObject({ _source_url: "https://books.test/spa", _status: "empty", _error: expect.stringContaining("embeds one (12 items)") });
  });
});
