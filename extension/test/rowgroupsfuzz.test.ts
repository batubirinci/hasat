import { afterEach, describe, expect, it } from "vitest";
import type { Row } from "@hasat/shared";
import { detectLists } from "../src/core/autodetect";
import { setRowGroups } from "../src/core/detect";
import { extractList } from "../src/core/extract";

/**
 * 500 seeded pages of records made of 1–4 row kinds (tr or div, with or without classes, sometimes the same class for two kinds),
 * with leading and trailing rows that borrow a record row's tag and class, an extra class on the first head, a last record that
 * lacks its last row, a record that lacks a middle row and ad rows between records. Every cell says whose it is: R<record>-<row>
 * (or /r/<record> in a link); a row of a pager, a ruler or an ad says X. A list reads wrongly when one of its rows holds cells of
 * two records, or of a record and a foreign row. The grouping of rows may turn some pages into group lists, but never more wrong
 * lists than the plain lists have on the same pages.
 */
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Kind = { cls: string; cells: number; link: boolean };

function pageOf(seed: number): string {
  const r = rng(seed * 7919 + 13);
  const pick = (n: number) => Math.floor(r() * n);
  const chance = (p: number) => r() < p;
  const table = chance(0.5);
  const tag = table ? "tr" : "div";
  // the rows after a head are often a note (one cell of text: no list of its own) and sometimes as rich as the head (peers)
  const kinds: Kind[] = Array.from({ length: 1 + pick(4) }, (_, j) => (j > 0 && chance(0.5) ? { cls: chance(0.25) ? "" : `k${j}`, cells: 1, link: false } : { cls: chance(0.25) ? "" : `k${chance(0.2) ? 0 : j}`, cells: 1 + pick(3), link: chance(0.6) }));
  const row = (cls: string, cells: number, link: boolean, who: string, id: number | null) => {
    const cell = (c: number) => {
      const text = `${who} part ${c} with a few words`;
      const inner = link && c === 0 ? `<a href="${id === null ? "/x" : `/r/${id}`}">${text}</a>` : text;
      return table ? `<td>${inner}</td>` : `<span>${inner}</span>`;
    };
    return `<${tag}${cls ? ` class="${cls}"` : ""}>${Array.from({ length: cells }, (_, c) => cell(c)).join("")}</${tag}>`;
  };
  const record = (id: number, skip = -1, firstExtra = false) => kinds.map((k, j) => (j === skip ? "" : row(j === 0 && firstExtra ? `${k.cls} first`.trim() : k.cls, k.cells, k.link, `R${id}-${j}`, id))).join("");
  const foreign = (what: string) => {
    const k = kinds[pick(kinds.length)];
    return chance(0.5) ? row(k.cls, k.cells, k.link, `X ${what}`, null) : row(chance(0.5) ? what : "", 1 + pick(2), chance(0.5), `X ${what}`, null);
  };
  const n = 3 + pick(8);
  const plain = chance(0.4); // no mutation: the legitimate groups
  const firstExtra = !plain && chance(0.3);
  const missingLast = !plain && kinds.length > 1 && chance(0.25);
  const missingMiddle = !plain && kinds.length > 1 && chance(0.15) ? 1 + pick(n - 1) : -1;
  const ad = !plain && chance(0.2) ? pick(n) : -1;
  const out: string[] = [];
  if (!plain && chance(0.35)) for (let i = 0, m = 1 + pick(2); i < m; i++) out.push(foreign("showing results"));
  for (let id = 0; id < n; id++) {
    const skip = (missingLast && id === n - 1 ? kinds.length - 1 : -1) >= 0 ? kinds.length - 1 : id === missingMiddle ? 1 + pick(kinds.length - 1) : -1;
    out.push(record(id, skip, firstExtra && id === 0));
    if (id === ad) out.push(foreign("sponsored"));
  }
  if (!plain && chance(0.4)) for (let i = 0, m = 1 + pick(2); i < m; i++) out.push(foreign("pager"));
  return table ? `<table><tbody>${out.join("")}</tbody></table>` : `<div class="list">${out.join("")}</div>`;
}

const marks = (row: Row) =>
  new Set(
    Object.values(row)
      .filter((v) => String(v).trim() !== "")
      .map((v) => {
        const m = /R(\d+)-|\/r\/(\d+)/.exec(String(v));
        return m ? (m[1] ?? m[2]) : "X";
      }),
  );
const hop = (l: ReturnType<typeof detectLists>[number]) => l.list.fields.some((f) => /^\+\d/.test(f.selector?.candidates[0].value ?? ""));

/** the three layouts the third review found: peers that alternate, an ad slot after every record, a header row before every record */
function peersPage(seed: number): string {
  const r = rng(seed * 104729 + 7);
  const pick = (n: number) => Math.floor(r() * n);
  const n = 3 + pick(6);
  const variant = seed % 6;
  const link = (id: number) => `<a href="/r/${id}">R${id}-z peer</a>`;
  const row = (id: number) => {
    const odd = id % 2 === 0;
    switch (variant) {
      case 0:
        return odd ? `<tr class="odd"><td>${link(id)}</td><td>R${id}-p $${id}</td><td></td></tr>` : `<tr class="even"><td>${link(id)}</td><td>R${id}-p $${id}</td></tr>`;
      case 1:
        return `<tr><td class="${odd ? "odd" : "even"}">${link(id)}</td><td class="${odd ? "odd" : "even"}">R${id}-p $${id}</td></tr>`;
      case 2:
        return odd ? `<tr class="odd"><td>${link(id)}</td><td>R${id}-p $${id}</td></tr>` : `<tr class="even"><th>R${id}-n #</th><td>${link(id)}</td></tr>`;
      case 3:
        return odd ? `<tr class="a"><td class="expander">R${id}-e +</td><td>${link(id)}</td><td>R${id}-p $${id}</td></tr>` : `<tr class="b"><td>${link(id)}</td><td>R${id}-p $${id}</td></tr>`;
      case 4:
        return odd ? `<tr class="l"><td><img src="/r/${id}/p.png"></td><td>${link(id)}</td></tr>` : `<tr class="r"><td>${link(id)}</td><td><img src="/r/${id}/p.png"></td></tr>`;
      default:
        return odd ? `<tr class="sent"><td>${link(id)}</td><td>R${id}-m you</td><td>R${id}-m read</td></tr>` : `<tr class="received"><td>R${id}-m them</td><td>${link(id)}</td></tr>`;
    }
  };
  return `<table><tbody>${Array.from({ length: 2 * n }, (_, id) => row(id)).join("")}</tbody></table>`;
}

function slotsPage(seed: number): string {
  const r = rng(seed * 15485863 + 3);
  const n = 3 + Math.floor(r() * 6);
  const everyOther = seed % 3 === 0;
  const card = (id: number) =>
    `<div class="card"><a href="/r/${id}"><img src="/r/${id}/c.png">R${id}-c name</a><b>R${id}-c $${id}</b></div>` + (everyOther && id % 2 ? "" : `<div class="slot"><a href="/ad/${id}"><img src="/ad${id}.png">X sponsored ${id}</a></div>`);
  return `<div class="grid">${Array.from({ length: n }, (_, id) => card(id)).join("")}</div>`;
}

function headersPage(seed: number): string {
  const r = rng(seed * 32452843 + 11);
  const n = 3 + Math.floor(r() * 6);
  const rec = (id: number) => `<tr class="h"><th>X Name</th><th>X Value</th></tr><tr class="d"><td><a href="/r/${id}">R${id}-d name</a></td><td>R${id}-d ${id}</td></tr>`;
  return `<table><tbody>${Array.from({ length: n }, (_, id) => rec(id)).join("")}</tbody></table>`;
}

/**
 * Records in sections, as arXiv lists papers (a dl of dt + dd, an h3 heading before each run) or a page of div records under h2
 * headings: one container or one per section, 1–3 rows a record (the rows after the head are detail rows, rich and built unlike it),
 * separators of one or two rows. Adversarial: a separator of a follower's tag or of the head's tag, a separator between a head and its
 * row, a section whose last record lacks a row, a section of 2 records in a container of its own. A separator says X.
 */
function sectionsPage(seed: number): string {
  const r = rng(seed * 49979687 + 5);
  const pick = (n: number) => Math.floor(r() * n);
  const chance = (p: number) => r() < p;
  const dl = chance(0.5);
  const [H, F, S] = dl ? ["dt", "dd", "h3"] : ['div class="h"', 'div class="f"', "h2"];
  const close = (t: string) => `</${t.split(" ")[0]}>`;
  const k = 2 + pick(2);
  const head = (id: number) => `<${H}><a href="/r/${id}">R${id}-0 #${id}</a> <span>R${id}-0 links</span> [<a href="/r/${id}/pdf">R${id}-0 pdf</a>]${close(H)}`;
  const rows = [
    (id: number) => `<${F}><div class="meta"><div class="title">R${id}-1 title of a record</div><p>R${id}-1 an abstract with some words</p></div>${close(F)}`,
    (id: number) => `<${F.replace('"f"', '"g"')}><ul class="tags"><li>R${id}-2 tag</li><li>R${id}-2 other tag</li></ul>${close(F)}`,
  ].slice(0, k - 1);
  const plain = chance(0.4);
  const mutation = plain ? -1 : pick(5); // 0 look-alike separator, 1 head-like separator, 2 inside a record, 3 short last record, 4 a short section alone
  const sections = 1 + pick(3);
  const perContainer = chance(0.5);
  let id = 0;
  const parts: string[] = [];
  for (let s = 0; s < sections; s++) {
    const n = mutation === 4 && s === sections - 1 ? 2 : 1 + pick(5);
    const sep = mutation === 0 && s > 0 && chance(0.7) ? `<${F}>X section ${s}${close(F)}` : mutation === 1 && s > 0 && chance(0.7) ? `<${H}>X section ${s}${close(H)}` : `<${S}>X section ${s}</${S.split(" ")[0]}>` + (chance(0.3) ? `<p class="intro">X intro ${s}</p>` : "");
    const recs = Array.from({ length: n }, (_, j) => {
      const me = id++;
      const inside = mutation === 2 && j === 0 && s > 0;
      const short = mutation === 3 && j === n - 1 && s === 0;
      return head(me) + (inside ? `<${S}>X inside</${S.split(" ")[0]}>` : "") + (short ? "" : rows.map((row) => row(me)).join(""));
    }).join("");
    parts.push((s > 0 || chance(0.7) ? sep : "") + recs);
  }
  const tag = dl ? "dl" : 'div class="list"';
  const body = perContainer ? parts.map((p) => `<${tag}>${p}${close(tag)}`).join("") : `<${tag}>${parts.join("")}${close(tag)}`;
  return `<div id="page">${body}${chance(0.4) ? `<div class="paging">X pager <a href="?p=2">next</a></div>` : ""}</div>`;
}

/**
 * Two designs of record that alternate, each row a record of its own (the held-out review's "peer of another design"): a head
 * design and an other design built unlike it — leaf kinds apart and links of another shape (or none), leaf kinds apart and a link of
 * the head's shape to another record, or leaf kinds alike — in a div list or a table. A follower that is a list of its own cannot
 * be told from a detail row by its build, so none may be read as one.
 */
function designsPage(seed: number): string {
  const r = rng(seed * 2246822519 + 19);
  const pick = (n: number) => Math.floor(r() * n);
  const n = 6 + pick(9);
  const variant = seed % 3;
  const table = seed % 2 === 1;
  const cell = (inner: string) => (table ? `<td>${inner}</td>` : inner);
  const row = (cls: string, inner: string) => (table ? `<tr class="${cls}">${inner}</tr>` : `<div class="${cls}">${inner}</div>`);
  const head = (id: number) => row("h", cell(`<a href="/r/${id}">R${id}-a the title of item ${id}</a>`) + cell(`<em>R${id}-a by user ${id}</em>`));
  const other = (id: number) =>
    variant === 0
      ? row("f", cell(`<time datetime="2026-10-${10 + (id % 18)}">R${id}-b Oct ${id}</time>`) + cell(`<span>R${id}-b an event at the hall</span>`) + cell(`<img src="/r/${id}/i.png">`))
      : variant === 1
        ? row("f", cell(`<span>R${id}-b a note on it</span> <img src="/r/${id}/i.png">`) + cell(`<a href="/r/${id}">R${id}-b read more</a>`))
        : row("f", cell(`<a href="/r/${id}">R${id}-b the title of event ${id}</a>`) + cell(`<em>R${id}-b by user ${id}</em> <b>R${id}-b new</b>`));
  const rows = Array.from({ length: 2 * n }, (_, id) => (id % 2 ? other(id) : head(id))).join("");
  return table ? `<table><tbody>${rows}</tbody></table>` : `<div class="list">${rows}</div>`;
}

afterEach(() => setRowGroups(true));

/** plain / grouped counts of the lists that read wrongly, and on how many pages the grouping gave a list, over `pages` pages */
function compare(page: (seed: number) => string, pages: number) {
  const out = { plain: 0, grouped: 0, groupLists: 0, groupPages: 0, worse: [] as number[] };
  for (let seed = 0; seed < pages; seed++) {
    document.body.innerHTML = page(seed);
    const read = (on: boolean) => {
      setRowGroups(on);
      const lists = detectLists(document);
      return { n: lists.filter((l) => extractList(document, l.list).some((r) => marks(r).size > 1)).length, hops: lists.filter(hop).length };
    };
    const off = read(false);
    const on = read(true);
    out.plain += off.n;
    out.grouped += on.n;
    out.groupLists += on.hops;
    if (on.hops) out.groupPages++;
    if (on.n > off.n) out.worse.push(seed);
  }
  return out;
}
const report = (name: string, c: ReturnType<typeof compare>, pages: number) =>
  console.log(`fuzz ${name}: ${pages} pages, lists that read another record's or a foreign row — plain ${c.plain}, grouped ${c.grouped}; group lists ${c.groupLists} on ${c.groupPages} pages; pages where grouping was worse: ${c.worse.length}`);

describe("rows grouped into records: seeded fuzz, group on against group off", () => {
  it("500 standard pages: no more lists that read another record's or a foreign row with the grouping than without it", () => {
    const c = compare(pageOf, 500);
    report("standard", c, 500);
    expect(c.worse).toEqual([]);
    expect(c.grouped).toBeLessThanOrEqual(c.plain);
    expect(c.groupPages).toBeGreaterThan(20); // the fuzz does produce groups, it is not vacuous
  });

  it("peers that alternate between two designs (zebra rows, image swaps, chat bubbles…): never one row of two records", () => {
    const c = compare(peersPage, 180);
    report("peers", c, 180);
    expect(c.worse).toEqual([]);
    expect(c.grouped).toBeLessThanOrEqual(c.plain);
  });

  it("an ad slot after every record: never a column of every row", () => {
    const c = compare(slotsPage, 120);
    report("ad slots", c, 120);
    expect(c.worse).toEqual([]);
    expect(c.grouped).toBeLessThanOrEqual(c.plain);
  });

  it("a header row before every record: never the head, never data under its labels", () => {
    const c = compare(headersPage, 120);
    report("repeated headers", c, 120);
    expect(c.worse).toEqual([]);
    expect(c.grouped).toBeLessThanOrEqual(c.plain);
  });

  it("two designs of record that alternate (each row a record of its own): never one row of two records", () => {
    const c = compare(designsPage, 300);
    report("designs", c, 300);
    expect(c.worse).toEqual([]);
    expect(c.grouped).toBeLessThanOrEqual(c.plain);
    expect(c.groupLists).toBe(0); // no design is a follower of the other
  });

  it("records in sections (separators between the runs, look-alike separators, a record cut short): never a separator or another record in a row", () => {
    const c = compare(sectionsPage, 300);
    report("sections", c, 300);
    expect(c.worse).toEqual([]);
    expect(c.grouped).toBeLessThanOrEqual(c.plain);
    expect(c.groupPages).toBeGreaterThan(30); // sections do group
  });
});
