import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gunzipBounded, sitemapUrls } from "../src/sitemap";

const FIXTURES_DIR = path.resolve(process.cwd(), "daemon/test/fixtures/dev_replay/fixtures");

let base = "";
let sitemapGzBuf: Buffer;
let bombGzBuf: Buffer;

const server = createServer((req, res) => {
  const p = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
  if (p === "/robots.txt") {
    res.writeHead(200, { "content-type": "text/plain" }).end(`User-agent: *\nSitemap: ${base}/s5/sitemap.xml.gz\n`);
    return;
  }
  if (p === "/s5/sitemap.xml.gz") {
    res.writeHead(200, { "content-type": "application/gzip" }).end(sitemapGzBuf);
    return;
  }
  if (p === "/bomb.xml.gz") {
    res.writeHead(200, { "content-type": "application/gzip" }).end(bombGzBuf);
    return;
  }
  if (p === "/corrupt.xml.gz") {
    res.writeHead(200, { "content-type": "application/gzip" }).end(Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xde, 0xad, 0xbe, 0xef]));
    return;
  }
  if (p === "/ns-index.xml.gz") {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<sm:sitemapindex xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sm:sitemap>
    <sm:loc>
      <![CDATA[ ${base}/ns-child.xml.gz ]]>
    </sm:loc>
  </sm:sitemap>
  <sm:sitemap>
    <sm:loc>${base}/double-gz.xml.gz</sm:loc>
  </sm:sitemap>
</sm:sitemapindex>`;
    res.writeHead(200, { "content-type": "application/gzip" }).end(gzipSync(Buffer.from(xml, "utf8")));
    return;
  }
  if (p === "/ns-child.xml.gz") {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<sm:urlset xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sm:url>
    <sm:loc xml:lang="en">
      ${base}/docs/page-1?a=1&amp;b=2
    </sm:loc>
  </sm:url>
  <sm:url>
    <sm:loc><![CDATA[
      ${base}/docs/page-2?x=1&y=2
    ]]></sm:loc>
  </sm:url>
</sm:urlset>`;
    res.writeHead(200, { "content-type": "application/x-gzip" }).end(gzipSync(Buffer.from(xml, "utf8")));
    return;
  }
  if (p === "/double-gz.xml.gz") {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${base}/docs/double-gzip-ok</loc></url>
</urlset>`;
    // Simulates a CDN applying Content-Encoding: gzip on top of an already-gzipped .xml.gz file
    res.writeHead(200, { "content-type": "application/gzip", "content-encoding": "gzip" }).end(gzipSync(gzipSync(Buffer.from(xml, "utf8"))));
    return;
  }
  res.writeHead(404).end("not found");
});

beforeAll(async () => {
  sitemapGzBuf = readFileSync(path.join(FIXTURES_DIR, "sitemap.xml.gz"));
  // A 12 MB payload of zeros compresses to ~12 KB (~1000x ratio) — classic gzip decompression bomb!
  bombGzBuf = gzipSync(Buffer.alloc(12 * 1024 * 1024, 0x41));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("Streaming gzip-bomb-protected sitemap.xml.gz support (H_7 / S5)", () => {
  it("extracts all 12 URLs from Dev-Replay sitemap.xml.gz via robots.txt AND direct URL", async () => {
    const viaRobots = await sitemapUrls(`${base}/`, 100);
    expect(viaRobots.sitemaps).toContain(`${base}/s5/sitemap.xml.gz`);
    expect(viaRobots.urls).toHaveLength(12);
    expect(viaRobots.urls.some((u) => u.endsWith("/s6/technical-report.pdf"))).toBe(true);

    const direct = await sitemapUrls(`${base}/s5/sitemap.xml.gz`, 100);
    expect(direct.urls).toHaveLength(12);
    expect(direct.sitemaps).toContain(`${base}/s5/sitemap.xml.gz`);
  });

  it("rejects a gzip decompression bomb without OOM (ratio & maxBytes guards)", async () => {
    await expect(gunzipBounded(bombGzBuf, 10 * 1024 * 1024, 100)).rejects.toThrow(/decompression bomb|larger than/i);

    const r = await sitemapUrls(`${base}/bomb.xml.gz`, 100);
    expect(r.warnings.some((w) => w.includes("/bomb.xml.gz") && /decompression bomb|larger than/i.test(w))).toBe(true);
  });

  it("handles corrupt gzip streams cleanly with a warning (no crash)", async () => {
    const r = await sitemapUrls(`${base}/corrupt.xml.gz`, 100);
    expect(r.warnings.some((w) => w.includes("/corrupt.xml.gz") && /invalid gzip/i.test(w))).toBe(true);
  });

  it("Dal-4 Edge #3: handles namespaced <sm:sitemapindex>/<sm:loc>, nested .xml.gz, CDATA with whitespace/&amp;, and double-gzipped .xml.gz", async () => {
    const r = await sitemapUrls(`${base}/ns-index.xml.gz`, 100);
    expect(r.sitemaps).toContain(`${base}/ns-index.xml.gz`);
    expect(r.sitemaps).toContain(`${base}/ns-child.xml.gz`);
    expect(r.sitemaps).toContain(`${base}/double-gz.xml.gz`);
    expect(r.urls).toContain(`${base}/docs/page-1?a=1&b=2`);
    expect(r.urls).toContain(`${base}/docs/page-2?x=1&y=2`);
    expect(r.urls).toContain(`${base}/docs/double-gzip-ok`);
  });
});
