import { describe, expect, it } from "vitest";
import { columnValues, templateColumns, templateRequests } from "../src/urls";

describe("URL templates over a run's rows", () => {
  const rows = [{ slug: "lab1/model-1", lab: "lab1" }, { slug: "lab2/model-2", lab: "lab2" }, { slug: "", lab: "x" }, { slug: "lab1/model-1", lab: "lab1" }];

  it("{col} is URL-encoded, {+col} kept as is; rows missing a value are skipped, a URL is fetched once", () => {
    expect(templateColumns("https://a.test/s?p={slug}&l={+lab}&q={slug}")).toEqual(["slug", "lab"]);
    expect(templateRequests("https://a.test/s?p={slug}", rows)).toEqual([
      { url: "https://a.test/s?p=lab1%2Fmodel-1", vars: { slug: "lab1/model-1" } },
      { url: "https://a.test/s?p=lab2%2Fmodel-2", vars: { slug: "lab2/model-2" } },
    ]);
    expect(templateRequests("https://a.test/{+slug}/{lab}", rows.slice(0, 1))).toEqual([{ url: "https://a.test/lab1/model-1/lab1", vars: { slug: "lab1/model-1", lab: "lab1" } }]);
  });

  it("{value} fills from a scalar array's column", () => {
    expect(templateRequests("https://hn.test/item?id={value}", [{ value: 1 }, { value: 2 }])).toEqual([
      { url: "https://hn.test/item?id=1", vars: { value: "1" } },
      { url: "https://hn.test/item?id=2", vars: { value: "2" } },
    ]);
  });

  it("a slot without a column, or a template without slots, is an error that names the columns", () => {
    expect(() => templateRequests("https://a.test/?p={permaslug}", rows)).toThrow(/no column permaslug; columns: slug, lab/);
    expect(() => templateRequests("https://a.test/", rows)).toThrow(/no \{column\} slot/);
  });

  it("columnValues: distinct non-empty values; a missing column names the others", () => {
    expect(columnValues(rows, "lab")).toEqual(["lab1", "lab2", "x"]);
    expect(() => columnValues(rows, "url")).toThrow(/no column url; columns: slug, lab/);
    expect(columnValues([], "url")).toEqual([]);
  });

  it("a column the source keeps but left empty in every row (a picked selector that stopped matching) is an error, not a run of 0 URLs", () => {
    const blank = [{ title: "a", slug: "" }, { title: "b", slug: null }];
    expect(() => templateRequests("https://a.test/items/{slug}", blank)).toThrow("the source run's column slug is empty in every row");
    expect(() => columnValues(blank, "slug")).toThrow("urls_from gave no URLs: no row of the run has a value in column slug");
  });
});
