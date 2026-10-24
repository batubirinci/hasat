import { beforeEach, describe, expect, it } from "vitest";
import { extractList, readList, type ConcreteList } from "../src/core/extract";
import { autoFieldsReport, cssFields } from "../src/core/fields";
import { selectorSetFor } from "../src/core/selectors";

// quotes.toscrape.com: page 1 has quotes with at most five tags, a later page one with six, one with seven
const tag = (t: number, cls = "tag") => `<a class="${cls}" href="/tag/t${t}/">t${t}</a>`;
const tags = (n: number, cls = "tag") => Array.from({ length: n }, (_, t) => tag(t, cls)).join("");
const quote = (inner: string) => `<div class="quote"><span class="text">Quote</span><div class="tags">${inner}</div></div>`;
const show = (html: string[]) => void (document.body.innerHTML = `<div class="list">${html.join("")}</div>`);
/** the list as a first page of these quotes detects it */
function firstPage(html: string[]): ConcreteList {
  show(html);
  const { fields } = autoFieldsReport([...document.querySelectorAll(".quote")]);
  return { container: selectorSetFor(document.querySelector(".list")!), item: "div.quote", fields, auto: true };
}
const names = (fields: { name: string }[]) => fields.map((f) => f.name);
const tagNames = (fields: { name: string }[]) => names(fields).filter((n) => /^tag/.test(n));
const FIVE = [2, 3, 1, 4, 5, 2, 3, 5, 1, 2].map((n) => quote(tags(n)));

describe("readList grows an automatic list when a series goes on past its columns", () => {
  let list: ConcreteList;
  beforeEach(() => {
    list = firstPage(FIVE);
  });

  it("the sixth and seventh tag of later quotes become columns that continue the names: tag_6, tag_url_6, tag_7, tag_url_7", () => {
    expect(tagNames(list.fields)).not.toContain("tag_6");
    show([quote(tags(2)), quote(tags(6)), quote(tags(3)), quote(tags(7))]);
    const r = readList(document, list);
    expect(tagNames(r.fields!).slice(-4)).toEqual(["tag_6", "tag_url_6", "tag_7", "tag_url_7"]);
    expect(r.grown).toBe(4);
    expect(r.rows[1].tag_6).toBe("t5");
    expect(r.rows[1].tag_url_6).toMatch(/\/tag\/t5\/$/);
    expect(r.rows[3]).toMatchObject({ tag_6: "t5", tag_7: "t6" });
    // an item that has no sixth tag has no such key, as the rows of the earlier pages have none
    expect("tag_6" in r.rows[0]).toBe(false);
    expect("tag_7" in r.rows[2]).toBe(false);
    expect(names(list.fields)).not.toContain("tag_7"); // the list it was given is not changed
  });

  it("the new columns' css names the classes of the element, like a series column found on the first page", () => {
    show([quote(tags(6))]);
    const f = readList(document, list).fields!.find((x) => x.name === "tag_6")!;
    expect(f.selector?.candidates[0].value).toBe(":scope > div:nth-of-type(1) > a.tag:nth-of-type(6)");
  });

  it("the next read takes the grown fields along: no further growth, the rows of every item carry tag_6", () => {
    show([quote(tags(6))]);
    const r = readList(document, list);
    show([quote(tags(6)), quote(tags(3))]);
    const next = readList(document, { ...list, fields: r.fields!, grown: r.grown });
    expect(next.fields).toBeUndefined();
    expect(next.rows[0].tag_6).toBe("t5");
  });

  it("does not grow when nothing continues: fields stay undefined", () => {
    show([quote(tags(5)), quote(tags(2))]);
    const r = readList(document, list);
    expect(r.fields).toBeUndefined();
    expect(r.rows).toHaveLength(2);
  });

  it("an element of another kind after the tags (a.badge) is no member: nothing grows, nothing leaks", () => {
    // tag_5 is a series column here (one quote has five tags), so its css names the class
    list = firstPage([2, 3, 1, 4, 4, 2, 5, 3, 1, 2].map((n) => quote(tags(n))));
    show([quote(tags(5) + '<a class="badge" href="/b">NEW</a>'), quote(tags(4) + '<a class="badge" href="/b">NEW</a>')]);
    const r = readList(document, list);
    expect(r.fields).toBeUndefined();
    expect(r.rows[0]).not.toHaveProperty("tag_6");
    // the fifth column reads the tag where there is one and nothing where the badge sits
    expect(r.rows[0].tag_5).toBe("t4");
    expect(r.rows[1].tag_5).toBe("");
  });

  it("a list whose fields the agent gave never grows, and extractList reads just those columns", () => {
    const given: ConcreteList = { container: list.container, item: list.item, fields: list.fields };
    show([quote(tags(7))]);
    const r = readList(document, given);
    expect(r.fields).toBeUndefined();
    expect("tag_6" in r.rows[0]).toBe(false);
    expect("tag_6" in extractList(document, given)[0]).toBe(false);
  });

  it("extractList is the rows of readList, grown columns included", () => {
    show([quote(tags(6))]);
    expect(extractList(document, list)[0].tag_6).toBe("t5");
  });

  it("returns no rows when the container is gone", () => {
    document.body.innerHTML = "<p>empty</p>";
    expect(readList(document, list)).toEqual({ rows: [] });
  });
});

describe("readList's limits", () => {
  const span = (t: number) => `<span class="tag">t${t}</span>`;
  const spans = (n: number) => `<div class="quote"><span class="text">Q</span><div class="tags">${Array.from({ length: n }, (_, t) => span(t)).join("")}</div></div>`;
  const spanList = () => firstPage([2, 3, 1, 4, 4, 2, 3, 3, 1, 4].map(spans));

  it("at most 5 members beyond the last original one in a read; reading on from the grown columns adds nothing", () => {
    const list = spanList();
    expect(tagNames(list.fields)).toEqual(["tag", "tag_2", "tag_3", "tag_4"]);
    show([spans(20)]);
    const a = readList(document, list);
    expect(tagNames(a.fields!).slice(4)).toEqual(["tag_5", "tag_6", "tag_7", "tag_8", "tag_9"]);
    expect(a.grown).toBe(5);
    const b = readList(document, { ...list, fields: a.fields!, grown: a.grown });
    expect(b.fields).toBeUndefined();
    expect(b.rows[0].tag_9).toBe("t8");
    expect("tag_10" in b.rows[0]).toBe(false);
  });

  it("at most 10 new fields in a run: three series of an item grow five each, the third finds the run full", () => {
    const series = (cls: string, n: number) => `<div class="${cls}s">${Array.from({ length: n }, (_, t) => `<span class="${cls}">${cls}${t}</span>`).join("")}</div>`;
    const quoteOf = (n: number) => `<div class="quote">${series("tag", n)}${series("category", n)}${series("status", n)}</div>`;
    const list = firstPage([2, 2, 2, 2, 2].map(quoteOf));
    show([quoteOf(20)]);
    const r = readList(document, list);
    expect(r.grown).toBe(10);
    const added = names(r.fields!).filter((x) => !names(list.fields).includes(x));
    expect(added).toEqual(["tag_3", "tag_4", "tag_5", "tag_6", "tag_7", "category_3", "category_4", "category_5", "category_6", "category_7"]);
  });

  it("the cap of 10 counts fields, a link member being two: five members of a.tag are the whole run", () => {
    const list = firstPage([2, 3, 1, 4, 4, 2, 3, 3, 1, 4].map((n) => quote(tags(n))));
    show([quote(tags(14))]);
    const a = readList(document, list);
    expect(a.grown).toBe(10);
    expect(tagNames(a.fields!).slice(-2)).toEqual(["tag_9", "tag_url_9"]);
    show([quote(tags(14))]);
    expect(readList(document, { ...list, fields: a.fields!, grown: a.grown }).fields).toBeUndefined();
  });
});

describe("growth is a fixed point: a column read later depends on the original columns only", () => {
  const am = (n: number) => `<div class="quote"><span class="text">Q</span><div class="am">${Array.from({ length: n }, (_, t) => `<span class="tag">t${t}</span>`).join("")}</div></div>`;
  const nine = [2, 3, 2, 3, 2, 3, 2, 3, 2].map(am);

  it("a second read of the same page grows nothing and gives the very rows the first gave", () => {
    const list = firstPage([...nine, am(30)]);
    expect(tagNames(list.fields)).toEqual(["tag", "tag_2", "tag_3", "tag_4", "tag_5", "tag_6", "tag_7", "tag_8"]); // 3 with 20% of the items, 5 more by the series rule
    const a = readList(document, list);
    expect(tagNames(a.fields!).slice(8)).toEqual(["tag_9", "tag_10", "tag_11", "tag_12", "tag_13"]);
    const b = readList(document, { ...list, fields: a.fields!, grown: a.grown });
    expect(b.fields).toBeUndefined();
    expect(b.rows).toEqual(a.rows);
    const c = readList(document, { ...list, fields: a.fields!, grown: a.grown });
    expect(c.rows).toEqual(a.rows);
    expect(a.rows[9].tag_13).toBe("t12");
    expect("tag_14" in a.rows[9]).toBe(false);
  });

  it("in one read a 10-tag and a 20-tag item add tag_6 to tag_10 only, five past the page-1 maximum, not five past each other", () => {
    const spans = (n: number) => `<div class="quote"><span class="text">Q</span><div class="tags">${Array.from({ length: n }, (_, t) => `<span class="tag">t${t}</span>`).join("")}</div></div>`;
    const list = firstPage([2, 3, 1, 4, 5, 2, 3, 5, 1, 2].map(spans));
    expect(tagNames(list.fields).at(-1)).toBe("tag_5");
    show([spans(10), spans(20)]);
    const r = readList(document, list);
    expect(tagNames(r.fields!).slice(5)).toEqual(["tag_6", "tag_7", "tag_8", "tag_9", "tag_10"]);
    expect(r.rows[1].tag_10).toBe("t9");
    expect("tag_11" in r.rows[1]).toBe(false);
    expect(readList(document, { ...list, fields: r.fields!, grown: r.grown }).rows).toEqual(r.rows);
  });

  it("grow false reads the columns it is given: nothing grows, the rows lack what the page holds beyond them", () => {
    const list = firstPage(FIVE);
    show([quote(tags(7))]);
    const r = readList(document, list, false);
    expect(r.fields).toBeUndefined();
    expect("tag_6" in r.rows[0]).toBe(false);
    expect(readList(document, list, true).fields).toBeDefined();
  });
});

describe("reading with growth costs about what a plain read does", () => {
  const alpha = (n: number) => String.fromCharCode(97 + Math.floor(n / 26), 97 + (n % 26));
  const best = (f: () => void) => Math.min(...[0, 1, 2].map(() => (([t]) => (f(), performance.now() - t))([performance.now()])));

  it("50 items of 200 fields: at most 1.5 times the plain read (the fields are resolved once; no series column, no scan)", () => {
    const item = `<div class="quote">${Array.from({ length: 10 }, (_, g) => `<div>${Array.from({ length: 20 }, (_, j) => `<span class="f${alpha(g * 20 + j)}">v${g * 20 + j}</span>`).join("")}</div>`).join("")}</div>`;
    show(Array(50).fill(item));
    const fields = cssFields(Array.from({ length: 200 }, (_, k) => ({ name: `f${k}`, css: `span.f${alpha(k)}` })));
    const base = { container: selectorSetFor(document.querySelector(".list")!), item: "div.quote", fields };
    const plain = best(() => readList(document, base));
    const grown = best(() => readList(document, { ...base, auto: true }));
    expect(readList(document, { ...base, auto: true }).fields).toBeUndefined();
    console.log("ratio", (grown / plain).toFixed(2), plain.toFixed(0), grown.toFixed(0));
    expect(grown / plain).toBeLessThan(1.5);
  });
});
