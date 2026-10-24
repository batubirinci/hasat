import { describe, expect, it } from "vitest";
import { load } from "./load";
import { extractRow } from "../src/core/extract";
import { autoFields, autoFieldsReport, checkCss, columnHeader, cssFields, fieldsForElement, nameFor, snake, unique } from "../src/core/fields";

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

  it("reports at most 50 rare leaves, the most frequent first, the rest counted; the item's own leaves too (css :scope)", () => {
    const li = (inner: string, own = "") => `<li class="row">${own}${inner}</li>`;
    const many = Array.from({ length: 80 }, (_, i) => `<i class="m${i}">x</i>`).join("");
    document.body.innerHTML = "<ul>" + li(many, "own text") + li('<i class="m70">x</i>') + Array.from({ length: 9 }, () => li("")).join("") + "</ul>";
    const { fields, rare, rareMore } = autoFieldsReport([...document.querySelectorAll(".row")]);
    expect(fields).toEqual([]);
    expect(rare).toHaveLength(50);
    expect(rareMore).toBe(81 - 50); // 80 <i> leaves and the item's own text, 50 shown
    expect(rare[0]).toMatchObject({ css: "i.m70", items: 2 });
    expect(rare[1]).toMatchObject({ css: ":scope", items: 1 }); // first seen of the one-item leaves
    expect(new Set(rare.map((r) => r.name)).size).toBe(50);
  });
});

describe("autoFields series columns read only their own kind of element", () => {
  const tag = (t: number, cls = "tag") => `<a class="${cls}" href="/tag/t${t}/">t${t}</a>`;
  const tags = (n: number) => Array.from({ length: n }, (_, t) => tag(t)).join("");
  const quote = (inner: string) => `<div class="quote"><span class="text">Quote</span><div class="tags">${inner}</div></div>`;
  const counts = [2, 3, 1, 4, 4, 2, 5, 3, 1, 2];
  const itemsOf = (html: string[]) => ((document.body.innerHTML = html.join("")), [...document.querySelectorAll(".quote")]);
  const cssOf = (fields: { name: string; selector: { candidates: { value: string }[] } | null }[], name: string) => fields.find((f) => f.name === name)?.selector?.candidates[0].value;

  it("the css of a column kept as the next member of a series names the element's classes", () => {
    const { fields } = autoFieldsReport(itemsOf(counts.map((n) => quote(tags(n)))));
    expect(cssOf(fields, "tag_5")).toBe(":scope > div:nth-of-type(1) > a.tag:nth-of-type(5)");
    expect(cssOf(fields, "tag_url_5")).toBe(":scope > div:nth-of-type(1) > a.tag:nth-of-type(5)");
  });

  it("reads nothing, not a neighbour, where another element sits at that position (an item of a later page)", () => {
    const { fields } = autoFieldsReport(itemsOf(counts.map((n) => quote(tags(n)))));
    const [later] = itemsOf([quote(tags(4) + '<a class="share" href="/s">Share</a>')]);
    expect(extractRow(later, fields)).toMatchObject({ tag_4: "t3", tag_5: "", tag_url_5: "" });
  });

  it("stays rare when, in a sampled item, another kind of element sits where the column would read", () => {
    // 12 items (minHits 3). item 0: four tags, then two share links; item 1: six tags; item 2: four. Position 6 is a share link in one and a tag in the other.
    const html = [quote(tags(4) + '<a class="share" href="/s">a</a><a class="share" href="/s">b</a>'), quote(tags(6)), quote(tags(4)), ...Array(9).fill(quote(tags(2)))];
    const { fields, rare } = autoFieldsReport(itemsOf(html));
    const names = fields.map((f) => f.name);
    expect(names).toContain("tag_5");
    expect(names).not.toContain("tag_6");
    expect(rare.filter((r) => r.css.endsWith("a:nth-of-type(6)")).map((r) => r.items)).toEqual([2, 2]); // text and href
  });

  describe("the class step is the classes the whole series shares", () => {
    const row5 = (fields: Parameters<typeof cssOf>[0], item: Element) => {
      const f = fields.find((x) => x.selector?.candidates[0].value.endsWith("nth-of-type(5)"));
      return f && "name" in f ? extractRow(item, [f as never])[(f as { name: string }).name] : undefined;
    };

    it("Input A: the first quote's last two tags are tag featured, the others plain tag: the fifth-position column is kept (a.tag) and reads every quote", () => {
      const featured = (t: number) => tag(t, "tag featured");
      const first = quote(tag(0) + tag(1) + tag(2) + featured(3) + featured(4));
      const html = [first, ...Array(6).fill(quote(tags(4))), quote(tags(5)), ...Array(12).fill(quote(tags(2)))];
      const { fields } = autoFieldsReport(itemsOf(html));
      const css = fields.map((f) => f.selector?.candidates[0].value).filter((c) => c?.endsWith("nth-of-type(5)"));
      expect(css).toEqual([":scope > div:nth-of-type(1) > a.tag:nth-of-type(5)", ":scope > div:nth-of-type(1) > a.tag:nth-of-type(5)"]); // text and href
      const items = [...document.querySelectorAll(".quote")];
      expect([0, 7, 1, 8].map((i) => row5(fields, items[i]))).toEqual(["t4", "t4", "", ""]);
    });

    it("Input B: the sampled five-tag quote is all tag featured, later pages are plain: the column still reads a plain page", () => {
      const html = [quote(Array.from({ length: 5 }, (_, t) => tag(t, "tag featured")).join("")), ...Array(4).fill(quote(tags(4))), ...Array(7).fill(quote(tags(2)))];
      const { fields } = autoFieldsReport(itemsOf(html));
      expect(cssOf(fields, fields.find((f) => f.selector?.candidates[0].value.endsWith("nth-of-type(5)"))!.name)).toBe(":scope > div:nth-of-type(1) > a.tag:nth-of-type(5)");
      const [later] = itemsOf([quote(tags(5))]);
      expect(row5(fields, later)).toBe("t4");
    });

    it("no class shared by the elements the column reads (a.foo here, a.bar there): it stays rare, and no kept column has a positional css", () => {
      const foo = (n: number) => quote(Array.from({ length: n }, (_, t) => tag(t, "foo")).join(""));
      const bar = (n: number) => quote(Array.from({ length: n }, (_, t) => tag(t, "bar")).join(""));
      const html = [foo(5), ...Array(3).fill(foo(4)), bar(5), ...Array(3).fill(bar(4)), ...Array(12).fill(foo(2))];
      const { fields, rare } = autoFieldsReport(itemsOf(html));
      expect(fields.some((f) => f.selector?.candidates[0].value.endsWith("nth-of-type(5)"))).toBe(false);
      expect(rare.filter((r) => r.css.endsWith("a:nth-of-type(5)")).map((r) => r.items)).toEqual([2, 2]); // text and href: the plain positional css, for the agent to judge
    });
  });

  it("a series wrapped per member (ul.tags > li > a.tag) extends too", () => {
    const wrapped = (n: number) => `<div class="quote"><span class="text">Q</span><ul class="tags">${Array.from({ length: n }, (_, t) => `<li>${tag(t)}</li>`).join("")}</ul></div>`;
    const items = itemsOf(counts.map(wrapped));
    const { fields } = autoFieldsReport(items);
    expect(fields.map((f) => f.name).filter((n) => /^tag/.test(n))).toContain("tag_5");
    expect(cssOf(fields, "tag_5")).toBe(":scope > ul:nth-of-type(1) > li:nth-of-type(5) > a.tag:nth-of-type(1)");
    expect(extractRow(items[6], fields).tag_5).toBe("t4");
    expect(extractRow(items[0], fields).tag_5).toBe("");
  });

  it("a run of class-less siblings (li) is under the plain 20% rule: its fifth member is reported, not a column", () => {
    const list = (n: number) => `<div class="quote"><ul>${Array.from({ length: n }, (_, t) => `<li>item ${t}</li>`).join("")}</ul></div>`;
    const { fields, rare } = autoFieldsReport(itemsOf(counts.map(list)));
    expect(fields.map((f) => f.name)).toEqual(["li", "li_2", "li_3", "li_4"]);
    expect(rare).toEqual([{ name: "li_5", css: ":scope > ul:nth-of-type(1) > li:nth-of-type(5)", items: 1 }]);
  });

  it("a one-off leaf on the item itself is reported with css :scope, which a scrape field can take", () => {
    const html = Array.from({ length: 10 }, (_, i) => `<div class="quote"${i === 0 ? ' data-price="3"' : ""}><span class="title">T${i}</span></div>`);
    const items = itemsOf(html);
    const { rare } = autoFieldsReport(items);
    expect(rare).toEqual([{ name: "price", css: ":scope", attr: "data-price", items: 1 }]);
    const fields = cssFields([{ name: "price", css: rare[0].css, attr: rare[0].attr }]);
    expect(() => checkCss(fields)).not.toThrow();
    expect(extractRow(items[0], fields)).toEqual({ price: "3" });
    expect(extractRow(items[1], fields)).toEqual({ price: "" });
  });

  it("names 15,000 leaves of 50 big items in no more than a couple of seconds, and counts what it does not name", () => {
    const alpha = (n: number) => String.fromCharCode(97 + Math.floor(n / 26), 97 + (n % 26)); // letters only: a digit run is an unstable class
    // ten groups of thirty: one parent with 300 children is slow in jsdom whatever the leaves do (its selectors scan every sibling)
    const item = (i: number) =>
      `<div class="quote">${Array.from({ length: 10 }, (_, g) => `<div>${Array.from({ length: 30 }, (_, j) => `<span class="k${alpha(i)}${alpha(g)}${alpha(j)}">v${j}</span>`).join("")}</div>`).join("")}</div>`;
    const items = itemsOf(Array.from({ length: 50 }, (_, i) => item(i)));
    const cpu = () => (([u]) => (u.user + u.system) / 1000)([process.cpuUsage()]); // CPU time, not the clock: other processes on a busy machine do not count
    const t = cpu();
    const { fields, rare, rareMore } = autoFieldsReport(items);
    const ms = cpu() - t;
    expect(fields).toEqual([]);
    expect(rare).toHaveLength(50);
    expect(rareMore).toBe(15_000 - 50);
    expect(ms).toBeLessThan(10_000); // about 1.3 s of CPU idle, up to 3 on a busy machine; the quadratic version took 27 s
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

  it("unique() takes the first free suffix, also when a name already carries one, and stays fast for thousands of the same name", () => {
    const used = new Set(["x", "x_3"]);
    expect([unique("x", used), unique("x", used), unique("x", used), unique("y", used), unique("y", used)]).toEqual(["x_2", "x_4", "x_5", "y", "y_2"]);
    const many = new Set<string>();
    const t = performance.now();
    for (let i = 0; i < 20_000; i++) unique("span", many);
    expect(many.has("span_20000")).toBe(true);
    expect(performance.now() - t).toBeLessThan(500);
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

describe("autoFields: a table's columns are named by their header", () => {
  const body = (rows: string[][]) => rows.map((r) => `<tr>${r.join("")}</tr>`).join("");
  /** the rows of the table (its body rows: the ones with a td), and what autoFields names for them */
  const named = (table: string) => {
    document.body.innerHTML = `<main>${table}</main>`;
    const items = [...document.querySelectorAll("tr")].filter((tr) => tr.querySelector("td"));
    const fields = autoFields(items);
    return { names: fields.map((f) => f.name), fields, rows: items.map((i) => extractRow(i, fields)) };
  };
  const people = (n = 4) => Array.from({ length: n }, (_, k) => [`<td><a href="/c/${k}">Land ${k}</a></td>`, `<td>${1000 + k}</td>`, `<td>2024-0${k + 1}-01</td>`, `<td>${k + 1}.5 %</td>`]);

  it("names the columns of a table with a thead, a link by its header and header_url", () => {
    const { names, rows } = named(`<table><thead><tr><th>Country / Dependency</th><th>Population</th><th>Last updated</th><th>% of world</th></tr></thead><tbody>${body(people())}</tbody></table>`);
    expect(names).toEqual(["country_dependency", "country_dependency_url", "population", "last_updated", "of_world"]);
    expect(rows[1]).toMatchObject({ country_dependency: "Land 1", country_dependency_url: "https://shop.test/c/1", population: "1001", last_updated: "2024-02-01" });
  });

  it("takes the first row of th as the header when there is no thead", () => {
    const { names } = named(`<table><tr><th>Name</th><th>Size</th><th>Changed</th><th>Share</th></tr>${body(people())}</table>`);
    expect(names).toEqual(["name", "name_url", "size", "changed", "share"]);
  });

  it("a header row below a data row is no header, nor is a th row that is a group title", () => {
    const { names } = named(`<table>${body(people())}<tr><th>Name</th><th>Size</th><th>Changed</th><th>Share</th></tr></table>`);
    expect(names).toEqual(["a", "url", "number", "date", "td"]); // what the table gave before headers named columns
  });

  it("a two-level header: the lowest row's text; the upper row's where the lower one is empty or has no letter", () => {
    const rows = [0, 1, 2].map((k) => [`<td>Land ${k}</td>`, `<td>${k}</td>`, `<td>${k + 1}</td>`, `<td>${k + 10}</td>`, `<td>${k + 20}</td>`, `<td>n${k}</td>`]);
    const head = `<tr><th rowspan="2">Country</th><th colspan="2">Population</th><th colspan="2">Medals</th><th rowspan="2">Notes</th></tr><tr><th>2020</th><th>2021</th><th>Gold</th><th>Silver</th></tr>`;
    const { names } = named(`<table><thead>${head}</thead><tbody>${body(rows)}</tbody></table>`);
    expect(names).toEqual(["country", "population", "population_2", "gold", "silver", "notes"]);
    const empty = `<tr><th>Country</th><th colspan="2">Medals</th></tr><tr><th></th><th></th><th></th></tr>`;
    expect(named(`<table><thead>${empty}</thead><tbody>${body([0, 1, 2].map((k) => [`<td>${k}x</td>`, `<td>${k}</td>`, `<td>${k}</td>`]))}</tbody></table>`).names).toEqual(["country", "medals", "medals_2"]);
  });

  it("counts the colspans before a cell; a table with a rowspan in its body has no header to name from", () => {
    document.body.innerHTML = `<table><thead><tr><th>Group</th><th>Team</th><th colspan="2">Score</th></tr></thead><tbody>
      <tr><td rowspan="2">A</td><td>Lions</td><td>3</td><td>1</td></tr><tr><td>Bears</td><td>2</td><td>2</td></tr><tr><td>B</td><td>Owls</td><td>1</td><td>0</td></tr></tbody></table>
      <table><thead><tr><th colspan="2">Who</th><th>Born</th></tr></thead><tbody><tr><td>Ada</td><td>Lovelace</td><td>1815</td></tr><tr><td colspan="2">Grace Hopper</td><td>1906</td></tr></tbody></table>`;
    const [bears, owls, grace] = ["Bears", "Owls", "Grace Hopper"].map((t) => [...document.querySelectorAll("tr")].find((r) => r.textContent!.includes(t))!);
    const header = (row: Element, nth: number) => columnHeader(row.children[nth], row);
    // the cells under the rowspan "A" start at column 1, which css by position (td:nth-of-type) would not follow: no names from this table
    expect([0, 1, 2].map((n) => header(bears, n))).toEqual([null, null, null]);
    expect([0, 1, 2, 3].map((n) => header(owls, n))).toEqual([null, null, null, null]);
    expect([0, 1].map((n) => header(grace, n))).toEqual(["who", "born"]); // a colspan before a cell moves it two columns
  });

  it("a leading th scope=row cell is the first column", () => {
    const { names } = named(`<table><thead><tr><th>Year</th><th>Revenue</th><th>Profit</th></tr></thead><tbody>${[2021, 2022, 2023].map((y) => `<tr><th scope="row">${y}</th><td>${y * 3}</td><td>${y * 2}</td></tr>`).join("")}</tbody></table>`);
    expect(names).toEqual(["year", "revenue", "profit"]);
  });

  it("itemprop and a vocabulary class still win over the header; a table without any header is unchanged", () => {
    const head = `<thead><tr><th>Item</th><th>Cost</th><th>Seen</th></tr></thead>`;
    const rows = [0, 1, 2].map((k) => `<tr><td>Thing ${k}</td><td class="price">$${k}.99</td><td><time itemprop="datePublished">2024-01-0${k + 1}</time></td></tr>`).join("");
    expect(named(`<table>${head}<tbody>${rows}</tbody></table>`).names).toEqual(["item", "price", "date_published"]);
    expect(named(`<table><tbody>${rows}</tbody></table>`).names).toEqual(["td", "price", "date_published"]);
  });

  it("cleans the header: footnote marks, punctuation, accents, 30 characters; no letter or nothing at all falls back", () => {
    const head = `<tr><th>Population [1]</th><th>Nüfus:</th><th>${"Source of the figures given by every one of the offices ".repeat(2)}</th><th>#</th><th></th></tr>`;
    const rows = [0, 1, 2].map((k) => `<tr><td>${k}00</td><td>${k}0</td><td>x${k} y</td><td>${k}</td><td>${k}</td></tr>`).join("");
    const { names } = named(`<table><thead>${head}</thead><tbody>${rows}</tbody></table>`);
    expect(names.slice(0, 2)).toEqual(["population", "nufus"]);
    expect(names[2]).toBe("source_of_the_figures_given_by"); // 30 characters, at a word: _url, _image and _N still fit 40 in all
    expect(names[2].length).toBeLessThanOrEqual(30);
    expect(names.slice(3)).toEqual(["number", "number_2"]);
  });

  it("a title row (one cell across the table) is no header, a line break in a header is a space", () => {
    const info = `<table class="infobox"><tbody><tr><th colspan="2">Summer Games</th></tr>${[0, 1, 2].map((k) => `<tr><th scope="row">Host ${k}</th><td>City ${k}</td></tr>`).join("")}</tbody></table>`;
    expect(named(info).names).toEqual(["th", "td"]); // the title is no header: the names are as they were
    const titled = `<table><thead><tr><th colspan="3">Built-in Functions</th></tr><tr><th>Name</th><th>Size of<br>the file</th><th>Born</th></tr></thead><tbody>${body([0, 1, 2].map((k) => [`<td>n${k}</td>`, `<td>${k}</td>`, `<td>${k}</td>`]))}</tbody></table>`;
    expect(named(titled).names).toEqual(["name", "size_of_the_file", "born"]);
  });

  it("only the cells of a row item are named by a header, never the leaves of a list of cards beside it", () => {
    document.body.innerHTML = `<table><thead><tr><th>Foo</th><th>Bar</th></tr></thead><tbody><tr><td>a</td><td>b</td></tr></tbody></table><div>${Array.from({ length: 3 }, (_, k) => `<div class="card"><span>x${k}</span><b>y${k}</b></div>`).join("")}</div>`;
    expect(autoFields([...document.querySelectorAll(".card")]).map((f) => f.name)).toEqual(["span", "b"]);
  });
});

describe("autoFields: header names that hold on to the table", () => {
  const body = (rows: string[][]) => rows.map((r) => `<tr>${r.join("")}</tr>`).join("");
  const cells = (...v: (string | number)[]) => v.map((x) => `<td>${x}</td>`);
  const rowsOf = (n: number, f: (k: number) => string[]) => body(Array.from({ length: n }, (_, k) => f(k)));
  const itemsIn = (html: string, all = false) => {
    document.body.innerHTML = `<main>${html}</main>`;
    return [...document.querySelectorAll("tr")].filter((tr) => all || tr.querySelector("td"));
  };
  const names = (html: string, all = false) => autoFields(itemsIn(html, all)).map((f) => f.name);

  it("a deep list over tables with another column order is named by a header only where the sampled rows agree on it", () => {
    const a = (k: number) => cells(`Land ${k}`, 1000 + k, 50 + k);
    const b = (k: number) => cells(`Land b${k}`, 50 + k, 1000 + k); // Area before Population
    const tableA = (n: number) => `<table><thead><tr><th>Name</th><th>Population</th><th>Area</th></tr></thead><tbody>${rowsOf(n, a)}</tbody></table>`;
    const tableB = (n: number) => `<table><thead><tr><th>Name</th><th>Area</th><th>Population</th></tr></thead><tbody>${rowsOf(n, b)}</tbody></table>`;
    // half and half: the first column's header is the same everywhere, the other two differ between the tables: the old names stay
    expect(names(tableA(5) + tableB(5))).toEqual(["name", "number", "number_2"]);
    // 1 row in 20 of another order: 95% agree, the header names the column
    expect(names(tableA(19) + tableB(1))).toEqual(["name", "population", "area"]);
    // 2 in 20: 90% agree — still a name; 3 in 20 (85%) is not
    expect(names(tableA(18) + tableB(2))).toEqual(["name", "population", "area"]);
    expect(names(tableA(17) + tableB(3))).toEqual(["name", "number", "number_2"]);
  });

  it("drops the unit and the year from a header: Population (2020), Area (km²), a group in a group, GDP 2023", () => {
    const head = `<tr><th>Population (2020) [1]</th><th>Area (km²)</th><th>Revenue (USD (millions))</th><th>GDP 2023</th><th>Rank<sup>1</sup></th><th>Score<sup>(a)</sup></th><th>(est.)</th></tr>`;
    const rows = rowsOf(3, (k) => cells(k, k, k, k, k, k, `x${k}`));
    expect(names(`<table><thead>${head}</thead><tbody>${rows}</tbody></table>`)).toEqual(["population", "area", "revenue", "gdp", "rank", "score", "est"]);
    // a header the strip would empty keeps its text; with no letter left it names nothing
    expect(names(`<table><thead><tr><th>(2020)</th><th>(est.)</th></tr></thead><tbody>${rowsOf(3, (k) => cells(k, `n${k}`))}</tbody></table>`)).toEqual(["number", "est"]);
  });

  it("a superscript that is real text stays: only a bare mark (1, a, *, †) goes", () => {
    const head = `<tr><th>Rate<sup>per capita</sup></th><th>Note<sup>*</sup></th><th>Rank<sup>†</sup></th></tr>`;
    expect(names(`<table><thead>${head}</thead><tbody>${rowsOf(3, (k) => cells(k, `n${k}`, k))}</tbody></table>`)).toEqual(["rate_per_capita", "note", "rank"]);
  });

  it("the whole name fits 40 characters, with its _url, _image and _N", () => {
    const long = "Population of the registered inhabitants of the whole country";
    const head = `<tr><th>${long}</th><th>${long}</th><th>${long}</th></tr>`;
    const rows = rowsOf(3, (k) => [`<td><a href="/p/${k}">Land ${k}</a><img src="/f${k}.png"></td>`, `<td><a href="/q/${k}">Land q${k}</a></td>`, `<td><a href="/r/${k}">Land r${k}</a><span>x</span><span>y</span></td>`]);
    const all = names(`<table><thead>${head}</thead><tbody>${rows}</tbody></table>`);
    expect(all.length).toBeGreaterThan(6);
    expect(all.filter((n) => n.length > 40)).toEqual([]);
    expect(new Set(all).size).toBe(all.length);
    expect(all[0]).toMatch(/^population_of_the_registered/);
  });

  it("a header that hides text (sr-only, hidden, aria-hidden, display:none) is named by what shows", () => {
    const head = `<tr><th>Price<span class="sr-only"> sort ascending</span></th><th>Name<span hidden>(hidden)</span><span aria-hidden="true">▲</span></th><th>Date<span style="display: none">sorted</span></th><th>Qty<span class="visually-hidden">in stock</span><span class="screen-reader-text">x</span></th></tr>`;
    expect(names(`<table><thead>${head}</thead><tbody>${rowsOf(3, (k) => cells(`$${k}`, `n${k}`, "2024-01-01", k))}</tbody></table>`)).toEqual(["price", "name", "date", "qty"]);
  });

  it("a table of th rows only is no header table: its rows are not named after the last of them", () => {
    const rows = Array.from({ length: 6 }, (_, k) => `<tr><th>label ${k}</th><th>value ${k}</th></tr>`).join("");
    expect(names(`<table><tbody>${rows}</tbody></table>`, true)).toEqual(["th", "th_2"]);
    // 4 header rows then data: more than 3 leading th rows is no header
    const four = Array.from({ length: 4 }, (_, k) => `<tr><th>h${k}</th><th>g${k}</th></tr>`).join("");
    expect(names(`<table><tbody>${four}${rowsOf(6, (k) => cells(`a${k}`, k))}</tbody></table>`)).toEqual(["td", "number"]);
    // a header that is most of the table (2 of 3 rows) names nothing
    expect(names(`<table><tbody><tr><th>Name</th><th>Size</th></tr><tr><th>Name 2</th><th>Size 2</th></tr>${rowsOf(1, (k) => cells(`a${k}`, k))}</tbody></table>`)).toEqual(["td", "number"]);
    // up to 3 header rows over a body still name it
    expect(names(`<table><thead><tr><th>Name</th><th>Size</th></tr></thead><tbody>${rowsOf(4, (k) => cells(`a${k}`, k))}</tbody></table>`)).toEqual(["name", "size"]);
  });

  it("the rows after a group's head are not named by the head's columns", () => {
    const group = (k: number) => `<tr class="head"><td><a href="/p/${k}">Title ${k}</a></td><td>${k}</td><td>${k} hours</td></tr><tr class="sub"><td colspan="3"><span class="score">${k * 10} points</span> by <a class="user" href="/u/${k}">user${k}</a></td></tr>`;
    document.body.innerHTML = `<table><thead><tr><th>Title</th><th>Votes</th><th>Age</th></tr></thead><tbody>${Array.from({ length: 6 }, (_, k) => group(k)).join("")}</tbody></table>`;
    const fields = autoFields([...document.querySelectorAll("tr.head")]);
    const hop = fields.filter((f) => /^\+1[( ]/.test(f.selector?.candidates[0].value ?? ""));
    expect(hop.length).toBeGreaterThanOrEqual(3);
    expect(hop.map((f) => f.name).filter((n) => /^(title|votes|age)/.test(n))).toEqual([]); // the head's own cells are
    expect(fields.slice(0, 3).map((f) => f.name)).toEqual(["title", "title_url", "votes"]);
  });

  it("a rowspan in a body row turns header naming off: the positional css would read another cell in the rows below it", () => {
    const head = `<thead><tr><th>Group</th><th>Team</th><th>Score</th></tr></thead>`;
    const spanned = `<tr><td rowspan="2">A</td><td>Lions</td><td>3</td></tr><tr><td>Bears</td><td>2</td></tr><tr><td>B</td><td>Owls</td><td>1</td></tr><tr><td>C</td><td>Foxes</td><td>1</td></tr>`;
    expect(names(`<table>${head}<tbody>${spanned}</tbody></table>`)).toEqual(["td", "td_2", "number"]);
    // a rowspan in the header (a two-level header) is fine
    const two = `<thead><tr><th rowspan="2">Country</th><th colspan="2">Medals</th></tr><tr><th>Gold</th><th>Silver</th></tr></thead>`;
    expect(names(`<table>${two}<tbody>${rowsOf(3, (k) => cells(`c${k}`, k, k + 1))}</tbody></table>`)).toEqual(["country", "gold", "silver"]);
  });
});

describe("autoFields: header names, what the second review found", () => {
  const body = (rows: string[][]) => rows.map((r) => `<tr>${r.join("")}</tr>`).join("");
  const cells = (...v: (string | number)[]) => v.map((x) => `<td>${x}</td>`);
  const rowsOf = (n: number, f: (k: number) => string[]) => body(Array.from({ length: n }, (_, k) => f(k)));
  const names = (html: string) => {
    document.body.innerHTML = `<main>${html}</main>`;
    return autoFields([...document.querySelectorAll("tr")].filter((tr) => tr.querySelector("td"))).map((f) => f.name);
  };
  const withHead = (head: string[], n = 3) => names(`<table><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rowsOf(n, (k) => cells(...head.map(() => k)))}</tbody></table>`);

  it("distinct columns stay distinct when the strip would make them one: GDP (nominal) and GDP (PPP), Population (2020) and (2021), Sales 2022…", () => {
    expect(withHead(["GDP (nominal)", "GDP (PPP)"])).toEqual(["gdp_nominal", "gdp_ppp"]);
    expect(withHead(["Population (2020)", "Population (2021)"])).toEqual(["population_2020", "population_2021"]);
    expect(withHead(["Sales 2022", "Sales 2023", "Sales 2024"])).toEqual(["sales_2022", "sales_2023", "sales_2024"]);
    expect(withHead(["Price (USD)", "Price (EUR)", "Name"])).toEqual(["price_usd", "price_eur", "name"]);
    expect(withHead(["Area (km²)", "Area (mi²)"])).toEqual(["area_km2", "area_mi2"]);
    expect(withHead(["FY 2023", "FY 2024"])).toEqual(["fy_2023", "fy_2024"]);
    // every colliding column keeps its text, the others are stripped; a name that is alone after the strip is stripped
    expect(withHead(["Population", "Population (2020)", "Area (km²)"])).toEqual(["population", "population_2020", "area"]);
    expect(withHead(["Revenue (USD (millions))", "Name"])).toEqual(["revenue", "name"]);
  });

  it("an empty leading row does not end the header (a Wikipedia table starts with tr.mw-empty-elt)", () => {
    const head = `<tr class="mw-empty-elt"></tr><tr><th>Rank</th><th>Name</th></tr>`;
    expect(names(`<table><tbody>${head}${rowsOf(4, (k) => cells(k, `n${k}`))}</tbody></table>`)).toEqual(["rank", "name"]);
  });

  it("letters with no decomposition fold: ı İ ß ø đ ł æ œ", () => {
    expect(withHead(["Sıra", "Yıl", "Çıkış"])).toEqual(["sira", "yil", "cikis"]);
    expect(withHead(["Straße", "Łódź", "Øre"])).toEqual(["strasse", "lodz", "ore"]);
    expect(withHead(["Đorđe", "Œuvre", "Æble", "İstanbul"])).toEqual(["dorde", "oeuvre", "aeble", "istanbul"]);
  });

  it("a rowspan in the body takes away the names from its column on, not the columns before it", () => {
    const head = `<thead><tr><th>Group</th><th>Team</th><th>Score</th></tr></thead>`;
    const rows = `<tr><td>A</td><td rowspan="2">Lions</td><td>3</td></tr><tr><td>B</td><td>2</td></tr><tr><td>C</td><td>Owls</td><td>1</td></tr><tr><td>D</td><td>Foxes</td><td>1</td></tr>`;
    const got = names(`<table>${head}<tbody>${rows}</tbody></table>`);
    expect(got[0]).toBe("group"); // before the first spanned cell: the positions and the grid agree
    expect(got.slice(1)).toEqual(["td", "number"]); // from the spanned column on: the type names
    // a rowspan in the first column leaves nothing to name
    const first = `<tr><td rowspan="2">A</td><td>Lions</td><td>3</td></tr><tr><td>Bears</td><td>2</td></tr><tr><td>B</td><td>Owls</td><td>1</td></tr>`;
    expect(names(`<table>${head}<tbody>${first}</tbody></table>`)).toEqual(["td", "td_2", "number"]);
  });

  it("a column headed URL: the link is url, its text url_text — only under a header, a class named url keeps its names", () => {
    const head = `<thead><tr><th>URL</th><th>Name</th></tr></thead>`;
    const rows = rowsOf(3, (k) => [`<td><a href="/p/${k}">https://site${k}.test/page</a></td>`, `<td>n${k}</td>`]);
    expect(names(`<table>${head}<tbody>${rows}</tbody></table>`)).toEqual(["url_text", "url", "name"]);
    // plain text under URL: no link, so it is the url
    expect(names(`<table>${head}<tbody>${rowsOf(3, (k) => cells(`https://s${k}.test`, `n${k}`))}</tbody></table>`)).toEqual(["url", "name"]);
    // the class names it: as before (text url, href url_2)
    const classed = rowsOf(3, (k) => [`<td><a class="url" href="/p/${k}">site ${k}</a></td>`, `<td>n${k}</td>`]);
    expect(names(`<table>${head}<tbody>${classed}</tbody></table>`)).toEqual(["url", "url_2", "name"]);
  });
});
