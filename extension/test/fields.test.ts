import { describe, expect, it } from "vitest";
import { load } from "./load";
import { extractRow } from "../src/core/extract";
import { autoFields, autoFieldsReport, fieldsForElement, nameFor, snake, unique } from "../src/core/fields";

describe("autoFields", () => {
  it("derives semantic, typed fields from the cards", () => {
    const doc = load("cards.html");
    const fields = autoFields([...doc.querySelectorAll(".product-wrapper")]);
    expect(fields.map((f) => [f.name, f.attr, f.type])).toEqual([
      ["image", "src", "image"],
      ["price", "text", "price"],
      ["title", "text", "text"],
      ["title_url", "href", "link"],
      ["description", "text", "text"],
      ["review_count", "text", "text"],
      ["review_count_2", "text", "number"],
      ["rating", "data-rating", "number"],
    ]);
  });
});

describe("autoFields with text the site cut short", () => {
  const card = (name: string, shown: string) => `<div class="card"><a class="title" itemprop="name" href="/p" title="${name}">${shown}</a><span class="price">$1</span></div>`;
  const fieldsOf = (html: string) => {
    document.body.innerHTML = "<div class='list'>" + html + "</div>";
    const items = [...document.querySelectorAll(".card")];
    const fields = autoFields(items);
    return { fields, rows: items.map((c) => extractRow(c, fields)) };
  };

  it("reads the whole value from title when the text ends in an ellipsis", () => {
    const { fields, rows } = fieldsOf(card("Asus VivoBook Max", "Asus VivoBook...") + card("Packard 255 G2", "Packard 255 G2") + card("Acer Aspire A515", "Acer Aspire A5…"));
    expect(fields[0]).toMatchObject({ name: "name", attr: "title" });
    expect(rows.map((r) => r.name)).toEqual(["Asus VivoBook Max", "Packard 255 G2", "Acer Aspire A515"]);
  });

  it("reads title from the first page on, before any cut text shows up", () => {
    expect(fieldsOf(card("Asus VivoBook Max", "Asus VivoBook Max") + card("Packard", "Packard")).fields[0].attr).toBe("title");
  });

  it("keeps the text when an item's title is another value or missing", () => {
    expect(fieldsOf(card("Buy now", "Asus VivoBook...") + card("Packard", "Packard")).fields[0].attr).toBe("text");
    const bare = `<div class="card"><a class="title" itemprop="name" href="/p">Dell</a><span class="price">$1</span></div>`;
    expect(fieldsOf(card("Packard", "Packard") + bare).fields[0].attr).toBe("text");
  });
});

describe("autoFields with per-item ids", () => {
  it("yields one field per element even when every item has a different id", () => {
    const card = (i: number) => `<div class="card"><h3 id="title-${i}">Name ${i}</h3><span class="price">$${i}</span></div>`;
    document.body.innerHTML = "<div class='list'>" + [1, 2, 3, 4].map(card).join("") + "</div>";
    const fields = autoFields([...document.querySelectorAll(".card")]);
    expect(fields.map((f) => f.selector?.candidates[0].value)).toEqual(["h3", "span.price"]);
    const rows = [...document.querySelectorAll(".card")].map((c) => extractRow(c, fields));
    expect(rows.map((r) => r.h3)).toEqual(["Name 1", "Name 2", "Name 3", "Name 4"]);
  });
});

describe("autoFields with a repeated series (quotes.toscrape.com: a quote's tags)", () => {
  const quote = (i: number, tags: number, sep: string, extra = "") =>
    `<div class="quote"><span class="text">Quote ${i}</span><div class="tags">${Array.from({ length: tags }, (_, t) => `<a class="tag" href="/tag/t${t}/">t${t}</a>`).join(sep)}</div>${extra}</div>`;
  const reportOf = (counts: number[], { sep = " ", extra = (_i: number): string => "" } = {}) => {
    document.body.innerHTML = "<div class='list'>" + counts.map((n, i) => quote(i, n, sep, extra(i))).join("") + "</div>";
    const items = [...document.querySelectorAll(".quote")];
    return { items, ...autoFieldsReport(items) };
  };
  const series = (n: number, base = "tag") => Array.from({ length: n }, (_, i) => (i ? `${base}_${i + 1}` : base));
  const tagNames = (fields: { name: string }[]) => fields.map((f) => f.name).filter((n) => n.startsWith("tag"));
  const both = (n: number) => [...series(n), ...series(n, "tag_url")];

  it("keeps the fifth tag that only one of ten quotes has (minHits is 2): the count of 'love' quotes stays right", () => {
    const { fields, rare, items } = reportOf([2, 3, 1, 4, 4, 2, 5, 3, 1, 2]);
    expect(tagNames(fields).sort()).toEqual(both(5).sort());
    expect(rare).toEqual([]);
    const rows = items.map((q) => extractRow(q, fields));
    expect(rows[6].tag_5).toBe("t4");
    expect(rows[6].tag_url_5).toBe("https://shop.test/tag/t4/");
    expect(rows[0].tag_5).toBe("");
  });

  it("keeps the order of the columns as first seen and the names tag, tag_2 … consecutive", () => {
    const { fields } = reportOf([2, 3, 1, 4, 4, 2, 5, 3, 1, 2]);
    expect(tagNames(fields)).toEqual(["tag", "tag_url", "tag_2", "tag_url_2", "tag_3", "tag_url_3", "tag_4", "tag_url_4", "tag_5", "tag_url_5"]);
  });

  it("goes on as long as the series does: a sixth tag in one quote is a column too", () => {
    const { fields } = reportOf([2, 3, 1, 4, 4, 2, 6, 3, 1, 2]);
    expect(tagNames(fields)).toContain("tag_6");
    expect(tagNames(fields)).toContain("tag_url_6");
  });

  it("stops SERIES_EXTRA (5) members after the last one with 20% of the items: the rest is reported as rare", () => {
    const { fields, rare, items } = reportOf([2, 3, 1, 4, 4, 2, 2, 3, 1, 12], { sep: "" });
    // tag_4 has 3 hits (4, 4, 12 tags) ≥ 2: the last member that passes; five more follow
    expect(tagNames(fields).sort()).toEqual(both(9).sort());
    expect(rare.map((r) => [r.name, r.attr, r.items])).toEqual([
      ["tag_10", undefined, 1],
      ["tag_url_10", "href", 1],
      ["tag_11", undefined, 1],
      ["tag_url_11", "href", 1],
      ["tag_12", undefined, 1],
      ["tag_url_12", "href", 1],
    ]);
    // the css is relative to the item and selects the element it was found on
    expect(items[9].querySelector(rare[0].css)?.textContent).toBe("t9");
    expect(items[9].querySelector(rare[1].css)?.getAttribute("href")).toBe("/tag/t9/");
    expect(items[9].querySelector(rare[4].css)?.textContent).toBe("t11");
    expect(items[0].querySelector(rare[0].css)).toBeNull();
  });

  it("skips separators between the members of a series", () => {
    const { fields } = reportOf([2, 3, 1, 4, 4, 2, 5, 3, 1, 2], { sep: "<span>,</span>" });
    expect(tagNames(fields).sort()).toEqual(both(5).sort());
  });

  it("a one-off leaf is no column but is reported: name, css that selects it, attr left out for text, one item", () => {
    const { fields, rare, items } = reportOf([2, 3, 1, 4, 4, 2, 5, 3, 1, 2], { extra: (i) => (i === 3 ? '<span class="badge">NEW</span>' : "") });
    expect(fields.some((f) => f.selector?.candidates[0].value === "span.badge")).toBe(false);
    expect(rare).toHaveLength(1);
    expect(rare[0]).toEqual({ name: "span_2", css: "span.badge", items: 1 });
    expect("attr" in rare[0]).toBe(false);
    expect(fields.map((f) => f.name)).not.toContain(rare[0].name);
    expect(items[3].querySelector(rare[0].css)?.textContent).toBe("NEW");
  });

  it("a rare leaf found in several items is sorted before the ones found once", () => {
    const { rare } = reportOf(Array(10).fill(2), { extra: (i) => (i === 0 ? '<i class="once">a</i>' : i === 1 || i === 2 ? '<b class="twice">b</b>' : "") });
    // two of ten is minHits: the two-item leaf is a column, the one-item leaf is rare
    expect(rare.map((r) => [r.css, r.items])).toEqual([["i.once", 1]]);
    const r2 = reportOf(Array(30).fill(2), { extra: (i) => (i === 0 ? '<i class="once">a</i>' : i < 4 ? '<b class="few">b</b>' : "") });
    expect(r2.rare.map((r) => [r.css, r.items])).toEqual([["b.few", 3], ["i.once", 1]]);
  });

  it("another series beside the tags does not join them: a lone category after the tags stays rare", () => {
    const meta = (tags: number, extra: string) => `<div class="quote"><div class="meta">${Array.from({ length: tags }, () => '<a class="tag" href="/t">t</a>').join("")}${extra}</div></div>`;
    document.body.innerHTML = Array.from({ length: 10 }, (_, i) => meta(i === 1 ? 3 : 2, i === 0 ? '<a class="category" href="/c">c</a>' : "")).join("");
    const items = [...document.querySelectorAll(".quote")];
    const { fields, rare } = autoFieldsReport(items);
    expect(tagNames(fields).sort()).toEqual(both(3).sort());
    expect(rare.map((r) => [r.css, r.items])).toEqual([["a.category", 1], ["a.category", 1]]);
    expect(rare.map((r) => r.attr)).toEqual([undefined, "href"]);
  });

  it("an item list of the same markup with 1 to 3 tags changes nothing", () => {
    const { fields, rare } = reportOf([1, 2, 3, 1, 2, 3, 1, 2, 3, 1]);
    expect(tagNames(fields)).toEqual(["tag", "tag_url", "tag_2", "tag_url_2", "tag_3", "tag_url_3"]);
    expect(rare).toEqual([]);
    expect(autoFields([...document.querySelectorAll(".quote")])).toEqual(fields);
  });

  it("the fixtures' fields are what they were", () => {
    const doc = load("cards.html");
    const items = [...doc.querySelectorAll(".product-wrapper")];
    const { fields, rare } = autoFieldsReport(items);
    expect(fields).toEqual(autoFields(items));
    expect(fields).toHaveLength(8);
    expect(rare).toEqual([]);
  });

  it("reports at most 50 rare leaves, the most frequent first, and never the item itself", () => {
    const li = (inner: string, own = "") => `<li class="row">${own}${inner}</li>`;
    const many = Array.from({ length: 80 }, (_, i) => `<i class="m${i}">x</i>`).join("");
    document.body.innerHTML = "<ul>" + li(many, "own text") + li('<i class="m70">x</i>') + Array.from({ length: 9 }, () => li("")).join("") + "</ul>";
    const { fields, rare } = autoFieldsReport([...document.querySelectorAll(".row")]);
    expect(fields).toEqual([]);
    expect(rare).toHaveLength(50);
    expect(rare[0]).toMatchObject({ css: "i.m70", items: 2 });
    expect(new Set(rare.map((r) => r.name)).size).toBe(50);
    expect(rare.every((r) => r.css !== "")).toBe(true);
  });
});

describe("naming", () => {
  it("prefers itemprop, then class tokens, then data attrs, then type", () => {
    document.body.innerHTML = '<span itemprop="reviewCount">1</span><b class="card-title">x</b><i>3</i><img src="/a.png">';
    const [span, b, i, img] = [...document.body.children];
    expect(nameFor(span, "text", "number")).toBe("review_count");
    expect(nameFor(b, "text", "text")).toBe("title");
    expect(nameFor(b, "href", "link")).toBe("title_url");
    expect(nameFor(i, "text", "number")).toBe("number");
    expect(nameFor(i, "data-product-id", "text")).toBe("product_id");
    expect(nameFor(img, "src", "image")).toBe("image");
    expect(snake("reviewCount")).toBe("review_count");
  });

  it("ignores itemprop on an itemscope element (it names a nested object, not a value)", () => {
    document.body.innerHTML = '<h4 class="price" itemprop="offers" itemscope><span itemprop="price">$1</span></h4>';
    expect(nameFor(document.querySelector("h4")!, "text", "price")).toBe("price");
  });

  it("never names a column after a hashed class", () => {
    document.body.innerHTML = '<span class="Card_title__3x9Kq">x</span>';
    expect(nameFor(document.querySelector("span")!, "text", "text")).toBe("span");
  });

  it("unique() suffixes duplicates", () => {
    const used = new Set<string>();
    expect([unique("price", used), unique("price", used), unique("price", used)]).toEqual(["price", "price_2", "price_3"]);
  });

  it("fieldsForElement leaves leaf selectors without byteSize so detail pages with other text lengths still resolve", () => {
    const P = (h: string) => new DOMParser().parseFromString(h, "text/html");
    const p1 = P('<body><div><span class="price">$1</span><span class="sku">AB</span></div></body>');
    const fields = fieldsForElement(p1.querySelector(".price")!);
    expect(fields[0].selector?.byteSize).toBeUndefined();
    const p2 = P('<body><div><span class="sku">AB</span><span class="price">$1,299.00 incl. VAT</span></div></body>');
    expect(extractRow(p2, fields)).toEqual({ price: "$1,299.00 incl. VAT" });
  });

  it("fieldsForElement returns text + url for a link", () => {
    load("cards.html");
    const fields = fieldsForElement(document.querySelector("a.title")!);
    expect(fields.map((f) => [f.name, f.attr, f.type])).toEqual([["title", "text", "text"], ["title_url", "href", "link"]]);
    expect(fields[0].selector?.candidates[0]).toEqual({ type: "css", value: "a.title" });
  });
});
