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
  const kinds: Kind[] = Array.from({ length: 1 + pick(4) }, (_, j) => ({ cls: chance(0.25) ? "" : `k${chance(0.2) ? 0 : j}`, cells: 1 + pick(3), link: chance(0.6) }));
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

afterEach(() => setRowGroups(true));

describe("rows grouped into records: a seeded fuzz", () => {
  it("500 pages: no more lists that read another record's or a foreign row with the grouping than without it", () => {
    let grouped = 0;
    let plain = 0;
    let groupLists = 0;
    let groupPages = 0;
    const worse: number[] = [];
    for (let seed = 0; seed < 500; seed++) {
      document.body.innerHTML = pageOf(seed);
      const bad = (on: boolean) => {
        setRowGroups(on);
        const lists = detectLists(document);
        return { n: lists.filter((l) => extractList(document, l.list).some((r) => marks(r).size > 1)).length, hops: lists.filter(hop).length };
      };
      const off = bad(false);
      const on = bad(true);
      plain += off.n;
      grouped += on.n;
      groupLists += on.hops;
      if (on.hops) groupPages++;
      if (on.n > off.n) worse.push(seed);
    }
    console.log(`fuzz: lists that read another record's or a foreign row — plain ${plain}, grouped ${grouped}; group lists ${groupLists} on ${groupPages} pages; pages where grouping was worse: ${worse.length}`);
    expect(worse).toEqual([]);
    expect(grouped).toBeLessThanOrEqual(plain);
    expect(groupPages).toBeGreaterThan(20); // the fuzz does produce groups, it is not vacuous
  });
});
