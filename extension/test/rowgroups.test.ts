import { describe, expect, it } from "vitest";
import { concreteList, detectLists } from "../src/core/autodetect";
import { rowGroupSpan } from "../src/core/detect";
import { extractList, extractRow, readList } from "../src/core/extract";
import { autoFields, autoFieldsReport, checkCss, cssFields } from "../src/core/fields";
import { queryAll, resolve, selectorSetFor } from "../src/core/selectors";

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
  const page = `<table><tbody><tr id="a"><td class="t">Title</td></tr><tr id="b"><td class="s"><span class="score">7 points</span></td></tr><tr id="c" class="spacer"></tr><tr id="d"></tr></tbody></table>`;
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
    const two = (k: number) => row("head", [`<a href="/${k}">h${k}</a>`, `<b>x</b>`]) + row("note", [`<i>note ${k}</i>`]);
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
    const hops = list.fields.filter((f) => f.selector?.candidates[0].value.startsWith("+1 "));
    expect(hops.length).toBeGreaterThanOrEqual(6);
    expect(list.fields.filter((f) => f.selector?.candidates[0].value.startsWith("+2 "))).toEqual([]); // the spacer holds nothing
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
    expect(rare.map((r) => r.css)).toEqual(["+1 span.flag"]);
  });

  it("does not make a group of a normal data table: rows of one shape stay rows, striped or not", () => {
    const rows = (cls: (k: number) => string) => Array.from({ length: 10 }, (_, k) => `<tr class="${cls(k)}"><td><a href="/p/${k}">Item ${k}</a><b>x</b></td><td><span>$${k}</span><i>y</i></td><td><img src="/i${k}.png"><em>z</em></td></tr>`).join("");
    document.body.innerHTML = `<table><tbody>${rows(() => "row")}</tbody></table>`;
    let list = detectLists(document)[0];
    expect(list).toMatchObject({ count: 10, list: { item: "tr.row" } });
    expect(list.list.fields.every((f) => !f.selector?.candidates[0].value.startsWith("+"))).toBe(true);
    document.body.innerHTML = `<table><tbody>${rows((k) => (k % 2 ? "odd" : "even"))}</tbody></table>`;
    list = detectLists(document)[0];
    expect(list.list.fields.every((f) => !f.selector?.candidates[0].value.startsWith("+"))).toBe(true);
    expect(detectLists(document).every((l) => l.count <= 5)).toBe(true); // tr.even x5 and tr.odd x5: two lists, as before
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
    expect(fields.some((f) => f.selector?.candidates[0].value.startsWith("+1 "))).toBe(true);
    expect(rare).toEqual([]);
    expect(autoFields(heads.slice(0, 3)).some((f) => f.selector?.candidates[0].value.startsWith("+1 "))).toBe(true);
    // a single head or two cannot show a period: they stay plain
    expect(autoFields(heads.slice(0, 2)).every((f) => !f.selector?.candidates[0].value.startsWith("+"))).toBe(true);
    expect(selectorSetFor(heads[0]).candidates.length).toBeGreaterThan(0);
  });
});
