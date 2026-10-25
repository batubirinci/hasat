import { describe, expect, it } from "vitest";
import { embeddedHint, embeddedRecords } from "../src/core/embedded";

const models = [{ slug: "a", name: "A" }, { slug: "b", name: "B" }, { slug: "c", name: "C" }];
const doc = (body: string) => new DOMParser().parseFromString(`<!doctype html><html><body>${body}</body></html>`, "text/html");
const js = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");

describe("embedded data", () => {
  it("__NEXT_DATA__, application/json scripts and JSON-LD, each a record when it holds a list of objects", () => {
    const d = doc(
      `<script id="__NEXT_DATA__" type="application/json">${js({ props: { pageProps: { models } } })}</script>` +
        `<script type="application/json" id="__NUXT_DATA__">${js({ state: { rankings: models } })}</script>` +
        `<script type="application/json">${js({ config: { theme: "dark" } })}</script>` + // no list: not a record
        `<script type="application/ld+json">${js({ "@type": "ItemList", itemListElement: models.map((m, i) => ({ "@type": "ListItem", position: i + 1, item: m })) })}</script>`,
    );
    expect(embeddedRecords(d).map((r) => r.url)).toEqual(["embedded:next_data", "embedded:json/__NUXT_DATA__", "embedded:ld_json/0"]);
    expect(embeddedRecords(d)[0]).toMatchObject({ method: "EMBED", status: 200, body: { props: { pageProps: { models } } } });
  });

  it("the app router's RSC flight data: pushed strings joined across scripts, one record per id:json line with a list", () => {
    const flight = `0:["$","main",null,{}]\n5:${JSON.stringify({ models })}\n`;
    const half = Math.floor(flight.length / 2);
    const push = (s: string) => `<script>self.__next_f.push([1,${js(s)}])</script>`;
    const d = doc(`<script>(self.__next_f=self.__next_f||[]).push([0])</script>${push(flight.slice(0, half))}${push(flight.slice(half))}`);
    expect(embeddedRecords(d)).toEqual([{ url: "embedded:next_f/5", method: "EMBED", status: 200, body: { models } }]);
  });

  it("RSC: a text row (id:T<hex length>,…) holds newlines and ends without one — the JSON row after it is still read", () => {
    const text = "A model.\nIt is suited for coding, terminal work\nand more. Ünïcödé.";
    const bytes = new TextEncoder().encode(text).length.toString(16);
    const flight = `0:["$","main",null,{}]\n1a:T${bytes},${text}e4:["$","$L1b",null,{"initialListing":{"models":${JSON.stringify(models)}}}]\n`;
    const d = doc(`<script>self.__next_f.push([1,${js(flight)}])</script>`);
    expect(embeddedRecords(d)).toEqual([{ url: "embedded:next_f/e4", method: "EMBED", status: 200, body: ["$", "$L1b", null, { initialListing: { models } }] }]);
  });

  it("RSC: a T row with a negative or non-hex length ends the row at its line — the next row is still read, never a hang", () => {
    for (const bad of ["1:T-6,abc\n", "1:Tzz,abc\n", "1:T5\n"]) {
      const d = doc(`<script>self.__next_f.push([1,${js(`${bad}5:${JSON.stringify({ models })}\n`)}])</script>`);
      expect(embeddedRecords(d).map((r) => r.url)).toEqual(["embedded:next_f/5"]);
    }
  });

  it("RSC: 150 000 lines that are no rows parse in linear time, the row after them is read", () => {
    const flight = `${"x\n".repeat(150_000)}5:${JSON.stringify({ models })}\n`;
    const d = doc(`<script>self.__next_f.push([1,${js(flight)}])</script>`);
    const t = Date.now();
    expect(embeddedRecords(d).map((r) => r.url)).toEqual(["embedded:next_f/5"]);
    expect(Date.now() - t).toBeLessThan(2000);
  });

  it("RSC: a row whose list has under 3 items is no record (rows of a page are many and small)", () => {
    const flight = `7:${JSON.stringify({ links: [{ href: "/a" }, { href: "/b" }] })}\n`;
    expect(embeddedRecords(doc(`<script>self.__next_f.push([1,${js(flight)}])</script>`))).toEqual([]);
  });

  it("embeddedHint: the record with the most items, its items_path and count; none when the page embeds no list", () => {
    const d = doc(`<script type="application/ld+json">${js({ "@type": "ItemList", itemListElement: models })}</script>`);
    expect(embeddedHint(d)).toEqual({ url_pattern: "embedded:ld_json/0", items_path: "$.itemListElement", count: 3 });
    expect(embeddedHint(doc("<p>hi</p>"))).toBeUndefined();
  });

  it("the same block twice is one record", () => {
    const ld = `<script type="application/ld+json">${js({ "@type": "ItemList", itemListElement: models })}</script>`;
    expect(embeddedRecords(doc(ld + ld)).map((r) => r.url)).toEqual(["embedded:ld_json/0"]);
  });

  it("broken JSON and over-large blocks are skipped, never thrown", () => {
    const d = doc(`<script type="application/json">{not json</script><script type="application/ld+json">${"[".repeat(10)}</script>`);
    expect(embeddedRecords(d)).toEqual([]);
  });
});
