import { describe, expect, it } from "vitest";
import { readValue } from "../src/core/dom";
import { readList, type ConcreteList, type ListRead } from "../src/core/extract";
import { autoFieldsReport } from "../src/core/fields";
import { selectorSetFor } from "../src/core/selectors";

/**
 * Every leaf of every card carries a marker of its kind (text k:<kind>:<n>, href and src /k/<kind>/<n>): a column a run grows is
 * of the kind it read on the page that added it, and a cell of another kind on a later page is a wrong cell.
 * clean: classed leaves only (a sale badge, a stock note, a shop link, a rating, more authors) at a frequency per page;
 * ads: the same, ad cards between them and a classed promo badge anywhere in a card; adversarial: the same, and bare span / em / b
 * leaves at random places (a positional css is what reads them), and an em inside some titles. A badge comes with a modifier class
 * (badge is-new, badge is-hot) at a frequency per page. emptied counts the cells of later pages a guard of readList left empty where
 * the column's css finds a value: of the column's kind (a correct value lost) or of another (a wrong value kept out).
 */
type Cfg = "clean" | "ads" | "adversarial";

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let n = 0;
const leaf = (kind: string, tag: string, cls = "") => `<${tag}${cls ? ` class="${cls}"` : ""}>k:${kind}:${++n}</${tag}>`;
const link = (kind: string, cls: string) => `<a class="${cls}" href="/k/${kind}/${++n}">k:${kind}:${n}</a>`;
const FREQ = [0, 0, 0, 0.1, 0.3, 0.5, 1];

function pageOf(cfg: Cfg, r: () => number): string {
  const f = () => FREQ[Math.floor(r() * FREQ.length)];
  const p = { sale: f(), stock: f(), shop: f(), rating: f(), a2: f(), a3: f(), badges: f(), badgeMod: f(), tags: f(), desc: f(), time: f(), titleEm: f(), ad: cfg === "clean" ? 0 : r() * 0.3, promo: cfg === "clean" ? 0 : f(), hot: f(), disc: f(), note: f(), bold: f() };
  const items = r() < 0.2 ? 2 + Math.floor(r() * 4) : 10 + Math.floor(r() * 11); // a fifth of the reads catch a page half rendered
  const cards: string[] = [];
  for (let i = 0; i < items; i++) {
    if (r() < p.ad) {
      cards.push(`<div class="card ad">${leaf("sponsored", "span", "sponsored")}${link("adlink", "ad-link")}</div>`);
      continue;
    }
    const authors = 1 + (r() < p.a2 ? 1 + (r() < p.a3 ? 1 : 0) : 0);
    const meta = [r() < p.shop ? link("shop", "shop") : "", r() < p.rating ? leaf("rating", "span", "rating") : ""].join("");
    const tags = r() < p.tags ? 1 + Math.floor(r() * 7) : 0;
    const kids = [
      cfg === "adversarial" && r() < p.titleEm ? `<h3 class="title">k:title:${++n} <em>k:hot:${++n}</em></h3>` : leaf("title", "h3", "title"),
      leaf("price", "span", "price"),
      r() < p.sale ? leaf("sale", "span", "sale") : "",
      // a classed wrapper before the byline on some cards: the byline is then the second div
      r() < p.badges ? `<div class="badges">${leaf("badge", "span", r() < p.badgeMod ? `badge ${r() < 0.5 ? "is-new" : "is-hot"}` : "badge")}</div>` : "",
      `<div class="byline">${Array.from({ length: authors }, (_, a) => link(`author${a + 1}`, "author")).join("")}${r() < p.time ? leaf("time", "time") : ""}${cfg === "adversarial" && r() < p.bold ? leaf("bold", "b") : ""}</div>`,
      tags ? `<div class="tags">${Array.from({ length: tags }, (_, t) => link(`tag${t + 1}`, "tag")).join("")}</div>` : "",
      meta ? `<div class="meta">${meta}</div>` : "",
      r() < p.stock ? leaf("stock", "span", "stock") : "",
      r() < p.desc ? leaf("desc", "p") : "",
    ].filter(Boolean);
    const put = (html: string) => kids.splice(Math.floor(r() * (kids.length + 1)), 0, html);
    if (r() < p.promo) put(leaf("promo", "span", "promo"));
    if (cfg === "adversarial") {
      if (r() < p.hot) put(leaf("hot", "span"));
      if (r() < p.disc) kids.splice(2, 0, leaf("disc", "span"));
      if (r() < p.note) put(leaf("note", "em"));
    }
    cards.push(`<div class="card">${kids.join("")}</div>`);
  }
  return `<div class="list">${cards.join("")}</div>`;
}

const kindsIn = (cell: string) => [...cell.matchAll(/k:([a-z0-9]+):|\/k\/([a-z0-9]+)\//g)].map((m) => m[1] ?? m[2]);

/** One run of 4–6 pages: the first is detected, the others read as runList reads them. */
function run(cfg: Cfg, r: () => number) {
  const count = { adding: 0, addingWrong: 0, later: 0, laterWrong: 0, emptiedRight: 0, emptiedWrong: 0, columns: 0 };
  document.body.innerHTML = pageOf(cfg, r);
  const { fields } = autoFieldsReport([...document.querySelectorAll(".card")]);
  let list: ConcreteList = { container: selectorSetFor(document.querySelector(".list")!), item: "div.card", fields, auto: true };
  const original = new Set(fields.map((x) => x.name));
  const kindOf = new Map<string, string>();
  const pages = 4 + Math.floor(r() * 3);
  for (let p = 2; p <= pages; p++) {
    document.body.innerHTML = pageOf(cfg, r);
    const read: ListRead = readList(document, list, true);
    const { rows, ...next } = read;
    list = { ...list, ...next };
    for (const name of list.fields.map((x) => x.name).filter((x) => !original.has(x))) {
      const cells = rows.map((row) => String(row[name] ?? "")).filter(Boolean);
      if (kindOf.has(name)) {
        const f = list.fields.find((x) => x.name === name)!;
        const css = f.selector?.candidates[0].value;
        [...document.querySelectorAll(".list > .card")].forEach((item, k) => {
          const el = css ? item.querySelector(css) : item;
          const raw = el ? readValue(el, f.attr) : "";
          if (raw && !rows[k][name]) count[kindsIn(raw).join("+") === kindOf.get(name) ? "emptiedRight" : "emptiedWrong"]++;
        });
      }
      const adding = !kindOf.has(name);
      if (adding) {
        const tally = new Map<string, number>();
        for (const c of cells) tally.set(kindsIn(c).join("+"), (tally.get(kindsIn(c).join("+")) ?? 0) + 1);
        kindOf.set(name, [...tally].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "");
        count.columns++;
      }
      const wrong = cells.filter((c) => kindsIn(c).join("+") !== kindOf.get(name)).length;
      if (adding) {
        count.adding += cells.length;
        count.addingWrong += wrong;
      } else {
        count.later += cells.length;
        count.laterWrong += wrong;
      }
    }
  }
  return count;
}

describe("a grown column reads the kind of leaf it was added for (marker fuzz, seeded)", () => {
  const RUNS = 60;
  const totals = (cfg: Cfg, seed: number) => {
    const r = rng(seed);
    const t = { adding: 0, addingWrong: 0, later: 0, laterWrong: 0, emptiedRight: 0, emptiedWrong: 0, columns: 0 };
    for (let i = 0; i < RUNS; i++) for (const [k, v] of Object.entries(run(cfg, r))) t[k as keyof typeof t] += v;
    console.log(cfg, JSON.stringify(t));
    return t;
  };

  it("clean: no wrong grown cell on a later page", () => {
    const t = totals("clean", 11);
    expect(t.columns).toBeGreaterThan(0);
    expect(t.laterWrong).toBe(0);
  });

  it("classed + ads: no wrong grown cell on a later page", () => {
    const t = totals("ads", 22);
    expect(t.columns).toBeGreaterThan(0);
    expect(t.laterWrong).toBe(0);
  });

  it("adversarial (bare leaves at random places): at most 1% of the grown cells of later pages are wrong", () => {
    const t = totals("adversarial", 33);
    expect(t.columns).toBeGreaterThan(0);
    expect(t.laterWrong).toBeLessThanOrEqual(t.later * 0.01);
  });
});
