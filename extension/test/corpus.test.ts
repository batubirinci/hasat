import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { detectLists } from "../src/core/autodetect";
import { deepItemsOf, itemsOf } from "../src/core/detect";
import { resolve } from "../src/core/selectors";

/**
 * detectLists on real saved pages: candidate 0 must be the page's main content list. The pages are not in the repository (saved
 * copies of public pages, a few MB each), so each set runs only when its directory of <page>.html files is given:
 *   HASAT_CORPUS=/path/to/corpus HASAT_HELDOUT=/path/to/heldout npx vitest run extension/test/corpus.test.ts
 * The corpus is the set the ranking was tuned on; the held-out set was labelled by a reviewer who had not seen the tuning, and is
 * the honest measure. A gold label is a css that selects the main list's items on the saved page (also: another css of the same
 * list's records) and why that list is the main one. Candidate 0 is right when the items a recipe reads from it (its container and
 * item, deep or not) cover ≥ 90% of the gold items and ≥ 75% of them are gold items (a few stray rows in the same list, like the
 * sort links above Gutenberg's books, are tolerated); with any, when ≥ 75% of them, and 3 or more, are gold items (any one of
 * several lists is the answer: a section of story cards). group: candidate 0 must also read the rows after each head (+N(sig) css).
 * was: right before the ranking of the main content list (c211cd5), so it must stay right. Each set has a floor of right pages.
 * The answer is asked for with max 1: candidate 0 does not depend on max (the table slot rule only ever replaces the last slot).
 */
type Gold = { items: string; also?: string; any?: true; group?: true; was?: true; why: string } | null;

const CORPUS: Record<string, Gold> = {
  arxiv: { items: "dl#articles > dt", group: true, why: "the papers: a dt (number, id, pdf/html links) and the dd after it (title, authors, abstract) are one record, read as a group" },
  blog: { items: "#primary > div.segment", why: "the home page's entries (posts, links, quotes, notes); the p runs are the paragraphs inside them" },
  books: { items: "ol.row > li", was: true, why: "the 20 books of the catalogue page" },
  eslint: { items: "article.rule", was: true, why: "the rules of the rules reference" },
  ghtopics: { items: "div.col-lg-9 div.border-bottom.d-flex", was: true, why: "the topics; the 3 featured cards and the header partials are not the list" },
  ghtrending: { items: "article.Box-row", was: true, why: "the trending repositories" },
  gutenberg: { items: "ul.results > li.booklink", was: true, why: "the books of the search result (the sort links before them share the ul)" },
  hn: { items: "tr.athing", group: true, was: true, why: "the stories, each read with its points row" },
  laptops: { items: "div.col-lg-9 > div.row > div.col-lg-4", was: true, why: "the laptops of the test shop" },
  lobsters: { items: "ol.stories > li.story", was: true, why: "the stories" },
  mdn: { items: "main#content table tr", was: true, why: "the rows of the element tables (one per category)" },
  numpy: { items: "section#mathematical-functions table tr", why: "the rows of the function tables, striped row-odd / row-even: one list, not its odd half" },
  oldreddit: null, // the saved page is reddit's sign-in shell: no listing on it, nothing to rank
  pgessays: { items: "body > table > tbody > tr > td:nth-child(3) > table:nth-of-type(2) tr", also: "body > table > tbody > tr > td:nth-child(3) > table:nth-of-type(2) a", was: true, why: "the essays table: an essay row (one link), a spacer row — the rows, or the links they are lines of" },
  pyfuncs: { items: "table.docutils a.reference.internal", why: "the built-in functions table at the top: its 4 cells hold line blocks of letter headings, blank lines and the function links; 73 functions on this saved 3.15 page" },
  quotes: { items: "div.quote", was: true, why: "the quotes" },
  w3tables: { items: "#main table tr", why: "the tables of the tutorial column (the example, the tag reference); the left menu is the site's navigation" },
  wikicompanies: { items: "table.wikitable tr", was: true, why: "the companies table" },
  wikilang: { items: "div.mw-parser-output > section", why: "a list of lists: each section is a type with its languages; the language li hold one link each (no rich item), so the sections are the records" },
  wikinobel: { items: "table.wikitable tr", why: "the laureates table; the li are references and navbox links" },
  wikiolympics: { items: "table.wikitable tr", why: "the medal table (and the small podium sweeps table); the li are references and navbox links" },
  wikipop: { items: "table.wikitable tbody tr", why: "the population table; the 251 li are the references" },
};

/** the reviewer's labels (heldout-out/eval.tsv), as css on the saved pages */
const HELDOUT: Record<string, Gold> = {
  shop_scrapingcourse: { items: "#product-list > li.product", was: true, why: "the 16 products of the WooCommerce shop page" },
  shop_books_ikea: { items: "div.plp-mastercard", why: "IKEA dining chairs: the 24 product cards" },
  shop_thomann: { items: "div.fx-carousel__item, a.fx-product-box", any: true, was: true, why: "a category hub: the top-seller grid or a product carousel, any product list" },
  shop_allbirds: { items: "div.ab-qa-card", was: true, why: "Shopify collection (rendered): the 39 product cards" },
  news_guardian: { items: "#maincontent section li", any: true, why: "front page of sections of story cards: any section of cards, or all of them" },
  news_npr_text: { items: "div.topic-container li", why: "text-only NPR: the headlines, one link a line" },
  blog_jvns: { items: "article.hentry > p", was: true, why: "every post by category: the posts are inline (time, star, a) inside one p per category; the p's are the records" },
  forum_discourse: { items: "tr.topic-list-item", was: true, why: "Discourse latest (rendered): the 30 topics" },
  forum_arch: { items: "#vf tbody tr", was: true, why: "FluxBB forum: the 30 threads" },
  search_ddg: { items: "div.web-result", was: true, why: "DuckDuckGo html: the 10 results" },
  search_bing: { items: "li.b_algo", was: true, why: "Bing: the 10 organic results" },
  gh_issues: { items: "ul[class*=withMetadata] > li", was: true, why: "the 25 issues" },
  gh_pulls: { items: "ul[class*=withMetadata] > li", why: "the 25 pull requests" },
  gh_repo: { items: "tr.react-directory-row", why: "the repository's 14 files and folders" },
  se_superuser: { items: "div.s-post-summary", also: "div.bb", why: "the 15 questions (each summary in a wrapper div: the summary or its wrapper)" },
  docs_rust: { items: "dl.item-table > dt", any: true, why: "std's item tables (primitives, modules, macros, keywords): a dt + dd each; one section or all" },
  docs_php: { items: "ul.chunklist > li", why: "the 88 array functions, a link and a description a line" },
  wiki_buildings: { items: "table.wikitable tr", why: "the buildings tables (all wikitable rows, the corpus's convention for wikipop/wikicompanies)" },
  wiki_rust: { items: "table.infobox tr", why: "an article: the infobox is its data; the 228 references are chrome" },
  jobs_wwr: { items: "li.new-listing-container", was: true, why: "the 85 jobs" },
  jobs_remoteok: { items: "tr.job", was: true, why: "the 50 jobs (rendered; each a tr.job and a hidden tr.expand)" },
  re_craigslist: { items: "li.cl-static-search-result", was: true, why: "the 357 housing ads (static fallback list)" },
  gov_h15: { items: "table.pubtables tr", was: true, why: "H.15: the rates table (rows with th)" },
  rss_planetpython: { items: "#body-main > h4", why: "the 25 aggregated posts" },
  pod_talkpython: { items: "table tr", was: true, why: "the 565 episodes table" },
  recipes_goodfood: { items: "li.dynamic-list__list-item", why: "the 24 recipe cards" },
  recipes_loveandlemons: { items: "li.ri-cat-recipes", was: true, why: "the recipe index, 1631 recipes" },
  rel_python: { items: "ol.list-row-container li", was: true, why: "the 269 releases (version, date, download, notes)" },
  rel_go: { items: "article.Doc p", was: true, why: "the release history: a p per release" },
};

const SETS = [
  { name: "corpus", dir: process.env.HASAT_CORPUS ?? "", gold: CORPUS, floor: 21 },
  { name: "held-out", dir: process.env.HASAT_HELDOUT ?? "", gold: HELDOUT, floor: 19 },
];

const grouped = (l: ReturnType<typeof detectLists>[number]) => l.list.fields.some((f) => /^\+\d/.test(f.selector?.candidates[0].value ?? ""));
/** what candidate 0 is, as a line of the before / after table */
const show = (l: ReturnType<typeof detectLists>[number] | undefined) => (l ? `${l.list.item} x${l.count}${l.list.deep ? " deep" : ""}${grouped(l) ? " (group)" : ""}` : "none");

for (const set of SETS)
  describe.skipIf(!set.dir || !existsSync(set.dir))(`detectLists on the saved ${set.name} pages: candidate 0 is the main content list`, () => {
    const right = new Map<string, boolean>();
    const pages = Object.entries(set.gold).filter(([page, gold]) => gold && existsSync(`${set.dir}/${page}.html`));
    for (const [page, gold] of pages) {
      it(page, () => {
        const doc = new DOMParser().parseFromString(readFileSync(`${set.dir}/${page}.html`, "utf8"), "text/html");
        const [top] = detectLists(doc, 1);
        const container = top ? resolve(doc, top.list.container) : null;
        const got = container ? (top.list.deep ? deepItemsOf(container, top.list.item) : itemsOf(container, top.list.item)) : [];
        const covers = (css: string) => {
          const want = new Set(doc.querySelectorAll(css));
          const hit = got.filter((e) => want.has(e)).length;
          return gold!.any ? hit >= 3 && hit >= got.length * 0.75 : want.size > 0 && hit >= want.size * 0.9 && hit >= got.length * 0.75;
        };
        const ok = (covers(gold!.items) || (!!gold!.also && covers(gold!.also))) && (!gold!.group || grouped(top));
        right.set(page, ok);
        console.log(`${set.name}\t${page}\t${show(top)}\t${ok ? "right" : "WRONG"}${gold!.was ? "" : " (was wrong)"}`);
        if (gold!.was) expect(ok, `${page}: candidate 0 is ${show(top)}, the main list is ${gold!.items}`).toBe(true);
      }, 600_000);
    }
    it(`at least ${set.floor} of the ${pages.length} pages are right`, () => {
      if (right.size < pages.length) return; // a filtered run: not every page was read
      expect([...right.values()].filter(Boolean).length).toBeGreaterThanOrEqual(set.floor);
    });
  });
