import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { clean, linkDestination, linkProvider, redirectColumns, type Row } from "@hasat/shared";

/** 6 click-outs of the live https://www.justwatch.com/us/movie/inception (2026-10-26), cx without its per-link uuid context */
const LIVE: string[] = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures", "justwatch-clickouts.json"), "utf8"));
const b64 = (o: unknown) => btoa(JSON.stringify(o));
const clickout = (data: object) => b64({ schema: "iglu:com.snowplowanalytics.snowplow/contexts/jsonschema/1-0-0", data: [{ schema: "iglu:com.justwatch/clickout_context/jsonschema/1-10-0", data }] });
const jw = (dest: string, extra = "&uct_country=us") => `https://click.justwatch.com/a?cx=e30&r=${encodeURIComponent(dest)}${extra}`;
const names = (column: string, values: string[]) => redirectColumns(column, values).map(([n]) => n);
const range = <T,>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i));

describe("linkDestination: known wrappers", () => {
  it("reads the address in the known parameter of a known wrapper", () => {
    expect(linkDestination(jw("https://www.primevideo.com/detail/0ABC"))).toBe("https://www.primevideo.com/detail/0ABC");
    expect(linkDestination("https://e.justwatch.com/a?r=https%3A%2F%2Fwatch.plex.tv%2Fmovie%2Finception&uct_country=US")).toBe("https://watch.plex.tv/movie/inception");
    expect(linkDestination("https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1&h=AT0")).toBe("https://example.com/a?b=1");
    expect(linkDestination("https://out.reddit.com/t3_x?url=https%3A%2F%2Fexample.com%2F&token=1")).toBe("https://example.com/");
    expect(linkDestination("https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.com%2Fdoc&data=05")).toBe("https://example.com/doc");
    expect(linkDestination("https://www.google.com/url?q=https://example.com/x&sa=D")).toBe("https://example.com/x");
    expect(linkDestination("https://www.youtube.com/redirect?event=video_description&q=https%3A%2F%2Fexample.com%2F")).toBe("https://example.com/");
    expect(linkDestination("https://href.li/?https://example.com/a")).toBe("https://example.com/a");
    expect(linkDestination("https://urldefense.com/v3/__https://example.com/a__;!!ABC!xyz$")).toBe("https://example.com/a");
    expect(linkDestination("https://urldefense.proofpoint.com/v2/url?u=https-3A__example.com_a-5Fb&d=DwM")).toBe("https://example.com/a_b");
  });

  it("search engines and affiliate hops: DuckDuckGo, Bing (a1 + base64url), LinkShare, Awin, Partnerize (address in the path)", () => {
    expect(linkDestination("https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&rut=abc")).toBe("https://example.com/a");
    const bing = btoa("https://example.com/a?b=1").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect(linkDestination(`https://www.bing.com/ck/a?!&&p=abc&u=a1${bing}&ntb=1`)).toBe("https://example.com/a?b=1");
    expect(linkDestination("https://click.linksynergy.com/deeplink?id=abc&mid=1&murl=https%3A%2F%2Fwww.example.com%2Fp%2F1")).toBe("https://www.example.com/p/1");
    expect(linkDestination("https://www.awin1.com/cread.php?awinmid=1&awinaffid=2&ued=https%3A%2F%2Fshop.example.com%2Fp")).toBe("https://shop.example.com/p");
    expect(linkDestination("https://prf.hn/click/camref:1101l3yjc/pubref:x/destination:https%3A%2F%2Fwww.example.com%2Fp%3Fa%3D1")).toBe("https://www.example.com/p?a=1");
    expect(linkDestination("https://prf.hn/click/camref:1101l3yjc/destination:https://www.example.com/p")).toBe("https://www.example.com/p");
  });

  it("prefers the known parameter of a known wrapper over the first one that holds an address", () => {
    expect(linkDestination("https://l.facebook.com/l.php?url=https%3A%2F%2Fbad.test%2F&u=https%3A%2F%2Fgood.test%2F")).toBe("https://good.test/");
    expect(linkDestination("https://click.justwatch.com/a?url=https%3A%2F%2Fbad.test%2F&r=https%3A%2F%2Fgood.test%2F")).toBe("https://good.test/");
  });

  it("generic parameters (r, u, url, redirect…) count only at the endpoint the column rule trusts; to and redirect_uri never", () => {
    expect(linkDestination("https://shop.test/go?url=https%3A%2F%2Fexample.com%2F")).toBeUndefined();
    expect(linkDestination("https://shop.test/go?url=https%3A%2F%2Fexample.com%2F", "shop.test/go")).toBe("https://example.com/");
    expect(linkDestination("https://shop.test/go?redirectUrl=https%3A%2F%2Fexample.com%2F", "shop.test/go")).toBe("https://example.com/"); // case and _ do not matter
    expect(linkDestination("https://shop.test/go?url=https%3A%2F%2Fexample.com%2F", "shop.test/other")).toBeUndefined();
    expect(linkDestination("https://shop.test/go?to=https%3A%2F%2Fexample.com%2F", "shop.test/go")).toBeUndefined();
    expect(linkDestination("https://shop.test/go?redirect_uri=https%3A%2F%2Fexample.com%2F", "shop.test/go")).toBeUndefined();
    expect(linkDestination("https://www.google.com/search?q=https://example.com/")).toBeUndefined();
  });

  it("unwraps nested wrappers up to 3 times, and an address encoded twice", () => {
    const inner = "https://www.netflix.com/title/80100172";
    expect(linkDestination(`https://www.google.com/url?q=${encodeURIComponent(jw(inner))}`)).toBe(inner);
    expect(linkDestination(`https://click.justwatch.com/a?r=${encodeURIComponent(encodeURIComponent(inner))}`)).toBe(inner);
    const wrap = (u: string) => `https://out.test/?url=${encodeURIComponent(u)}`;
    expect(linkDestination(wrap(wrap(wrap(wrap(inner)))), "out.test/")).toBe(wrap(inner));
  });

  it("only http(s), without user:password: never javascript:, data:, a relative or broken address, or a look-alike host", () => {
    expect(linkDestination(jw("javascript:alert(1)"))).toBeUndefined();
    expect(linkDestination(jw("data:text/html,<b>x</b>"))).toBeUndefined();
    expect(linkDestination(jw("/watch/1"))).toBeUndefined();
    expect(linkDestination("https://click.justwatch.com/a?r=https%3A%2F%2F")).toBeUndefined();
    expect(linkDestination("/a?r=https%3A%2F%2Fexample.com")).toBeUndefined();
    expect(linkDestination("javascript:location='https://www.google.com/url?q=https://example.com'")).toBeUndefined();
    expect(linkDestination("https://t.co/AbC123")).toBeUndefined();
    expect(linkDestination("https://www.netflix.com/title/1")).toBeUndefined();
    expect(linkDestination("not a url")).toBeUndefined();
    expect(linkDestination(jw("https://www.netflix.com@evil.test/title/1"))).toBe("https://evil.test/title/1");
    expect(linkDestination(jw("https://user:pw@www.netflix.com/title/1"))).toBe("https://www.netflix.com/title/1");
  });
  // a 300 KB cell: daemon/test/redirects.test.ts (node's URL; jsdom's is a slow JS one)
});

describe("linkProvider: the host alone, anchored", () => {
  it.each([
    ["https://www.netflix.com/title/80100172", "Netflix"],
    ["https://www.primevideo.com/detail/0ABC", "Prime Video"],
    ["https://www.amazon.com/gp/video/detail/B0ABC", "Prime Video"],
    ["https://www.amazon.de/gp/video/detail/B0ABC", "Prime Video"],
    ["https://watch.amazon.com/detail?gti=1", "Amazon Video"],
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
    ["https://watch.plex.tv/movie/inception", "Plex"],
  ])("%s → %s", (u, name) => expect(linkProvider(u)).toBe(name));

  it("a path, a look-alike host or a user name never makes a provider", () => {
    expect(linkProvider("https://evil.com/x.netflix.com/title")).toBeUndefined();
    expect(linkProvider("https://evil.com/www.amazon.com/gp/video/x")).toBeUndefined();
    expect(linkProvider("https://evil.com/gp/video/detail/x")).toBeUndefined();
    expect(linkProvider("https://notnetflix.com/title/1")).toBeUndefined();
    expect(linkProvider("https://netflix.com.evil.test/")).toBeUndefined();
    expect(linkProvider("https://www.netflix.com@evil.test/title/1")).toBeUndefined();
    expect(linkProvider("https://shop.test/")).toBeUndefined();
    expect(linkProvider("not a url")).toBeUndefined();
  });
});

describe("redirectColumns: the column rule", () => {
  const blog = (i: number) => `https://blog.test/${i}/`;
  it("the reviewer's cases: blog 7/81 no, php.net add-note 2/3 no, 3 share links in 1000 rows no", () => {
    expect(names("link", [...range(7, (i) => `https://tools.test/check?url=https%3A%2F%2Fblog.test%2F${i}`), ...range(74, blog)])).toEqual([]);
    const note = (s: string) => `https://www.php.net/manual/add-note.php?sect=${s}&redirect=https://www.php.net/manual/en/${s}.php`;
    expect(names("link", [note("a"), note("b"), "https://www.php.net/manual/en/c.php"])).toEqual([]);
    const share = (i: number) => `https://www.facebook.com/sharer/sharer.php?u=https%3A%2F%2Fblog.test%2F${i}`;
    expect(names("link", [...range(3, share), ...range(997, blog)])).toEqual([]);
  });

  it("JustWatch: the live click-outs (all wrappers) qualify, and a one-row details run with one", () => {
    expect(names("offer", LIVE)).toEqual(["offer_destination", "offer_destination_host", "offer_provider", "offer_monetization", "offer_presentation", "offer_price", "offer_currency", "offer_country"]);
    expect(names("offer", [...LIVE, ...LIVE, ...LIVE.slice(0, 4)])).toHaveLength(8); // 16 of 16
    expect(names("offer", [LIVE[0]])).toHaveLength(8);
  });

  it("wrappers on at least half of the filled cells, at least 3 (or all of them), most at one endpoint; a link-like column only", () => {
    const go = (i: number) => `https://go.test/out?url=https%3A%2F%2Fshop.test%2Fp%2F${i}`;
    expect(names("l", [...range(3, go), ...range(3, blog)])).toEqual(["l_destination", "l_destination_host"]); // 3 of 6, one endpoint
    expect(names("l", [...range(3, go), ...range(4, blog)])).toEqual([]); // 3 of 7
    expect(names("l", [...range(2, go), ...range(1, blog)])).toEqual([]); // 2 of 3: neither 3 nor all
    expect(names("l", range(2, go))).toHaveLength(2); // all of them
    const spread = range(4, (i) => `https://go${i}.test/out?url=https%3A%2F%2Fshop.test%2F`);
    expect(names("l", spread)).toEqual([]); // no endpoint holds most of them
    expect(names("l", [...range(3, go), "a", "b", "c", "d"])).toEqual([]); // most cells are not links
    expect(names("l", range(4, (i) => `https://go.test/out?to=https%3A%2F%2Fshop.test%2F${i}`))).toEqual([]); // to is no redirect parameter
  });

  it("never share, image-resizer or login / OAuth endpoints", () => {
    for (const make of [
      (i: number) => `https://www.facebook.com/sharer.php?u=https%3A%2F%2Fa.test%2F${i}`,
      (i: number) => `https://twitter.com/intent/tweet?url=https%3A%2F%2Fa.test%2F${i}`,
      (i: number) => `https://www.linkedin.com/shareArticle?url=https%3A%2F%2Fa.test%2F${i}`,
      (i: number) => `https://news.ycombinator.com/submit?url=https%3A%2F%2Fa.test%2F${i}`,
      (i: number) => `https://shop.test/_next/image?url=https%3A%2F%2Fcdn.test%2F${i}.jpg&w=640`,
      (i: number) => `https://images.weserv.nl/?url=https%3A%2F%2Fcdn.test%2F${i}.jpg`,
      (i: number) => `https://shop.test/login?redirect=https%3A%2F%2Fshop.test%2F${i}`,
      (i: number) => `https://shop.test/log-in?redirect=https%3A%2F%2Fshop.test%2F${i}`,
      (i: number) => `https://id.test/oauth/authorize?redirect_url=https%3A%2F%2Fapp.test%2F${i}`,
      (i: number) => `https://shop.test/signin?url=https%3A%2F%2Fshop.test%2F${i}`,
    ])
      expect(names("l", range(5, make))).toEqual([]);
  });
});

describe("JustWatch click-outs: provider, monetization, presentation, price, currency, country from cx", () => {
  const cells = (values: string[]) => {
    const cols = redirectColumns("offer", values);
    return values.map((v) => Object.fromEntries(cols.map(([n, f]) => [n.replace("offer_", ""), f(v)])));
  };

  it("the live click-outs: JustWatch's own provider names and offer types", () => {
    expect(cells(LIVE)).toEqual([
      { destination: "https://watch.amazon.com/detail?gti=amzn1.dv.gti.04a9f72c-f9c8-c4d1-f97b-6d7ad986a51f", destination_host: "watch.amazon.com", provider: "Amazon Video", monetization: "rent", presentation: "4K", price: 4.99, currency: "USD", country: "US" },
      { destination: expect.stringMatching(/^https:\/\/tv\.apple\.com\/us\/movie\/inception\//), destination_host: "tv.apple.com", provider: "Apple TV Store", monetization: "buy", presentation: "4K", price: 14.99, currency: "USD", country: "US" },
      { destination: expect.stringMatching(/^https:\/\/watch\.plex\.tv\/movie\/inception\?utm_/), destination_host: "watch.plex.tv", provider: "Plex", monetization: "rent", presentation: "HD", price: 2.99, currency: "USD", country: "US" },
      { destination: expect.stringMatching(/^https:\/\/www\.amazon\.com\/gp\/video\/channel\//), destination_host: "www.amazon.com", provider: "Crunchyroll Amazon Channel", monetization: "free", presentation: "HD", price: "", currency: "", country: "US" },
      { destination: expect.stringMatching(/^https:\/\/www\.amazon\.com\/dp\//), destination_host: "www.amazon.com", provider: "Amazon DVD / Blu-ray", monetization: "buy", presentation: "DVD", price: 21.25, currency: "USD", country: "US" },
      { destination: "https://www.barnesandnoble.com/w/dvd-inception-christopher-nolan/16845289", destination_host: "www.barnesandnoble.com", provider: "Barnes & Noble", monetization: "buy", presentation: "DVD", price: 5, currency: "USD", country: "US" },
    ]);
  });

  it("cx read robustly: base64url, padding, + read as a space, the clickout found at any depth; FLATRATE is subscription", () => {
    const offer = { provider: "Netflix", monetizationType: "FLATRATE", presentationType: "HD", country: "DE" };
    const std = clickout(offer);
    const url = std.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const nested = b64({ wrapper: { list: [{ schema: "x" }, { schema: "iglu:com.justwatch/clickout_context/jsonschema/1-0-0", data: offer }] } });
    for (const cx of [std, url, `${url}==`, std.replace(/\+/g, " "), nested]) {
      const link = `https://click.justwatch.com/a?cx=${cx}&r=${encodeURIComponent("https://www.netflix.com/title/1")}`;
      expect(cells([link])[0]).toMatchObject({ provider: "Netflix", monetization: "subscription", presentation: "HD", country: "DE" });
    }
  });

  it("a broken cx is ignored: the host table and uct_country; country only on JustWatch links, also when one is wrapped", () => {
    const broken = `https://click.justwatch.com/a?cx=%25%25notbase64&r=${encodeURIComponent("https://www.netflix.com/title/1")}&uct_country=tr`;
    expect(cells([broken])[0]).toMatchObject({ provider: "Netflix", country: "TR" });
    const google = `https://www.google.com/url?q=${encodeURIComponent(LIVE[2])}`;
    expect(cells([google])[0]).toMatchObject({ destination: expect.stringMatching(/^https:\/\/watch\.plex\.tv\//), provider: "Plex", monetization: "rent", country: "US" });
    expect(names("l", ["https://www.google.com/url?q=https%3A%2F%2Fwww.netflix.com%2Ftitle%2F1%3Fuct_country%3Dus"])).toEqual(["l_destination", "l_destination_host", "l_provider"]);
  });
});

describe("clean adds destination columns", () => {
  it("next to a column of tracking links; a plain link is its own destination; the link itself never changes", () => {
    const rows = [
      { title: "A", watch: jw("https://www.primevideo.com/detail/0ABC", "&uct_country=tr") },
      { title: "B", watch: jw("https://www.netflix.com/title/1", "&uct_country=tr") },
      { title: "C", watch: jw("https://www.disneyplus.com/movies/c/1", "") },
      { title: "D", watch: "https://www.hulu.com/movie/d" },
      { title: "E", watch: "" },
    ];
    const out = clean(rows, { ...clean.defaults, sortColumnsByDensity: false });
    expect(out.columns).toEqual(["title", "watch", "watch_destination", "watch_destination_host", "watch_provider", "watch_country"]);
    expect(out.rows.map((r) => [r.watch_destination, r.watch_destination_host, r.watch_provider, r.watch_country])).toEqual([
      ["https://www.primevideo.com/detail/0ABC", "www.primevideo.com", "Prime Video", "TR"],
      ["https://www.netflix.com/title/1", "www.netflix.com", "Netflix", "TR"],
      ["https://www.disneyplus.com/movies/c/1", "www.disneyplus.com", "Disney+", ""],
      ["https://www.hulu.com/movie/d", "www.hulu.com", "Hulu", ""],
      ["", "", "", ""],
    ]);
    expect(out.rows[0].watch).toBe(rows[0].watch);
    expect(clean(out.rows, { ...clean.defaults, sortColumnsByDensity: false }).columns).toEqual(out.columns); // cleaning again adds nothing
    expect(clean(rows, { ...clean.defaults, addDestinationColumns: false }).columns).toEqual(["title", "watch"]);
  });

  it("api / json runs (missingAsNull): a missing link gives null in the new columns", () => {
    const rows: Row[] = [{ t: "a", offer: LIVE[0] }, { t: "b", offer: LIVE[2] }, { t: "c", offer: null }, { t: "d" }];
    const out = clean(rows, { ...clean.defaults, missingAsNull: true });
    expect(out.rows.slice(2).map((r) => [r.offer_destination, r.offer_provider, r.offer_price])).toEqual([[null, null, null], [null, null, null]]);
    expect(out.rows[0].offer_price).toBe(4.99); // a number cell
  });

  it("nothing for _ columns; a column the site has is never replaced", () => {
    expect(clean([{ a: "https://shop.test/1", _url: jw("https://www.netflix.com/title/1") }]).columns).toEqual(["a", "_url"]);
    const own = clean([{ watch: jw("https://www.netflix.com/title/1"), watch_provider: "JustWatch" }], { ...clean.defaults, sortColumnsByDensity: false });
    expect(own.columns).toEqual(["watch", "watch_destination", "watch_destination_host", "watch_country", "watch_provider"]);
    expect(own.rows[0].watch_provider).toBe("JustWatch");
  });
});
