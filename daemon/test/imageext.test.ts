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
    expect(imageFileName("{index}", { url: "https://x.test/a" }, 3)).toBe("3.jpg");
  });
});

describe("images_dir names each file by its bytes, then its content-type, then its URL", () => {
  // /img/<kind>.<urlext>?type=<content-type>: serves BYTES[kind] (or unknown bytes) with that content-type
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    const kind = u.pathname.split("/").pop()!.split(".")[0] as keyof typeof BYTES;
    res.writeHead(200, { "content-type": u.searchParams.get("type") ?? "image/png" }).end(BYTES[kind] ?? Buffer.from("not sniffable"));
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
});
