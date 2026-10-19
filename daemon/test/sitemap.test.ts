import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchText, pathTree, sitemapUrls } from "../src/sitemap";

let base = "";
const routes: Record<string, () => string> = {
  "/robots.txt": () => `User-agent: *\nSitemap: ${base}/index.xml\nSitemap: ${base}/old.xml.gz\n`,
  "/index.xml": () => `<?xml version="1.0"?><sitemapindex><sitemap><loc>${base}/a.xml</loc></sitemap><sitemap><loc><![CDATA[${base}/b.xml]]></loc></sitemap></sitemapindex>`,
  "/a.xml": () => `<urlset>${[1, 2, 3].map((i) => `<url><loc>${base}/product/${i}?c=1&amp;d=2</loc></url>`).join("")}</urlset>`,
  "/b.xml": () => `<urlset><url><loc>${base}/blog/x</loc></url><url><loc>javascript:alert(1)</loc></url></urlset>`,
  "/huge.xml": () => "x".repeat(11 * 1024 * 1024),
};
const server = createServer((req, res) => {
  const body = routes[new URL(req.url ?? "/", "http://x").pathname]?.();
  res.on("error", () => {}); // the client hangs up on /huge.xml
  res.writeHead(body === undefined ? 404 : 200).end(body ?? "not found");
});
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("sitemapUrls", () => {
  it("follows robots.txt and sitemap indexes, decodes entities, keeps http(s) only, filters and caps", async () => {
    const r = await sitemapUrls(`${base}/any/page`, 100);
    expect(r.sitemaps).toEqual([`${base}/index.xml`, `${base}/a.xml`, `${base}/b.xml`]);
    expect(r.urls).toEqual([1, 2, 3].map((i) => `${base}/product/${i}?c=1&d=2`).concat(`${base}/blog/x`));
    expect(r.warnings).toEqual([`${base}/old.xml.gz: gzip sitemaps are not supported`, `${base}/sitemap.xml: HTTP 404`]);
    expect((await sitemapUrls(base, 100, /\/product\//)).urls).toHaveLength(3);
    expect((await sitemapUrls(base, 2)).urls).toHaveLength(2);
    expect(pathTree(r.urls)).toEqual({ "/product": 3, "/blog": 1 });
  });

  it("stops reading a response past 10 MB and refuses non-http(s) URLs", async () => {
    await expect(fetchText(`${base}/huge.xml`)).rejects.toThrow(/larger than 10 MB/);
    await expect(fetchText("file:///etc/passwd")).rejects.toThrow(/not http/);
  });
});
