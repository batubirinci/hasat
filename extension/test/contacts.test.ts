import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CONTACTS, DEFAULT_OPTIONS, type Row } from "@hasat/shared";
import { contactsRow, findEmails, pageContacts, socialLinks, subPages } from "../src/core/contacts";
import { runContacts } from "../src/sw/contacts";
import { DESTRUCTIVE } from "../src/sw/crawl";

// robots.txt is its own test (robotsfetch.test.ts): here every page but /private is allowed, without a network fetch
vi.mock("../src/sw/robots", () => ({
  assertRobots: async (u: string) => {
    if (u.endsWith("/private")) throw new Error("robots.txt disallows /private (Disallow: /private)");
  },
  robotsCheck: async () => ({ allowed: true }),
  respectsRobots: async (j?: boolean) => j ?? true,
  politeOptions: async (o: unknown) => o,
}));

const parse = (h: string) => new DOMParser().parseFromString(h, "text/html");
const skip = (u: URL) => DESTRUCTIVE.test(u.pathname + u.search);

describe("findEmails", () => {
  it("finds the 5 patterns, lowercased and deduplicated", () => {
    const text = "Ada@Example.com, ada@example.com · bob (at) example (dot) org · cy[at]example[dot]net · dee at example dot io · EVE AT EXAMPLE DOT CO";
    expect(findEmails(text)).toEqual(["ada@example.com", "bob@example.org", "cy@example.net", "dee@example.io", "eve@example.co"]);
  });

  it("skips retina file names and non-addresses; domainFilters keeps those domains and their subdomains", () => {
    expect(findEmails("logo@2x.png icon@3x.webp me@localhost x@y.c")).toEqual([]);
    expect(findEmails("a@shop.test b@mail.shop.test c@other.test", ["shop.test"])).toEqual(["a@shop.test", "b@mail.shop.test"]);
  });

  it("stays fast on long runs without an address; a local part over 64 chars is no address (not its tail)", () => {
    const t = Date.now();
    expect(findEmails("a1".repeat(100_000))).toEqual([]);
    expect(Date.now() - t).toBeLessThan(500);
    expect(findEmails(`${"a".repeat(70)}@x.com`)).toEqual([]);
  });
});

describe("socialLinks", () => {
  it("keeps profile links of the 10 platforms, never share / intent links", () => {
    const hrefs = [
      "https://www.linkedin.com/company/acme/",
      "https://twitter.com/intent/tweet?text=x",
      "https://x.com/acme",
      "https://www.facebook.com/sharer/sharer.php?u=x",
      "https://www.facebook.com/acme",
      "https://www.instagram.com/p/abc/",
      "https://instagram.com/acme/",
      "https://www.youtube.com/@acme",
      "https://www.tiktok.com/@acme",
      "https://github.com/acme",
      "https://github.com/login",
      "https://www.pinterest.com/acme/",
      "https://bsky.app/profile/acme.bsky.social/post/3k",
      "https://fosstodon.org/@acme/1123",
    ];
    expect(socialLinks(hrefs, {})).toEqual({
      linkedin: ["https://www.linkedin.com/company/acme"],
      twitter: ["https://x.com/acme"],
      facebook: ["https://www.facebook.com/acme"],
      instagram: ["https://instagram.com/acme"],
      youtube: ["https://www.youtube.com/@acme"],
      tiktok: ["https://www.tiktok.com/@acme"],
      github: ["https://github.com/acme"],
      pinterest: ["https://www.pinterest.com/acme"],
      bluesky: ["https://bsky.app/profile/acme.bsky.social"],
      mastodon: ["https://fosstodon.org/@acme"],
    });
  });

  it("bluesky: bsky.app profiles only", () => {
    expect(socialLinks(["https://bsky.app/profile/iscdotorg.bsky.social", "https://bsky.app/", "https://bsky.app/search?q=x", "https://bsky.app/profile/did:plc:abc123/"], { platforms: ["bluesky"] })).toEqual({
      bluesky: ["https://bsky.app/profile/iscdotorg.bsky.social", "https://bsky.app/profile/did:plc:abc123"],
    });
  });

  it("mastodon by host: known instances, never a plain /@user link elsewhere", () => {
    const hosts = ["fosstodon.org", "mastodon.social", "mastodon.online", "hachyderm.io", "infosec.exchange", "mstdn.social", "techhub.social", "floss.social", "social.rust-lang.org", "social.coop"];
    const got = socialLinks([...hosts.map((h) => `https://${h}/@acme`), "https://example.com/@acme", "https://medium.com/@acme", "https://www.youtube.com/@acme", "https://fosstodon.org/about", "https://fosstodon.org/@"], { platforms: ["mastodon"] });
    expect(got.mastodon).toEqual(hosts.map((h) => `https://${h}/@acme`));
    expect(socialLinks(["https://mastodon.social/@acme@fosstodon.org"], { platforms: ["mastodon"] }).mastodon).toEqual(["https://mastodon.social/@acme@fosstodon.org"]);
  });

  it("mastodon on any host when the link says so: rel=\"me\" or Mastodon in its text, label or alt", () => {
    const doc = parse(`<body>
      <a rel="me" href="https://example.com/@me">me</a>
      <a rel="noopener me" href="https://masto.example.net/@two">two</a>
      <a href="https://toot.example.org/@three">Follow us on Mastodon</a>
      <a href="https://toot.example.org/@four" aria-label="Mastodon"><svg></svg></a>
      <a href="https://toot.example.org/@five"><img alt="Fosstodon" src="/m.png"></a>
      <a href="https://example.com/@plain">plain</a>
      <a rel="me" href="https://medium.com/@blog">blog</a>
      <a rel="me" href="https://example.com/about">about</a>
    </body>`);
    expect(pageContacts(doc, { ...DEFAULT_CONTACTS, platforms: ["mastodon"] }).social).toEqual({
      mastodon: ["https://example.com/@me", "https://masto.example.net/@two", "https://toot.example.org/@three", "https://toot.example.org/@four", "https://toot.example.org/@five"],
    });
  });

  it("the hint never makes a site with its own /@ profiles Mastodon, subdomains included; rel is a token, not a substring", () => {
    const doc = parse(`<body>
      <a rel="me" href="https://user.medium.com/@x">blog</a>
      <a href="https://m.youtube.com/@x">Mastodon talks</a>
      <a rel="me" href="https://vm.tiktok.com/@x">tt</a>
      <a href="https://flipboard.com/@mastodon">Mastodon news</a>
      <a rel="me" href="https://hackmd.io/@x">notes</a>
      <a rel="me" href="https://odysee.com/@chan:3">chan</a>
      <a rel="home-me" href="https://example.com/@homer">home</a>
      <a rel="me" href="https://fosstodon.org/@iscdotorg">isc</a>
      <a rel="ME" href="https://unknown.example/@iscdotorg">isc</a>
      <a href="https://mymedium.com/@plain" rel="me">not a medium subdomain</a>
    </body>`);
    expect(pageContacts(doc, { ...DEFAULT_CONTACTS, platforms: ["mastodon"] }).social).toEqual({
      mastodon: ["https://fosstodon.org/@iscdotorg", "https://unknown.example/@iscdotorg", "https://mymedium.com/@plain"],
    });
  });

  it("a link's text and label are read only when Mastodon is wanted and the href has the /@user shape", () => {
    const doc = parse(`<body><a href="https://x.com/acme">X</a><a href="https://example.com/about">About</a><a href="https://toot.example/@a">Mastodon</a></body>`);
    const text = vi.spyOn(Node.prototype, "textContent", "get");
    try {
      pageContacts(doc, { ...DEFAULT_CONTACTS, emails: false, platforms: ["twitter"] });
      pageContacts(doc, { ...DEFAULT_CONTACTS, emails: false, social: false });
      expect(text).not.toHaveBeenCalled();
      pageContacts(doc, { ...DEFAULT_CONTACTS, emails: false, platforms: ["mastodon"] });
      expect(text).toHaveBeenCalledTimes(1); // only the /@ link
    } finally {
      text.mockRestore();
    }
  });

  it("the ISC footer: a Fosstodon link is found with the default platforms", () => {
    const doc = parse(`<body><footer><a href="https://www.facebook.com/iscdotorg">Facebook</a><a href="https://fosstodon.org/@iscdotorg">Follow us on Fosstodon</a><a href="https://bsky.app/profile/isc.org">Bluesky</a></footer></body>`);
    const { social } = pageContacts(doc, DEFAULT_CONTACTS);
    expect(social.mastodon).toEqual(["https://fosstodon.org/@iscdotorg"]);
    expect(social.bluesky).toEqual(["https://bsky.app/profile/isc.org"]);
    expect(contactsRow("https://isc.test", [{ emails: [], social }], DEFAULT_CONTACTS)).toMatchObject({ mastodon: "https://fosstodon.org/@iscdotorg", bluesky: "https://bsky.app/profile/isc.org" });
  });

  it("a custom pattern picks the link and the column holds the whole link, not the pattern's match", () => {
    const hrefs = ["https://bsky.app/profile/iscdotorg.bsky.social", "https://social.rust-lang.org/@rust/?ref=x", "https://other.test/"];
    expect(socialLinks(hrefs, { platforms: [], customPatterns: [{ name: "bsky", pattern: "^https://bsky\\.app" }, { name: "rust", pattern: "^https://social\\.rust-lang\\.org/@" }] })).toEqual({
      bsky: ["https://bsky.app/profile/iscdotorg.bsky.social"],
      rust: ["https://social.rust-lang.org/@rust/?ref=x"],
    });
  });

  it("a custom pattern's link keeps its trailing slash (the page itself, not another one)", () => {
    expect(socialLinks(["https://x.test/page/", "https://x.test/page"], { platforms: [], customPatterns: [{ name: "p", pattern: "/page" }] })).toEqual({ p: ["https://x.test/page/", "https://x.test/page"] });
  });

  it("only the chosen platforms, plus custom patterns as their own columns", () => {
    expect(socialLinks(["https://x.com/acme", "https://mastodon.social/@acme"], { platforms: ["twitter"], customPatterns: [{ name: "mastodon", pattern: "^https://mastodon\\.social/@\\w+" }] })).toEqual({
      twitter: ["https://x.com/acme"],
      mastodon: ["https://mastodon.social/@acme"],
    });
  });
});

describe("pageContacts / subPages / contactsRow", () => {
  it("reads text, mailto: and links of a page", () => {
    const doc = parse(`<body><p>Write to sales [at] shop [dot] test</p><a href="mailto:Info@Shop.test?subject=hi">mail</a><a href="https://x.com/shop">x</a><a href="/about">About</a></body>`);
    const r = pageContacts(doc, DEFAULT_CONTACTS);
    expect(r.emails.sort()).toEqual(["info@shop.test", "sales@shop.test"]);
    expect(r.social.twitter).toEqual(["https://x.com/shop"]);
    expect(r.links).toContain("https://shop.test/about");
  });

  it("an address is not glued to the inline text around it; one split over inline elements is still found", () => {
    const doc = parse(`<body><p><a href="/c">info@x.com</a><span>Call</span> <b>Mail</b><i>sales@x.com</i></p><p>ops<span>@</span>x.com</p></body>`);
    expect(pageContacts(doc, DEFAULT_CONTACTS).emails.sort()).toEqual(["info@x.com", "ops@x.com", "sales@x.com"]);
  });

  it("sub-pages: same site, no logout/assets, contact-like first, capped, each once", () => {
    const seen = new Set<string>();
    const links = ["https://shop.test/a", "https://www.shop.test/contact#top", "https://other.test/x", "https://shop.test/logout", "https://shop.test/account?action=delete", "https://shop.test/a"];
    const o = { ...DEFAULT_CONTACTS, maxLinksPerPage: 2 };
    expect(subPages(links, "https://shop.test/", o, seen, skip)).toEqual(["https://www.shop.test/contact", "https://shop.test/a"]);
    expect(subPages(links, "https://shop.test/", o, seen, skip)).toEqual([]);
    expect(subPages(links, "https://shop.test/", { ...DEFAULT_CONTACTS, stayOnDomain: false }, new Set(), skip)).toContain("https://other.test/x");
  });

  it("custom patterns run with social: false (and with emails: false); the built-in platforms do not", () => {
    const doc = parse(`<body><a href="https://x.com/shop">x</a><a href="https://newsletter.test/shop/issue-3">news</a><p>a@b.test</p></body>`);
    const o = { ...DEFAULT_CONTACTS, emails: false, social: false, customPatterns: [{ name: "news", pattern: "newsletter\\.test" }] };
    const r = pageContacts(doc, o);
    expect(r).toMatchObject({ emails: [], social: { news: ["https://newsletter.test/shop/issue-3"] } });
    expect(Object.keys(r.social)).toEqual(["news"]);
    expect(contactsRow("https://s.test", [r], o)).toEqual({ _url: "https://s.test", news: "https://newsletter.test/shop/issue-3", pages_scanned: "1" });
  });

  it("one row per start URL", () => {
    const pages = [
      { emails: ["a@s.test"], social: { linkedin: ["https://linkedin.com/in/a"] }, links: [] },
      { emails: ["a@s.test", "b@s.test"], social: { linkedin: [] }, links: [] },
    ];
    expect(contactsRow("https://s.test", pages, { ...DEFAULT_CONTACTS, platforms: ["linkedin"] })).toEqual({ _url: "https://s.test", emails: "a@s.test; b@s.test", linkedin: "https://linkedin.com/in/a", pages_scanned: "2" });
  });
});

describe("runContacts", () => {
  const B = "https://s.test";
  const site: Record<string, string> = {
    [`${B}/`]: `<p>hello</p><a href="/contact">Contact</a><a href="/logout">Log out</a><a href="/team">Team</a>`,
    [`${B}/contact`]: `<p>mail: hi (at) s (dot) test</p><a href="https://github.com/s-test">gh</a><a href="/deep">deeper</a>`,
    [`${B}/team`]: `<p>ceo AT s DOT test</p>`,
    "http://s.test/old/": `<p>old AT s DOT test</p><a href="/contact">Contact</a>`,
    [`${B}/plain`]: `<a href="/staff">Staff</a>`,
    "http://s.test/staff/": `<p>staff AT s DOT test</p>`,
  };
  // https → http redirects: the tab shows the http URL and tells its onUpdated listeners by the time it reads "complete", as Chrome does
  const redirects: Record<string, string> = { [`${B}/old`]: "http://s.test/old/", [`${B}/staff`]: "http://s.test/staff/", [`${B}/moved`]: "http://s.test/missing" };
  type Listener = (id: number, change: { url: string }, tab: { url: string }) => void;
  const listeners = new Set<Listener>();
  const shown = new Map<number, string>(); // one tab per lane, each on its own page
  const updates = new Map<number, string>();
  const opened: string[] = [];
  let ids = 0;
  const go = (id: number, to: string) => {
    opened.push(to);
    const url = redirects[to] ?? to;
    shown.set(id, url);
    if (url !== to) updates.set(id, url);
  };
  vi.stubGlobal("chrome", {
    tabs: {
      create: async (p: { url: string }) => (go(++ids, p.url), { id: ids }),
      get: async (id: number) => {
        const u = updates.get(id);
        updates.delete(id);
        if (u) listeners.forEach((l) => l(id, { url: u }, { url: u }));
        return { status: "complete", url: shown.get(id) };
      },
      update: async (id: number, p: { url: string }) => void go(id, p.url),
      remove: async () => {},
      onUpdated: { addListener: (l: Listener) => void listeners.add(l), removeListener: (l: Listener) => void listeners.delete(l) },
      sendMessage: async (id: number, m: { cmd: string; options?: typeof DEFAULT_CONTACTS }) => {
        const url = shown.get(id)!;
        if (m.cmd === "pageInfo") return url.endsWith("/missing") ? { httpStatus: 404, finalUrl: url } : { httpStatus: 200, finalUrl: url };
        if (m.cmd !== "contacts") return {}; // unblock: nothing to clear
        // /gen/… pages each link to 50 new pages: an endless site. Answered without a DOM: 100 jsdom parses + pageContacts
        // are seconds of CPU, enough to time the test out under the parallel full run.
        if (url.startsWith(`${B}/gen`)) return { emails: [], social: {}, links: Array.from({ length: 50 }, (_, k) => `${url}/${k}`) };
        const html = site[url];
        if (!html) return { error: "page load failed" };
        const doc = parse(`<body>${html}</body>`);
        const r = pageContacts(doc, m.options!);
        return { ...r, links: r.links.map((l) => new URL(new URL(l).pathname, B).href) }; // DOMParser documents resolve links against the test page
      },
    },
    scripting: { executeScript: async () => [] },
    storage: { session: { set: async () => {}, remove: async () => {} }, local: { get: async () => ({}) } },
  });

  async function run(urls: string[], maxDepth: number, maxLinksPerPage = 10, concurrency = 1): Promise<Row[]> {
    const rows: Row[] = [];
    opened.length = 0;
    const job = { mode: "contacts" as const, urls, contacts: { ...DEFAULT_CONTACTS, maxDepth, maxLinksPerPage }, options: { ...DEFAULT_OPTIONS, delayMs: 0, concurrency } };
    await runContacts(job, { rows: async (r) => void rows.push(...r), progress: () => {} }, new AbortController().signal);
    return rows;
  }

  it("scans sub-pages (depth 1), never opens the logout link, one row per start URL", async () => {
    const [row] = await run([`${B}/`], 1);
    expect(row).toMatchObject({ _url: `${B}/`, emails: "hi@s.test; ceo@s.test", github: "https://github.com/s-test", pages_scanned: "3", _status: "ok", _http_status: 200, _final_url: `${B}/` });
    expect(Number.isNaN(Date.parse(String(row._fetched_at)))).toBe(false);
    expect(opened).toEqual([`${B}/`, `${B}/contact`, `${B}/team`]);
  });

  it("depth 0 = the start page only; a failing start page is an _error row", async () => {
    expect((await run([`${B}/`], 0))[0]).toMatchObject({ emails: "", pages_scanned: "1" });
    expect((await run([`${B}/gone`], 1))[0]).toMatchObject({ _url: `${B}/gone`, _error: "page load failed", _status: "error" });
    expect((await run([`${B}/missing`], 1))[0]).toMatchObject({ _url: `${B}/missing`, _error: "HTTP 404", _status: "http_error", _http_status: 404 });
    expect(opened).toEqual([`${B}/missing`]); // a 404 start page's sub-pages are never visited
  });

  it("stops at 100 pages per start URL", async () => {
    expect((await run([`${B}/gen`], 3, 50))[0]).toMatchObject({ pages_scanned: "100" });
    expect(opened).toHaveLength(100);
  });

  it("a start page the browser was sent to http for is read there and its row carries _note insecure_redirect; the note is the start page's, never a sub-page's", async () => {
    const rows = await run([`${B}/old`, `${B}/plain`], 1);
    expect(rows.map((r) => [r._url, r._final_url, r.emails, r._note ?? ""])).toEqual([
      [`${B}/old`, "http://s.test/old/", "old@s.test; hi@s.test", "insecure_redirect"], // its sub-page /contact was not sent anywhere
      [`${B}/plain`, `${B}/plain`, "staff@s.test", ""], // its sub-page /staff was, and is the lane's last page
    ]);
  });

  it("a start page sent to http that fails there is an _error row with the note too", async () => {
    // the 404 is the http page's answer: the row says how it got there
    expect((await run([`${B}/moved`], 1))[0]).toMatchObject({ _url: `${B}/moved`, _error: "HTTP 404", _status: "http_error", _http_status: 404, _final_url: "http://s.test/missing", _note: "insecure_redirect" });
  });

  it("the note is decided per start URL: one refused after a downgraded one in the same lane has none", async () => {
    const rows = await run([`${B}/old`, `${B}/private`], 0);
    expect(rows.map((r) => [r._url, r._error ?? r.emails, r._note ?? ""])).toEqual([
      [`${B}/old`, "old@s.test", "insecure_redirect"],
      [`${B}/private`, "robots.txt disallows /private (Disallow: /private)", ""], // never opened: the lane's tab still shows /old's http page, with its note
    ]);
  });

  it("each lane keeps its own start page's note: two lanes at once, only the downgraded start URL's row carries it", async () => {
    // a sub-page waits the run's delay: both start pages are read before either row is made
    const rows = await run([`${B}/old`, `${B}/plain`], 1, 10, 2);
    expect(rows.map((r) => [r._url, r._final_url, r.emails, r._note ?? ""]).sort()).toEqual([
      [`${B}/old`, "http://s.test/old/", "old@s.test; hi@s.test", "insecure_redirect"],
      [`${B}/plain`, `${B}/plain`, "staff@s.test", ""], // its sub-page /staff was sent to http in its own lane's tab
    ]);
  });
});
