import { describe, expect, it } from "vitest";
import { load } from "./load";
import { concreteList, detectLists, findNextButton, matchItem } from "../src/core/autodetect";
import { extractList } from "../src/core/extract";
import { resolve } from "../src/core/selectors";

const cards = (n: number, from = 0) =>
  Array.from({ length: n }, (_, k) => `<div class="card"><a href="/p/${from + k}"><img src="/i${from + k}.png"></a><h3>Product ${from + k}</h3><span class="price">$${from + k}.99</span></div>`).join("");
const all = () => true; // jsdom has no layout: every element counts as visible
const pick = (n: ReturnType<typeof findNextButton>) => n && resolve(document, n.selector, { strict: true });

describe("detectLists", () => {
  it("ranks the product cards first and skips nav/pagination", () => {
    const lists = detectLists(load("cards.html"));
    expect(lists[0]).toMatchObject({ count: 4, list: { item: "div.col-md-4.product-wrapper" } });
    expect(lists[0].list.fields.map((f) => f.name)).toEqual(expect.arrayContaining(["price", "title", "title_url"]));
    expect(lists[0].sample[0].title).toBe("Asus VivoBook");
    expect(lists.every((l) => !l.list.item.startsWith("li"))).toBe(true);
  });

  it("finds items whose extra classes vary (woo)", () => {
    expect(detectLists(load("woo.html"))[0].count).toBe(8);
  });

  it("detects a grid inside a page-wide <form> (ASP.NET)", () => {
    document.body.innerHTML = `<form id="aspnetForm"><main><div class="grid">${cards(12)}</div></main></form>`;
    expect(detectLists(document)[0]).toMatchObject({ count: 12, list: { item: "div.card" } });
  });

  it("merges same-signature lists in sibling groups (10 shelves × 8 products) into one deep list ranked first", () => {
    const shelves = Array.from({ length: 10 }, (_, s) => `<section class="shelf"><h2>Shelf ${s}</h2><div class="products">${cards(8, s * 8)}</div></section>`).join("");
    document.body.innerHTML = `<main><div class="shelves">${shelves}</div></main>`;
    const lists = detectLists(document);
    expect(lists[0]).toMatchObject({ count: 80, list: { item: "div.card", deep: true } });
    const rows = extractList(document, lists[0].list);
    expect(rows).toHaveLength(80);
    expect(rows[79]).toMatchObject({ price: "$79.99" });
    // the outer list (shelves) is kept, just ranked lower
    expect(lists.some((l) => l.list.item === "section.shelf" && l.count === 10)).toBe(true);
  });

  it("offers no list without a column (Dribbble's icons in every shot), unless there is nothing else", () => {
    const icon = '<div class="shot-thumbnail-extras-icon"><svg><path d="M0 0"></path></svg></div>';
    const shot = (i: number) => `<li class="shot"><a href="/shots/${i}"><img src="/s${i}.webp"></a><span class="title">Shot ${i}</span><div class="extras">${icon.repeat(3)}</div></li>`;
    document.body.innerHTML = `<main><ol class="shots">${Array.from({ length: 20 }, (_, i) => shot(i)).join("")}</ol></main>`;
    const lists = detectLists(document);
    expect(lists[0]).toMatchObject({ count: 20, list: { item: "li.shot" } });
    expect(lists.filter((l) => !l.list.fields.length && !l.rare.length)).toEqual([]);
    // a rare leaf alone is no column either: one icon of 60 holds a link
    const liked = '<div class="shot-thumbnail-extras-icon"><a href="/likes/0"><svg><path d="M0 0"></path></svg></a></div>';
    document.body.innerHTML = `<main><ol class="shots">${Array.from({ length: 20 }, (_, i) => shot(i).replace(icon, i ? icon : liked)).join("")}</ol></main>`;
    const some = detectLists(document);
    expect(some[0]).toMatchObject({ count: 20, list: { item: "li.shot" } });
    expect(some.filter((l) => !l.list.fields.length)).toEqual([]);
    // icons alone: the empty candidate is still the answer, as before
    document.body.innerHTML = `<div class="extras">${icon.repeat(5)}</div>`;
    expect(detectLists(document)).toMatchObject([{ count: 5, list: { item: "div.shot-thumbnail-extras-icon", fields: [] } }]);
  });

  it("keeps the fifth tag of a quote that only one quote has, and says which leaf it left out (rare)", () => {
    const counts = [2, 3, 1, 4, 4, 2, 5, 3, 1, 2];
    const quote = (n: number, i: number) =>
      `<div class="quote"><span class="text">“A fairly long quote number ${i}, long enough to be content.”</span><span>by <a class="author" href="/author/${i}">Author ${i}</a></span>${i === 3 ? '<span class="badge">NEW</span>' : ""}<div class="tags">${Array.from({ length: n }, (_, t) => `<a class="tag" href="/tag/t${t}/">t${t}</a>`).join(" ")}</div></div>`;
    document.body.innerHTML = `<div class="container">${counts.map(quote).join("")}</div>`;
    const list = detectLists(document)[0];
    expect(list).toMatchObject({ count: 10, list: { item: "div.quote" } });
    const names = list.list.fields.map((f) => f.name);
    expect(names).toEqual(expect.arrayContaining(["tag", "tag_2", "tag_3", "tag_4", "tag_5", "tag_url_5"]));
    expect(names).not.toContain("tag_6");
    expect(list.rare).toHaveLength(1);
    expect(list.rare[0]).toMatchObject({ css: "span.badge", items: 1 });
    expect(extractList(document, list.list)[6].tag_5).toBe("t4");
  });

  it("rare is empty when every leaf is a column", () => {
    document.body.innerHTML = `<div class="grid">${cards(12)}</div>`;
    expect(detectLists(document)[0].rare).toEqual([]);
  });

  it("keeps cards first when each card holds a small sub-list (swatches)", () => {
    const swatches = '<ul class="sw"><li class="s"><img src="/r.png"><span>R</span></li><li class="s"><img src="/g.png"><span>G</span></li><li class="s"><img src="/b.png"><span>B</span></li></ul>';
    document.body.innerHTML = `<div class="grid">${Array.from({ length: 12 }, (_, k) => `<div class="card"><a href="/p/${k}"><img src="/i${k}.png"></a><h3>A rather long product title ${k}</h3><span class="price">$${k}.99</span>${swatches}</div>`).join("")}</div>`;
    const lists = detectLists(document);
    expect(lists[0]).toMatchObject({ count: 12, list: { item: "div.card" } });
    expect(lists.some((l) => l.list.item === "li.s")).toBe(true);
  });

  it("ranks table rows, never the cells of a row", () => {
    const row = (k: number) => `<tr><td><a href="/p/${k}">Item ${k}</a><b>x</b></td><td><span>$${k}</span><i>y</i></td><td><img src="/i${k}.png"><em>z</em></td></tr>`;
    document.body.innerHTML = `<table><tbody>${Array.from({ length: 6 }, (_, k) => row(k)).join("")}</tbody></table>`;
    const lists = detectLists(document);
    expect(lists[0]).toMatchObject({ count: 6, list: { item: "tr" } });
    expect(lists.every((l) => l.list.item !== "td")).toBe(true);
  });

  it("returns [] when nothing repeats", () => {
    document.body.innerHTML = "<main><p>one</p></main>";
    expect(detectLists(document)).toEqual([]);
  });
});

describe("detectLists: tables are candidates (docs.python.org's built-in functions)", () => {
  /** 80 definitions of 3 paragraphs each, the prose that outweighs any table on such a page */
  const defs = (n = 80) =>
    Array.from(
      { length: n },
      (_, k) =>
        `<dl class="py function"><dt id="f${k}"><code class="sig">fn${k}(x)</code></dt><dd><p>First paragraph about fn${k} with <a href="#x${k}">a link</a> and <em>some emphasis</em> and quite a few more words to read.</p><p>Second paragraph of the description of fn${k}, <code>long</code> enough to count as <em>content</em> text.</p><p>Third paragraph with <code>code</code> and <a href="#y${k}">links</a> in it for length and good measure ${k}.</p></dd></dl>`,
    ).join("");
  /** header-less, 5 cells a row, each a link around code; the last row is short */
  const grid = (rows = 14) =>
    `<table class="docutils"><tbody>${Array.from({ length: rows }, (_, r) => {
      const n = r === rows - 1 ? 1 : 5;
      return `<tr class="row-${r % 2 ? "odd" : "even"}">${Array.from({ length: n }, (_, c) => `<td><a class="reference internal" href="#f${r * 5 + c}"><code class="xref"><span class="pre">f${r * 5 + c}()</span></code></a></td>`).join("")}</tr>`;
    }).join("")}</tbody></table>`;
  const items = (lists: ReturnType<typeof detectLists>) => lists.map((l) => `${l.list.item} x${l.count}`);

  it("a header-less grid of same-kind cells is a list of its cells, the rows only wrap them", () => {
    document.body.innerHTML = `<main><h1>Built-in functions</h1>${grid()}${defs()}</main>`;
    const cells = detectLists(document).find((l) => l.list.item === "td")!;
    expect(cells).toMatchObject({ count: 66, list: { deep: true } });
    const rows = extractList(document, cells.list);
    expect(rows).toHaveLength(66);
    expect(rows[0]).toMatchObject({ span: "f0()", url: expect.stringContaining("#f0") });
    expect(rows[65]).toMatchObject({ span: "f65()" }); // the short last row's only cell too
  });

  it("the best list stays first and a table candidate is in the answer however few it holds", () => {
    document.body.innerHTML = `<main>${grid()}${defs()}</main>`;
    const all = detectLists(document, 5);
    expect(all[0]).toMatchObject({ count: 80, list: { item: "dl.function.py" } }); // the definitions (their paragraphs are prose, no list)
    const two = detectLists(document, 2);
    expect(two).toHaveLength(2);
    expect(two[0].list.item).toBe(all[0].list.item); // the first is the first
    expect(two[1].list.item).toBe("td"); // the last slot goes to the table when nothing else of the answer is in one
    expect(detectLists(document, 1).map((l) => l.list.item)).toEqual([all[0].list.item]); // one slot: the best, no reservation
  });

  it("a table that is already among the candidates keeps its rank, nothing is reserved", () => {
    document.body.innerHTML = `<main>${grid()}${defs()}</main>`;
    const tableRank = items(detectLists(document, 5)).findIndex((i) => i.startsWith("td"));
    expect(tableRank).toBeGreaterThan(-1);
    expect(items(detectLists(document, tableRank + 1))).toEqual(items(detectLists(document, 5)).slice(0, tableRank + 1));
  });

  it("the table's content in the real page's shape (lines in the cells of one row, a title th) reaches the answer on its own: a data table", () => {
    const posts = Array.from({ length: 60 }, (_, k) => `<li class="post"><a href="/post/${k}"><img src="/t${k}.png"></a><h3>A blog post with a rather long title number ${k}</h3><p>${"Words in the teaser of the post. ".repeat(12)}</p></li>`).join("");
    const col = (c: number) => `<td><div class="line-block">${Array.from({ length: 18 }, (_, k) => `<div class="line"><a class="reference internal" href="#f${c}-${k}"><code class="xref"><span class="pre">f${c}-${k}()</span></code></a></div>`).join("")}</div></td>`;
    document.body.innerHTML = `<main><table class="docutils"><thead><tr><th colspan="4"><p>Built-in Functions</p></th></tr></thead><tbody><tr>${[0, 1, 2, 3].map(col).join("")}</tr></tbody></table>${defs()}<ul>${posts}</ul></main>`;
    expect(items(detectLists(document, 5)).findIndex((i) => i.startsWith("div.line"))).toBeLessThan(2); // a data table (a th) counts double
    const two = detectLists(document, 2);
    expect(two.map((l) => l.list.item)).toContain("div.line");
    expect(two.find((l) => l.list.item === "div.line")).toMatchObject({ count: 72 });
  });

  it("a data table with a header and a body of different columns stays a list of rows, in the answer next to prose", () => {
    const row = (k: number) => `<tr><td>Country ${k}</td><td>${1000 * k} people</td><td>2024-0${(k % 9) + 1}-01</td></tr>`;
    const table = `<table><thead><tr><th>Country</th><th>Population</th><th>Date</th></tr></thead><tbody>${Array.from({ length: 8 }, (_, k) => row(k)).join("")}</tbody></table>`;
    document.body.innerHTML = `<main>${table}${defs()}</main>`;
    const two = detectLists(document, 2);
    expect(two[1]).toMatchObject({ count: 8, list: { item: "tr" } });
    expect(two[1].list.fields.map((f) => f.name)).toEqual(["country", "population", "date"]); // and its columns are named by the header
    expect(detectLists(document, 5).every((l) => l.list.item !== "td")).toBe(true);
  });

  it("cells that hold plain text in a shared wrapper (a Docs export: td > p > span) are no grid: the rows stay first", () => {
    const row = (k: number) => `<tr><td><p><span>Quarter ${k} of the financial year</span></p></td><td><p><span>Revenue was ${k * 3} million</span></p></td><td><p><span>Owner: person ${k}</span></p></td></tr>`;
    document.body.innerHTML = `<main><table><tbody>${Array.from({ length: 8 }, (_, k) => row(k)).join("")}</tbody></table></main>`;
    const lists = detectLists(document);
    expect(lists[0]).toMatchObject({ count: 8, list: { item: "tr" } });
    expect(lists.every((l) => l.list.item !== "td")).toBe(true);
  });

  it("a grid of linked images is a grid too (cells of one kind that are links or images, text or not)", () => {
    const row = (r: number) => `<tr>${[0, 1, 2, 3].map((c) => `<td><a href="/photo/${r * 4 + c}"><img src="/p${r * 4 + c}.png" alt="Photo ${r * 4 + c}"></a></td>`).join("")}</tr>`;
    document.body.innerHTML = `<main><table><tbody>${Array.from({ length: 5 }, (_, r) => row(r)).join("")}</tbody></table>${defs(80)}</main>`;
    expect(detectLists(document).find((l) => l.list.item === "td")).toMatchObject({ count: 20 });
  });

  it("a data table between two grids is no cell of theirs: each grid is its own list", () => {
    const data = `<table class="data"><tbody>${Array.from({ length: 6 }, (_, k) => `<tr><td><b>Name ${k}</b></td><td><i>${k * 11} people</i></td><td><span>2024-0${k + 1}-01</span></td></tr>`).join("")}</tbody></table>`;
    document.body.innerHTML = `<main>${grid()}${data}${grid().replace("docutils", "second")}${defs()}</main>`;
    const cells = detectLists(document, 8).filter((l) => l.list.item === "td");
    expect(cells.map((l) => l.count)).toEqual([66, 66]); // one list per grid, not 132 + the data table's 18
    for (const l of cells) expect(extractList(document, l.list).every((r) => String(r.span).startsWith("f"))).toBe(true);
  });

  it("two grids in the cells of a layout table are two cell lists, not a flood of one-row lists", () => {
    const small = (tag: string) => `<table class="${tag}"><tbody>${Array.from({ length: 4 }, (_, r) => `<tr>${[0, 1, 2, 3].map((c) => `<td><a href="#${tag}${r * 4 + c}"><code><span>${tag}${r * 4 + c}()</span></code></a></td>`).join("")}</tr>`).join("")}</tbody></table>`;
    document.body.innerHTML = `<main><table class="layout"><tbody><tr><td>${small("left")}</td><td>${small("right")}</td></tr></tbody></table>${defs(60)}</main>`;
    const lists = detectLists(document, 8);
    const cells = lists.filter((l) => l.list.item === "td");
    expect(cells.map((l) => l.count).sort()).toEqual([16, 16]);
    expect(cells.every((l) => l.list.deep)).toBe(true);
    expect(lists.filter((l) => l.list.item === "td" && l.count <= 4)).toEqual([]);
  });

  it("cells of different kinds, a header (th, a row header, a thead of td) or too few rows make no grid", () => {
    const link = (k: number) => `<td><a href="/p/${k}"><b>Item ${k}</b></a></td>`;
    const text = (k: number) => `<td><span>$${k}</span><i>y</i></td>`;
    const mixed = Array.from({ length: 6 }, (_, k) => `<tr>${link(k)}${text(k)}${link(k + 10)}</tr>`).join(""); // 2 of 3 columns links, 1 text: not one kind
    const same = (k: number) => `<tr>${[0, 1, 2].map((c) => link(k * 3 + c)).join("")}</tr>`;
    const grids = (inner: string) => {
      document.body.innerHTML = `<main><table>${inner}</table>${defs(80)}</main>`;
      return detectLists(document, 5).some((l) => l.list.item === "td");
    };
    expect(grids(`<tbody>${mixed}</tbody>`)).toBe(false);
    expect(grids(`<tbody>${Array.from({ length: 6 }, (_, k) => same(k)).join("")}</tbody>`)).toBe(true); // the control
    expect(grids(`<thead><tr><th>A</th><th>B</th><th>C</th></tr></thead><tbody>${Array.from({ length: 6 }, (_, k) => same(k)).join("")}</tbody>`)).toBe(false);
    expect(grids(`<tbody>${Array.from({ length: 6 }, (_, k) => `<tr><th scope="row">r${k}</th>${link(k)}${link(k + 1)}</tr>`).join("")}</tbody>`)).toBe(false);
    expect(grids(`<thead><tr><td>A</td><td>B</td><td>C</td></tr></thead><tbody>${Array.from({ length: 6 }, (_, k) => same(k)).join("")}</tbody>`)).toBe(false);
    expect(grids(`<tbody>${Array.from({ length: 2 }, (_, k) => same(k)).join("")}</tbody>`)).toBe(false);
  });
});

describe("findNextButton", () => {
  it("finds rel=next and reports that it navigates", () => {
    const doc = load("cards.html");
    const n = findNextButton(doc, undefined, all)!;
    expect(n.navigates).toBe(true);
    expect(resolve(doc, n.selector, { strict: true })?.getAttribute("rel")).toBe("next");
  });

  it("finds a load-more button that stays on the page", () => {
    document.body.innerHTML = '<div><a href="/a">A</a></div><button class="x">Load more</button>';
    const n = findNextButton(document, undefined, all)!;
    expect(n.navigates).toBe(false);
    expect(n.selector.text).toBe("Load more");
  });

  it("ignores disabled next links and returns null without one", () => {
    document.body.innerHTML = '<a rel="next" class="disabled" href="?p=3">›</a><a href="/x">x</a>';
    expect(findNextButton(document, undefined, all)).toBeNull();
  });

  it("ignores carousel/slider controls", () => {
    document.body.innerHTML = `<div class="hero carousel"><button aria-label="Next slide">›</button></div><div class="grid">${cards(12)}</div><nav class="pager"><a href="?page=2">Next</a></nav>`;
    expect(pick(findNextButton(document, undefined, all))?.outerHTML).toBe('<a href="?page=2">Next</a>');
  });

  it("ignores header and menu controls", () => {
    document.body.innerHTML = `<header><button class="menu">More</button></header><div role="menu"><a href="/m">Next</a></div><div class="grid">${cards(12)}</div><a class="pg" href="?page=2">Next page</a>`;
    expect(pick(findNextButton(document, undefined, all))?.outerHTML).toBe('<a class="pg" href="?page=2">Next page</a>');
  });

  it("matches rel=next among other rel tokens", () => {
    document.body.innerHTML = `<a href="/x">More</a><div class="grid">${cards(12)}</div><a rel="next nofollow" href="?page=2">2</a>`;
    expect(pick(findNextButton(document, undefined, all))?.getAttribute("href")).toBe("?page=2");
  });

  it("skips invisible controls", () => {
    document.body.innerHTML = `<div class="mobile" style="display:none"><a href="/more">›</a></div><div class="grid">${cards(12)}</div><a href="?page=2" class="p">»</a>`;
    const shown = (e: Element) => !e.closest('[style*="display:none"]');
    expect(pick(findNextButton(document, undefined, shown))?.getAttribute("href")).toBe("?page=2");
  });

  it("prefers a control after the list container", () => {
    document.body.innerHTML = `<a href="/story-2">Next</a><div class="grid">${cards(12)}</div><a href="?page=2">Next</a>`;
    expect(pick(findNextButton(document, document.querySelector(".grid")!, all))?.getAttribute("href")).toBe("?page=2");
  });
});

describe("findNextButton: the visible text carries an arrow", () => {
  // quotes.toscrape.com's pager: no rel, relative links, the label is "Next →" with the arrow in a span
  const NEXT = '<li class="next"><a href="/page/3/">Next <span aria-hidden="true">&rarr;</span></a></li>';
  const PREV = '<li class="previous"><a href="/page/1/"><span aria-hidden="true">&larr;</span> Previous</a></li>';
  const quotes = (pager: string) => `<div class="container"><div class="row header-box"><h1><a href="/">Quotes to Scrape</a></h1><a href="/login">Login</a></div><div class="quote">q</div><div class="quote">r</div><nav><ul class="pager">${pager}</ul></nav></div>`;

  it("first page: Next → is the next page, and it navigates", () => {
    document.body.innerHTML = quotes(NEXT.replace("/page/3/", "/page/2/"));
    const n = findNextButton(document, document.querySelector(".container"), all)!;
    expect(n.navigates).toBe(true);
    expect(pick(n)?.getAttribute("href")).toBe("/page/2/");
  });

  it("a middle page: Next, never Previous; the selector found on page 1 still lands on Next here", () => {
    document.body.innerHTML = quotes(NEXT.replace("/page/3/", "/page/2/"));
    const n = findNextButton(document, null, all)!;
    document.body.innerHTML = quotes(PREV + NEXT);
    expect(pick(n)?.getAttribute("href")).toBe("/page/3/");
    expect(findNextButton(document, null, all)!.navigates).toBe(true);
    expect(pick(findNextButton(document, null, all))?.getAttribute("href")).toBe("/page/3/");
  });

  it("the last page has only Previous: no next", () => {
    document.body.innerHTML = quotes(PREV);
    expect(findNextButton(document, null, all)).toBeNull();
  });

  it.each(["Next »", "Next page ›", "› Next", "Next >", "Sonraki →", "Load more ↓", "More »", "Show more…"])("reads %j as a next control", (label) => {
    document.body.innerHTML = quotes(`<li><a href="/page/2/">${label}</a></li>`);
    expect(findNextButton(document, null, all)?.navigates).toBe(true);
  });

  it.each(["← Previous", "Previous", "Nextdoor", "Next story: Why cats purr", "More about us", "Next steps", "Next article →"])("does not read %j as a next control", (label) => {
    document.body.innerHTML = quotes(`<li><a href="/x/">${label}</a></li>`);
    expect(findNextButton(document, null, all)).toBeNull();
  });
});

describe("concreteList", () => {
  const set = (css: string) => ({ candidates: [{ type: "css" as const, value: css }] });

  it("derives the item and the fields of an imported list from its container", () => {
    document.body.innerHTML = `<main><div class="grid">${cards(5)}<div class="ad">Ad</div></div></main>`;
    const l = concreteList(document, { container: set("div.grid"), fields: "auto" });
    expect(l).toMatchObject({ item: "div.card", container: set("div.grid") });
    expect(l!.fields.map((f) => f.name)).toContain("price");
    expect(extractList(document, l!)).toHaveLength(5);
  });

  it("keeps a picked item and fields; null when the container or its items are gone", () => {
    document.body.innerHTML = `<div class="grid">${cards(3)}</div>`;
    const fields = [{ name: "t", selector: set("h3"), attr: "text", type: "text" as const }];
    expect(concreteList(document, { container: set("div.grid"), item: "div.card", fields })).toEqual({ container: set("div.grid"), item: "div.card", fields });
    expect(concreteList(document, { container: set("#nope"), fields: "auto" })).toBeNull();
    expect(concreteList(document, { container: set("div.grid"), item: "li.x", fields })).toBeNull();
  });
});

describe("the lists whose fields were detected are marked auto (their columns may grow while a run reads on)", () => {
  it("detectLists and a recipe's auto fields are; fields that were given are not", () => {
    document.body.innerHTML = `<div class="container" id="c">${cards(12)}</div>`;
    const detected = detectLists(document)[0];
    expect(detected.list.auto).toBe(true);
    const container = detected.list.container;
    expect(concreteList(document, { container, item: "div.card", fields: "auto" })?.auto).toBe(true);
    expect(concreteList(document, { container, item: "div.card", fields: detected.list.fields })?.auto).toBeUndefined();
  });
});

describe("detectLists: the page's main content list comes first", () => {
  /** docs.python.org/3/library/functions.html: the table at the top (one header row; ONE body row of 4 cells, each a line block of
   * letter headings, function links and blank lines), then a definition per function whose prose is full of code and links */
  const letters = "ABCDEFGHIJKL".split("");
  const names = (l: string) => [0, 1, 2].map((j) => `${l.toLowerCase()}fn${j}`);
  const pyLine = (inner: string) => `<div class="line">${inner}</div>`;
  const pyColumn = (ls: string[]) =>
    `<td><div class="line-block">${ls.map((l) => pyLine(`<strong>${l}</strong>`) + names(l).map((n) => pyLine(`<a class="reference internal" href="#${n}" title="${n}"><code class="xref py py-func docutils literal notranslate"><span class="pre">${n}()</span></code></a>`)).join("") + pyLine("<br>")).join("")}</div></td>`;
  const pyDef = (n: string) =>
    `<dl class="py function"><dt class="sig sig-object py" id="${n}"><span class="sig-name descname"><span class="pre">${n}</span></span><span class="sig-paren">(</span><em class="sig-param"><span class="n"><span class="pre">x</span></span></em>, <em class="sig-param"><span class="n"><span class="pre">y</span></span></em><span class="sig-paren">)</span><a class="headerlink" href="#${n}" title="Link to this definition">¶</a></dt>` +
    `<dd><p>Return the value of <code class="docutils literal notranslate"><span class="pre">x</span></code> as an <a class="reference internal" href="#int"><code class="xref py py-class docutils literal notranslate"><span class="pre">int</span></code></a>, which ${n} computes in a few more words of prose.</p><p>If <em>y</em> is given, it must be a <a class="reference internal" href="#str"><code class="xref"><span class="pre">str</span></code></a>; see <a class="reference internal" href="#bytes"><code class="xref"><span class="pre">bytes</span></code></a> for the rest of the story.</p><p>Changed in version 3.${n.length}: <code class="docutils literal notranslate"><span class="pre">y</span></code> is keyword-only now.</p></dd></dl>`;
  const pyPage = () =>
    `<div class="document"><div class="body" role="main"><section id="built-in-functions"><h1>Built-in Functions</h1><p>The Python interpreter has a number of functions and types built into it that are always available. They are listed here in alphabetical order.</p>` +
    `<table class="docutils align-default"><thead><tr class="row-odd"><th class="head" colspan="4"><p>Built-in Functions</p></th></tr></thead><tbody><tr class="row-even">${[0, 1, 2, 3].map((c) => pyColumn(letters.slice(c * 3, c * 3 + 3))).join("")}</tr></tbody></table>` +
    `${letters.flatMap(names).map(pyDef).join("")}</section></div></div>`;

  it("docs.python.org's built-in functions: the table at the top, as the list of its function links (no letter heading, no blank line)", () => {
    document.body.innerHTML = pyPage();
    const lists = detectLists(document);
    expect(lists[0]).toMatchObject({ count: 36, list: { item: "a.internal.reference", deep: true } });
    const rows = extractList(document, lists[0].list);
    expect(rows).toHaveLength(36);
    expect(Object.values(rows[0])).toEqual(expect.arrayContaining(["afn0()", expect.stringContaining("#afn0")]));
    expect(rows.every((r) => Object.values(r).some((v) => /^[a-l]fn\d\(\)$/.test(String(v))))).toBe(true);
    // the prose and the words in it (code, links, parameters) are no list of their own: they come after the definitions, if at all
    const at = (item: string) => lists.findIndex((l) => l.list.item === item);
    expect(at("dl.function.py")).toBeGreaterThan(0);
    for (const text of ["p", "code.docutils.literal.notranslate", "em.sig-param"]) expect(at(text) === -1 || at(text) > at("dl.function.py"), text).toBe(true);
  });

  it("a line block whose every line is a link stays a list of its lines; one link with words around it is no entry", () => {
    document.body.innerHTML = `<main><div class="line-block">${Array.from({ length: 8 }, (_, k) => `<div class="line"><a href="#f${k}"><code><span>f${k}()</span></code></a></div>`).join("")}</div></main>`;
    expect(detectLists(document)[0]).toMatchObject({ count: 8, list: { item: "div.line" } });
    document.body.innerHTML = `<main><div class="line-block">${Array.from({ length: 8 }, (_, k) => (k % 3 ? `<div class="line">see <a href="#f${k}"><code><span>f${k}()</span></code></a></div>` : `<div class="line"><b>Group ${k}</b></div>`)).join("")}</div></main>`;
    expect(detectLists(document)[0].list.item).toBe("div.line");
  });

  /** en.wikipedia.org: the data table, then more references than rows (each a citation with its backlink) */
  const wikiPage = (rows: number, refs: number) =>
    `<main id="content" class="mw-body"><div id="mw-content-text" class="mw-body-content"><div class="mw-parser-output">` +
    `<section><p>This is a list of countries and dependencies by <a href="/wiki/Population">population</a>.</p></section>` +
    `<section><h2>Sovereign states and dependencies</h2><table class="wikitable sortable"><tbody><tr><th>Location</th><th>Population</th><th>Date</th><th>Source</th></tr>${Array.from({ length: rows }, (_, k) => `<tr><td><a href="/wiki/Country_${k}">Country ${k}</a></td><td>${1_000_000 - k * 1000}</td><td>1 Jul 2025</td><td>Official estimate<sup class="reference"><a href="#cite_note-${k}">[${k}]</a></sup></td></tr>`).join("")}</tbody></table></section>` +
    `<section><h2>References</h2><div class="mw-references-wrap mw-references-columns"><ol class="mw-references references">${Array.from({ length: refs }, (_, k) => `<li id="cite_note-${k}"><span class="mw-cite-backlink"><a href="#cite_ref-${k}">↑</a></span> <span class="reference-text"><cite class="citation web"><a href="https://stats${k}.example/report">"Population report number ${k}, a rather long title of the source"</a>. National Statistics Office ${k}. 2025. Retrieved 12 September 2025.</cite></span></li>`).join("")}</ol></div></section>` +
    `</div></div></main>`;

  it("Wikipedia: the data table is first, the references (more of them, with longer text) after it", () => {
    document.body.innerHTML = wikiPage(40, 45);
    const lists = detectLists(document);
    expect(lists[0]).toMatchObject({ count: 41, list: { item: "tr" } });
    const refs = lists.findIndex((l) => l.count === 45);
    expect(refs).toBeGreaterThan(0); // demoted, still offered
  });

  it("a blog's entries come before the paragraphs in them, every entry made of paragraphs or not", () => {
    const entry = (k: number) =>
      `<div class="entry segment"><h3><a href="/2026/Oct/${k}/post">Post title number ${k}</a></h3>${[`<em>prose</em> and one <a href="https://ex.test/${k}/0">link</a>`, `a <a href="https://ex.test/${k}/1">link</a> to <code>code</code>`, `<strong>words</strong>, a <a href="https://ex.test/${k}/2">link</a> and <em>more</em>`, `<code>one</code> and <code>two</code>`].map((inner, j) => `<p>Paragraph ${j} of post ${k}, a sentence of ${inner} with a few more words in it.</p>`).join("")}<p class="meta">Posted <a href="/2026/Oct/${k}/">23rd October 2026</a></p></div>`;
    document.body.innerHTML = `<div id="wrapper"><div id="primary">${[0, 1, 2, 3].map((d) => `<h3 class="day">Day ${d}</h3>${[0, 1, 2].map((e) => entry(d * 3 + e)).join("")}`).join("")}</div></div>`;
    expect(detectLists(document)[0]).toMatchObject({ count: 12, list: { item: "div.entry.segment" } });
  });

  it("lists outside the page's main region, and its chrome inside it (a navbox, a table of contents, breadcrumbs), come after its content", () => {
    const card = (k: number) => `<li class="product"><a href="/p/${k}"><img src="/p${k}.png"></a><h3>A product with a name of some length ${k}</h3><span class="price">$${k}.99</span></li>`;
    const links = (cls: string, n: number) => `<ul class="${cls}">${Array.from({ length: n }, (_, k) => `<li><a href="/c/${k}">A category named ${k}</a> <span>(${k * 7})</span></li>`).join("")}</ul>`;
    document.body.innerHTML = `<div class="layout"><div class="side">${links("cats", 24)}</div><main><div class="breadcrumbs">${links("crumbs", 4)}</div><div id="toc">${links("toc", 10)}</div><ul class="products">${Array.from({ length: 12 }, (_, k) => card(k)).join("")}</ul><div class="navbox">${links("more", 24)}</div></main></div>`;
    const lists = detectLists(document);
    expect(lists[0]).toMatchObject({ count: 12, list: { item: "li.product" } });
    // with no region named (several articles are a feed, not the main region), nothing is demoted for being outside it
    document.body.innerHTML = `<div class="feed">${Array.from({ length: 6 }, (_, k) => `<article><h2><a href="/a/${k}">Article ${k}</a></h2><p>Teaser ${k}</p></article>`).join("")}</div><div class="side">${links("cats", 4)}</div>`;
    expect(detectLists(document)[0]).toMatchObject({ count: 6, list: { item: "article" } });
  });

  it("numpy's function tables (rows striped row-odd / row-even, one table per section) are one list of every row", () => {
    const table = (s: number) => `<section id="s${s}"><h2>Section ${s}</h2><table class="autosummary"><tbody>${Array.from({ length: 5 + s }, (_, k) => `<tr class="row-${k % 2 ? "even" : "odd"}"><td><p><a class="reference internal" href="#f${s}-${k}"><code><span class="pre">f${s}_${k}</span></code></a>(x, /[, out])</p></td><td><p>What function ${s}-${k} does, in a line.</p></td></tr>`).join("")}</tbody></table></section>`;
    document.body.innerHTML = `<main><article><section id="all"><h1>Mathematical functions</h1>${[0, 1, 2].map(table).join("")}</section></article></main>`;
    expect(detectLists(document)[0]).toMatchObject({ count: 18, list: { item: "tr", deep: true } });
  });

  it("a list of lists (Wikipedia: a section per type, its heading, a note and a column of links all divs) is its sections, not a bag of divs", () => {
    const section = (s: number) =>
      `<section><div class="mw-heading mw-heading2"><h2>Type ${s} languages</h2><span class="mw-editsection">[<a href="/edit/${s}">edit</a>]</span></div><div role="note" class="hatnote">Main article: <a href="/wiki/T${s}"><i>Type ${s}</i></a></div><p>What the languages of type ${s} have in common, in a sentence.</p><div><div class="div-col"><ul>${Array.from({ length: 6 }, (_, k) => `<li><a href="/wiki/L${s}_${k}">Language ${s}-${k}</a></li>`).join("")}</ul></div></div></section>`;
    document.body.innerHTML = `<main id="content"><div class="mw-parser-output">${Array.from({ length: 20 }, (_, s) => section(s)).join("")}</div></main>`;
    const lists = detectLists(document);
    expect(lists[0]).toMatchObject({ count: 20, list: { item: "section" } });
    // the bag of divs is demoted, and demotes no section
    expect(lists.findIndex((l) => l.list.item === "div")).not.toBe(0);
  });
});

describe("detectLists: the held-out review's repros", () => {
  const first = (html: string) => {
    document.body.innerHTML = html;
    return detectLists(document)[0];
  };
  const card = (k: number) => `<li class="product"><a href="/p/${k}"><img src="/p${k}.png"></a><h3>A product with a name of some length ${k}</h3><span class="price">$${k}.99</span></li>`;
  const sideLinks = (n: number) => `<ul class="links">${Array.from({ length: n }, (_, k) => `<li class="link"><a href="/r/${k}">A related page with a longer name ${k}</a> <span>(${k * 3} comments)</span></li>`).join("")}</ul>`;

  it("a list of rich link chips in the rows (remoteok's tags) does not outrank the rows: a link item is media only as a line's entry", () => {
    const job = (k: number) =>
      `<tr class="job"><td class="image"><a href="/remote-jobs/${k}"><img src="/logo${k}.jpg"></a></td><td class="company"><a href="/remote-jobs/${k}"><h2>Senior engineer number ${k}</h2></a><span class="companyLink"><h3>Company ${k}</h3></span>${["Latin America", "North America", "Europe", "Oceania"].map((l) => `<div class="location">${l}</div>`).join("")}<div class="location">$80k - $${120 + k}k a year</div></td>` +
      `<td class="tags">${Array.from({ length: k % 7 === 3 ? 0 : 13 }, (_, t) => `<a class="no-border tooltip-set action-add-tag" href="/remote-tag${t}-jobs"><div class="tag"><h3>Tag ${t}</h3></div>&nbsp;</a>`).join("")}</td><td class="time"><time datetime="2026-10-01">${k}d</time></td></tr>` +
      `<tr class="expand"><td colspan="4"><div class="description">The full description of job ${k}, shown on a click.</div></td></tr>`;
    expect(first(`<table id="jobsboard"><tbody>${Array.from({ length: 20 }, (_, k) => job(k)).join("")}</tbody></table>`).list.item).toBe("tr.job");
  });

  it("a record without its link stays a record: sold-out products, unlinked titles, an icon beside the link", () => {
    const product = (k: number) => (k % 3 === 2 ? `<li class="product"><span class="name">Product ${k}</span><span class="price">$${k}.99</span></li>` : `<li class="product"><a href="/p/${k}"><span class="name">Product ${k}</span><span class="price">$${k}.99</span></a></li>`);
    expect(first(`<main><ul class="products">${Array.from({ length: 9 }, (_, k) => product(k)).join("")}</ul></main>`)).toMatchObject({ count: 9, list: { item: "li.product" } });
    const work = (k: number) => (k % 3 === 2 ? `<li><i>Work number ${k}</i></li>` : `<li><a href="/wiki/Work_${k}"><i>Work number ${k}</i></a></li>`);
    expect(first(`<main><ul class="works">${Array.from({ length: 10 }, (_, k) => work(k)).join("")}</ul></main>`)).toMatchObject({ count: 10, list: { item: "li" } });
    const line = (k: number) => (k % 4 === 0 ? `<div class="line"><strong>Group ${k}</strong></div>` : `<div class="line"><img src="/icon/${k}.png"><a href="#e${k}"><code><span>entry${k}()</span></code></a></div>`);
    const lines = first(`<main><div class="line-block">${Array.from({ length: 12 }, (_, k) => line(k)).join("")}</div></main>`);
    expect(lines.list.item).toBe("div.line");
    expect(lines.list.fields.some((f) => f.attr === "src")).toBe(true); // the icon is a column
  });

  it("paragraphs built alike are records, not prose: court hearings, each a p of a case, a court, a judge and a date", () => {
    const hearing = (k: number) => `<p class="hearing"><strong>Case ${k}-CV-${100 + k}</strong> <span class="court">District Court ${k % 4}</span> <em>Judge Name ${k}</em> scheduled for October ${k + 1}, 2026 at 10:00 in room ${k}.</p>`;
    expect(first(`<main><h1>Hearings this week</h1>${Array.from({ length: 12 }, (_, k) => hearing(k)).join("")}</main><div class="side">${sideLinks(5)}</div>`)).toMatchObject({ count: 12, list: { item: "p.hearing" } });
  });

  it("a feed of items of different kinds (a post, a video, a gallery, a quote) is still answered: a mixed bag is demoted, not dropped", () => {
    const feed = `<div class="feed"><div><h3><a href="/p/1">A post title</a></h3><p>Some text of the post</p></div><div class="video"><video src="/v.mp4"></video><p>Caption of the video</p></div><div class="gallery"><img src="/a.png"><img src="/b.png"></div><div class="quote"><blockquote>A quote of some words</blockquote><cite>Someone</cite></div></div>`;
    expect(first(feed)).toMatchObject({ count: 4, list: { item: "div" } });
  });

  it("a data table is decided by each row's own table: a legend table first, then the tables with a header; never a header in a nested table", () => {
    const rows = (n: number, from: number) => Array.from({ length: n }, (_, k) => `<tr><td><a href="/b/${from + k}">Building ${from + k}</a></td><td>${300 - k} m</td><td>City ${k}</td><td>${1990 + k}</td></tr>`).join("");
    const gallery = `<ul class="gallery">${Array.from({ length: 60 }, (_, k) => `<li class="gallerybox"><a href="/f/${k}"><img src="/f${k}.jpg"></a><div class="gallerytext">A photograph of a tall building, number ${k}, seen from the river at night</div></li>`).join("")}</ul>`;
    const legend = `<table class="legend"><tbody><tr><td><span class="swatch"></span></td><td>Tallest in the world</td></tr><tr><td><span class="swatch"></span></td><td>Demolished</td></tr></tbody></table>`;
    const head = `<tr><th>Name</th><th>Height</th><th>City</th><th>Year</th></tr>`;
    expect(first(`<main>${legend}<table class="wikitable"><tbody>${head}${rows(25, 0)}</tbody></table><table class="wikitable"><tbody>${head}${rows(20, 30)}</tbody></table>${gallery}</main>`).list.item).toBe("tr");
    // a layout table whose cells hold small tables with a th is no data table: the products outside it come first
    const spec = (k: number) => `<tr><td><b>Model ${k}</b><table class="spec"><tbody><tr><th>Weight</th><td>${k} kg</td></tr></tbody></table></td><td><i>Notes on model ${k}</i></td></tr>`;
    expect(first(`<main><table class="layout"><tbody>${Array.from({ length: 4 }, (_, k) => spec(k)).join("")}</tbody></table><ul class="products">${Array.from({ length: 12 }, (_, k) => card(k)).join("")}</ul></main>`).list.item).toBe("li.product");
  });

  it("zebra classes are no kind only when the striped rows are built alike: an odd head and its even detail row stay a group, an alt that means alternative stays out", () => {
    const order = (k: number) => `<tr class="odd"><td><a href="/o/${k}">Order ${k}</a></td><td>$${k}</td><td>shipped</td></tr><tr class="even"><td colspan="3"><span class="note">Note for order ${k}: leave it at the door</span></td></tr>`;
    const orders = first(`<table><tbody>${Array.from({ length: 6 }, (_, k) => order(k)).join("")}</tbody></table>`);
    expect(orders).toMatchObject({ count: 6, list: { item: "tr.odd" } });
    expect(orders.list.fields.some((f) => /^\+1/.test(f.selector?.candidates[0].value ?? ""))).toBe(true);
    const result = (k: number) => `<div class="result"><h3><a href="/r/${k}">Result number ${k}</a></h3><p>The snippet of result ${k} with some words</p></div>`;
    const alt = (q: string) => `<div class="alt">Did you mean <a href="/s?q=${q}"><b>${q}</b></a>?</div>`;
    expect(first(`<div class="results">${alt("python")}${Array.from({ length: 10 }, (_, k) => result(k)).join("")}${alt("pythons")}</div>`)).toMatchObject({ count: 10, list: { item: "div.result" } });
  });

  it("a main region must be most of the page: a featured article, a main that wraps a hero, a .sidebar layout, client references", () => {
    const stories = `<div class="stories">${Array.from({ length: 10 }, (_, k) => `<div class="story"><h2><a href="/s/${k}">Story number ${k} of the day</a></h2><p>The teaser of story ${k}, in a sentence.</p></div>`).join("")}</div>`;
    expect(first(`<div class="page"><article class="featured"><h1>The featured story</h1><p>Its lead paragraph, a few words long.</p>${sideLinks(6)}</article>${stories}</div>`).list.item).toBe("div.story");
    expect(first(`<main><section class="hero"><h1>Welcome to the shop</h1><p>Hero text</p>${sideLinks(4)}</section></main><ul class="products">${Array.from({ length: 12 }, (_, k) => card(k)).join("")}</ul>`).list.item).toBe("li.product");
    expect(first(`<div class="layout sidebar"><ul class="products">${Array.from({ length: 12 }, (_, k) => card(k)).join("")}</ul><div class="filters">${sideLinks(8)}</div></div>`).list.item).toBe("li.product");
    const client = (k: number) => `<li><img src="/logo/${k}.png"><h3>Client ${k}</h3><p>What we built for client ${k}, in a sentence or two.</p></li>`;
    expect(first(`<main><h1>Our clients</h1><ol class="references">${Array.from({ length: 10 }, (_, k) => client(k)).join("")}</ol></main><div class="side">${sideLinks(6)}</div>`)).toMatchObject({ count: 10, list: { item: "li" } });
  });
});

describe("matchItem: where an agent's item points among the detected lists", () => {
  // Dribbble's search grid: the cards' classes in another order than the signature, a "related" strip of other li's below
  const shot = (k: number) => `<li class="shot-thumbnail js-thumbnail shot-thumbnail-container" id="screenshot-${k}"><a class="shot-link" href="/shots/${k}"><img src="/s${k}.png"></a><div class="shot-details"><span class="title">Football dashboard ${k} with live scores</span><a class="user" href="/u${k}">Designer ${k}</a></div></li>`;
  const page = () => {
    document.body.innerHTML = `<main><ol class="js-thumbnail-grid shots-grid group">${range(1, 8).map(shot).join("")}</ol></main>`;
    return detectLists(document);
  };
  const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, k) => a + k);

  it("its own signature, or a css that selects exactly its items in the page, is that list (exact)", () => {
    const lists = page();
    expect(lists[0].list.item).toBe("li.js-thumbnail.shot-thumbnail.shot-thumbnail-container");
    expect(matchItem(document, lists, lists[0].list.item)).toEqual({ index: 0, exact: true });
    expect(matchItem(document, lists, "li.shot-thumbnail")).toEqual({ index: 0, exact: true });
    expect(matchItem(document, lists, "ol.js-thumbnail-grid > li")).toEqual({ index: 0, exact: true });
  });

  it("its container, exactly that one element: said so", () => {
    const lists = page();
    expect(matchItem(document, lists, "ol.js-thumbnail-grid")).toEqual({ index: 0, container: true });
    expect(matchItem(document, lists, "ol.js-thumbnail-grid, main")).toEqual({ index: 0 }); // the container and more: only the closest list
  });

  it("other elements of it (some items, an element inside each): the closest list, not exact", () => {
    const lists = page();
    expect(matchItem(document, lists, "li.shot-thumbnail:not(:first-child)")).toEqual({ index: 0 });
    expect(matchItem(document, lists, "a.shot-link")).toEqual({ index: 0 });
    expect(matchItem(document, lists, "main")).toEqual({ index: 0 });
  });

  it("nothing of any list or no element: null; a css the page cannot read: invalid", () => {
    const lists = page();
    document.body.insertAdjacentHTML("beforeend", "<footer><p>About</p></footer>");
    expect(matchItem(document, lists, "footer p")).toBeNull();
    expect(matchItem(document, lists, "li.nope")).toBeNull();
    expect(matchItem(document, lists, "li[")).toEqual({ invalid: true });
  });
});
