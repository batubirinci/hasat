import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gunzipBounded, sitemapUrls } from "../src/sitemap";

const FIXTURES_DIR = path.resolve(process.cwd(), ".edd/datasets/dev_replay/fixtures");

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
});
