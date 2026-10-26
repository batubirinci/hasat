import { describe, expect, it } from "vitest";
import { clean, linkDestination, linkProvider, redirectColumns } from "@hasat/shared";

const jw = (dest: string, country = "us") => `https://click.justwatch.com/a?cx=eyJzY2hlbWEiOiIxIn0&r=${encodeURIComponent(dest)}&uct_country=${country}`;

describe("linkDestination", () => {
  it("reads the address inside a known redirect parameter", () => {
    expect(linkDestination(jw("https://www.primevideo.com/detail/0ABC"))).toBe("https://www.primevideo.com/detail/0ABC");
    expect(linkDestination("https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1&h=AT0")).toBe("https://example.com/a?b=1");
    expect(linkDestination("https://out.reddit.com/t3_x?url=https%3A%2F%2Fexample.com%2F&token=1")).toBe("https://example.com/");
    expect(linkDestination("https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.com%2Fdoc&data=05")).toBe("https://example.com/doc");
    expect(linkDestination("https://shop.test/go?redirectUrl=https%3A%2F%2Fexample.com%2F")).toBe("https://example.com/"); // case and _ do not matter
  });

  it("q only on known redirect pages: Google's /url, YouTube's /redirect", () => {
    expect(linkDestination("https://www.google.com/url?q=https://example.com/x&sa=D")).toBe("https://example.com/x");
    expect(linkDestination("https://www.youtube.com/redirect?event=video_description&q=https%3A%2F%2Fexample.com%2F")).toBe("https://example.com/");
    expect(linkDestination("https://www.google.com/search?q=https://example.com/")).toBeUndefined();
    expect(linkDestination("https://shop.test/find?q=https://example.com/")).toBeUndefined();
  });

  it("whole-query and path formats: href.li, urldefense v3 and v2", () => {
    expect(linkDestination("https://href.li/?https://example.com/a")).toBe("https://example.com/a");
    expect(linkDestination("https://urldefense.com/v3/__https://example.com/a__;!!ABC!xyz$")).toBe("https://example.com/a");
    expect(linkDestination("https://urldefense.proofpoint.com/v2/url?u=https-3A__example.com_a-5Fb&d=DwM")).toBe("https://example.com/a_b");
  });

  it("unwraps nested wrappers up to 3 times, and an address encoded twice", () => {
    const inner = "https://www.netflix.com/title/80100172";
    expect(linkDestination(`https://www.google.com/url?q=${encodeURIComponent(jw(inner))}`)).toBe(inner);
    expect(linkDestination(`https://click.justwatch.com/a?r=${encodeURIComponent(encodeURIComponent(inner))}`)).toBe(inner);
    const wrap = (u: string) => `https://out.test/?url=${encodeURIComponent(u)}`;
    expect(linkDestination(wrap(wrap(wrap(wrap(inner)))))).toBe(wrap(inner));
  });

  it("only http(s): never javascript:, data:, a relative or broken address; t.co and plain links are no wrappers", () => {
    expect(linkDestination("https://a.test/go?url=javascript%3Aalert(1)")).toBeUndefined();
    expect(linkDestination("https://a.test/go?url=data%3Atext%2Fhtml%2C%3Cb%3Ex%3C%2Fb%3E")).toBeUndefined();
    expect(linkDestination("https://a.test/go?url=%2Fwatch%2F1")).toBeUndefined();
    expect(linkDestination("https://a.test/go?url=https%3A%2F%2F")).toBeUndefined();
    expect(linkDestination("/go?url=https%3A%2F%2Fexample.com")).toBeUndefined();
    expect(linkDestination("javascript:location='https://a.test/?url=https://example.com'")).toBeUndefined();
    expect(linkDestination("https://t.co/AbC123")).toBeUndefined();
    expect(linkDestination("https://www.netflix.com/title/1")).toBeUndefined();
    expect(linkDestination("not a url")).toBeUndefined();
  });
});

describe("linkProvider", () => {
  it.each([
    ["https://www.netflix.com/title/80100172", "Netflix"],
    ["https://www.primevideo.com/detail/0ABC", "Prime Video"],
    ["https://www.amazon.com/gp/video/detail/B0ABC", "Prime Video"],
    ["https://www.amazon.co.uk/dp/B0ABC", "Amazon"],
    ["https://www.amazon.com.tr/dp/B0ABC", "Amazon"],
    ["https://tv.apple.com/us/movie/x/umc.cmc.1", "Apple TV"],
    ["https://itunes.apple.com/us/movie/x/id1", "Apple (iTunes)"],
    ["https://www.disneyplus.com/movies/x/1", "Disney+"],
    ["https://play.max.com/movie/1", "Max"],
    ["https://www.hulu.com/movie/x", "Hulu"],
    ["https://www.paramountplus.com/movies/x/", "Paramount+"],
    ["https://www.youtube.com/watch?v=1", "YouTube"],
    ["https://play.google.com/store/movies/details?id=1", "Google Play"],
  ])("%s → %s", (u, name) => expect(linkProvider(u)).toBe(name));

  it("nothing for other hosts or look-alikes", () => {
    expect(linkProvider("https://notnetflix.com/title/1")).toBeUndefined();
    expect(linkProvider("https://netflix.com.evil.test/")).toBeUndefined();
    expect(linkProvider("https://shop.test/")).toBeUndefined();
    expect(linkProvider("not a url")).toBeUndefined();
  });
});

describe("redirectColumns", () => {
  const wrapped = (i: number) => jw(`https://www.netflix.com/title/${i}`);
  const plain = (i: number) => `https://shop.test/p/${i}`;
  const names = (w: number, p: number) =>
    redirectColumns("link", [...Array.from({ length: w }, (_, i) => wrapped(i)), ...Array.from({ length: p }, (_, i) => plain(i)), ""]).map(([n]) => n);

  it("a column qualifies when at least 20% of its filled values are wrappers, or at least 3 are", () => {
    expect(names(1, 4)).toEqual(["link_destination", "link_destination_host", "link_provider", "link_country"]); // 1 of 5
    expect(names(1, 5)).toEqual([]); // 1 of 6
    expect(names(3, 30)).toHaveLength(4); // 3 of 33
    expect(names(2, 30)).toEqual([]);
    expect(names(0, 5)).toEqual([]);
    expect(names(1, 0)).toHaveLength(4); // a details run of one page
  });
});

describe("clean adds destination columns", () => {
  it("next to a column of tracking links: destination, host, provider, country; a plain link is its own destination", () => {
    const rows = [
      { title: "A", watch: jw("https://www.primevideo.com/detail/0ABC", "tr") },
      { title: "B", watch: jw("https://www.netflix.com/title/1", "tr") },
      { title: "C", watch: "https://www.hulu.com/movie/c" },
      { title: "D", watch: "" },
    ];
    const out = clean(rows, { ...clean.defaults, sortColumnsByDensity: false });
    expect(out.columns).toEqual(["title", "watch", "watch_destination", "watch_destination_host", "watch_provider", "watch_country"]);
    expect(out.rows.map((r) => [r.watch_destination, r.watch_destination_host, r.watch_provider, r.watch_country])).toEqual([
      ["https://www.primevideo.com/detail/0ABC", "www.primevideo.com", "Prime Video", "TR"],
      ["https://www.netflix.com/title/1", "www.netflix.com", "Netflix", "TR"],
      ["https://www.hulu.com/movie/c", "www.hulu.com", "Hulu", ""],
      ["", "", "", ""],
    ]);
    expect(out.rows[0].watch).toBe(rows[0].watch); // the link itself never changes
    expect(clean(out.rows, { ...clean.defaults, sortColumnsByDensity: false }).columns).toEqual(out.columns); // cleaning again adds nothing
    expect(clean(rows, { ...clean.defaults, addDestinationColumns: false }).columns).toEqual(["title", "watch"]);
  });

  it("no provider or country column when no row has one; nothing for plain links or _ columns", () => {
    const rows = [{ link: "https://www.google.com/url?q=https://shop.test/a" }, { link: "https://shop.test/b" }];
    expect(clean(rows).columns).toEqual(["link", "link_destination", "link_destination_host"]);
    expect(clean([{ a: "https://shop.test/1", _url: jw("https://www.netflix.com/title/1") }]).columns).toEqual(["a", "_url"]);
    const own = clean([{ watch: jw("https://www.netflix.com/title/1"), watch_provider: "JustWatch" }], { ...clean.defaults, sortColumnsByDensity: false });
    expect(own.columns).toEqual(["watch", "watch_destination", "watch_destination_host", "watch_country", "watch_provider"]);
    expect(own.rows[0].watch_provider).toBe("JustWatch"); // a column the site has is never replaced
  });
});
