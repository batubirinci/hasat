import { describe, expect, it } from "vitest";
import type { Row } from "@hasat/shared";
import { concreteList, detectLists } from "../src/core/autodetect";
import { rowGroupSpan } from "../src/core/detect";
import { extractList, extractRow, readList } from "../src/core/extract";
import { autoFields, autoFieldsReport, checkCss, cssFields } from "../src/core/fields";
import { hopOf, queryAll, resolve, selectorSetFor } from "../src/core/selectors";

/** news.ycombinator.com's markup: a story is three sibling rows, the title row (tr.athing), the points row (no class) and a spacer */
const story = (k: number) =>
  `<tr class="athing submission" id="s${k}"><td align="right" valign="top" class="title"><span class="rank">${k + 1}.</span></td><td valign="top" class="votelinks"><center><a id="up_${k}" href="vote?id=${k}&amp;how=up"><div class="votearrow" title="upvote"></div></a></center></td><td class="title"><span class="titleline"><a href="https://site${k}.test/post">Story title number ${k}</a><span class="sitebit comhead"> (<a href="from?site=site${k}.test"><span class="sitestr">site${k}.test</span></a>)</span></span></td></tr>` +
  `<tr><td colspan="2"></td><td class="subtext"><span class="subline"><span class="score" id="score_${k}">${10 + k} points</span> by <a href="user?id=user${k}" class="hnuser">user${k}</a> <span class="age" title="2026-10-24T09:53:26"><a href="item?id=${k}">${k + 1} hours ago</a></span> <span id="unv_${k}"></span> | <a href="hide?id=${k}">hide</a> | <a href="item?id=${k}">${3 * k}&nbsp;comments</a></span></td></tr>` +
  `<tr class="spacer" style="height:5px"></tr>`;
const hn = (n = 12) =>
  `<table id="hnmain"><tr id="pagespace"><td><table class="menu"><tr><td><a href="newest">new</a></td><td><a href="front">past</a></td><td><a href="ask">ask</a></td></tr></table></td></tr>` +
  `<tr id="bigbox"><td><table class="itemlist"><tbody>${Array.from({ length: n }, (_, k) => story(k)).join("")}<tr class="morespace" style="height:10px"></tr><tr><td colspan="2"></td><td class="title"><a href="?p=2" class="morelink" rel="next">More</a></td></tr></tbody></table></td></tr></table>`;

const rowsOf = (html: string) => {
  document.body.innerHTML = html;
  const lists = detectLists(document);
  return { lists, rows: extractList(document, lists[0].list) };
};

describe("a hop in a css: `+N css` reads the Nth following sibling of the item", () => {
  const page = `<table><tbody><tr id="a" class="head"><td class="t">Title</td></tr><tr id="b"><td class="s"><span class="score">7 points</span></td></tr><tr id="c" class="spacer"></tr><tr id="d"></tr></tbody></table>`;
  const css = (value: string) => ({ candidates: [{ type: "css" as const, value }] });
  const a = () => {
    document.body.innerHTML = page;
    return document.getElementById("a")!;
  };

  it("finds an element inside the following row, the row itself with :scope, and nothing past the last sibling", () => {
    const item = a();
    expect(queryAll(item, { type: "css", value: "+1 .score" }).map((e) => e.textContent)).toEqual(["7 points"]);
    expect(queryAll(item, { type: "css", value: "+1 :scope" })).toEqual([document.getElementById("b")]);
    expect(queryAll(item, { type: "css", value: "+2 :scope" })).toEqual([document.getElementById("c")]);
    expect(queryAll(item, { type: "css", value: "+1  td.s > span" }).map((e) => e.textContent)).toEqual(["7 points"]); // spaces after the hop
    expect(queryAll(item, { type: "css", value: "+9 :scope" })).toEqual([]);
    expect(queryAll(item, { type: "css", value: "+1 .nothing" })).toEqual([]);
    expect(resolve(document.getElementById("d")!, css("+1 :scope"))).toBeNull();
  });

  it("is a plain css for a document root (it hops from an item) and for anything not written `+N css`", () => {
    a();
    expect(queryAll(document, { type: "css", value: "+1 .score" })).toEqual([]);
    expect(queryAll(document, { type: "css", value: ".score" })).toHaveLength(1);
    expect(queryAll(document.getElementById("a")!, { type: "css", value: ":scope > td.t" })).toHaveLength(1);
  });

  it("extractRow reads it, empty where the row is missing; cssFields takes it from agents (fields, fields_add)", () => {
    const item = a();
    const fields = cssFields([
      { name: "title", css: ".t" },
      { name: "points", css: "+1 .score" },
      { name: "next_id", css: "+3 :scope", attr: "id" },
      { name: "gone", css: "+5 .score" },
    ]);
    expect(extractRow(item, fields)).toEqual({ title: "Title", points: "7 points", next_id: "d", gone: "" });
  });

  it("checkCss fails fast on a bad css after the hop, not on the hop", () => {
    expect(() => checkCss(cssFields([{ name: "ok", css: "+1 .score" }, { name: "ok2", css: "+2 :scope" }, { name: "ok3", css: "+1 :scope > td" }]))).not.toThrow();
    expect(() => checkCss(cssFields([{ name: "bad", css: "+1 a[" }]))).toThrow("invalid css for field bad: +1 a[");
    expect(() => checkCss(cssFields([{ name: "worse", css: "+x .score" }]))).toThrow("invalid css for field worse: +x .score");
    expect(() => checkCss(cssFields([{ name: "empty", css: "+1 " }]))).toThrow("invalid css for field empty");
  });
});

describe("rowGroupSpan", () => {
  const heads = (html: string, sel: string) => {
    document.body.innerHTML = `<table><tbody>${html}</tbody></table>`;
    return [...document.querySelectorAll(sel)];
  };
  const row = (cls: string, cells: string[]) => `<tr${cls ? ` class="${cls}"` : ""}>${cells.map((c) => `<td>${c}</td>`).join("")}</tr>`;

  it("is the period of heads that are followed by rows of another shape (a story: 3 rows)", () => {
    document.body.innerHTML = hn(8);
    expect(rowGroupSpan([...document.querySelectorAll("tr.athing")])).toBe(3);
  });

  it("is 1 for rows that follow one another, and for striped rows of one shape (odd, even)", () => {
    document.body.innerHTML = `<table><tbody>${Array.from({ length: 8 }, (_, k) => row(k % 2 ? "odd" : "even", [`<a href="/${k}">n${k}</a>`, `<b>${k}</b>`])).join("")}</tbody></table>`;
    expect(rowGroupSpan([...document.querySelectorAll("tr.even")])).toBe(1);
    expect(rowGroupSpan([...document.querySelectorAll("tr")])).toBe(1);
  });

  it("is 1 when the period is not fixed, the followers are not the same rows, or the items are not siblings", () => {
    const two = (k: number) => row("head", [`<a href="/${k}">h${k}</a>`, `<b>x</b>`]) + `<tr class="note"><td colspan="2"><i>note ${k}</i></td></tr>`;
    expect(rowGroupSpan(heads(two(0) + two(1) + two(2) + two(3), "tr.head"))).toBe(2); // control
    expect(rowGroupSpan(heads(two(0) + two(1) + row("", ["stray", "row"]) + two(2) + two(3), "tr.head"))).toBe(1); // one gap of 3
    expect(rowGroupSpan(heads(two(0) + two(1) + two(2) + row("head", ["<a>h</a>", "<b>x</b>"]) + row("other", ["<i>o</i>"]), "tr.head"))).toBe(1); // another follower
    document.body.innerHTML = `<div><div class="h"><p>a</p><p>b</p></div><div class="n"></div></div><div><div class="h"><p>a</p><p>b</p></div><div class="n"></div></div><div><div class="h"><p>a</p><p>b</p></div><div class="n"></div></div>`;
    expect(rowGroupSpan([...document.querySelectorAll(".h")])).toBe(1);
  });

  it("is 1 for fewer than three heads and for a period past 6", () => {
    expect(rowGroupSpan(heads(row("head", ["<a>1</a>", "<b>x</b>"]) + row("note", ["<i>n</i>"]) + row("head", ["<a>2</a>", "<b>x</b>"]) + row("note", ["<i>n</i>"]), "tr.head"))).toBe(1);
    const long = (k: number) => row("head", [`<a>h${k}</a>`, `<b>x</b>`]) + Array.from({ length: 7 }, (_, i) => row("note", [`<i>${i}</i>`])).join("");
    expect(rowGroupSpan(heads(long(0) + long(1) + long(2) + long(3), "tr.head"))).toBe(1);
  });
});

describe("detectLists: row groups (Hacker News, a story is three rows)", () => {
  it("proposes ONE list: the story rows, each with the points row after it", () => {
    document.body.innerHTML = hn(12);
    const lists = detectLists(document);
    expect(lists[0]).toMatchObject({ count: 12, list: { item: "tr.athing.submission" } });
    // the plain tr list of the same rows is gone (it would have 36+ "items": the title row and the points row each one)
    expect(lists.filter((l) => l.list.item === "tr" && l.count > 12)).toEqual([]);
  });

  it("every field of the story is in one row: title, url, rank, points, author, age, comments", () => {
    document.body.innerHTML = hn(12);
    const [{ list, sample }] = detectLists(document);
    const rows = extractList(document, list);
    expect(rows).toHaveLength(12);
    expect(sample[2]).toEqual(rows[2]);
    const values = Object.values(rows[4]).map((v) => String(v).replace(/\s/g, " ")); // the comments link has a no-break space
    for (const want of ["5.", "Story title number 4", "https://site4.test/post", "site4.test", "14 points", "user4", "https://shop.test/user?id=user4", "5 hours ago", "12 comments"]) expect(values, want).toContain(want);
    // the cells of the points row come from the row after, each by `+1 css`; the title row's from the item itself
    const hops = list.fields.filter((f) => /^\+1[( ]/.test(f.selector?.candidates[0].value ?? ""));
    expect(hops.length).toBeGreaterThanOrEqual(6);
    expect(list.fields.filter((f) => /^\+2[( ]/.test(f.selector?.candidates[0].value ?? ""))).toEqual([]); // the spacer holds nothing
    expect(new Set(list.fields.map((f) => f.name)).size).toBe(list.fields.length); // names stay unique
    const css = list.fields.map((f) => `${f.selector?.candidates[0].value}|${f.attr}`);
    expect(new Set(css).size).toBe(css.length); // so do selectors: one per field and row
  });

  it("the last story reads like the others, the rows after it (More) belong to nobody", () => {
    document.body.innerHTML = hn(12);
    const rows = extractList(document, detectLists(document)[0].list);
    expect(Object.values(rows[11])).toEqual(expect.arrayContaining(["Story title number 11", "21 points", "user11"]));
    expect(Object.values(rows[11]).join(" ")).not.toContain("More");
  });

  it("a recipe's automatic list reads the same: concreteList detects the columns again", () => {
    document.body.innerHTML = hn(12);
    const [{ list }] = detectLists(document);
    const again = concreteList(document, { container: list.container, item: list.item, fields: "auto" })!;
    expect(again.fields.map((f) => [f.name, f.selector?.candidates[0].value])).toEqual(list.fields.map((f) => [f.name, f.selector?.candidates[0].value]));
    expect(extractList(document, again)).toEqual(extractList(document, list));
  });

  it("fields_add and agent fields use the hop: points from the row after, with the item's own columns", () => {
    document.body.innerHTML = hn(6);
    const [{ list }] = detectLists(document);
    const added = [...list.fields, ...cssFields([{ name: "points_by_hand", css: "+1 .score" }, { name: "story_id", css: ":scope", attr: "id" }])];
    const rows = extractList(document, { ...list, fields: added });
    expect(rows[3]).toMatchObject({ points_by_hand: "13 points", story_id: "s3" });
    const only = extractList(document, { container: list.container, item: list.item, fields: cssFields([{ name: "title", css: ".titleline > a" }, { name: "points", css: "+1 .score" }, { name: "who", css: "+1 .hnuser" }]) });
    expect(only[5]).toEqual({ title: "Story title number 5", points: "15 points", who: "user5" });
  });

  it("an automatic list that reads on (readList, growFields) is not confused by the columns of the next rows", () => {
    document.body.innerHTML = hn(12);
    const [{ list }] = detectLists(document);
    const read = readList(document, list);
    expect(read.rows).toEqual(extractList(document, list));
    expect(read.rows).toHaveLength(12);
  });

  it("rare leaves of the next rows are reported with the hop (fields_rare), the columns' names count the rows too", () => {
    document.body.innerHTML = hn(10).replace(/<span id="unv_3"><\/span>/, '<span class="flag">flagged</span>');
    const [{ rare }] = detectLists(document);
    expect(rare.map((r) => r.css)).toEqual(["+1(tr) span.flag"]); // a hop names the kind of row it was found on
    // the entry goes into fields_add as it is
    const head = document.querySelectorAll("tr.athing")[3];
    expect(extractRow(head, cssFields([{ name: "flag", css: rare[0].css }]))).toEqual({ flag: "flagged" });
    expect(extractRow(document.querySelectorAll("tr.athing")[2], cssFields([{ name: "flag", css: rare[0].css }]))).toEqual({ flag: "" });
  });

  it("does not make a group of a normal data table: rows of one shape stay rows, striped or not", () => {
    const rows = (cls: (k: number) => string) => Array.from({ length: 10 }, (_, k) => `<tr class="${cls(k)}"><td><a href="/p/${k}">Item ${k}</a><b>x</b></td><td><span>$${k}</span><i>y</i></td><td><img src="/i${k}.png"><em>z</em></td></tr>`).join("");
    document.body.innerHTML = `<table><tbody>${rows(() => "row")}</tbody></table>`;
    let list = detectLists(document)[0];
    expect(list).toMatchObject({ count: 10, list: { item: "tr.row" } });
    expect(list.list.fields.every((f) => !f.selector?.candidates[0].value.startsWith("+"))).toBe(true);
    for (const [odd, even] of [["odd", "even"], ["row-odd", "row-even"]]) {
      document.body.innerHTML = `<table><tbody>${rows((k) => (k % 2 ? odd : even))}</tbody></table>`;
      list = detectLists(document)[0];
      expect(list.list.fields.every((f) => !f.selector?.candidates[0].value.startsWith("+"))).toBe(true);
      expect(list).toMatchObject({ count: 10, list: { item: "tr" } }); // a stripe is no kind: one list of the 10 rows
    }
  });

  it("an empty spacer between the items (old.reddit's div.clearleft) adds no column: the list reads as it does without the spacers", () => {
    const thing = (k: number) => `<div class="thing"><span class="rank">${k}</span><div class="entry"><p class="title"><a class="title" href="/r/${k}">A post with a title ${k}</a></p><span class="tagline">submitted by <a class="author" href="/u/${k}">user${k}</a></span></div></div>`;
    const plain = (n: number) => `<div id="siteTable">${Array.from({ length: n }, (_, k) => thing(k)).join("")}</div>`;
    document.body.innerHTML = plain(10);
    const without = detectLists(document)[0];
    document.body.innerHTML = plain(10).replace(/<\/div><div class="thing">/g, '</div><div class="clearleft"></div><div class="thing">');
    expect(document.querySelectorAll(".clearleft")).toHaveLength(9);
    const withSpacers = detectLists(document)[0];
    expect(withSpacers).toMatchObject({ count: 10, list: { item: "div.thing" } });
    expect(withSpacers.list.fields).toEqual(without.list.fields);
    expect(withSpacers.sample).toEqual(without.sample);
  });

  it("keeps other sibling groups: a definition list's term and description are one record, an old-style separator row adds nothing", () => {
    document.body.innerHTML = `<dl>${Array.from({ length: 8 }, (_, k) => `<dt><a href="/e/${k}">Term ${k}</a> <span>id ${k}</span></dt><dd><div class="meta">Description of term number ${k}, with some more words in it</div></dd>`).join("")}</dl>`;
    const lists = detectLists(document);
    expect(lists[0]).toMatchObject({ count: 8, list: { item: "dt" } });
    expect(Object.values(extractList(document, lists[0].list)[3])).toEqual(expect.arrayContaining(["Term 3", "Description of term number 3, with some more words in it"]));
    expect(lists.filter((l) => l.list.item === "dd")).toEqual([]);
  });

  it("autoFields(items) finds the span itself, from the heads alone", () => {
    document.body.innerHTML = hn(12);
    const heads = [...document.querySelectorAll("tr.athing")];
    const { fields, rare } = autoFieldsReport(heads);
    expect(fields.some((f) => /^\+1[( ]/.test(f.selector?.candidates[0].value ?? ""))).toBe(true);
    expect(rare).toEqual([]);
    expect(autoFields(heads.slice(0, 3)).some((f) => /^\+1[( ]/.test(f.selector?.candidates[0].value ?? ""))).toBe(true);
    // a single head or two cannot show a period: they stay plain
    expect(autoFields(heads.slice(0, 2)).every((f) => !f.selector?.candidates[0].value.startsWith("+"))).toBe(true);
    expect(selectorSetFor(heads[0]).candidates.length).toBeGreaterThan(0);
  });
});

describe("row groups: what they must not take, and what they must read the same", () => {
  const hops = (list: { fields: { selector: { candidates: { value: string }[] } | null }[] }) => list.fields.filter((f) => f.selector?.candidates[0].value.startsWith("+"));
  const table = (rows: string) => `<table><tbody>${rows}</tbody></table>`;
  const tr = (cls: string, ...cells: string[]) => `<tr${cls ? ` class="${cls}"` : ""}>${cells.map((c) => `<td>${c}</td>`).join("")}</tr>`;

  it("a record's last row is not its head: text-only dt with rich dd pairs no definition with the next term", () => {
    document.body.innerHTML = `<dl>${Array.from({ length: 6 }, (_, k) => `<dt>Term number ${k}</dt><dd><div class="meta"><a href="/e/${k}">Entry ${k}</a> <span>A definition of term ${k} with words</span></div></dd>`).join("")}</dl>`;
    expect(rowGroupSpan([...document.querySelectorAll("dd")])).toBe(1);
    const lists = detectLists(document);
    const dd = lists.find((l) => l.list.item === "dd")!;
    expect(dd).toMatchObject({ count: 6 });
    expect(hops(dd.list)).toEqual([]);
    expect(extractList(document, dd.list).every((r) => !Object.values(r).some((v) => /^Term number/.test(String(v))))).toBe(true);
  });

  it("an accordion table (a summary row and its detail row) stays a group, so does a leading spacer row with no content", () => {
    const accordion = (lead: string) => table(lead + Array.from({ length: 6 }, (_, k) => tr("summary", `<a href="/o/${k}">Order ${k}</a>`, `<b>$${k}</b>`, `<i>shipped</i>`) + `<tr class="detail"><td colspan="3"><span class="note">Note for order ${k}: leave at the door</span></td></tr>`).join(""));
    document.body.innerHTML = accordion("");
    expect(detectLists(document)[0]).toMatchObject({ count: 6, list: { item: "tr.summary" } });
    expect(hops(detectLists(document)[0].list).length).toBeGreaterThan(0);
    document.body.innerHTML = accordion(`<tr class="detail"></tr>`);
    expect(rowGroupSpan([...document.querySelectorAll("tr.summary")])).toBe(2); // an empty detail row ahead is a spacer
  });

  it("sections of a header row and data rows are the plain list of rows, not a list of headers with junk columns", () => {
    const section = (n: number, s: number) => `<tr class="hdr"><th colspan="3"><b>Section ${s}</b></th></tr>` + Array.from({ length: n }, (_, k) => tr("", `<a href="/f/${s}-${k}">File ${s}-${k}</a>`, `<span>${k * 7} KB</span>`, `<em>ok</em>`)).join("");
    document.body.innerHTML = table(section(4, 0) + section(4, 1) + section(4, 2));
    expect(rowGroupSpan([...document.querySelectorAll("tr.hdr")])).toBe(1);
    const lists = detectLists(document);
    expect(lists[0]).toMatchObject({ count: 15, list: { item: "tr" } });
    expect(lists.some((l) => l.list.item === "tr.hdr" && hops(l.list).length)).toBe(false);
    // sections of 4, 4 and 9 rows: every row of the last one is read
    document.body.innerHTML = table(section(4, 0) + section(4, 1) + section(9, 2));
    expect(rowGroupSpan([...document.querySelectorAll("tr.hdr")])).toBe(1);
    const all = detectLists(document)[0];
    expect(all).toMatchObject({ count: 20, list: { item: "tr" } });
    expect(extractList(document, all.list)).toHaveLength(20);
  });

  it("three sections of a heading and three cards are the cards, not a list of headings", () => {
    const section = (s: number) => `<div class="hd">Heading ${s}</div>` + Array.from({ length: 3 }, (_, k) => `<div class="card"><a href="/c/${s}-${k}">Card ${s}-${k}</a><p>Text of the card ${s}-${k} with some words</p></div>`).join("");
    document.body.innerHTML = `<main>${section(0)}${section(1)}${section(2)}</main>`;
    expect(rowGroupSpan([...document.querySelectorAll("div.hd")])).toBe(1);
    expect(detectLists(document)[0]).toMatchObject({ count: 9, list: { item: "div.card" } });
  });

  it("a last record longer than the others would lose rows: no group, while one that ends on time is", () => {
    const rec = (k: number) => `<h2><a href="/s/${k}">Section ${k}</a></h2><p>Intro of section ${k}, in words</p><div class="meta">Meta line ${k}, text only</div>`;
    const heads = (extra: string) => {
      document.body.innerHTML = `<div>${[0, 1, 2].map(rec).join("")}${extra}</div>`;
      return [...document.querySelectorAll("h2")];
    };
    expect(rowGroupSpan(heads(""))).toBe(3);
    expect(rowGroupSpan(heads(`<footer>Colophon</footer>`))).toBe(3); // another kind after the last record is not its row
    expect(rowGroupSpan(heads(`<p>One more paragraph of the last section</p>`))).toBe(1); // a follower's kind goes on past the span
  });

  it("an article of 27 paragraphs and 3 blockquotes keeps its paragraph list, a blockquote with the paragraphs after it is no record", () => {
    const quote = (k: number) => `<blockquote><b>Quote ${k}</b> <i>a quoted line number ${k} of some length</i></blockquote>` + [0, 1, 2].map((j) => `<p>Paragraph ${k}-${j} <em>with</em> <a href="#n${k}${j}">a note</a> and enough words in it to count.</p>`).join("");
    const lead = Array.from({ length: 18 }, (_, k) => `<p>Lead paragraph ${k} <em>with</em> <a href="#l${k}">a link</a> and enough words in it to count.</p>`).join("");
    document.body.innerHTML = `<article>${lead}${[0, 1, 2].map(quote).join("")}</article>`;
    expect(document.querySelectorAll("article > p")).toHaveLength(27);
    expect(rowGroupSpan([...document.querySelectorAll("blockquote")])).toBe(1);
    expect(detectLists(document)[0]).toMatchObject({ count: 27, list: { item: "p" } });
  });

  it("a blockquote followed by one paragraph at the end of the article: the paragraphs still win the overlap by their score", () => {
    const lead = Array.from({ length: 24 }, (_, k) => `<p>Lead paragraph ${k} <em>with</em> <a href="#l${k}">a link</a> and enough words in it to count.</p>`).join("");
    const quote = (k: number) => `<blockquote><b>Quote ${k}</b> <i>a quoted line number ${k} of some length</i></blockquote><p>Reply ${k} <em>with</em> <a href="#r${k}">a link</a> and enough words to count here.</p>`;
    document.body.innerHTML = `<article>${lead}${[0, 1, 2].map(quote).join("")}</article>`;
    const lists = detectLists(document);
    expect(lists[0]).toMatchObject({ count: 27, list: { item: "p" } });
  });

  it("Hacker News still wins its overlap against the plain list of all its rows, by score", () => {
    document.body.innerHTML = hn(30);
    const lists = detectLists(document);
    expect(lists[0]).toMatchObject({ count: 30, list: { item: "tr.athing.submission" } });
    expect(lists.filter((l) => l.list.item === "tr" && l.count > 30)).toEqual([]); // beaten, so not offered: it shares the rows
  });

  it("stories in two tbodys, each a group of the same rows, are one group of every story, with its points and authors", () => {
    const half = (from: number) => `<tbody>${Array.from({ length: 4 }, (_, k) => story(from + k)).join("")}</tbody>`;
    document.body.innerHTML = `<table class="itemlist">${half(0)}${half(10)}</table>`;
    const lists = detectLists(document);
    expect(lists[0]).toMatchObject({ count: 8, list: { item: "tr.athing.submission", deep: true } });
    const rows = extractList(document, lists[0].list);
    expect(rows.map((r) => Object.values(r).find((v) => /points$/.test(String(v))))).toEqual([0, 1, 2, 3, 10, 11, 12, 13].map((k) => `${10 + k} points`));
    expect(rows.map((r) => Object.values(r).find((v) => /^user\d+$/.test(String(v))))).toEqual([0, 1, 2, 3, 10, 11, 12, 13].map((k) => `user${k}`));
    // a third tbody of two stories (no list of its own) is not read with them: the merged deep query would take it in, so no group
    document.body.innerHTML = `<table class="itemlist">${half(0)}${half(10)}<tbody>${story(20)}${story(21)}</tbody></table>`;
    expect(detectLists(document).some((l) => l.list.fields.some((f) => /^\+\d/.test(f.selector?.candidates[0].value ?? "")))).toBe(false);
  });

  it("a page that is not exactly periodic keeps the plain list: an ad row between stories, a story without its spacer", () => {
    const ad = `<tr class="ad"><td colspan="3">Sponsored</td></tr>`;
    document.body.innerHTML = `<table><tbody>${Array.from({ length: 7 }, (_, k) => story(k) + (k === 3 ? ad : "")).join("")}</tbody></table>`;
    expect(rowGroupSpan([...document.querySelectorAll("tr.athing")])).toBe(1);
    expect(detectLists(document).every((l) => !l.list.fields.some((f) => /^\+\d/.test(f.selector?.candidates[0].value ?? "")))).toBe(true);
    const html = Array.from({ length: 8 }, (_, k) => (k === 4 ? story(k).replace(/<tr class="spacer"[^>]*><\/tr>/, "") : story(k))).join("");
    document.body.innerHTML = `<table><tbody>${html}</tbody></table>`;
    expect(rowGroupSpan([...document.querySelectorAll("tr.athing")])).toBe(1);
  });

  it("a hand-written hop from a story without its spacer reads empty from the row it lacks, never the next story", () => {
    const html = Array.from({ length: 8 }, (_, k) => (k === 4 ? story(k).replace(/<tr class="spacer"[^>]*><\/tr>/, "") : story(k))).join("");
    document.body.innerHTML = `<table><tbody>${html}</tbody></table>`;
    const heads = [...document.querySelectorAll("tr.athing")];
    const next = (css: string) => extractRow(heads[4], cssFields([{ name: "x", css }]))["x"];
    expect(next("+1 .score")).toBe("14 points");
    expect(next("+2 :scope")).toBe(""); // +2 would be the next story's title row
    expect(next("+2(tr.spacer) :scope")).toBe(""); // and the kind it was written for is not there
    expect(extractRow(heads[4], cssFields([{ name: "rank_next", css: "+2 .rank" }])).rank_next).toBe("");
  });

  it("a hop never crosses into the next record: h2 + p + p, a post with one paragraph on a later page", () => {
    const post = (k: number, paras: number) => `<h2>Post ${k}</h2>${Array.from({ length: paras }, (_, j) => `<p>Paragraph ${j} of post ${k}</p>`).join("")}`;
    document.body.innerHTML = `<div>${post(0, 2)}${post(1, 2)}${post(2, 2)}</div>`;
    const fields = cssFields([{ name: "p", css: "+1 :scope" }, { name: "p_2", css: "+2 :scope" }]); // as page 1 gave them
    const first = [...document.querySelectorAll("h2")];
    expect(extractRow(first[0], fields)).toEqual({ p: "Paragraph 0 of post 0", p_2: "Paragraph 1 of post 0" });
    document.body.innerHTML = `<div>${post(3, 2)}${post(4, 1)}${post(5, 2)}</div>`;
    const later = [...document.querySelectorAll("h2")];
    expect(extractRow(later[1], fields)).toEqual({ p: "Paragraph 0 of post 4", p_2: "" }); // not "Post 5"
    expect(extractRow(later[2], fields)).toEqual({ p: "Paragraph 0 of post 5", p_2: "Paragraph 1 of post 5" });
  });

  it("a head with more classes than another is still the next record (a hop stops at a row of the head's kind)", () => {
    const row = (k: number, cls: string) => `<tr class="${cls}"><td>Head ${k}</td></tr><tr><td class="sub">Sub ${k}</td></tr>`;
    document.body.innerHTML = table(row(0, "athing submission") + row(1, "athing submission promoted") + `<tr class="athing submission"><td>Head 2</td></tr>`);
    const heads = [...document.querySelectorAll("tr.athing")];
    expect(extractRow(heads[0], cssFields([{ name: "s", css: "+1 .sub" }, { name: "next", css: "+2 :scope" }]))).toEqual({ s: "Sub 0", next: "" });
    expect(extractRow(heads[2], cssFields([{ name: "s", css: "+1 .sub" }]))).toEqual({ s: "" });
  });
});

describe("+N css is for list items: details mode refuses it at once", () => {
  it("checkCss says so for a details field, and keeps accepting it for a list", () => {
    const fields = cssFields([{ name: "points", css: "+1 .score" }, { name: "ok", css: "h1" }]);
    expect(() => checkCss(fields)).not.toThrow(); // a list: unchanged
    expect(() => checkCss(fields, "details")).toThrow("`+N css` reads following sibling rows of a list item: it works in list mode only (field points: +1 .score)");
    expect(() => checkCss(cssFields([{ name: "ok", css: "h1 > a" }]), "details")).not.toThrow();
    expect(() => checkCss(cssFields([{ name: "bad", css: "a[" }]), "details")).toThrow("invalid css for field bad: a[");
  });
});

describe("row groups: safety over coverage (the second review's repros)", () => {
  /** which record a cell is of: R<id> in its text or /r/<id> in its link; anything else is a foreign row ("X": a pager, a ruler, an ad) */
  const marks = (row: Row) =>
    new Set(
      Object.values(row)
        .filter((v) => String(v).trim() !== "")
        .map((v) => {
          const m = /R(\d+)|\/r\/(\d+)/.exec(String(v));
          return m ? (m[1] ?? m[2]) : "X";
        }),
    );
  /** the lists whose rows read another record's cells or a foreign row's together with a record's */
  const mixed = (lists: ReturnType<typeof detectLists>) => lists.filter((l) => extractList(document, l.list).some((r) => marks(r).size > 1));
  const hasHop = (l: { list: { fields: { selector: { candidates: { value: string }[] } | null }[] } }) => l.list.fields.some((f) => /^\+\d/.test(f.selector?.candidates[0].value ?? ""));
  const h = (k: number, cls = "h") => `<tr class="${cls}"><td>R${k} rank</td><td><a href="/r/${k}">R${k} title</a></td></tr>`;
  const sub = (k: number) => `<tr class="sub"><td colspan="2"><span class="points">R${k} points</span> <span class="by">R${k} by</span></td></tr>`;
  const table = (rows: string) => `<table><tbody>${rows}</tbody></table>`;

  it("A: one extra class on the first head and a pager row after the last record: the right head, no row read from another record", () => {
    document.body.innerHTML = table(Array.from({ length: 6 }, (_, k) => h(k, k === 0 ? "h first" : "h") + sub(k)).join("") + `<tr class="more"><td>More results</td></tr>`);
    const lists = detectLists(document);
    expect(mixed(lists)).toEqual([]);
    expect(lists[0]).toMatchObject({ count: 6, list: { item: "tr.h" } });
    expect(hasHop(lists[0])).toBe(true);
    expect([...marks(extractList(document, lists[0].list)[0])]).toEqual(["0"]);
    expect(lists.some((l) => l.list.item === "tr.sub" && hasHop(l))).toBe(false); // the last rows of the records are not heads
  });

  it("B: a meta line above six h2 + summary + meta records (with or without a pager) is no head of anything", () => {
    const rec = (k: number) => `<h2><a href="/r/${k}">R${k} post</a></h2><p class="summary">R${k} summary of the post with some words</p><p class="meta">R${k} meta by <a href="/u/${k}">someone</a></p>`;
    for (const tail of ["", `<div class="pager"><a href="?p=2">Next</a> <a href="?p=3">3</a></div>`]) {
      document.body.innerHTML = `<div><p class="meta">Showing 1-6 of 40 <a href="?all">all</a></p>${Array.from({ length: 6 }, (_, k) => rec(k)).join("")}${tail}</div>`;
      const lists = detectLists(document);
      expect(mixed(lists)).toEqual([]);
      expect(lists.some(hasHop)).toBe(false);
    }
  });

  it("C: the table of A with a leading `Showing results` row of a follower's kind: no group at all", () => {
    const lead = `<tr class="sub"><td>Showing results 1-6 of 40</td></tr>`;
    document.body.innerHTML = table(lead + Array.from({ length: 6 }, (_, k) => h(k) + sub(k)).join("") + `<tr class="more"><td>More results</td></tr>`);
    const lists = detectLists(document);
    expect(mixed(lists)).toEqual([]);
    expect(lists.some(hasHop)).toBe(false);
    expect(rowGroupSpan([...document.querySelectorAll("tr.h")])).toBe(1); // a row of the follower's tag before the first head
  });

  it("every head has the same period and all its followers, the last one too: a dangling last head is no group", () => {
    document.body.innerHTML = table(Array.from({ length: 6 }, (_, k) => h(k) + (k < 5 ? sub(k) : "")).join(""));
    expect(rowGroupSpan([...document.querySelectorAll("tr.h")])).toBe(1);
    document.body.innerHTML = table(Array.from({ length: 6 }, (_, k) => h(k) + sub(k)).join(""));
    expect(rowGroupSpan([...document.querySelectorAll("tr.h")])).toBe(2);
    // a trailing row that is not of a follower kind is no part of the last record: the group stays (Hacker News ends with More)
    document.body.innerHTML = table(Array.from({ length: 6 }, (_, k) => h(k) + sub(k)).join("") + `<tr class="more"><td>More</td></tr>`);
    expect(rowGroupSpan([...document.querySelectorAll("tr.h")])).toBe(2);
  });

  it("G2: an image or link-only dt (no text) before a rich dd is a row before the head all the same", () => {
    for (const dt of [`<dt><img src="/i.png" alt=""></dt>`, `<dt><a href="/x"></a></dt>`]) {
      document.body.innerHTML = `<dl>${Array.from({ length: 8 }, (_, k) => `${dt}<dd><div class="meta"><a href="/r/${k}">R${k} entry</a> <span>R${k} definition with some words</span></div></dd>`).join("")}</dl>`;
      expect(rowGroupSpan([...document.querySelectorAll("dd")])).toBe(1);
      expect(detectLists(document).some(hasHop)).toBe(false);
    }
  });

  it("a genuinely empty row before the first head is a spacer and is ignored; one with an element is not", () => {
    const stories = (lead: string) => `<table><tbody>${lead}${Array.from({ length: 6 }, (_, k) => story(k)).join("")}</tbody></table>`;
    document.body.innerHTML = stories(`<tr class="spacer"></tr>`);
    expect(rowGroupSpan([...document.querySelectorAll("tr.athing")])).toBe(3);
    document.body.innerHTML = stories(`<tr><td></td></tr>`);
    expect(rowGroupSpan([...document.querySelectorAll("tr.athing")])).toBe(1);
  });

  it("Hacker News as it is on the site (the last story is followed by its rows, then morespace and More) is a group", () => {
    document.body.innerHTML = hn(30);
    expect(rowGroupSpan([...document.querySelectorAll("tr.athing")])).toBe(3);
    expect(detectLists(document)[0]).toMatchObject({ count: 30, list: { item: "tr.athing.submission" } });
  });
});

describe("a hop names the row it was detected on: +N(sig) css", () => {
  const post = (k: number, parts: string[], head = "h2") => `<${head}>R${k} post</${head}>${parts.join("")}`;
  const summary = (k: number) => `<p class="summary">R${k} summary</p>`;
  const meta = (k: number) => `<p class="meta">R${k} meta</p>`;
  const fields = cssFields([{ name: "summary", css: "+1(p.summary) :scope" }, { name: "meta", css: "+2(p.meta) :scope" }]); // as the first page gave them
  const read = (html: string) => {
    document.body.innerHTML = `<div>${html}</div>`;
    return [...document.querySelectorAll("h2, h2.featured")].map((h2) => extractRow(h2, fields));
  };

  it("the grammar: +N css, or +N(tag.class) css with the signature of the row", () => {
    expect(hopOf("+1 .score")).toEqual({ hop: 1, css: ".score" });
    expect(hopOf("+2(p.meta) :scope")).toEqual({ hop: 2, sig: "p.meta", css: ":scope" });
    expect(hopOf("+12(tr.a-b_c.d) span > a")).toEqual({ hop: 12, sig: "tr.a-b_c.d", css: "span > a" });
    expect(hopOf("+1() .x")).toBeNull();
    expect(hopOf("+1(p meta) .x")).toBeNull();
    expect(hopOf(".score")).toBeNull();
    expect(() => checkCss(cssFields([{ name: "ok", css: "+1(p.meta) .score" }, { name: "ok2", css: "+2(tr.spacer) :scope" }]))).not.toThrow();
    expect(() => checkCss(cssFields([{ name: "bad", css: "+1(p.meta) a[" }]))).toThrow("invalid css for field bad: +1(p.meta) a[");
    expect(() => checkCss(cssFields([{ name: "p", css: "+1(p.meta) .score" }]), "details")).toThrow("it works in list mode only");
  });

  it("reads the row where it is, empty where it is not that kind: a record without its meta, before a featured head, before a pager, with an ad inside", () => {
    expect(read(post(0, [summary(0), meta(0)]) + post(1, [summary(1), meta(1)]))).toEqual([
      { summary: "R0 summary", meta: "R0 meta" },
      { summary: "R1 summary", meta: "R1 meta" },
    ]);
    // record 1 lacks its meta and record 2's head is h2.featured: +2 is that heading, not a meta
    const featured = read(post(0, [summary(0), meta(0)]) + post(1, [summary(1)]) + post(2, [summary(2), meta(2)], "h2 class=\"featured\""));
    expect(featured[1]).toEqual({ summary: "R1 summary", meta: "" });
    // a short last record, then the pager
    const pager = read(post(0, [summary(0), meta(0)]) + post(1, [summary(1)]) + `<div class="pager">Prev 1 2 Next</div>`);
    expect(pager[1]).toEqual({ summary: "R1 summary", meta: "" });
    // an ad inside the record pushes its meta to +3: the row at +2 is not a p.meta
    const ad = read(post(0, [summary(0), `<div class="ad">Buy now</div>`, meta(0)]) + post(1, [summary(1), meta(1)]));
    expect(ad[0]).toEqual({ summary: "R0 summary", meta: "" });
    expect(ad[1]).toEqual({ summary: "R1 summary", meta: "R1 meta" });
  });

  it("a classless head stops at any sibling of its tag, classed or not; the auto fields of a group carry the signature", () => {
    document.body.innerHTML = `<div>${post(0, [summary(0)])}<h2 class="featured">R1 post</h2>${summary(1)}</div>`;
    const first = document.querySelector("h2")!;
    expect(extractRow(first, cssFields([{ name: "x", css: "+2 :scope" }]))).toEqual({ x: "" }); // +2 is h2.featured
    document.body.innerHTML = hn(12);
    const [{ list }] = detectLists(document);
    const css = list.fields.map((f) => f.selector?.candidates[0].value ?? "").filter((c) => c.startsWith("+"));
    expect(css.length).toBeGreaterThan(5);
    expect(css.every((c) => /^\+1\(tr\) /.test(c))).toBe(true); // the points row is a bare tr; the spacer holds nothing
  });
});


describe("row groups: peers, ad slots and repeated headers are no followers (the third review)", () => {
  const hasHop = (l: { list: { fields: { selector: { candidates: { value: string }[] } | null }[] } }) => l.list.fields.some((f) => /^\+\d/.test(f.selector?.candidates[0].value ?? ""));
  /** a row that holds the cells of two items: its values mention two different "Item N" / "Card N" / "Name N" */
  const two = (r: Row) => new Set(Object.values(r).map((v) => /(?:Item|Card|Name|Sponsored|Msg) (\d+)/.exec(String(v))?.[1]).filter((x) => x !== undefined)).size > 1;
  const bad = (lists: ReturnType<typeof detectLists>) => lists.filter((l) => extractList(document, l.list).some(two));
  const tbl = (rows: string) => `<table><tbody>${rows}</tbody></table>`;

  it("H1: rows that alternate between two designs are two lists of their own, never one row of two records", () => {
    const variants: Record<string, (k: number) => string> = {
      "tr.odd / tr.even": (k) => (k % 2 ? `<tr class="even"><td><a href="/i/${k}">Item ${k}</a></td><td>$${k}</td></tr>` : `<tr class="odd"><td><a href="/i/${k}">Item ${k}</a></td><td>$${k}</td><td></td></tr>`),
      "td classes odd / even": (k) => `<tr><td class="${k % 2 ? "even" : "odd"}"><a href="/i/${k}">Item ${k}</a></td><td class="${k % 2 ? "even" : "odd"}">$${k}</td></tr>`,
      "even rows led by th": (k) => (k % 2 ? `<tr class="even"><th>#${k}</th><td><a href="/i/${k}">Item ${k}</a></td></tr>` : `<tr class="odd"><td><a href="/i/${k}">Item ${k}</a></td><td>$${k}</td></tr>`),
      "an extra td.expander": (k) => (k % 2 ? `<tr class="b"><td><a href="/i/${k}">Item ${k}</a></td><td>$${k}</td></tr>` : `<tr class="a"><td class="expander">+</td><td><a href="/i/${k}">Item ${k}</a></td><td>$${k}</td></tr>`),
      "image left / right": (k) => (k % 2 ? `<tr class="r"><td><a href="/i/${k}">Item ${k}</a></td><td><img src="/p${k}.png"></td></tr>` : `<tr class="l"><td><img src="/p${k}.png"></td><td><a href="/i/${k}">Item ${k}</a></td></tr>`),
      "chat bubbles": (k) => (k % 2 ? `<tr class="received"><td><b>them</b></td><td><a href="/m/${k}">Msg ${k}</a></td></tr>` : `<tr class="sent"><td><a href="/m/${k}">Msg ${k}</a></td><td><i>you</i></td><td>read</td></tr>`),
    };
    for (const [name, row] of Object.entries(variants)) {
      document.body.innerHTML = tbl(Array.from({ length: 6 }, (_, k) => row(k)).join(""));
      const lists = detectLists(document);
      expect(bad(lists), name).toEqual([]);
      expect(lists.some(hasHop), name).toBe(false);
      expect(lists.length, name).toBeGreaterThanOrEqual(1); // the rows stay lists: of their own design, or one plain list of all
    }
  });

  it("H2: an ad slot after every record is not a column of every row", () => {
    const card = (k: number) => `<div class="card"><a href="/c/${k}"><img src="/c${k}.png">Card ${k} name</a><b>$${k}</b></div><div class="slot"><a href="/ad/${k}"><img src="/ad${k}.png">Sponsored ${k}</a></div>`;
    document.body.innerHTML = `<div class="grid">${Array.from({ length: 3 }, (_, k) => card(k)).join("")}</div>`;
    const lists = detectLists(document);
    expect(lists.some(hasHop)).toBe(false);
    const cards = lists.find((l) => l.list.item === "div.card")!;
    expect(extractList(document, cards.list).every((r) => !Object.values(r).some((v) => /Sponsored/.test(String(v))))).toBe(true);
  });

  it("H3: a header row before every record is not the head: the data rows are the list", () => {
    const rec = (k: number) => `<tr class="h"><th>Name</th><th>Value</th></tr><tr class="d"><td><a href="/n/${k}">Name ${k}</a></td><td>${k}</td></tr>`;
    document.body.innerHTML = tbl(Array.from({ length: 4 }, (_, k) => rec(k)).join(""));
    const lists = detectLists(document);
    expect(lists.some(hasHop)).toBe(false);
    const d = lists.find((l) => l.list.item === "tr.d")!;
    expect(d.list.fields.map((f) => f.name)).toEqual(["name", "name_url", "value"]);
  });

  it("the veto: a follower that is a list of its own (3 rich items, none a head, as many as the heads) is no follower", () => {
    const rec = (k: number) => `<div class="a"><a href="/a/${k}">Item ${k}</a> <b>x</b></div><div class="b"><a href="/b/${k}">Item ${k}</a> <i>y</i></div>`;
    document.body.innerHTML = `<main>${Array.from({ length: 4 }, (_, k) => rec(k)).join("")}</main>`;
    expect(rowGroupSpan([...document.querySelectorAll("div.a")])).toBe(1);
    // a follower that is no list of its own: text only (not rich), a single colspan cell (the accordion), or every row of a bare tag
    document.body.innerHTML = `<main>${Array.from({ length: 4 }, (_, k) => `<div class="a"><a href="/a/${k}">Item ${k}</a> <b>x</b></div><p class="note">Note ${k}, in a few words</p>`).join("")}</main>`;
    expect(rowGroupSpan([...document.querySelectorAll("div.a")])).toBe(2);
    document.body.innerHTML = tbl(Array.from({ length: 4 }, (_, k) => `<tr class="res"><td><a href="/r/${k}">Result ${k}</a></td><td><b>$${k}</b></td></tr><tr class="snip"><td colspan="2"><em>Snippet</em> of result <span>${k}</span></td></tr>`).join(""));
    expect(rowGroupSpan([...document.querySelectorAll("tr.res")])).toBe(2);
    document.body.innerHTML = hn(30); // the points row is a bare tr, which matches every row, the heads too; the spacers are empty
    expect(rowGroupSpan([...document.querySelectorAll("tr.athing")])).toBe(3);
  });

  it("H4: one periodic section does not take the stories of another with it: the group must be every match of its item", () => {
    const stories = (from: number, n: number) => Array.from({ length: n }, (_, k) => story(from + k)).join("");
    // two stories in the first table (too few to be a list of their own) and six in the second: the six alone are periodic, but they
    // are not every story of the page, so the merged plain list of rows (which has all eight) is the answer
    document.body.innerHTML = `<main><table class="a"><tbody>${stories(0, 2)}</tbody></table><table class="b"><tbody>${stories(10, 6)}</tbody></table></main>`;
    const lists = detectLists(document);
    expect(lists.some(hasHop)).toBe(false);
    const merged = lists.find((l) => l.list.item === "tr" && l.list.deep)!;
    expect(merged.count).toBe(24); // 8 stories of 3 rows
    // alone, the same six stories are a group
    document.body.innerHTML = `<main><table class="b"><tbody>${stories(10, 6)}</tbody></table></main>`;
    expect(detectLists(document)[0]).toMatchObject({ count: 6, list: { item: "tr.athing.submission" } });
  });

  it("H5: every head has the same shape of row at each offset: a pager that is built unlike the note rows is not a missing note", () => {
    const rec = (k: number, note: boolean) => `<tr class="rec"><td><a href="/r/${k}">Rec ${k}</a></td><td>$${k}</td></tr>${note ? `<tr><td class="note"><span>Note ${k}</span></td></tr>` : ""}`;
    const pager = `<tr><td colspan="2"><span class="note">Page 1 of 9 - next</span></td></tr>`;
    document.body.innerHTML = tbl(rec(0, true) + rec(1, true) + rec(2, true) + rec(3, false) + pager);
    expect(rowGroupSpan([...document.querySelectorAll("tr.rec")])).toBe(1);
    document.body.innerHTML = tbl(rec(0, true) + rec(1, true) + rec(2, true) + rec(3, true) + pager);
    expect(rowGroupSpan([...document.querySelectorAll("tr.rec")])).toBe(2); // exact: the pager is past the last record
  });

  it("H6: empty follower rows (dividers, spacers) cover nothing: the list does not outrank a list of its own size", () => {
    const item = (k: number) => `<li class="item"><a href="/i/${k}">Entry number ${k} of the list</a> <b>and a word</b></li><li class="divider"></li>`;
    const card = (k: number) => `<div class="card"><a href="/c/${k}">Card number ${k} with more words in the title</a> <b>and a price tag</b></div>`;
    document.body.innerHTML = `<main><ul>${Array.from({ length: 11 }, (_, k) => item(k)).join("")}</ul><div class="cards">${Array.from({ length: 11 }, (_, k) => card(k)).join("")}</div></main>`;
    const lists = detectLists(document);
    expect(lists[0]).toMatchObject({ count: 11, list: { item: "div.card" } });
    expect(lists.find((l) => l.list.item === "li.item")).toBeTruthy();
    // and Hacker News still wins its overlap with the plain list of every row
    document.body.innerHTML = hn(30);
    expect(detectLists(document)[0]).toMatchObject({ count: 30, list: { item: "tr.athing.submission" } });
  });

  it("a follower row gives 30 fields at most, however big its detail is", () => {
    const detail = (k: number) => `<tr class="detail"><td colspan="3"><table class="lines"><tbody>${Array.from({ length: 40 }, (_, r) => `<tr><td>L${k}-${r}</td><td><a href="/l/${r}">Line ${r}</a></td><td class="q${r % 7}"><b>${r}</b></td></tr>`).join("")}</tbody></table></td></tr>`;
    document.body.innerHTML = tbl(Array.from({ length: 6 }, (_, k) => `<tr class="order"><td><a href="/o/${k}">Order ${k}</a></td><td><b>$${k}</b></td><td>shipped</td></tr>${detail(k)}`).join(""));
    const first = detectLists(document, 8).find((l) => l.list.item === "tr.order")!;
    expect(first).toMatchObject({ count: 6 });
    const hops = first.list.fields.filter((f) => /^\+1/.test(f.selector?.candidates[0].value ?? ""));
    expect(hops.length).toBeGreaterThan(0);
    expect(hops.length).toBeLessThanOrEqual(30);
  });

  it("autoFieldsReport takes the span it is given: 1 reads the heads alone", () => {
    document.body.innerHTML = hn(12);
    const heads = [...document.querySelectorAll("tr.athing")];
    expect(autoFieldsReport(heads, 1).fields.some((f) => /^\+/.test(f.selector?.candidates[0].value ?? ""))).toBe(false);
    expect(autoFieldsReport(heads, 3).fields.some((f) => /^\+1/.test(f.selector?.candidates[0].value ?? ""))).toBe(true);
    expect(autoFieldsReport(heads).fields.some((f) => /^\+1/.test(f.selector?.candidates[0].value ?? ""))).toBe(true); // derived when not given
  });
});

describe("a hand-written hop (the third review)", () => {
  const page = `<table><tbody><tr id="a" class="head"><td>Head</td></tr><tr id="b" class="zeta alpha"><td class="y">Y of b</td></tr><tr id="c"><td class="y">Y of c</td></tr></tbody></table>`;
  const at = () => {
    document.body.innerHTML = page;
    return document.getElementById("a")!;
  };

  it("a signature is compared as a selector is: class order and tag case do not matter", () => {
    const a = at();
    const read = (css: string) => extractRow(a, cssFields([{ name: "x", css }]))["x"];
    expect(read("+1(tr.zeta.alpha) .y")).toBe("Y of b");
    expect(read("+1(tr.alpha.zeta) .y")).toBe("Y of b");
    expect(read("+1(TR.alpha.zeta) .y")).toBe("Y of b");
    expect(read("+1(tr.alpha) .y")).toBe(""); // another kind
    expect(read("+2(tr) .y")).toBe("Y of c");
  });

  it("a space after the css does not change it, in checkCss and in the query alike", () => {
    const a = at();
    expect(hopOf("+1 :scope ")).toEqual({ hop: 1, css: ":scope" });
    expect(hopOf("+1(tr) .y \n")).toEqual({ hop: 1, sig: "tr", css: ".y" });
    expect(queryAll(a, { type: "css", value: "+1 :scope " })).toEqual([document.getElementById("b")]);
    expect(() => checkCss(cssFields([{ name: "x", css: "+1 :scope " }]))).not.toThrow();
  });

  it("+0 is no hop: checkCss refuses it, whatever signature it names", () => {
    expect(() => checkCss(cssFields([{ name: "x", css: "+0 .y" }]))).toThrow("invalid css for field x: +0 .y");
    expect(() => checkCss(cssFields([{ name: "x", css: "+0(tr) .y" }]))).toThrow("invalid css for field x: +0(tr) .y");
  });
});

/** arxiv.org/list/cs.CL/new: a dt (number, id, pdf/html links) and the dd after it (title, authors, subjects, abstract) are one paper */
const paper = (k: number) => {
  const id = `2610.${30100 + k}`;
  return (
    `<dt><a name="item${k + 1}">[${k + 1}]</a> <a href="/abs/${id}" title="Abstract" id="${id}">arXiv:${id}</a> [<a href="/pdf/${id}" title="Download PDF">pdf</a>, <a href="https://arxiv.org/html/${id}v1" title="View HTML">html</a>, <a href="/format/${id}" title="Other formats">other</a>]</dt>` +
    `<dd><div class="meta"><div class="list-title mathjax"><span class="descriptor">Title:</span> Paper title number ${k}</div><div class="list-authors"><a href="https://arxiv.org/search/cs?searchtype=author&amp;query=A${k}">Author A${k}</a>, <a href="https://arxiv.org/search/cs?searchtype=author&amp;query=B${k}">Author B${k}</a></div><div class="list-subjects"><span class="descriptor">Subjects:</span> <span class="primary-subject">Computation and Language (cs.CL)</span>; Machine Learning (cs.LG)</div><p class="mathjax">Abstract of paper ${k}: we study a question at some length and report what we found.</p></div></dd>`
  );
};
const papers = (from: number, n: number) => Array.from({ length: n }, (_, k) => paper(from + k)).join("");
const heading = (title: string, n: number) => `<h3>${title} (showing ${n} of ${n} entries)</h3>`;
/** the sections of the listing: new submissions, cross-lists, replacements */
const SECTIONS: [string, number, number][] = [["New submissions", 0, 5], ["Cross submissions", 5, 3], ["Replacement submissions", 8, 4]];
/** one dl that holds the section headings between its runs of papers */
const arxivOne = `<div id="dlpage"><h1>Computation and Language</h1><dl id="articles">${SECTIONS.map(([t, from, n]) => heading(t, n) + papers(from, n)).join("")}</dl><div class="paging">Total of 12 entries</div></div>`;
/** a dl per section, each led by its heading (the page as it is served today) */
const arxivThree = `<div id="dlpage"><h1>Computation and Language</h1>${SECTIONS.map(([t, from, n]) => `<dl id="articles">${heading(t, n) + papers(from, n)}</dl>`).join("")}<div class="paging">Total of 12 entries</div></div>`;

describe("row groups in sections (arXiv's listing: h3 headings between runs of dt + dd)", () => {
  const hopField = (l: ReturnType<typeof detectLists>[number]) => l.list.fields.filter((f) => /^\+1\(dd\) /.test(f.selector?.candidates[0].value ?? ""));
  /** the paper numbers a row's values mention: its id (2610.301NN), its title or authors (number N, AN) */
  const papersIn = (r: Row) => new Set(Object.values(r).flatMap((v) => [...String(v).matchAll(/2610\.301(\d\d)|number (\d+)|Author [AB](\d+)|item(\d+)/g)].map((m) => (m[1] !== undefined ? Number(m[1]) : m[4] !== undefined ? Number(m[4]) - 1 : Number(m[2] ?? m[3])))));

  for (const [name, html] of [["one dl with headings between its runs", arxivOne], ["a dl per section", arxivThree]] as const)
    it(`${name}: ONE list of the 12 papers, the dt read with its dd (id, title, authors, abstract in one row)`, () => {
      document.body.innerHTML = html;
      const lists = detectLists(document);
      expect(lists[0]).toMatchObject({ count: 12, list: { item: "dt" } });
      expect(hopField(lists[0]).length).toBeGreaterThan(2);
      const rows = extractList(document, lists[0].list);
      expect(rows).toHaveLength(12);
      rows.forEach((r, k) => expect([...papersIn(r)], JSON.stringify(r)).toEqual([k]));
      expect(Object.values(rows[6])).toEqual(expect.arrayContaining(["arXiv:2610.30106", "Title: Paper title number 6", "Author A6"]));
      expect(rows.some((r) => Object.values(r).some((v) => /submissions/.test(String(v))))).toBe(false); // a heading is in no record
      expect(lists.filter((l) => l.list.item === "dd")).toEqual([]); // the dd are read with their dt, not offered alone
    });

  it("rowGroupSpan: headings of another tag between the runs split them into segments, each exactly periodic", () => {
    document.body.innerHTML = arxivOne;
    expect(rowGroupSpan([...document.querySelectorAll("dt")])).toBe(2);
    document.body.innerHTML = arxivThree;
    for (const dl of document.querySelectorAll("dl")) expect(rowGroupSpan([...dl.querySelectorAll("dt")])).toBe(2);
    // two separator rows (a heading and an intro line) are one separator
    document.body.innerHTML = `<dl>${heading("New", 3)}${papers(0, 3)}${heading("Cross", 3)}<p class="intro">Papers cross-listed from other archives</p>${papers(3, 3)}</dl>`;
    expect(rowGroupSpan([...document.querySelectorAll("dt")])).toBe(2);
  });

  it("no group when a separator could be read as a row: of a follower's tag, inside a record, or a segment that ends without its row", () => {
    const dts = (html: string) => {
      document.body.innerHTML = `<dl>${html}</dl>`;
      return [...document.querySelectorAll("dt")];
    };
    // a separator with the tag of a follower (a dd that is a heading)
    expect(rowGroupSpan(dts(heading("New", 3) + papers(0, 3) + `<dd class="section">Cross submissions</dd>` + papers(3, 3)))).toBe(1);
    // the last record of a segment lacks its dd
    expect(rowGroupSpan(dts(heading("New", 3) + papers(0, 3).replace(/<dd>(?![\s\S]*<dd>)[\s\S]*<\/dd>$/, "") + heading("Cross", 3) + papers(3, 3)))).toBe(1);
    // a separator between a head and its follower
    expect(rowGroupSpan(dts(heading("New", 3) + papers(0, 2) + paper(2).replace("</dt><dd>", `</dt>${heading("Cross", 3)}<dd>`) + papers(3, 3)))).toBe(1);
    // a separator of the head's tag is a head without its rows
    expect(rowGroupSpan(dts(heading("New", 3) + papers(0, 3) + `<dt>Cross submissions</dt>` + papers(3, 3)))).toBe(1);
    // and the control: the same with an h3
    expect(rowGroupSpan(dts(heading("New", 3) + papers(0, 3) + heading("Cross", 3) + papers(3, 3)))).toBe(2);
  });

  it("the dd are a list of their own, yet no peer of the dt: built unlike it, and every head says something else", () => {
    document.body.innerHTML = `<dl>${papers(0, 6)}</dl>`;
    expect(rowGroupSpan([...document.querySelectorAll("dt")])).toBe(2);
    // the same dd after a dt of the same build (a link and a line of text in a div): peers, no group
    document.body.innerHTML = `<dl>${Array.from({ length: 6 }, (_, k) => `<dt><div class="meta"><div class="list-title">Paper title number ${k}</div><div class="list-authors"><a href="/a/${k}">Author A${k}</a></div></div></dt><dd><div class="meta"><div class="list-title">Paper title number ${k + 10}</div><div class="list-authors"><a href="/a/${k + 10}">Author A${k + 10}</a></div></div></dd>`).join("")}</dl>`;
    expect(rowGroupSpan([...document.querySelectorAll("dt")])).toBe(1);
  });

  it("Hacker News reads as before, one tbody or two (stories in two tbodys are now one group of every story)", () => {
    document.body.innerHTML = hn(30);
    expect(rowGroupSpan([...document.querySelectorAll("tr.athing")])).toBe(3);
    expect(detectLists(document)[0]).toMatchObject({ count: 30, list: { item: "tr.athing.submission" } });
  });
});

describe("row groups: a follower that is a list of its own is a record of its own, but a dd (the held-out review)", () => {
  /** which record a value is of: R<id> in its text, /item/<id> or /img/<id> in its link */
  const marks = (row: Row) => new Set(Object.values(row).map((v) => /R(\d+)-|\/(?:item|img)\/(\d+)/.exec(String(v))).filter((m) => m).map((m) => m![1] ?? m![2]));

  it("two designs of record that alternate (a link and a byline; a time, a note and an image) are two lists, never one row of two records", () => {
    const rec = (k: number) =>
      k % 2 === 0
        ? `<div class="h"><a href="/item/${k}">R${k}- the title of item ${k}</a> <em>R${k}- by user${k}</em></div>`
        : `<div class="f"><time datetime="2026-10-${10 + k}">R${k}- Oct ${10 + k}</time> <span>R${k}- an event at the hall</span> <img src="/img/${k}.png"></div>`;
    document.body.innerHTML = `<div class="list">${Array.from({ length: 12 }, (_, k) => rec(k)).join("")}</div>`;
    expect(rowGroupSpan([...document.querySelectorAll("div.h")])).toBe(1);
    const lists = detectLists(document);
    expect(lists.some((l) => l.list.fields.some((f) => /^\+\d/.test(f.selector?.candidates[0].value ?? "")))).toBe(false);
    for (const l of lists) expect(extractList(document, l.list).every((r) => marks(r).size <= 1), l.list.item).toBe(true);
  });

  it("a dd after a dt is read with it when it is no peer of it (arXiv), and only a dd: the same rows as div.h + div.f are no group", () => {
    const dl = (head: string, foot: string) => Array.from({ length: 6 }, (_, k) => `<${head}><a href="/abs/${k}">arXiv:${k}</a> [<a href="/pdf/${k}">pdf</a>]</${head.split(" ")[0]}><${foot}><div class="meta"><div class="title">Title ${k}</div><div class="authors"><a href="/search?a=${k}">Author ${k}</a></div><p>Abstract ${k} in words.</p></div></${foot.split(" ")[0]}>`).join("");
    document.body.innerHTML = `<dl>${dl("dt", "dd")}</dl>`;
    expect(rowGroupSpan([...document.querySelectorAll("dt")])).toBe(2);
    document.body.innerHTML = `<div>${dl('div class="h"', 'div class="f"')}</div>`;
    expect(rowGroupSpan([...document.querySelectorAll("div.h")])).toBe(1);
  });
});
