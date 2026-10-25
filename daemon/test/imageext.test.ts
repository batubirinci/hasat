import { mkdtempSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { imageFileName } from "@hasat/shared";
import { imageExt, toImagesDir } from "../src/sinks";

const hex = (h: string) => Buffer.from(h.replace(/\s/g, ""), "hex");
const BYTES = {
  webp: hex("52494646 24000000 57454250 5650384c"), // RIFF....WEBPVP8L
  png: hex("89504e47 0d0a1a0a 0000000d 49484452"),
  jpg: hex("ffd8ffe0 00104a46 49460001"),
  gif: hex("47494638 39610100 0100"),
  avif: hex("00000020 66747970 61766966 00000000"), // ....ftypavif
  ico: hex("00000100 01001010 0000"),
  svg: Buffer.from('﻿<?xml version="1.0"?>\n<!-- a logo -->\n<svg xmlns="http://www.w3.org/2000/svg"/>'),
};

describe("imageExt: the extension the bytes say", () => {
  it("knows WebP, PNG, JPEG, GIF, AVIF, ICO and SVG by their first bytes", () => {
    for (const [ext, b] of Object.entries(BYTES)) expect(imageExt(b), ext).toBe(ext);
    expect(imageExt(hex("00000020 66747970 61766973"))).toBe("avif"); // an AVIF sequence
  });
  it("ISO BMFF: AVIF and HEIC by any of their brands, the major one or a compatible one", () => {
    const ftyp = (...brands: string[]) => Buffer.concat([hex((8 + 4 * (brands.length + 1)).toString(16).padStart(8, "0")), Buffer.from("ftyp"), Buffer.from(brands[0]), hex("00000000"), Buffer.from(brands.slice(1).join(""))]);
    expect(imageExt(ftyp("mif1", "miaf", "avif", "mif1"))).toBe("avif"); // AVIF with major brand mif1
    expect(imageExt(ftyp("mif1", "avis"))).toBe("avif");
    expect(imageExt(ftyp("heic", "mif1", "heic"))).toBe("heic");
    expect(imageExt(ftyp("heix", "mif1"))).toBe("heic");
    expect(imageExt(ftyp("mif1", "mif1", "heic"))).toBe("heic");
    expect(imageExt(ftyp("mif1", "miaf"))).toBeUndefined(); // no image brand
    expect(imageExt(ftyp("isom", "mp41"))).toBeUndefined(); // an MP4
    expect(imageExt(ftyp("mif1", ...Array.from({ length: 59 }, () => "miaf"), "avif"))).toBe("avif"); // a 256-byte box starts 00 00 01 00, like an ICO
  });
  it("SVG only as the document itself: a comment ends at its first -->, an HTML page with an inline <svg> is no SVG", () => {
    expect(imageExt(Buffer.from("<!-- a --> <!-- b -->\n<svg viewBox='0 0 1 1'/>"))).toBe("svg");
    expect(imageExt(Buffer.from("<!-- a --><html>--><svg/>"))).toBeUndefined();
    expect(imageExt(Buffer.from("<!DOCTYPE html><svg/>"))).toBeUndefined();
    expect(imageExt(Buffer.from('<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x.dtd"><svg/>'))).toBe("svg");
  });
  it("anything else is unknown", () => {
    for (const b of [Buffer.alloc(0), hex("52494646 24000000 57415645"), Buffer.from("<html><body>no</body></html>"), Buffer.from("hello"), hex("0000")]) expect(imageExt(b)).toBeUndefined();
  });
});

describe("imageFileName: the extension it is given wins over the URL's", () => {
  it("a .png URL that served WebP is named .webp; the {index} part stays", () => {
    expect(imageFileName("{index}", { url: "https://cdn.dribbble.com/x/b74a.png?format=webp&resize=400x300" }, 1, "webp")).toBe("1.webp");
    expect(imageFileName("{index}-{name}", { url: "https://x.test/a/photo.jpg" }, 12, "webp")).toBe("12-photo.webp");
  });
  it("without one (the side panel, before any download) the URL's, else jpg", () => {
    expect(imageFileName("{index}", { url: "https://x.test/a.png?format=webp" }, 2)).toBe("2.png");
    expect(imageFileName("{index}-{name}", { url: "https://x.test/IMG_1.HEIC" }, 4)).toBe("4-IMG_1.heic");
    expect(imageFileName("{index}", { url: "https://x.test/a" }, 3)).toBe("3.jpg");
  });
});

describe("images_dir names each file by its bytes, then its content-type, then its URL", () => {
  // /img/<kind>.<urlext>?type=<content-type>: serves BYTES[kind] or PAGES[kind] (else unknown bytes) with that content-type
  const PAGES: Record<string, string> = { page: "<!doctype html><title>Sign in</title>", bompage: "\ufeff \n <HTML><body>blocked</body></HTML>" };
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    const kind = u.pathname.split("/").pop()!.split(".")[0];
    res.writeHead(200, { "content-type": u.searchParams.get("type") ?? "image/png" }).end(BYTES[kind as keyof typeof BYTES] ?? PAGES[kind] ?? Buffer.from("not sniffable"));
  });
  let base = "";
  beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("Dribbble's case and the fallbacks", async () => {
    const rows = [
      `/img/webp.png?type=image/webp`, // the CDN's …png?format=webp served as image/webp
      `/img/webp.jpg?type=image/png`, // a content-type that lies: the bytes win
      `/img/png.webp?type=image/png`,
      `/img/other.png?type=image/jpeg`, // bytes unknown: the content-type
      `/img/other.gif?type=image/x-unknown`, // neither: the URL
      `/img/avif.jpg?type=image/avif`,
      `/img/svg?type=image/svg%2Bxml`,
    ].map((p) => ({ url: base + p, page: `${base}/p` }));
    const exportsDir = join(mkdtempSync(join(tmpdir(), "s61-ext-")), "exports");
    const r = await toImagesDir({ template: "{index}" }, { runId: "r", rows, exportsDir, base: "run", spec: { mode: "images", urls: [`${base}/p`] } });
    expect(readdirSync(r.path).sort()).toEqual(["1.webp", "2.webp", "3.png", "4.jpg", "5.gif", "6.avif", "7.svg"]);
  });

  it("an SVG only when its bytes are one, and never one with active content; HTML behind a prolog or comment is still HTML", async () => {
    const bodies: Record<string, string> = {
      xhtml: '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script></html>',
      commented: "<!-- x --><!DOCTYPE html><html><script>alert(1)</script></html>",
      script: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      onload: '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>',
      jslink: '<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:alert(1)"><text>x</text></a></svg>',
      foreign: '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div>x</div></foreignObject></svg>',
      xhtmlns: '<svg xmlns="http://www.w3.org/2000/svg" xmlns:h="http://www.w3.org/1999/xhtml"><h:p>x</h:p></svg>',
      clean: '<?xml version="1.0"?>\n<!-- logo --><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><path d="M0 0h1v1z"/></svg>',
    };
    const svgServer = createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://x");
      res.writeHead(200, { "content-type": u.searchParams.get("type") ?? "image/svg+xml" }).end(bodies[u.pathname.slice(1).split(".")[0]] ?? "not sniffable");
    });
    await new Promise<void>((r) => svgServer.listen(0, "127.0.0.1", r));
    const at = `http://127.0.0.1:${(svgServer.address() as AddressInfo).port}`;
    try {
      const rows = [
        "/xhtml.svg", // 1: XHTML served as image/svg+xml
        "/commented.png?type=image/png", // 2
        "/script.svg?type=image/png", // 3: an SVG with a script, whatever the type
        "/onload.svg",
        "/jslink.svg",
        "/foreign.svg",
        "/xhtmlns.svg",
        "/clean.svg?type=application/octet-stream", // 8: saved, bytes confirm it
        "/other.svg?type=image/svg%2Bxml", // 9: an SVG type, bytes no SVG: not saved as .svg
        "/other.svg?type=image/x-unknown", // 10: named .svg by its URL only: not saved
      ].map((p) => ({ url: at + p, page: `${at}/p` }));
      const exportsDir = join(mkdtempSync(join(tmpdir(), "s61-ext-")), "exports");
      const r = await toImagesDir({ template: "{index}" }, { runId: "r", rows, exportsDir, base: "run", spec: { mode: "images", urls: [`${at}/p`] } }, { concurrency: 1, deadlineMs: 60_000, maxBytes: 1e9 });
      expect(readdirSync(r.path)).toEqual(["8.svg"]);
      expect(r.result).toMatch(/^1 images → .* \(4 failed, e\.g\. .*xhtml\.svg: not an image \(an HTML page served as image\/svg\+xml\); 5 skipped: an SVG with script, event handlers, javascript: links or HTML inside\)$/);
    } finally {
      await new Promise((r) => svgServer.close(r));
    }
  });

  it("bytes that are an image are saved whatever the content type says (octet-stream); an HTML page never is", async () => {
    const rows = [
      `/img/png.bin?type=application/octet-stream`,
      `/img/webp?type=binary/octet-stream`,
      `/img/page.png?type=image/png`, // a sign-in page served as an image
      `/img/bompage.jpg?type=image/jpeg`,
      `/img/other.bin?type=application/octet-stream`, // unknown bytes, no image type
      `/img/other.bmp?type=image/bmp`,
    ].map((p) => ({ url: base + p, page: `${base}/p` }));
    const exportsDir = join(mkdtempSync(join(tmpdir(), "s61-ext-")), "exports");
    const r = await toImagesDir({ template: "{index}" }, { runId: "r", rows, exportsDir, base: "run", spec: { mode: "images", urls: [`${base}/p`] } }, { concurrency: 1, deadlineMs: 60_000, maxBytes: 1e9 });
    expect(readdirSync(r.path).sort()).toEqual(["1.png", "2.webp", "6.bmp"]);
    expect(r.count).toBe(3);
    expect(r.result).toMatch(/^3 images → .* \(3 failed, e\.g\. .*page\.png.*: not an image \(an HTML page served as image\/png\)\)$/);
  });
});
