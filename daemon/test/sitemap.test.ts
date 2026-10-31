import { createServer } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchText, pathTree, privateAddress, registrableDomain, sitemapUrls, startAllowsPrivate } from "../src/sitemap";

let base = "";
let other = ""; // the same server under another host name: another site
let robots = () => `User-agent: *\nSitemap: ${base}/index.xml\nSitemap: ${base}/old.xml.gz\n`;
const routes: Record<string, () => string> = {
  "/robots.txt": () => robots(),
  "/index.xml": () => `<?xml version="1.0"?><sitemapindex><sitemap><loc>${base}/a.xml</loc></sitemap><sitemap><loc><![CDATA[${base}/b.xml]]></loc></sitemap></sitemapindex>`,
  "/a.xml": () => `<urlset>${[1, 2, 3].map((i) => `<url><loc>${base}/product/${i}?c=1&amp;d=2</loc></url>`).join("")}</urlset>`,
  "/b.xml": () => `<urlset><url><loc>${base}/blog/x</loc></url><url><loc>javascript:alert(1)</loc></url><url><loc>http://[bad</loc></url></urlset>`,
  "/evil.xml": () => `<urlset><url><loc>${base}/secret</loc></url></urlset>`,
  "/adversarial.xml": () => "<loc>a".repeat(900_000),
  "/huge.xml": () => "x".repeat(11 * 1024 * 1024),
};
let hits = 0;
const server = createServer((req, res) => {
  hits++;
  const path = new URL(req.url ?? "/", "http://x").pathname;
  if (path === "/moved.xml") return res.writeHead(302, { location: `${other}/evil.xml` }).end();
  if (path === "/here.xml") return res.writeHead(301, { location: "/b.xml" }).end();
  const body = routes[new URL(req.url ?? "/", "http://x").pathname]?.();
  res.on("error", () => {}); // the client hangs up on /huge.xml
  res.writeHead(body === undefined ? 404 : 200).end(body ?? "not found");
});
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  other = base.replace("127.0.0.1", "localhost");
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("sitemapUrls", () => {
  it("robots.txt's rules leave out the URLs Hasat may not fetch, counted; respect false keeps them", async () => {
    const was = robots;
    robots = () => `User-agent: *\nDisallow: /blog/\nSitemap: ${base}/index.xml\n`;
    try {
      const r = await sitemapUrls(`${base}/any/page`, 100);
      expect(r.urls).toEqual([1, 2, 3].map((i) => `${base}/product/${i}?c=1&d=2`));
      expect(r.disallowed).toBe(1);
      expect((await sitemapUrls(`${base}/any/page`, 100, undefined, false)).urls).toContain(`${base}/blog/x`);
    } finally {
      robots = was;
    }
  });

  it("follows robots.txt and sitemap indexes, decodes entities, keeps http(s) only, filters and caps", async () => {
    const r = await sitemapUrls(`${base}/any/page`, 100);
    expect(r.sitemaps).toEqual([`${base}/index.xml`, `${base}/a.xml`, `${base}/b.xml`]);
    expect(r.urls).toEqual([1, 2, 3].map((i) => `${base}/product/${i}?c=1&d=2`).concat(`${base}/blog/x`));
    expect(r.warnings).toEqual([`${base}/old.xml.gz: gzip sitemaps are not supported`, `${base}/sitemap.xml: HTTP 404`]);
    expect((await sitemapUrls(base, 100, /\/product\//)).urls).toHaveLength(3);
    expect((await sitemapUrls(base, 2)).urls).toHaveLength(2);
    expect(pathTree(r.urls)).toEqual({ "/product": 3, "/blog": 1 });
  });

  it("fetches only the start URL's site: other hosts and redirects to them are skipped, same-site redirects followed", async () => {
    const saved = robots;
    robots = () => `Sitemap: ${other}/evil.xml\nSitemap: ${base}/moved.xml\nSitemap: ${base}/here.xml\n`;
    try {
      const r = await sitemapUrls(`${base}/`, 100);
      expect(r.urls).toEqual([`${base}/blog/x`]);
      expect(r.sitemaps).toEqual([`${base}/here.xml`]);
      expect(r.warnings).toEqual([`${other}/evil.xml: skipped: not same site`, `${base}/moved.xml: skipped: not same site`, `${base}/sitemap.xml: HTTP 404`]);
    } finally {
      robots = saved;
    }
  });

  it("parses a 5 MB adversarial sitemap (unclosed <loc>s) in linear time", async () => {
    const saved = robots;
    robots = () => `Sitemap: ${base}/adversarial.xml\n`;
    try {
      const t = Date.now();
      expect((await sitemapUrls(base, 100)).urls).toEqual([]);
      expect(Date.now() - t).toBeLessThan(1000);
    } finally {
      robots = saved;
    }
  });

  it("privateAddress: loopback, private, link-local, CGNAT, unique-local and v4-mapped", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "0.0.0.0", "100.64.0.1", "::1", "fc00::1", "fd12::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:a9fe:a9fe"])
      expect(privateAddress(ip), ip).toBe(true);
    for (const ip of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700::1111", "::ffff:8.8.8.8"]) expect(privateAddress(ip), ip).toBe(false);
  });

  it("registrableDomain (heuristic)", () => {
    expect(registrableDomain("www.shop.test")).toBe("shop.test");
    expect(registrableDomain("a.b.example.co.uk")).toBe("example.co.uk");
    expect(registrableDomain("shop.com.tr")).toBe("shop.com.tr");
    expect(registrableDomain("x.y.io")).toBe("y.io");
    expect(registrableDomain("127.0.0.1")).toBe("127.0.0.1");
    expect(registrableDomain("localhost")).toBe("localhost");
  });

  it("stops reading a response past 10 MB and refuses non-http(s) URLs", async () => {
    await expect(fetchText(`${base}/huge.xml`, { allowPrivate: true })).rejects.toThrow(/larger than 10 MB/);
    await expect(fetchText("file:///etc/passwd")).rejects.toThrow(/not http/);
  });

  it("refuses private addresses where it connects (the address resolved is the one used: no rebinding window)", async () => {
    hits = 0;
    let checked = 0;
    const check = async () => void checked++; // a caller check that lets everything through
    await expect(fetchText(`${other}/robots.txt`, { check })).rejects.toThrow(/skipped: private address/); // localhost → 127.0.0.1 at connect time
    await expect(fetchText(`${base}/robots.txt`)).rejects.toThrow(/skipped: private address/); // an IP literal
    await expect(fetchText("http://[::1]:1/")).rejects.toThrow(/skipped: private address/);
    expect([checked, hits]).toEqual([1, 0]);
    expect(await fetchText(`${other}/robots.txt`, { allowPrivate: true })).toContain("Sitemap:");
    expect(privateAddress("198.18.0.1")).toBe(true);
    await expect(fetchText("http://198.18.0.1/sitemap.xml")).rejects.toThrow(/198\.18\.0\.1 was blocked for safety/);
    expect(startAllowsPrivate("books.toscrape.com")).toBe(false);
    expect(startAllowsPrivate("127.0.0.1")).toBe(true);
    expect(startAllowsPrivate("localhost")).toBe(true);
  });

  it("a closed port and one that answers something other than HTTP both say fetch failed: no port state to probe", async () => {
    const socks = new Set<import("node:net").Socket>();
    const raw = createNetServer((s) => (socks.add(s), s.end("SSH-2.0-OpenSSH_9.6\r\n")));
    await new Promise<void>((r) => raw.listen(0, "127.0.0.1", r));
    const open = (raw.address() as AddressInfo).port;
    const closed = createNetServer();
    await new Promise<void>((r) => closed.listen(0, "127.0.0.1", r));
    const shut = (closed.address() as AddressInfo).port;
    await new Promise((r) => closed.close(r));
    try {
      for (const scheme of ["http", "https"])
        for (const port of [open, shut]) expect((await sitemapUrls(`${scheme}://127.0.0.1:${port}/`, 10)).warnings).toEqual([`${scheme}://127.0.0.1:${port}/robots.txt: fetch failed`, `${scheme}://127.0.0.1:${port}/sitemap.xml: fetch failed`]);
    } finally {
      for (const s of socks) s.destroy();
      await new Promise((r) => raw.close(r));
    }
  });
});
