import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http2, { type Http2SecureServer, type ServerHttp2Session } from "node:http2";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeFastHttpPool, fastHttpFetch, FastHttpError } from "../src/fast_http";
import {
  browserTlsFetch,
  BrowserTlsError,
  createBrowserTlsTransport,
  isBrowserTlsAvailable,
  isBrowserTlsDisabled,
  resetBrowserTlsTransport,
  type BrowserTlsTransport,
  type ImpitModuleLike,
} from "../src/tls_transport";

let certDir = "";
let h2Server: Http2SecureServer;
const h2Sessions = new Set<ServerHttp2Session>();
let h2Base = "";
let h2Transport: BrowserTlsTransport;
let strict406Hits = 0;
let lastStreamChunksSent = 0;
let bombGz: Buffer;

const win1252Html = Buffer.concat([
  Buffer.from('<meta charset="windows-1252"><p>', "ascii"),
  Buffer.from([0x93, 0x50, 0x72, 0xfc, 0x66, 0x75, 0x6e, 0x67, 0x94]),
  Buffer.from("</p>", "ascii"),
]);
const utf16LeHtml = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("<h1>UTF16LE_TLS_OK</h1>", "utf16le")]);

beforeAll(async () => {
  certDir = mkdtempSync(path.join(tmpdir(), "hasat-tls-h2-"));
  const keyPath = path.join(certDir, "key.pem");
  const certPath = path.join(certDir, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: "ignore" },
  );

  // 20 MiB of 'A' compresses to ~20 KiB (~1000x ratio) — classic gzip decompression bomb
  bombGz = gzipSync(Buffer.alloc(20 * 1024 * 1024, 0x41));

  h2Server = http2.createSecureServer({
    key: readFileSync(keyPath),
    cert: readFileSync(certPath),
    allowHTTP1: true,
  });

  h2Server.on("session", (sess) => {
    h2Sessions.add(sess);
    sess.on("close", () => h2Sessions.delete(sess));
  });

  h2Server.on("stream", (stream, headers) => {
    const reqPath = String(headers[":path"] ?? "/");
    const alpn = (stream.session?.socket as { alpnProtocol?: string } | undefined)?.alpnProtocol ?? "unknown";

    if (reqPath === "/echo") {
      stream.respond({ ":status": 200, "content-type": "application/json" });
      stream.end(
        JSON.stringify({
          alpn,
          accept: headers["accept"] ?? "",
          userAgent: headers["user-agent"] ?? "",
          secChUa: headers["sec-ch-ua"] ?? "",
          acceptEncoding: headers["accept-encoding"] ?? "",
          xCustom: headers["x-custom"] ?? "",
          authorization: headers["authorization"] ?? "",
        }),
      );
      return;
    }

    if (reqPath === "/negotiated") {
      const acc = String(headers["accept"] ?? "");
      if (/text\/markdown/i.test(acc)) {
        stream.respond({ ":status": 200, "content-type": "text/markdown; charset=utf-8" });
        stream.end("# Markdown Native\n\nNegotiated over HTTP/2.\n");
      } else {
        stream.respond({ ":status": 200, "content-type": "text/html; charset=utf-8" });
        stream.end("<!doctype html><html><body><h1>HTML Fallback</h1></body></html>");
      }
      return;
    }

    if (reqPath === "/strict-406") {
      strict406Hits++;
      const acc = String(headers["accept"] ?? "");
      if (/text\/markdown/i.test(acc)) {
        stream.respond({ ":status": 406, "content-type": "text/plain" });
        stream.end("Not Acceptable");
        return;
      }
      stream.respond({ ":status": 200, "content-type": "text/html; charset=utf-8" });
      stream.end("<!doctype html><html><body><h1>Retried OK</h1></body></html>");
      return;
    }

    if (reqPath === "/redirect-307") {
      stream.respond({ ":status": 307, location: "/redirect-308", "content-type": "text/plain" });
      stream.end("hop 1");
      return;
    }

    if (reqPath === "/redirect-308") {
      stream.respond({ ":status": 308, location: "/echo", "content-type": "text/plain" });
      stream.end("hop 2");
      return;
    }

    if (reqPath === "/loop-a") {
      stream.respond({ ":status": 302, location: "/loop-b" });
      stream.end();
      return;
    }
    if (reqPath === "/loop-b") {
      stream.respond({ ":status": 302, location: "/loop-a" });
      stream.end();
      return;
    }

    if (reqPath === "/ssrf-metadata") {
      stream.respond({ ":status": 302, location: "http://169.254.169.254/latest/meta-data/" });
      stream.end();
      return;
    }
    if (reqPath === "/ssrf-ipv6-loopback") {
      stream.respond({ ":status": 307, location: "https://[::1]:1/secret" });
      stream.end();
      return;
    }
    if (reqPath === "/ssrf-link-local") {
      stream.respond({ ":status": 308, location: "https://[fe80::1]/secret" });
      stream.end();
      return;
    }
    if (reqPath === "/ssrf-v4-mapped") {
      stream.respond({ ":status": 302, location: "https://[::ffff:127.0.0.1]/secret" });
      stream.end();
      return;
    }
    if (reqPath === "/ssrf-rfc1918") {
      stream.respond({ ":status": 302, location: "https://10.0.0.1/internal" });
      stream.end();
      return;
    }

    if (reqPath === "/gzip-ok") {
      const payload = gzipSync(Buffer.from("<html><body><h1>Gzipped H2 OK</h1><p>No double gunzip.</p></body></html>"));
      stream.respond({
        ":status": 200,
        "content-type": "text/html; charset=utf-8",
        "content-encoding": "gzip",
        "content-length": String(payload.length),
      });
      stream.end(payload);
      return;
    }

    if (reqPath === "/gzip-bomb") {
      stream.respond({
        ":status": 200,
        "content-type": "text/plain",
        "content-encoding": "gzip",
        "content-length": String(bombGz.length),
      });
      stream.end(bombGz);
      return;
    }

    if (reqPath === "/win1252") {
      stream.respond({ ":status": 200, "content-type": "text/html" });
      stream.end(win1252Html);
      return;
    }

    if (reqPath === "/utf16le") {
      stream.respond({ ":status": 200, "content-type": "text/html" });
      stream.end(utf16LeHtml);
      return;
    }

    if (reqPath === "/huge-stream") {
      // No Content-Length: streams up to 200 chunks * 64 KiB (~12.8 MiB) unless aborted early
      stream.respond({ ":status": 200, "content-type": "text/plain" });
      let sent = 0;
      const chunk = Buffer.alloc(65_536, 0x78);
      const timer = setInterval(() => {
        if (stream.closed || stream.destroyed || sent >= 200) {
          clearInterval(timer);
          lastStreamChunksSent = sent;
          if (!stream.closed && !stream.destroyed) stream.end();
          return;
        }
        stream.write(chunk);
        sent++;
      }, 2);
      stream.on("close", () => {
        clearInterval(timer);
        lastStreamChunksSent = sent;
      });
      stream.on("error", () => {
        clearInterval(timer);
      });
      return;
    }

    if (reqPath === "/slow-headers") {
      const t = setTimeout(() => {
        if (!stream.closed && !stream.destroyed) {
          stream.respond({ ":status": 200, "content-type": "text/plain" });
          stream.end("too late");
        }
      }, 5000);
      stream.on("close", () => clearTimeout(t));
      return;
    }

    if (reqPath === "/slow-body") {
      stream.respond({ ":status": 200, "content-type": "text/plain" });
      stream.write("first-chunk");
      const t = setTimeout(() => {
        if (!stream.closed && !stream.destroyed) stream.end("second-chunk");
      }, 5000);
      stream.on("close", () => clearTimeout(t));
      return;
    }

    stream.respond({ ":status": 404, "content-type": "text/plain" });
    stream.end("not found");
  });

  await new Promise<void>((resolve) => h2Server.listen(0, "127.0.0.1", resolve));
  const port = (h2Server.address() as AddressInfo).port;
  h2Base = `https://127.0.0.1:${port}`;
  h2Transport = createBrowserTlsTransport({ browser: "chrome", ignoreTlsErrors: true });
});

afterAll(async () => {
  closeFastHttpPool();
  resetBrowserTlsTransport();
  for (const sess of h2Sessions) {
    sess.destroy();
  }
  h2Sessions.clear();
  await new Promise<void>((resolve) => h2Server.close(() => resolve()));
  if (certDir) rmSync(certDir, { recursive: true, force: true });
});

describe("Browser-Compatible TLS (impit JA3/JA4 + HTTP/2) & SSRF Safety", () => {
  it("loads impit Chrome profile cleanly and respects HASAT_DISABLE_BROWSER_TLS=1", async () => {
    expect(isBrowserTlsDisabled()).toBe(false);
    expect(await isBrowserTlsAvailable()).toBe(true);
    expect(h2Transport.browser).toBe("chrome");
    expect(await h2Transport.isAvailable()).toBe(true);

    const prev = process.env.HASAT_DISABLE_BROWSER_TLS;
    try {
      process.env.HASAT_DISABLE_BROWSER_TLS = "1";
      expect(isBrowserTlsDisabled()).toBe(true);
      expect(await isBrowserTlsAvailable()).toBe(false);
      expect(await h2Transport.isAvailable()).toBe(false);

      // Direct fetch reports unavailable when disabled
      await expect(
        h2Transport.fetch(`${h2Base}/echo`, { allowLoopback: true }),
      ).rejects.toMatchObject({ name: "BrowserTlsError", code: "unavailable" });
    } finally {
      if (prev === undefined) delete process.env.HASAT_DISABLE_BROWSER_TLS;
      else process.env.HASAT_DISABLE_BROWSER_TLS = prev;
    }
    expect(await h2Transport.isAvailable()).toBe(true);
  });

  it("falls back gracefully to Node fast_http when impit is unavailable (loader returns null)", async () => {
    const unavailable = createBrowserTlsTransport({ loader: async () => null });
    expect(await unavailable.isAvailable()).toBe(false);
    await expect(unavailable.fetch(`${h2Base}/echo`, { allowLoopback: true })).rejects.toMatchObject({
      name: "BrowserTlsError",
      code: "unavailable",
      fallbackRecommended: true,
    });

    // When fastHttpFetch runs in auto mode with an unavailable transport on http:// or fallback, it never crashes
    // Test with an HTTP server to verify node_http fallback cleanly (no self-signed cert needed)
    const { createServer } = await import("node:http");
    const srv = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" }).end("node_fallback_ok");
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as AddressInfo).port;
    try {
      const res = await fastHttpFetch(`http://127.0.0.1:${port}/ok`, { browserTlsTransport: unavailable });
      expect(res.status).toBe(200);
      expect(res.text).toBe("node_fallback_ok");
      expect(res.transport).toBe("node_http");
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it("blocks EVERY SSRF private/loopback/link-local/IPv6-mapped target with ZERO impit calls", async () => {
    let impitCalls = 0;
    const spyLoader = async (): Promise<ImpitModuleLike> => ({
      Impit: class {
        async fetch(): Promise<never> {
          impitCalls++;
          throw new Error("MUST NEVER BE CALLED FOR SSRF TARGETS");
        }
      },
    });
    const spyTransport = createBrowserTlsTransport({ loader: spyLoader });

    const blockedUrls = [
      "https://169.254.169.254/latest/meta-data/",
      "http://169.254.169.254/latest/meta-data/",
      "https://[::1]/secret",
      "http://[::1]/secret",
      "https://[::ffff:127.0.0.1]/secret",
      "http://[::ffff:127.0.0.1]/secret",
      "https://[fe80::1]/secret",
      "http://[fe80::1]/secret",
      "https://10.0.0.1/internal",
      "https://192.168.1.1/router",
      "http://127.0.0.1:8080/local",
      "https://127.0.0.1:8443/local",
    ];

    for (const bad of blockedUrls) {
      await expect(spyTransport.fetch(bad), `expected ssrf_blocked for ${bad}`).rejects.toMatchObject({
        name: "BrowserTlsError",
        code: "ssrf_blocked",
      });
    }
    await expect(spyTransport.fetch("file:///etc/passwd")).rejects.toMatchObject({
      name: "BrowserTlsError",
      code: "invalid_protocol",
    });
    await expect(browserTlsFetch("https://169.254.169.254/latest/meta-data/")).rejects.toMatchObject({
      name: "BrowserTlsError",
      code: "ssrf_blocked",
    });

    expect(impitCalls).toBe(0);
  });

  it("negotiates HTTP/2 (ALPN h2) with Chrome headers, preserves Accept: text/markdown & custom headers, and retries 406", async () => {
    strict406Hits = 0;

    // 1. Default Chrome profile + protocol-native Accept: text/markdown preserved over HTTP/2
    const echo = await fastHttpFetch(`${h2Base}/echo`, {
      browserTls: "force",
      browserTlsTransport: h2Transport,
      headers: { "X-Custom": "hasat-h2-ok", Authorization: "Bearer test-tok" },
    });
    expect(echo.status).toBe(200);
    expect(echo.transport).toBe("browser_tls");
    const parsed = JSON.parse(echo.text!);
    expect(parsed.alpn).toBe("h2");
    expect(parsed.accept).toContain("text/markdown");
    expect(parsed.userAgent).toMatch(/Chrome\//);
    expect(parsed.secChUa).toContain("Chromium");
    expect(parsed.xCustom).toBe("hasat-h2-ok");
    expect(parsed.authorization).toBe("Bearer test-tok");

    // 2. Custom userAgent override still works when explicitly requested
    const customUa = await fastHttpFetch(`${h2Base}/echo`, {
      browserTls: "force",
      browserTlsTransport: h2Transport,
      userAgent: "CustomClient/9.9",
    });
    expect(JSON.parse(customUa.text!).userAgent).toBe("CustomClient/9.9");

    // 3. Protocol-native text/markdown negotiation works cleanly over HTTP/2
    const md = await fastHttpFetch(`${h2Base}/negotiated`, {
      browserTls: "force",
      browserTlsTransport: h2Transport,
    });
    expect(md.status).toBe(200);
    expect(md.protocolNativeMarkdown).toBe(true);
    expect(md.text).toContain("# Markdown Native");

    // 4. 406 Not Acceptable automatically retries with HTML_FALLBACK_ACCEPT over HTTP/2
    const retried = await fastHttpFetch(`${h2Base}/strict-406`, {
      browserTls: "force",
      browserTlsTransport: h2Transport,
    });
    expect(retried.status).toBe(200);
    expect(retried.retriedFrom406).toBe(true);
    expect(retried.text).toContain("Retried OK");
    expect(strict406Hits).toBe(2);

    // 5. Concurrent HTTP/2 requests multiplex cleanly
    const batch = await Promise.all(
      Array.from({ length: 6 }, () =>
        fastHttpFetch(`${h2Base}/echo`, { browserTls: "force", browserTlsTransport: h2Transport }),
      ),
    );
    for (const r of batch) {
      expect(r.status).toBe(200);
      expect(JSON.parse(r.text!).alpn).toBe("h2");
    }
  });

  it("enforces manual redirects (307/308), detects loops, and blocks cross-host SSRF redirects on every hop", async () => {
    // 1. Valid same-host 307 -> 308 -> /echo chain
    const ok = await fastHttpFetch(`${h2Base}/redirect-307`, {
      browserTls: "force",
      browserTlsTransport: h2Transport,
    });
    expect(ok.status).toBe(200);
    expect(ok.finalUrl).toBe(`${h2Base}/echo`);
    expect(ok.redirectChain).toEqual([`${h2Base}/redirect-308`, `${h2Base}/echo`]);

    // 2. Redirect loop terminates cleanly
    await expect(
      fastHttpFetch(`${h2Base}/loop-a`, { browserTls: "force", browserTlsTransport: h2Transport }),
    ).rejects.toMatchObject({ name: "FastHttpError", code: "redirect_loop" });

    // 3. SSRF redirect targets MUST all be blocked before any packet leaves impit
    for (const route of [
      "/ssrf-metadata",
      "/ssrf-ipv6-loopback",
      "/ssrf-link-local",
      "/ssrf-v4-mapped",
      "/ssrf-rfc1918",
    ]) {
      await expect(
        fastHttpFetch(`${h2Base}${route}`, { browserTls: "force", browserTlsTransport: h2Transport }),
        `expected ssrf_blocked on redirect ${route}`,
      ).rejects.toMatchObject({ name: "FastHttpError", code: "ssrf_blocked" });
    }
  });

  it("enforces streaming byte cap without Content-Length, rejects gzip bombs, preserves gzip & windows-1252/UTF-16 BOM, and enforces timeouts", async () => {
    // 1. Streaming byte cap (truncate mode) without Content-Length aborts early without OOM
    lastStreamChunksSent = 0;
    const truncated = await fastHttpFetch(`${h2Base}/huge-stream`, {
      browserTls: "force",
      browserTlsTransport: h2Transport,
      maxBytes: 128 * 1024,
      overflowPolicy: "truncate",
    });
    expect(truncated.truncatedByByteCap).toBe(true);
    expect(truncated.bytesRead).toBe(128 * 1024);
    expect(truncated.body.length).toBe(128 * 1024);
    expect(lastStreamChunksSent).toBeLessThan(40);

    // 2. Streaming byte cap (error mode) throws size_exceeded cleanly
    await expect(
      fastHttpFetch(`${h2Base}/huge-stream`, {
        browserTls: "force",
        browserTlsTransport: h2Transport,
        maxBytes: 128 * 1024,
        overflowPolicy: "error",
      }),
    ).rejects.toMatchObject({ name: "FastHttpError", code: "size_exceeded" });

    // 3. Normal gzipped response decodes cleanly without double-gunzipping
    const gz = await fastHttpFetch(`${h2Base}/gzip-ok`, {
      browserTls: "force",
      browserTlsTransport: h2Transport,
    });
    expect(gz.status).toBe(200);
    expect(gz.text).toContain("Gzipped H2 OK");

    // 4. Gzip decompression bomb rejected without OOM
    await expect(
      fastHttpFetch(`${h2Base}/gzip-bomb`, {
        browserTls: "force",
        browserTlsTransport: h2Transport,
        maxBytes: 10 * 1024 * 1024,
        maxCompressionRatio: 100,
      }),
    ).rejects.toMatchObject({ name: "FastHttpError", code: "decompression_bomb" });

    // 5. Raw windows-1252 & UTF-16 LE BOM bytes survive impit untouched and decode cleanly via decodeBufferSafe
    const win = await fastHttpFetch(`${h2Base}/win1252`, {
      browserTls: "force",
      browserTlsTransport: h2Transport,
    });
    expect(win.text).toContain("“Prüfung”");
    expect(win.text).not.toContain("\uFFFD");

    const u16 = await fastHttpFetch(`${h2Base}/utf16le`, {
      browserTls: "force",
      browserTlsTransport: h2Transport,
    });
    expect(u16.text).toBe("<h1>UTF16LE_TLS_OK</h1>");

    // 6. Timeouts on slow headers AND slow mid-stream body map cleanly to FastHttpError("timeout")
    await expect(
      fastHttpFetch(`${h2Base}/slow-headers`, {
        browserTls: "force",
        browserTlsTransport: h2Transport,
        timeoutMs: 150,
      }),
    ).rejects.toMatchObject({ name: "FastHttpError", code: "timeout" });

    await expect(
      fastHttpFetch(`${h2Base}/slow-body`, {
        browserTls: "force",
        browserTlsTransport: h2Transport,
        timeoutMs: 150,
      }),
    ).rejects.toMatchObject({ name: "FastHttpError", code: "timeout" });

    // Sanity check exported error classes
    expect(new BrowserTlsError("network", "https://example.com", "boom")).toBeInstanceOf(Error);
    expect(new FastHttpError("timeout", "https://example.com", "boom")).toBeInstanceOf(Error);
  });

  it("never invokes browserTls transport when disableBrowserTls: true or HASAT_DISABLE_BROWSER_TLS=1", async () => {
    let transportCalls = 0;
    const countingTransport: BrowserTlsTransport = {
      browser: "chrome",
      async isAvailable() {
        return true;
      },
      async fetch() {
        transportCalls++;
        throw new Error("MUST NOT BE INVOKED WHEN DISABLED");
      },
    };

    // disableBrowserTls: true skips browserTlsTransport even with browserTls: "force"
    await expect(
      fastHttpFetch(`${h2Base}/echo`, {
        browserTls: "force",
        disableBrowserTls: true,
        browserTlsTransport: countingTransport,
      }),
    ).rejects.toThrow(); // self-signed cert rejected by Node HTTPS (proving Node fast_http handled it, not impit)
    expect(transportCalls).toBe(0);

    // HASAT_DISABLE_BROWSER_TLS=1 skips browserTlsTransport even with browserTls: "force"
    const prev = process.env.HASAT_DISABLE_BROWSER_TLS;
    try {
      process.env.HASAT_DISABLE_BROWSER_TLS = "1";
      await expect(
        fastHttpFetch(`${h2Base}/echo`, {
          browserTls: "force",
          browserTlsTransport: countingTransport,
        }),
      ).rejects.toThrow();
      expect(transportCalls).toBe(0);
    } finally {
      if (prev === undefined) delete process.env.HASAT_DISABLE_BROWSER_TLS;
      else process.env.HASAT_DISABLE_BROWSER_TLS = prev;
    }
  });
});
