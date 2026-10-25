import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { detectLists } from "../src/core/autodetect";
import { deepItemsOf, itemsOf } from "../src/core/detect";
import { resolve } from "../src/core/selectors";

/**
 * detectLists on real saved pages: candidate 0 must be the page's main content list. The pages are not in the repository (saved
 * copies of public pages, a few MB): set HASAT_CORPUS to a directory of <page>.html files to run this, e.g.
 *   HASAT_CORPUS=/path/to/corpus npx vitest run extension/test/corpus.test.ts
 * GOLD is labelled by hand: a css that selects the main list's items on the saved page (also: another css of the same list's
 * records), and why that list is the main one. Candidate 0 is right when the items a recipe reads from it (its container and item,
 * deep or not) cover ≥ 90% of the gold items and ≥ 75% of them are gold items (a few stray rows in the same list, like the sort links
 * above Gutenberg's books, are tolerated).
 * group: candidate 0 must also read the rows after each head (fields written +N(sig) css).
 * The answer is asked for with max 1: candidate 0 does not depend on max (the table slot rule only ever replaces the last slot).
 */
const GOLD: Record<string, { items: string; also?: string; group?: true; why: string } | null> = {
  arxiv: { items: "dl#articles > dt", group: true, why: "the papers: a dt (number, id, pdf/html links) and the dd after it (title, authors, abstract) are one record, read as a group" },
  blog: { items: "#primary > div.segment", why: "the home page's entries (posts, links, quotes, notes); the p runs are the paragraphs inside them" },
  books: { items: "ol.row > li", why: "the 20 books of the catalogue page" },
  eslint: { items: "article.rule", why: "the rules of the rules reference" },
  ghtopics: { items: "div.col-lg-9 div.border-bottom.d-flex", why: "the topics; the 3 featured cards and the header partials are not the list" },
  ghtrending: { items: "article.Box-row", why: "the trending repositories" },
  gutenberg: { items: "ul.results > li.booklink", why: "the books of the search result (the sort links before them share the ul)" },
  hn: { items: "tr.athing", group: true, why: "the stories, each read with its points row" },
  laptops: { items: "div.col-lg-9 > div.row > div.col-lg-4", why: "the laptops of the test shop" },
  lobsters: { items: "ol.stories > li.story", why: "the stories" },
  mdn: { items: "main#content table tr", why: "the rows of the element tables (one per category)" },
  numpy: { items: "section#mathematical-functions table tr", why: "the rows of the function tables, striped row-odd / row-even: one list, not its odd half" },
  oldreddit: null, // the saved page is reddit's sign-in shell: no listing on it, nothing to rank
  pgessays: { items: "body > table > tbody > tr > td:nth-child(3) > table:nth-of-type(2) tr", also: "body > table > tbody > tr > td:nth-child(3) > table:nth-of-type(2) a", why: "the essays table: an essay row (one link), a spacer row — the rows, or the links they are lines of" },
  pyfuncs: { items: "table.docutils a.reference.internal", why: "the built-in functions table at the top: its 4 cells hold line blocks of letter headings, blank lines and the function links; 73 functions on this saved 3.15 page" },
  quotes: { items: "div.quote", why: "the quotes" },
  w3tables: { items: "#main table tr", why: "the tables of the tutorial column (the example, the tag reference); the left menu is the site's navigation" },
  wikicompanies: { items: "table.wikitable tr", why: "the companies table" },
  wikilang: { items: "div.mw-parser-output > section", why: "a list of lists: each section is a type with its languages; the language li hold one link each (no rich item), so the sections are the records" },
  wikinobel: { items: "table.wikitable tr", why: "the laureates table; the li are references and navbox links" },
  wikiolympics: { items: "table.wikitable tr", why: "the medal table (and the small podium sweeps table); the li are references and navbox links" },
  wikipop: { items: "table.wikitable tbody tr", why: "the population table; the 251 li are the references" },
};

const dir = process.env.HASAT_CORPUS ?? "";

const grouped = (l: ReturnType<typeof detectLists>[number]) => l.list.fields.some((f) => /^\+\d/.test(f.selector?.candidates[0].value ?? ""));
/** what candidate 0 is, as a line of the before / after table */
const show = (l: ReturnType<typeof detectLists>[number] | undefined) => (l ? `${l.list.item} x${l.count}${l.list.deep ? " deep" : ""}${grouped(l) ? " (group)" : ""}` : "none");

describe.skipIf(!dir || !existsSync(dir))("detectLists on the saved corpus: candidate 0 is the main content list", () => {
  for (const [page, gold] of Object.entries(GOLD)) {
    it.skipIf(!gold || !existsSync(`${dir}/${page}.html`))(page, () => {
      const doc = new DOMParser().parseFromString(readFileSync(`${dir}/${page}.html`, "utf8"), "text/html");
      const [top] = detectLists(doc, 1);
      const container = top ? resolve(doc, top.list.container) : null;
      const got = container ? (top.list.deep ? deepItemsOf(container, top.list.item) : itemsOf(container, top.list.item)) : [];
      const covers = (css: string) => {
        const want = new Set(doc.querySelectorAll(css));
        const hit = got.filter((e) => want.has(e)).length;
        return want.size > 0 && hit >= want.size * 0.9 && hit >= got.length * 0.75;
      };
      const right = (covers(gold!.items) || (!!gold!.also && covers(gold!.also))) && (!gold!.group || grouped(top));
      console.log(`${page}: ${show(top)} | gold ${gold!.items} (${doc.querySelectorAll(gold!.items).length}) | ${right ? "right" : "WRONG"}`);
      expect(right, `${page}: candidate 0 is ${show(top)}, the main list is ${gold!.items}`).toBe(true);
    }, 600_000);
  }
});
