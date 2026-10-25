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

  it("an element of another kind after the tags (a.badge) is no member: no tag_6, nothing leaks", () => {
    // tag_5 is a series column here (one quote has five tags), so its css names the class
    list = firstPage([2, 3, 1, 4, 4, 2, 5, 3, 1, 2].map((n) => quote(tags(n))));
    show([quote(tags(5) + '<a class="badge" href="/b">NEW</a>'), quote(tags(4) + '<a class="badge" href="/b">NEW</a>')]);
    const r = readList(document, list);
    // every item of this page has the badge: a leaf of its own that first shows here (its text and link), read by its class — no series member
    expect(r.fields!.slice(list.fields.length).map((f) => [f.selector?.candidates[0].value, f.attr])).toEqual([["a.badge", "text"], ["a.badge", "href"]]);
    expect(tagNames(r.fields!)).toEqual(tagNames(list.fields));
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

describe("an automatic list adds the leaves that first show on a later page", () => {
  type Opts = { sale?: boolean; stock?: boolean; authors?: number; extra?: string };
  const card = (i: number, o: Opts = {}) =>
    `<div class="card"><h3 class="title">P${i}</h3><span class="price">$${i}</span>${o.sale ? '<span class="sale">SALE</span>' : ""}${o.stock ? '<span class="stock">Only 2 left</span>' : ""}<div class="byline">${Array.from({ length: o.authors ?? 1 }, (_, a) => `<a class="author" href="/a/${i}/${a}">A${i}.${a}</a>`).join("")}</div>${o.extra ?? ""}</div>`;
  /** the ten cards of page p (items 10p … 10p+9), o(k) the options of its k-th card */
  const page = (p: number, o: (k: number) => Opts = () => ({})) => void (document.body.innerHTML = `<div class="list">${Array.from({ length: 10 }, (_, k) => card(10 * p + k, o(k))).join("")}</div>`);
  function detected(): ConcreteList {
    page(0);
    const { fields } = autoFieldsReport([...document.querySelectorAll(".card")]);
    return { container: selectorSetFor(document.querySelector(".list")!), item: "div.card", fields, auto: true };
  }
  /** what runList does with a read: the list goes on with what the read kept */
  const after = (list: ConcreteList, r: ReturnType<typeof readList>): ConcreteList => {
    const { rows: _, ...kept } = r;
    return { ...list, ...kept };
  };
  const css = (f: { selector: { candidates: { value: string }[] } | null }) => f.selector?.candidates[0].value;
  const added = (list: ConcreteList, r: ReturnType<typeof readList>) => (r.fields ?? list.fields).slice(list.fields.length).map((f) => ({ name: f.name, css: css(f), attr: f.attr }));

  it("page 2's sale badge (30%) and page 3's second author link (40%) become columns from their page on; the rows before lack them", () => {
    const list = detected();
    expect(names(list.fields)).toEqual(["title", "price", "author", "author_url"]);
    page(1, (k) => ({ sale: [0, 3, 6].includes(k) }));
    const r2 = readList(document, list);
    expect(added(list, r2)).toEqual([{ name: "span", css: "span.sale", attr: "text" }]);
    expect(r2.grown).toBe(1);
    expect(r2.rows[0].span).toBe("SALE");
    expect("span" in r2.rows[1]).toBe(false);
    const list2 = after(list, r2);
    page(2, (k) => ({ authors: [1, 2, 4, 7].includes(k) ? 2 : 1 }));
    const r3 = readList(document, list2);
    // a series member: its css names the class, like a series column of the first page
    expect(added(list2, r3)).toEqual([
      { name: "author_2", css: ":scope > div:nth-of-type(1) > a.author:nth-of-type(2)", attr: "text" },
      { name: "author_url_2", css: ":scope > div:nth-of-type(1) > a.author:nth-of-type(2)", attr: "href" },
    ]);
    expect(r3.grown).toBe(3);
    expect(r3.rows[1]).toMatchObject({ author: "A21.0", author_2: "A21.1" });
    expect(r3.rows[1].author_url_2).toMatch(/\/a\/21\/1$/);
    expect("author_2" in r3.rows[0]).toBe(false);
    expect("span" in r3.rows[0]).toBe(false); // no badge on page 3: the sale column is left out of its rows
    expect(names(list.fields)).toEqual(["title", "price", "author", "author_url"]); // the list given is not changed
  });

  it("a leaf on 10% of a later page's items is no column: it is in rareLater, which the run carries and merges", () => {
    const list = detected();
    page(1, (k) => ({ sale: [0, 3, 6].includes(k), stock: k === 5 }));
    const r2 = readList(document, list);
    expect(names(r2.fields!)).not.toContain("stock");
    expect(r2.rareLater).toEqual([{ name: "stock", css: "span.stock", items: 1 }]);
    page(2, (k) => ({ stock: k === 8 }));
    const r3 = readList(document, after(list, r2));
    expect(r3.fields).toBeUndefined();
    expect(r3.rareLater).toEqual([{ name: "stock", css: "span.stock", items: 1 }]); // one entry, the most items one read had it in
    // on a page where 30% have it, it is a column, and no longer left out
    page(3, (k) => ({ stock: [1, 4, 9].includes(k) }));
    const r4 = readList(document, after(after(list, r2), r3));
    expect(added(after(list, r2), r4)).toEqual([{ name: "stock", css: "span.stock", attr: "text" }]);
    expect(r4.rareLater ?? []).toEqual([]);
  });

  it("reading page 2 again adds nothing and gives the very rows the first read gave", () => {
    const list = detected();
    page(1, (k) => ({ sale: [0, 3, 6].includes(k), stock: k === 5 }));
    const a = readList(document, list);
    const b = readList(document, after(list, a));
    expect(b.fields).toBeUndefined();
    expect(b.declined).toBeUndefined();
    expect(b.rows).toEqual(a.rows);
    expect(readList(document, after(after(list, a), b)).rows).toEqual(a.rows);
  });

  it("the first read (grow false) adds nothing and tallies nothing", () => {
    const list = detected();
    page(1, (k) => ({ sale: [0, 3, 6].includes(k), stock: k === 5 }));
    const r = readList(document, list, false);
    expect(r.fields).toBeUndefined();
    expect(r.rareLater).toBeUndefined();
    expect("span" in r.rows[0]).toBe(false);
  });

  it("a list with fields_add (no longer automatic) never grows", () => {
    const list = detected();
    const given: ConcreteList = { container: list.container, item: list.item, fields: [...list.fields, ...cssFields([{ name: "badge", css: "em.badge" }])] };
    page(1, (k) => ({ sale: [0, 3, 6].includes(k), stock: k === 5 }));
    const r = readList(document, given);
    expect(r).toEqual({ rows: r.rows });
    expect("span" in r.rows[0]).toBe(false);
  });

  const statuses = (cls: string, k: number) =>
    Array.from({ length: 15 }, (_, j) => j)
      .filter((j) => (j < 5 ? k < 3 : k < 6)) // the first five on 3 items, the other ten on 6
      .map((j) => `<span class="${cls}-${String.fromCharCode(97 + j)}">${cls} ${j}</span>`)
      .join("");

  it("a page with 15 new leaves adds its 10 most frequent; the rest are left out for the run, so a re-read adds none of them", () => {
    const list = detected();
    page(1, (k) => ({ extra: statuses("status", k) }));
    const r = readList(document, list);
    expect(r.grown).toBe(10);
    expect(added(list, r).map((f) => f.name)).toEqual(["f", "g", "h", "i", "j", "k", "l", "m", "n", "o"].map((c) => `status_${c}`));
    expect(r.rareLater!.map((x) => [x.name, x.items])).toEqual(["a", "b", "c", "d", "e"].map((c) => [`status_${c}`, 3]));
    const again = readList(document, after(list, r));
    expect(again.fields).toBeUndefined();
    expect(again.rows).toEqual(r.rows);
  });

  it("a run adds 20 leaves at most, 10 per read: a third page with new leaves finds the run full", () => {
    let list = detected();
    for (const [p, cls] of [[1, "status"], [2, "count"]] as const) {
      page(p, (k) => ({ extra: statuses(cls, k) }));
      list = after(list, readList(document, list));
    }
    expect(list.grown).toBe(20);
    page(3, (k) => ({ extra: statuses("tag", k) }));
    const r = readList(document, list);
    expect(r.fields).toBeUndefined();
    expect(r.rareLater!.map((x) => x.name)).toContain("tag_o");
  });

  it("a positional css that reads another element on the page's other items is skipped (and left out for the run)", () => {
    // page 1: a price alone; page 2: a bare NEW span after it on 30%, a was-price there on the other 70%
    const cardOf = (i: number, after = "") => `<div class="card"><h3 class="title">P${i}</h3><div class="prices"><span class="price">$${i}</span>${after}</div></div>`;
    document.body.innerHTML = `<div class="list">${Array.from({ length: 10 }, (_, i) => cardOf(i)).join("")}</div>`;
    const { fields } = autoFieldsReport([...document.querySelectorAll(".card")]);
    const list: ConcreteList = { container: selectorSetFor(document.querySelector(".list")!), item: "div.card", fields, auto: true };
    document.body.innerHTML = `<div class="list">${Array.from({ length: 10 }, (_, k) => cardOf(10 + k, k < 3 ? "<span>NEW</span>" : '<span class="was">$99</span>')).join("")}</div>`;
    const r = readList(document, list);
    // span:nth-of-type(2) is NEW on three items and the was-price on seven: no column; the was-price has a css of its own
    expect(added(list, r)).toEqual([{ name: "price_2", css: "span.was", attr: "text" }]);
    expect(r.rows.flatMap((row) => Object.values(row))).not.toContain("NEW");
    expect(r.rareLater).toEqual([{ name: "span", css: ":scope > div:nth-of-type(1) > span:nth-of-type(2)", items: 3 }]);
    expect(r.declined).toEqual([":scope > div:nth-of-type(1) > span:nth-of-type(2)"]);
  });
});
