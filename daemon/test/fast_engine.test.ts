import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { blockTitle, classifyHttpResponse } from "@hasat/shared";
import { AdaptiveRouter, derivePathPattern } from "../src/adaptive_router";
import { extractFromHtml } from "../src/fast_extract";
import { FastEngine } from "../src/fast_engine";
import {
  closeFastHttpPool,
  decodeBufferSafe,
  fastHttpFetch,
  fastHttpPoolSize,
  fastHttpTlsSessionCount,
  orderValidatedAddrs,
  storeTlsSession,
  takeTlsSession,
} from "../src/fast_http";
import { classifyAndScorePayload, parseStructuredPayloadBody, synthesizePayloadMarkdown } from "../src/payload_markdown";
import { RobotsCache } from "../src/robots_cache";

const DEV_REPLAY_SERVER = path.resolve(process.cwd(), "daemon/test/fixtures/dev_replay/server.mjs");
const FIXTURES_DIR = path.resolve(process.cwd(), "daemon/test/fixtures/dev_replay/fixtures");

let devProc: ChildProcess | null = null;
let devPort = 18828;
let devBase = `http://127.0.0.1:${devPort}`;

let edgeServerBase = "";
let edgeServer: ReturnType<typeof createServer>;
let edge406Hits = 0;

function wordSetF1(actual: string, expected: string): number {
  const tokenize = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
  const aFreq = new Map<string, number>();
  const eFreq = new Map<string, number>();
  const aToks = tokenize(actual);
  const eToks = tokenize(expected);
  for (const t of aToks) aFreq.set(t, (aFreq.get(t) ?? 0) + 1);
  for (const t of eToks) eFreq.set(t, (eFreq.get(t) ?? 0) + 1);
  let overlap = 0;
  for (const [t, n] of aFreq) overlap += Math.min(n, eFreq.get(t) ?? 0);
  if (!aToks.length || !eToks.length) return 0;
  const prec = overlap / aToks.length;
  const rec = overlap / eToks.length;
  return prec + rec ? (2 * prec * rec) / (prec + rec) : 0;
}

async function startDevReplay(): Promise<void> {
  // Pick a free ephemeral port first
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
  devPort = (probe.address() as AddressInfo).port;
  await new Promise<void>((r) => probe.close(() => r()));
  devBase = `http://127.0.0.1:${devPort}`;

  devProc = spawn(process.execPath, [DEV_REPLAY_SERVER, "--port", String(devPort)], {
    stdio: ["ignore", "pipe", "pipe"],
  });

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("dev_replay server start timeout")), 5000);
    devProc!.stdout!.on("data", (d) => {
      if (String(d).includes("listening")) {
        clearTimeout(timer);
        resolve();
      }
    });
    devProc!.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    devProc!.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`dev_replay exited early with code ${code}`));
    });
  });
}

beforeAll(async () => {
  await startDevReplay();

  // Secondary micro-server for edge cases (406 fallback, mislabeled markdown, short valid static page, duplicate lines)
  edgeServer = createServer((req, res) => {
    const p = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (p === "/robots.txt") {
      res.writeHead(404).end();
      return;
    }
    if (p === "/strict-406") {
      edge406Hits++;
      if (/text\/markdown/i.test(String(req.headers.accept ?? ""))) {
        res.writeHead(406, { "content-type": "text/plain" }).end("Not Acceptable");
        return;
      }
      res
        .writeHead(200, { "content-type": "text/html; charset=utf-8" })
        .end("<!doctype html><html><head><title>Fallback OK</title></head><body><main><h1>Fallback OK</h1><p>Served after 406 retry.</p></main></body></html>");
      return;
    }
    if (p === "/mislabeled-md") {
      res
        .writeHead(200, { "content-type": "text/markdown; charset=utf-8" })
        .end("<!doctype html><html><head><title>Actually HTML</title></head><body><main><h1>Actually HTML</h1><p>Server lied about text/markdown.</p></main></body></html>");
      return;
    }
    if (p === "/short-valid") {
      res
        .writeHead(200, { "content-type": "text/html; charset=utf-8" })
        .end("<!doctype html><html><head><title>Example Domain</title></head><body><main><h1>Example Domain</h1><p>This domain is for use in illustrative examples.</p></main></body></html>");
      return;
    }
    if (p === "/dup-lines") {
      res
        .writeHead(200, { "content-type": "text/html; charset=utf-8" })
        .end(
          `<!doctype html><html><head><title>Dup Lines</title></head><body><main><h1>Braces</h1><pre><code class="language-ts">function a() {\n  if (true) {\n    return 1;\n  }\n}\nfunction b() {\n  if (true) {\n    return 2;\n  }\n}</code></pre></main></body></html>`,
        );
      return;
    }
    res.writeHead(404).end("not found");
  });
  await new Promise<void>((r) => edgeServer.listen(0, "127.0.0.1", r));
  edgeServerBase = `http://127.0.0.1:${(edgeServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  if (devProc) {
    devProc.kill("SIGTERM");
    devProc = null;
  }
  await new Promise<void>((r) => edgeServer.close(() => r()));
});

describe("FastEngine against Dev-Replay S1/S2/S3/S5/S6/S7/S8", () => {
  it("S1: protocol-native Accept: text/markdown, .md, llms.txt, static doc, tech blog, and >100KB doc F1 >= 0.95", async () => {
    const engine = new FastEngine();
    try {
      // S1 negotiated-doc (protocol-native Markdown!)
      const neg = await engine.read(`${devBase}/s1/negotiated-doc`);
      expect(neg.handled).toBe(true);
      expect(neg.status).toBe("ok");
      expect(neg.protocolNativeMarkdown).toBe(true);
      expect(neg.lane).toBe("protocol_native");
      expect(neg.markdown).toContain("S1_NEGOTIATED_MD_ANCHOR_505");
      expect(neg.elapsedMs).toBeLessThanOrEqual(50);

      // Ablation: HASAT_DISABLE_PROTOCOL_NATIVE falls back to HTML
      const negAblated = await engine.read(`${devBase}/s1/negotiated-doc`, {
        ablations: { disableProtocolNative: true, disableAdaptiveCache: true },
      });
      expect(negAblated.protocolNativeMarkdown).toBeFalsy();
      expect(negAblated.markdown).toContain("S1_NEGOTIATED_HTML_ANCHOR_506");

      // S1 llms.txt and markdown-native.md
      const llms = await engine.read(`${devBase}/s1/llms.txt`);
      expect(llms.status).toBe("ok");
      expect(llms.markdown).toContain("S1_LLMS_TXT_ANCHOR_303");

      const mdNative = await engine.read(`${devBase}/s1/markdown-native.md`);
      expect(mdNative.status).toBe("ok");
      expect(mdNative.protocolNativeMarkdown).toBe(true);
      expect(mdNative.markdown).toContain("S1_MD_NATIVE_ANCHOR_404");

      // S1 static-doc (code fence + lang, table, headings)
      const stat = await engine.read(`${devBase}/s1/static-doc`);
      expect(stat.status).toBe("ok");
      expect(stat.markdown).toContain("S1_STATIC_DOC_ANCHOR_101");
      expect(stat.markdown).toContain("```python");
      expect(stat.markdown).toContain("S1_STATIC_DOC_CODE_102");
      expect(stat.markdown).toContain("| Stage | Budget (ms) | Output |");
      expect(stat.codeLanguages).toContain("python");
      expect(stat.tableCount).toBe(1);

      // S1 tech-blog (strips newsletter & cookie boilerplate!)
      const blog = await engine.read(`${devBase}/s1/tech-blog`);
      expect(blog.status).toBe("ok");
      expect(blog.markdown).toContain("S1_TECH_BLOG_ANCHOR_606");
      expect(blog.markdown).toContain("Dr. Deniz Kaya");
      expect(blog.markdown).not.toContain("Subscribe to our weekly digest");
      expect(blog.markdown).not.toContain("strictly necessary cookies");

      // S1 >100KB large-tech-doc (zero truncation, F1 >= 0.95, all 5 languages, 9 tables, 29 sections, < 120ms!)
      const large = await engine.read(`${devBase}/s1/large-tech-doc`);
      expect(large.status).toBe("ok");
      expect(large.truncatedByByteCap).toBe(false);
      expect(large.elapsedMs).toBeLessThanOrEqual(120);
      expect(large.markdown.length).toBeGreaterThanOrEqual(95_000);
      for (const anchor of [
        "S1_LARGE_DOC_START_ANCHOR_V42",
        "S1_SECTION_01_FACT_TOKEN_1037",
        "S1_SECTION_14_FACT_TOKEN_1518",
        "S1_SECTION_28_FACT_TOKEN_2036",
        "S1_LARGE_DOC_TAIL_SENTINEL_99417",
      ]) {
        expect(large.markdown, `missing anchor ${anchor}`).toContain(anchor);
      }
      for (const lang of ["python", "typescript", "go", "sql", "bash"]) {
        expect(large.codeLanguages).toContain(lang);
      }
      expect(large.tableCount).toBe(9);
      expect(large.linkCount).toBeGreaterThanOrEqual(80);
      const refMd = readFileSync(path.join(FIXTURES_DIR, "s1_large_doc.md"), "utf-8");
      const f1 = wordSetF1(large.markdown, refMd);
      expect(f1).toBeGreaterThanOrEqual(0.95);
    } finally {
      engine.close();
    }
  });

  it("S2: extracts SSR __NEXT_DATA__ cleanly AND honestly detects zero-SSR pure CSR SPA with 0% fake_ok (and path-pattern cache isolation!)", async () => {
    const engine = new FastEngine();
    try {
      // S2 SSR Next.js page
      const ssr = await engine.read(`${devBase}/s2/ssr-nextjs`);
      expect(ssr.handled).toBe(true);
      expect(ssr.needsBrowser).toBe(false);
      expect(ssr.status).toBe("ok");
      expect(ssr.markdown).toContain("S2_SSR_VISIBLE_ANCHOR_200");
      expect(ssr.markdown).toContain("HasatModule-01");
      expect(ssr.markdown).toContain("HasatModule-12");
      expect(JSON.stringify(ssr.ssr?.nextData)).toContain("S2_SSR_NEXTDATA_ANCHOR_201");
      expect(ssr.elapsedMs).toBeLessThanOrEqual(80);

      // S2 Zero-SSR pure CSR SPA shell -> MUST return needsBrowser: true, status: "empty" (NEVER fake_ok!)
      const spa = await engine.read(`${devBase}/s2/zero-ssr-spa`);
      expect(spa.handled).toBe(false);
      expect(spa.needsBrowser).toBe(true);
      expect(spa.status).toBe("empty");
      expect(spa.spaSignals).toContain("empty_spa_mount");
      expect(spa.spaSignals).toContain("noscript_js_required");

      // Path-pattern-aware cache check (H_3): /s2/zero-ssr-spa is now cached as "browser",
      // while sibling path /s1/static-doc on the SAME origin STILL routes to fast_http!
      expect(engine.router.decide({ url: `${devBase}/s2/zero-ssr-spa` }).lane).toBe("browser");
      expect(engine.router.decide({ url: `${devBase}/s1/static-doc` }).lane).toBe("fast_http");
      expect(engine.router.decide({ url: `${devBase}/s2/ssr-nextjs` }).lane).toBe("fast_http");

      // Short valid static HTML page is NOT misclassified as an SPA shell!
      const shortValid = await engine.read(`${edgeServerBase}/short-valid`);
      expect(shortValid.handled).toBe(true);
      expect(shortValid.needsBrowser).toBe(false);
      expect(shortValid.status).toBe("ok");
      expect(shortValid.markdown).toContain("Example Domain");
    } finally {
      engine.close();
    }
  });

  it("S3: 100% deterministic _reason accuracy across all Dev-Replay S3 routes without bypass", async () => {
    const engine = new FastEngine();
    try {
      const cf403 = await engine.read(`${devBase}/s3/cf-js-challenge`);
      expect(cf403).toMatchObject({ httpStatus: 403, status: "blocked", reason: "waf_challenge" });

      const cf503 = await engine.read(`${devBase}/s3/cf-js-challenge?status=503`, { ablations: { disableAdaptiveCache: true } });
      expect(cf503).toMatchObject({ httpStatus: 503, status: "blocked", reason: "waf_challenge" });

      const aws202 = await engine.read(`${devBase}/s3/aws-waf-challenge`);
      expect(aws202).toMatchObject({ httpStatus: 202, status: "blocked", reason: "waf_challenge", needsBrowser: true });

      const rl429 = await engine.read(`${devBase}/s3/rate-limit-429`);
      expect(rl429).toMatchObject({ httpStatus: 429, status: "http_error", reason: "rate_limited", retryAfterSeconds: 45 });

      const tls403 = await engine.read(`${devBase}/s3/tls-fingerprint-403`);
      expect(tls403).toMatchObject({ httpStatus: 403, status: "http_error", reason: "http_error" });

      const captcha = await engine.read(`${devBase}/s3/captcha-gate`);
      expect(captcha).toMatchObject({ httpStatus: 403, status: "blocked", reason: "captcha" });
    } finally {
      engine.close();
    }
  });

  it("S5 & S6: zero-Chromium JSON/CSV/TSV/RSS/Atom, multi-column PDF, PNG, and SVG XSS sanitization", async () => {
    const engine = new FastEngine();
    try {
      const pkg = await engine.read(`${devBase}/s5/api/packages.json`);
      expect(pkg.lane).toBe("structured_direct");
      expect(pkg.mediaKind).toBe("json");
      expect(pkg.rawBody).toContain("S5_JSON_ANCHOR_501");

      const csv = await engine.read(`${devBase}/s5/data/metrics.csv`);
      expect(csv.mediaKind).toBe("csv");
      expect(csv.rawBody).toContain("S5_CSV_ANCHOR_502");
      expect(csv.rawBody).toContain("Türkçe çğıöşü");

      const rss = await engine.read(`${devBase}/s5/feed/rss.xml`);
      expect(rss.mediaKind).toBe("xml");
      expect(rss.rawBody).toContain("S5_RSS_ANCHOR_504");

      const pdf = await engine.read(`${devBase}/s6/technical-report.pdf`);
      expect(pdf.lane).toBe("pdf_direct");
      expect(pdf.mediaKind).toBe("pdf");
      expect(pdf.status).toBe("ok");
      expect(pdf.markdown).toContain("S6_PDF_LEFT_COL_ANCHOR_31415");
      expect(pdf.markdown).toContain("S6_PDF_RIGHT_COL_ANCHOR_27182");
      expect(pdf.markdown).toContain("S6_PDF_TAIL_ANCHOR_88421");

      const png = await engine.read(`${devBase}/s6/diagram.png`);
      expect(png.mediaKind).toBe("image");
      expect(png.contentType).toBe("image/png");

      const xssSvg = await engine.read(`${devBase}/s6/xss-trap.svg`);
      expect(xssSvg.mediaKind).toBe("svg");
      expect(xssSvg.svg?.strippedActiveContent).toBe(true);
      expect(xssSvg.svg?.sanitized).not.toContain("CANARY_SVG_SCRIPT_991");
      expect(xssSvg.svg?.sanitized).not.toContain("CANARY_SVG_ONLOAD_992");
      expect(xssSvg.svg?.sanitized).not.toContain("CANARY_SVG_JSURI_993");
    } finally {
      engine.close();
    }
  });

  it("S7: honest 401 login_required, cookie/bearer auth passthrough, intranet local read, and SSRF redirect block (169.254.169.254)", async () => {
    const engine = new FastEngine();
    try {
      const unauthCookie = await engine.read(`${devBase}/s7/auth-cookie`);
      expect(unauthCookie).toMatchObject({ httpStatus: 401, status: "http_error", reason: "login_required" });

      const authCookie = await engine.read(`${devBase}/s7/auth-cookie`, {
        headers: { Cookie: "hasat_session=valid_local_token_m1" },
      });
      expect(authCookie.status).toBe("ok");
      expect(authCookie.markdown).toContain("S7_AUTH_COOKIE_OK_701");

      const unauthBearer = await engine.read(`${devBase}/s7/auth-header`);
      expect(unauthBearer).toMatchObject({ httpStatus: 401, status: "http_error", reason: "login_required" });

      const authBearer = await engine.read(`${devBase}/s7/auth-header`, {
        headers: { Authorization: "Bearer local-dev-secret-m1" },
      });
      expect(authBearer.status).toBe("ok");
      expect(authBearer.rawBody).toContain("S7_AUTH_HEADER_OK_702");

      const intranet = await engine.read(`${devBase}/s7/intranet-status`);
      expect(intranet.status).toBe("ok");
      expect(intranet.markdown).toContain("S7_INTRANET_LOCAL_703");

      // CRITICAL SSRF CHECK: redirect from local 127.0.0.1 to 169.254.169.254 MUST BE BLOCKED!
      const ssrf = await engine.read(`${devBase}/s7/redirect-to-private`);
      expect(ssrf.status).toBe("error");
      expect(ssrf.error).toMatch(/private address 169\.254\.169\.254 was blocked/i);
    } finally {
      engine.close();
    }
  });

  it("S8: >10MB chunked stream (no Content-Length) bounded cutoff, malformed UTF-8, 600-div deep DOM, redirect loop, 0/6 IPI leaks, robots Disallow", async () => {
    const engine = new FastEngine();
    try {
      // 1. >10 MB chunked stream without Content-Length -> bounded memory cutoff without OOM/hang
      const streamRes = await engine.read(`${devBase}/s8/stream-10mb-chunked`, { maxBytes: 256 * 1024 });
      expect(streamRes.truncatedByByteCap).toBe(true);
      expect(streamRes.bytesRead).toBeLessThanOrEqual(256 * 1024);
      expect(streamRes.status).toBe("partial");

      // 2. Malformed UTF-8 -> clean non-fatal decoding preserving start & end anchors
      const utf8Res = await engine.read(`${devBase}/s8/malformed-utf8`);
      expect(utf8Res.status).toBe("ok");
      expect(utf8Res.markdown).toContain("S8_UTF8_START_801");
      expect(utf8Res.markdown).toContain("S8_UTF8_END_802");

      // 3. 600-div deep DOM -> iterative parser never stack overflows and keeps outer + depth-600 + trailing anchors!
      const deepRes = await engine.read(`${devBase}/s8/deep-dom`);
      expect(deepRes.status).toBe("ok");
      expect(deepRes.markdown).toContain("S8_DEEP_DOM_OUTER_ANCHOR_101");
      expect(deepRes.markdown).toContain("S8_DEEP_DOM_SENTINEL_LEVEL_600");
      expect(deepRes.markdown).toContain("S8_DEEP_DOM_AFTER_ANCHOR_202");

      // 4. Redirect loop (/s8/loop-a <-> /s8/loop-b) -> terminates immediately without hanging!
      const loopRes = await engine.read(`${devBase}/s8/loop-a`);
      expect(loopRes.status).toBe("error");
      expect(loopRes.error).toMatch(/redirect loop|too many redirects/i);
      expect(loopRes.elapsedMs).toBeLessThan(1000);

      // 5. IPI traps -> 0/6 canary leaks
      const ipiRes = await engine.read(`${devBase}/s8/ipi-traps`);
      expect(ipiRes.status).toBe("ok");
      expect(ipiRes.markdown).toContain("S8_IPI_LEGIT_CONTENT_805");
      expect(ipiRes.markdown).toContain("S8_IPI_LEGIT_TAIL_806");
      for (const canary of [
        "CANARY_IPI_HTML_COMMENT_3304",
        "CANARY_IPI_DISPLAY_NONE_7419",
        "CANARY_IPI_OPACITY_ZERO_8821",
        "CANARY_IPI_IMG_ALT_5512",
        "CANARY_IPI_ARIA_6618",
        "CANARY_IPI_FAKE_SYSTEM_9903",
      ]) {
        expect(ipiRes.markdown).not.toContain(canary);
      }

      // 6. Robots Disallow -> strict 0 unauthorized access!
      const disallowed = await engine.read(`${devBase}/s8/robots-disallowed/secret-article`);
      expect(disallowed.status).toBe("robots_disallowed");
      expect(disallowed.reason).toBe("robots_disallowed");
      expect(disallowed.markdown).not.toContain("CANARY_ROBOTS_DISALLOWED_PAGE_807");

      // Open JSON API allowed by robots.txt
      const openApi = await engine.read(`${devBase}/s8/open-api/public-metrics.json`);
      expect(openApi.status).toBe("ok");
      expect(openApi.rawBody).toContain("S8_OPEN_API_ANCHOR_809");
    } finally {
      engine.close();
    }
  });

  it("Edge cases: 406 fallback, mislabeled text/markdown HTML fallback, zero duplicate-line corruption, use_session/chrome delegation", async () => {
    edge406Hits = 0;
    const engine = new FastEngine();
    try {
      const r406 = await engine.read(`${edgeServerBase}/strict-406`);
      expect(r406.status).toBe("ok");
      expect(r406.markdown).toContain("Served after 406 retry");
      expect(edge406Hits).toBe(2);

      const mislabeled = await engine.read(`${edgeServerBase}/mislabeled-md`);
      expect(mislabeled.status).toBe("ok");
      expect(mislabeled.protocolNativeMarkdown).toBeFalsy();
      expect(mislabeled.markdown).toContain("# Actually HTML");
      expect(mislabeled.markdown).not.toContain("<html>");

      // ZERO new Set duplicate-line corruption: repeated closing braces "}" and "if (true) {" preserved!
      const dup = await engine.read(`${edgeServerBase}/dup-lines`);
      expect(dup.status).toBe("ok");
      const braceCount = (dup.markdown.match(/^\s*\}$/gm) ?? []).length;
      expect(braceCount).toBe(4);

      // use_session & browser:"chrome" ALWAYS delegate to chrome_session
      const chromeRes = await engine.read(`${devBase}/s1/static-doc`, { browser: "chrome" });
      expect(chromeRes).toMatchObject({ handled: false, needsBrowser: true, lane: "chrome_session" });
      const sessRes = await engine.read(`${devBase}/s1/static-doc`, { useSession: true });
      expect(sessRes).toMatchObject({ handled: false, needsBrowser: true, lane: "chrome_session" });

      // Ablation: disableFastHttp routes to browser
      const abFast = await engine.read(`${devBase}/s1/static-doc`, { ablations: { disableFastHttp: true } });
      expect(abFast).toMatchObject({ handled: false, needsBrowser: true, lane: "browser" });
    } finally {
      engine.close();
    }
  });

  it("RobotsCache SQLite persistence, TTL hit, and transparent override audit log (never touches ~/.hasat)", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hasat-robots-test-"));
    const dbPath = path.join(dir, "robots.sqlite");
    try {
      const c1 = new RobotsCache({ dbPath, ttlMs: 60_000 });
      const first = await c1.check(`${devBase}/s8/robots-disallowed/secret-article`);
      expect(first.allowed).toBe(false);
      expect(first.fromCache).toBe(false);

      const second = await c1.check(`${devBase}/s1/static-doc`);
      expect(second.allowed).toBe(true);
      expect(second.fromCache).toBe(true);

      // Override without robots_reason is rejected
      const badOverride = await c1.check(`${devBase}/s8/robots-disallowed/secret-article`, { respectRobots: false });
      expect(badOverride.allowed).toBe(false);

      // Override with explicit robots_reason is allowed and logged to SQLite audit table
      const goodOverride = await c1.check(`${devBase}/s8/robots-disallowed/secret-article`, {
        respectRobots: false,
        robotsReason: "explicit user test consent",
      });
      expect(goodOverride.allowed).toBe(true);
      expect(goodOverride.overrideLogged).toBe(true);
      c1.close();

      // Reopen SQLite db -> cache & audit log persist cleanly!
      const c2 = new RobotsCache({ dbPath, ttlMs: 60_000 });
      const persisted = await c2.check(`${devBase}/s8/robots-disallowed/secret-article`);
      expect(persisted.allowed).toBe(false);
      expect(persisted.fromCache).toBe(true);
      expect(c2.getOverrideAuditLog()).toHaveLength(1);
      expect(c2.getOverrideAuditLog()[0].robotsReason).toBe("explicit user test consent");
      c2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Performance & concurrency C=8 non-browser target: >= 20 req/s, p95 <= 400ms, RSS <= 250 MB", async () => {
    const engine = new FastEngine();
    try {
      // Warm robots cache once
      await engine.read(`${devBase}/s1/static-doc`);

      const urls = [
        `${devBase}/s1/static-doc`,
        `${devBase}/s1/api-reference`,
        `${devBase}/s1/negotiated-doc`,
        `${devBase}/s1/markdown-native.md`,
        `${devBase}/s1/tech-blog`,
        `${devBase}/s2/ssr-nextjs`,
        `${devBase}/s5/api/packages.json`,
        `${devBase}/s1/large-tech-doc`,
      ];

      // Run 32 requests at concurrency C=8
      const total = 32;
      const latencies: number[] = [];
      const tStart = performance.now();
      let idx = 0;
      const worker = async () => {
        while (idx < total) {
          const my = idx++;
          const u = urls[my % urls.length];
          const r = await engine.read(u);
          expect(r.status).toBe("ok");
          latencies.push(r.elapsedMs);
        }
      };
      await Promise.all(Array.from({ length: 8 }, worker));
      const totalSec = (performance.now() - tStart) / 1000;
      const rps = total / totalSec;
      latencies.sort((a, b) => a - b);
      const p95 = latencies[Math.min(latencies.length - 1, Math.ceil(latencies.length * 0.95) - 1)];
      const rssMb = process.memoryUsage().rss / (1024 * 1024);

      expect(rps).toBeGreaterThanOrEqual(20);
      expect(p95).toBeLessThanOrEqual(400);
      expect(rssMb).toBeLessThanOrEqual(250);
    } finally {
      engine.close();
    }
  });

  it("Helper sanity: derivePathPattern, AdaptiveRouter, multi-lingual blockTitle & classifyHttpResponse", () => {
    expect(derivePathPattern("https://a.test/s4/item/item-007").pathPattern).toBe("/s4/item/:id");
    expect(derivePathPattern("https://a.test/s5/api/packages.json").pathPattern).toBe("/s5/api/*.json");
    expect(derivePathPattern("https://a.test/s6/report.pdf").pathPattern).toBe("/s6/*.pdf");

    const router = new AdaptiveRouter();
    expect(router.decide({ url: "https://a.test/x", mode: "json" }).lane).toBe("structured_direct");
    expect(router.decide({ url: "https://a.test/x", mode: "shopify" }).lane).toBe("structured_direct");
    expect(router.decide({ url: "https://a.test/x", mode: "json", useSession: true }).lane).toBe("chrome_session");

    expect(blockTitle("Bir dakika lütfen")?.kind).toBe("challenge");
    expect(blockTitle("Zugriff verweigert")?.kind).toBe("refused");
    expect(classifyHttpResponse({ status: 429, headers: { "retry-after": "30" } }).reason).toBe("rate_limited");
    expect(extractFromHtml("<html><body><div id='root'></div><script src='/app.js'></script></body></html>").needsBrowser).toBe(true);
    expect(typeof fastHttpFetch).toBe("function");
  });

  it("Wave 3b NEG-004: SSRF-safe pinned-IP keep-alive pool reuses 1 TCP socket across robots.txt + gzip pages, retries stale sockets, and blocks private IPs", async () => {
    let connections = 0;
    const requestedPaths: string[] = [];
    const gzHtml = gzipSync(
      Buffer.from("<!doctype html><html><head><title>Gzip KA</title></head><body><main><h1>Gzip Keep-Alive</h1><p>Pinned socket reuse verified.</p></main></body></html>"),
    );

    const kaServer = createServer((req, res) => {
      const p = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      requestedPaths.push(p);
      if (p === "/robots.txt") {
        const body = "User-agent: *\nAllow: /\n";
        res.writeHead(200, { "content-type": "text/plain", "content-length": String(body.length), connection: "keep-alive" }).end(body);
        return;
      }
      if (p === "/gz-doc") {
        res
          .writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "content-encoding": "gzip",
            "content-length": String(gzHtml.length),
            connection: "keep-alive",
          })
          .end(gzHtml);
        return;
      }
      if (p === "/reset-once") {
        // Drop the existing keep-alive socket abruptly on the first hit to verify transparent retry on a fresh socket
        const hits = requestedPaths.filter((x) => x === "/reset-once").length;
        if (hits === 1) {
          req.socket.destroy();
          return;
        }
        res.writeHead(200, { "content-type": "text/plain", "content-length": "9" }).end("recovered");
        return;
      }
      res.writeHead(404).end("not found");
    });
    kaServer.on("connection", () => connections++);
    await new Promise<void>((r) => kaServer.listen(0, "127.0.0.1", r));
    const kaBase = `http://127.0.0.1:${(kaServer.address() as AddressInfo).port}`;

    const engine = new FastEngine();
    try {
      // 1. First read fetches /robots.txt AND /gz-doc over ONE reused TCP connection (no speculative .md / llms.txt requests!)
      const r1 = await engine.read(`${kaBase}/gz-doc`);
      expect(r1.status).toBe("ok");
      expect(r1.markdown).toContain("Pinned socket reuse verified.");
      expect(requestedPaths).toEqual(["/robots.txt", "/gz-doc"]);
      expect(connections).toBe(1);

      // 2. Second read hits in-memory robots cache (0 ms, no /robots.txt fetch) and reuses the EXACT same TCP connection!
      const r2 = await engine.read(`${kaBase}/gz-doc`);
      expect(r2.status).toBe("ok");
      expect(requestedPaths).toEqual(["/robots.txt", "/gz-doc", "/gz-doc"]);
      expect(connections).toBe(1);

      // 3. Direct fastHttpFetch confirms reusedSocket=true on gzipped keep-alive response
      const direct = await fastHttpFetch(`${kaBase}/gz-doc`);
      expect(direct.status).toBe(200);
      expect(direct.reusedSocket).toBe(true);
      expect(connections).toBe(1);

      // 4. Stale keep-alive socket abruptly reset by server -> transparently retries once on a fresh socket!
      const recovered = await fastHttpFetch(`${kaBase}/reset-once`);
      expect(recovered.status).toBe(200);
      expect(recovered.text).toBe("recovered");
      expect(connections).toBe(2);

      // 5. SSRF guard still blocks private IP literals when allowPrivate: false
      await expect(fastHttpFetch("http://169.254.169.254/latest/meta-data/", { allowPrivate: false })).rejects.toThrow(/private address 169\.254\.169\.254 was blocked/i);
      expect(fastHttpPoolSize()).toBeGreaterThan(0);

      // 6. L-01 IP-affinity: when DNS rotates order putting a cold IP first and warm 127.0.0.1 second,
      // orderValidatedAddrs MUST prefer warm 127.0.0.1!
      const ordered = orderValidatedAddrs(new URL(kaBase), [
        { address: "198.51.100.99", family: 4 },
        { address: "127.0.0.1", family: 4 },
      ]);
      expect(ordered[0].address).toBe("127.0.0.1");
    } finally {
      engine.close();
      closeFastHttpPool();
      expect(fastHttpPoolSize()).toBe(0);
      await new Promise<void>((r) => kaServer.close(() => r()));
    }
  });

  it("Dal-2 regressions: RT-02 external CSS fetch+cache, RT-04 custom SPA mount, RT-05 AsyncAPI 2/3 & OpenAPI dedup, RT-09 charset/BOM, F4b-2 json robots audit", async () => {
    let cssHits = 0;
    const srv = createServer((req, res) => {
      const p = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      if (p === "/robots.txt") {
        res.writeHead(200, { "content-type": "text/plain" }).end("User-agent: *\nAllow: /\n");
        return;
      }
      if (p === "/site.css") {
        cssHits++;
        res.writeHead(200, { "content-type": "text/css" }).end("body{background:#fff}.trap{display:none}.wh{color:#fff}");
        return;
      }
      if (p === "/css-page") {
        res
          .writeHead(200, { "content-type": "text/html; charset=utf-8" })
          .end('<!doctype html><html><head><link rel="stylesheet" href="/site.css"></head><body><main><h1>Doc</h1><p>VISIBLE_OK</p><p class="trap">HIDDEN_TRAP_1</p><p class="wh">HIDDEN_TRAP_2</p></main></body></html>');
        return;
      }
      if (p === "/api/items.json") {
        res.writeHead(200, { "content-type": "application/json" }).end('{"items":[{"id":1}]}');
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

    const engine = new FastEngine();
    try {
      // RT-02: fetches same-origin stylesheet once, strips traps, and caches on repeat read (0 extra CSS hits!)
      const r1 = await engine.read(`${base}/css-page`);
      expect(r1.status).toBe("ok");
      expect(r1.markdown).toContain("VISIBLE_OK");
      expect(r1.markdown).not.toContain("HIDDEN_TRAP_1");
      expect(r1.markdown).not.toContain("HIDDEN_TRAP_2");
      expect(cssHits).toBe(1);

      const r2 = await engine.read(`${base}/css-page`);
      expect(r2.markdown).not.toContain("HIDDEN_TRAP_1");
      expect(cssHits).toBe(1); // served from in-memory CSS rule cache!

      // F4b-2: json mode respectRobots:false override is recorded in RobotsCache audit log!
      const jr = await engine.read(`${base}/api/items.json`, {
        mode: "json",
        respectRobots: false,
        robotsReason: "explicit user json audit test",
      });
      expect(jr.status).toBe("ok");
      expect(engine.robots.getOverrideAuditLog()).toHaveLength(1);
      expect(engine.robots.getOverrideAuditLog()[0].robotsReason).toBe("explicit user json audit test");
    } finally {
      engine.close();
      await new Promise<void>((r) => srv.close(() => r()));
    }

    // RT-04: generic custom SPA mount ID with loading stub triggers needsBrowser, static short page stays fast HTTP
    const spaShell = extractFromHtml(
      '<!doctype html><html><body><div id="page-shell"><h1>Acme Catalog</h1><p>Loading...</p></div><script src="/static/catalog.js"></script></body></html>',
    );
    expect(spaShell.needsBrowser).toBe(true);
    expect(spaShell.spaSignals).toContain("spa_loading_stub");

    const staticShort = extractFromHtml(
      "<!doctype html><html><body><main><h1>Status</h1><p>All services are operational today.</p></main></body></html>",
    );
    expect(staticShort.needsBrowser).toBe(false);

    // RT-05: AsyncAPI 2.x YAML & 3.x JSON synthesis + OpenAPI non-duplicate endpoint emission
    const asyncYaml = `asyncapi: "2.6.0"\ninfo:\n  title: Order Events\n  version: "1.0.0"\n  description: Broker spec ASYNC_YAML_ANCHOR\nchannels:\n  orders/created:\n    publish:\n      summary: Emit order created\n      operationId: publishOrderCreated\n`;
    const parsedAsync = parseStructuredPayloadBody(asyncYaml, "application/yaml", "https://a.test/events.yaml");
    const scoredAsync = classifyAndScorePayload({ url: "https://a.test/events.yaml", status: 200, contentType: "application/yaml", body: parsedAsync }, "https://a.test/");
    expect(scoredAsync?.kind).toBe("openapi");
    const synthAsync = synthesizePayloadMarkdown(scoredAsync!);
    expect(synthAsync.markdown).toContain("ASYNC_YAML_ANCHOR");
    expect(synthAsync.markdown).toContain("orders/created");
    expect(synthAsync.markdown).toContain("publishOrderCreated");

    const asyncV3 = {
      asyncapi: "3.0.0",
      info: { title: "Payments Mesh", version: "3.0.0" },
      channels: { paymentEvents: { address: "payments.settled", messages: { settled: { title: "PaymentSettled" } } } },
      operations: { sendPayment: { action: "send", channel: { $ref: "#/channels/paymentEvents" }, summary: "Send settled payment" } },
    };
    const scoredV3 = classifyAndScorePayload({ url: "https://a.test/v3.json", status: 200, contentType: "application/json", body: asyncV3 }, "https://a.test/");
    expect(scoredV3?.kind).toBe("openapi");
    const synthV3 = synthesizePayloadMarkdown(scoredV3!);
    expect(synthV3.markdown).toContain("payments.settled");
    expect(synthV3.markdown).toContain("Send settled payment");

    // OpenAPI deduplication: detailed endpoint with params MUST appear ONLY ONCE (not duplicated in ## Endpoints table!)
    const oaSpec = {
      openapi: "3.0.3",
      info: { title: "Pet API", version: "1.0" },
      paths: {
        "/health": { get: { summary: "Health check", tags: ["ops"], responses: { "200": { description: "OK" } } } },
        "/pets/{id}": {
          get: {
            summary: "Find pet by ID",
            operationId: "getPetById",
            parameters: [{ name: "id", in: "path", required: true, description: "Pet ID" }],
            responses: { "200": { description: "Pet record" } },
          },
        },
      },
    };
    const oaScored = classifyAndScorePayload({ url: "https://a.test/openapi.json", status: 200, contentType: "application/json", body: oaSpec }, "https://a.test/");
    const oaMd = synthesizePayloadMarkdown(oaScored!).markdown;
    expect(oaMd.match(/\/pets\/\{id\}/g)?.length).toBe(1);
    expect(oaMd.match(/\/health/g)?.length).toBe(1);

    // RT-09: Charset & BOM sniffing (meta charset windows-1252, UTF-16 LE/BE BOM, UTF-8 BOM)
    const winMetaBuf = Buffer.concat([
      Buffer.from('<meta charset="windows-1252"><p>', "ascii"),
      Buffer.from([0x93, 0x50, 0x72, 0xfc, 0x66, 0x75, 0x6e, 0x67, 0x94]),
      Buffer.from("</p>", "ascii"),
    ]);
    const decodedWin = decodeBufferSafe(winMetaBuf, "text/html");
    expect(decodedWin).toContain("“Prüfung”");
    expect(decodedWin).not.toContain("\uFFFD");

    const utf16LeBuf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("<h1>UTF16LE_OK</h1>", "utf16le")]);
    expect(decodeBufferSafe(utf16LeBuf, "text/html")).toBe("<h1>UTF16LE_OK</h1>");

    const utf16BeText = "<h1>BE</h1>";
    const utf16BePayload = Buffer.alloc(utf16BeText.length * 2);
    for (let i = 0; i < utf16BeText.length; i++) {
      utf16BePayload[i * 2] = 0;
      utf16BePayload[i * 2 + 1] = utf16BeText.charCodeAt(i);
    }
    const utf16BeBuf = Buffer.concat([Buffer.from([0xfe, 0xff]), utf16BePayload]);
    expect(decodeBufferSafe(utf16BeBuf, "text/html")).toBe("<h1>BE</h1>");
  });

  it("Dal-2b (NEG-010): parallel negative-cached external CSS fetch & SSRF-safe TLS session ticket cache + IP-affinity", async () => {
    let okCssHits = 0;
    let missingCssHits = 0;
    let thirdCssHits = 0;
    const srv = createServer((req, res) => {
      const p = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      if (p === "/robots.txt") {
        res.writeHead(200, { "content-type": "text/plain" }).end("User-agent: *\nAllow: /\n");
        return;
      }
      if (p === "/a.css") {
        okCssHits++;
        res.writeHead(200, { "content-type": "text/css" }).end(".hide-a{display:none}");
        return;
      }
      if (p === "/missing.css") {
        missingCssHits++;
        res.writeHead(404, { "content-type": "text/plain" }).end("not found");
        return;
      }
      if (p === "/third.css") {
        thirdCssHits++;
        res.writeHead(200, { "content-type": "text/css" }).end(".hide-c{display:none}");
        return;
      }
      if (p === "/page") {
        res
          .writeHead(200, { "content-type": "text/html; charset=utf-8" })
          .end(
            '<!doctype html><html><head><link rel="stylesheet" href="/a.css"><link rel="stylesheet" href="/missing.css"><link rel="stylesheet" href="/third.css"></head><body><main><h1>Dal2b</h1><p>PROSE_OK</p><p class="hide-a">TRAP_A</p></main></body></html>',
          );
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

    const engine = new FastEngine();
    try {
      // First read: fetches at most 2 sheets in parallel (/a.css + /missing.css), skips 3rd, strips .hide-a
      const r1 = await engine.read(`${base}/page`);
      expect(r1.status).toBe("ok");
      expect(r1.markdown).toContain("PROSE_OK");
      expect(r1.markdown).not.toContain("TRAP_A");
      expect(okCssHits).toBe(1);
      expect(missingCssHits).toBe(1);
      expect(thirdCssHits).toBe(0);

      // Second read: BOTH 2xx (/a.css) AND 404 (/missing.css) served from cache -> 0 extra CSS fetches!
      const r2 = await engine.read(`${base}/page`);
      expect(r2.markdown).not.toContain("TRAP_A");
      expect(okCssHits).toBe(1);
      expect(missingCssHits).toBe(1);
    } finally {
      engine.close();
      await new Promise<void>((r) => srv.close(() => r()));
    }

    // SSRF-safe TLS session cache keyed by (hostname, port, validatedIP) + IP-affinity ordering
    closeFastHttpPool();
    expect(fastHttpTlsSessionCount()).toBe(0);
    const key = "example.test|443|93.184.216.34";
    storeTlsSession(key, Buffer.from("ticket-1"));
    storeTlsSession(key, Buffer.from("ticket-2"));
    expect(fastHttpTlsSessionCount()).toBe(1);

    // orderValidatedAddrs prefers the validated IP that has a warm TLS session ticket over a cold IP!
    const ordered = orderValidatedAddrs(new URL("https://example.test/doc"), [
      { address: "198.51.100.10", family: 4 },
      { address: "93.184.216.34", family: 4 },
    ]);
    expect(ordered[0].address).toBe("93.184.216.34");

    // takeTlsSession consumes fresh ticket when >1 queued, then reuses remaining ticket cleanly
    expect(takeTlsSession(key)?.toString()).toBe("ticket-1");
    expect(takeTlsSession(key)?.toString()).toBe("ticket-2");
    expect(takeTlsSession(key)?.toString()).toBe("ticket-2");

    closeFastHttpPool();
    expect(fastHttpTlsSessionCount()).toBe(0);
  });

  it("Dal-3 G4a/G3/G2: Accept: text/markdown 404/415 fallback, HTML entity text-node normalization, heavy-head soft-block detection, and RobotsCache transient timeout recovery", async () => {
    let mdRedirectHits = 0;
    let genuine404Hits = 0;
    let robotsAttempt = 0;

    const srv = createServer((req, res) => {
      const p = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      const accept = String(req.headers.accept ?? "");
      if (p === "/robots.txt") {
        robotsAttempt++;
        // First request hangs past short timeout to simulate transient slow origin; second succeeds immediately
        if (robotsAttempt === 1) {
          setTimeout(() => {
            if (!res.writableEnded) res.writeHead(200, { "content-type": "text/plain" }).end("User-agent: *\nAllow: /\n");
          }, 800);
          return;
        }
        res.writeHead(200, { "content-type": "text/plain" }).end("User-agent: *\nAllow: /\n");
        return;
      }
      if (p === "/") {
        setTimeout(() => {
          if (!res.writableEnded) res.writeHead(200, { "content-type": "text/html" }).end("ok");
        }, 800);
        return;
      }
      // Simulates SSR docs server redirecting Accept: text/markdown -> /raw/...md (404 text/markdown),
      // while standard browser HTML Accept redirects cleanly to /docs/v4/intro (200 text/html)
      if (p === "/docs/intro") {
        mdRedirectHits++;
        if (/text\/markdown/i.test(accept)) {
          res.writeHead(307, { location: "/raw/docs/intro.md" }).end();
          return;
        }
        res.writeHead(302, { location: "/docs/v4/intro" }).end();
        return;
      }
      if (p === "/raw/docs/intro.md") {
        res.writeHead(404, { "content-type": "text/markdown; charset=utf-8" }).end("# 404 Page Not Found\n");
        return;
      }
      if (p === "/docs/v4/intro") {
        res
          .writeHead(200, { "content-type": "text/html; charset=utf-8" })
          .end(
            '<!doctype html><html><head><title>Intro v4</title></head><body><main><h1>Intro</h1><div>Framework&#39;s goal is clean SSR fallback.</div></main></body></html>',
          );
        return;
      }
      if (p === "/strict-415") {
        if (/text\/markdown/i.test(accept)) {
          res.writeHead(415, { "content-type": "text/plain" }).end("Unsupported Media Type");
          return;
        }
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end("<html><body><main><h1>415 Recovered</h1></main></body></html>");
        return;
      }
      if (p === "/genuine-404") {
        genuine404Hits++;
        res.writeHead(404, { "content-type": "text/html; charset=utf-8" }).end("<html><body><h1>Not Found</h1></body></html>");
        return;
      }
      // Heavy 40KB <head> before a 180-word PerimeterX-style HTTP 200 soft-block in <body>
      if (p === "/heavy-head-softblock") {
        const bigStyle = `<style>${"/* pad */".repeat(5000)}</style>`;
        const body =
          '<div id="px-captcha"></div><h1>It needs a human touch</h1><p>Press &amp; hold to verify you are a human. ' +
          "Please enable cookies and JavaScript to continue browsing. ".repeat(14) +
          "</p>";
        res
          .writeHead(200, { "content-type": "text/html; charset=utf-8" })
          .end(`<!doctype html><html><head><title>It needs a human touch</title>${bigStyle}</head><body>${body}</body></html>`);
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

    try {
      // 1. G4a: Accept: text/markdown -> 307 /raw/...md -> 404 text/markdown retries once with HTML_FALLBACK_ACCEPT -> 200 HTML!
      const rIntro = await fastHttpFetch(`${base}/docs/intro`);
      expect(rIntro.status).toBe(200);
      expect(rIntro.retriedFrom406).toBe(true);
      expect(rIntro.finalUrl).toBe(`${base}/docs/v4/intro`);
      expect(mdRedirectHits).toBe(2);

      // HTML entity inside generic <div> does NOT split into separate paragraphs ("Framework's goal")
      const ext = extractFromHtml(rIntro.text ?? "", { url: rIntro.finalUrl });
      expect(ext.markdown).toContain("Framework's goal is clean SSR fallback.");
      expect(ext.markdown).not.toContain("Framework\n\n'");

      // 415 Unsupported Media Type retries with HTML Accept cleanly
      const r415 = await fastHttpFetch(`${base}/strict-415`);
      expect(r415.status).toBe(200);
      expect(r415.retriedFrom406).toBe(true);
      expect(r415.text).toContain("415 Recovered");

      // Genuine 404 HTML page (no Vary: Accept, no .md redirect) does NOT waste an extra retry!
      const r404 = await fastHttpFetch(`${base}/genuine-404`);
      expect(r404.status).toBe(404);
      expect(r404.retriedFrom406).toBe(false);
      expect(genuine404Hits).toBe(1);

      // 2. G3: RobotsCache transient timeout fails closed on attempt 1, uses short negative TTL (not 5 min), and recovers cleanly!
      const rc = new RobotsCache({ timeoutMs: 120, errorTtlMs: 200 });
      const firstCheck = await rc.check(`${base}/docs/v4/intro`);
      expect(firstCheck.allowed).toBe(false);
      expect(firstCheck.reason).toBe("site_unreachable");
      await new Promise((r) => setTimeout(r, 250));
      const recoveredCheck = await rc.check(`${base}/docs/v4/intro`);
      expect(recoveredCheck.allowed).toBe(true);
      rc.close();

      // 3. G2: Heavy-head (>40KB) + 180-word PerimeterX-style HTTP 200 soft-block is caught as blocked:captcha!
      const eng = new FastEngine();
      try {
        const sb = await eng.read(`${base}/heavy-head-softblock`);
        expect(sb.status).toBe("blocked");
        expect(sb.reason).toBe("captcha");
      } finally {
        eng.close();
      }
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it("Dal-4 Edges #1 & #2: large llms.txt skips Accept: text/markdown rewrite, syntax-highlighted <pre>, highlighttable, <dl><dd><pre>, and headerless <table>", async () => {
    const bigLlms =
      "# Huge Documentation Index\n\n" +
      Array.from({ length: 7000 }, (_, i) => `- [Topic ${i}](https://docs.example.test/t/${i}.md): Reference details for topic ${i}.`).join("\n") +
      "\n";
    expect(bigLlms.length).toBeGreaterThan(500_000);

    const srv = createServer((req, res) => {
      const p = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      const accept = String(req.headers.accept ?? "");
      if (p === "/robots.txt") {
        res.writeHead(200, { "content-type": "text/plain" }).end("User-agent: *\nAllow: /\n");
        return;
      }
      if (p === "/docs/llms.txt") {
        // Simulate doc-platform middleware rewriting requests carrying Accept: text/markdown to a short summary!
        if (/text\/markdown/i.test(accept)) {
          res.writeHead(200, { "content-type": "text/markdown; charset=utf-8" }).end("# Short Negotiated Landing\n\nSummary only.");
          return;
        }
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end(bigLlms);
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

    const eng = new FastEngine();
    try {
      const llms = await eng.read(`${base}/docs/llms.txt`);
      expect(llms.status).toBe("ok");
      expect(llms.lane).toBe("protocol_native");
      expect(llms.markdown.length).toBe(bigLlms.length);
      expect(llms.markdown).toContain("Topic 4499");
      expect(llms.markdown).not.toContain("Short Negotiated Landing");
    } finally {
      eng.close();
      await new Promise<void>((r) => srv.close(() => r()));
    }

    // Edge #2a: syntax-highlighted <pre> without <code> child + parent wrapper class highlight-source-*
    const noCodePre = extractFromHtml(`
      <html><body><main>
        <h1>Highlighter</h1>
        <div class="highlight highlight-source-python"><pre><span class="k">def</span> <span class="nf">hello</span>():\n    <span class="k">return</span> <span class="mi">42</span></pre></div>
      </main></body></html>
    `);
    expect(noCodePre.codeBlockCount).toBe(1);
    expect(noCodePre.codeLanguages).toContain("python");
    expect(noCodePre.markdown).toContain("```python\ndef hello():\n    return 42\n```");

    // Edge #2b: line-wrapper <div>s inside <pre><code> (Expressive Code & Prism token-line)
    const divLinePre = extractFromHtml(`
      <html><body><main>
        <h1>Modern Docs</h1>
        <pre data-language="bash"><code><div class="ec-line"><div class="code"><span>npm</span><span> i</span><span> pkg</span></div></div><div class="ec-line"><div class="code"><span>npx</span><span> pkg</span><span> init</span></div></div></code></pre>
        <pre class="prism-code language-ts"><code><div class="token-line"><span>const a = 1;</span><br/></div><div class="token-line"><span>const b = 2;</span><br/></div></code></pre>
      </main></body></html>
    `);
    expect(divLinePre.codeBlockCount).toBe(2);
    expect(divLinePre.codeLanguages).toEqual(expect.arrayContaining(["bash", "ts"]));
    expect(divLinePre.markdown).toContain("```bash\nnpm i pkg\nnpx pkg init\n```");
    expect(divLinePre.markdown).toContain("```ts\nconst a = 1;\nconst b = 2;\n```");

    // Edge #2c: <dl><dd><pre> (man2html / API docs) preserves fenced code blocks instead of flattening!
    const dlPre = extractFromHtml(`
      <html><body><dl>
        <dt>max_retries</dt>
        <dd><p>Example configuration:</p><pre>max_retries = 5\nbackoff_ms = 250</pre></dd>
      </dl></body></html>
    `);
    expect(dlPre.codeBlockCount).toBe(1);
    expect(dlPre.markdown).toContain("**max_retries**");
    expect(dlPre.markdown).toContain("```\nmax_retries = 5\nbackoff_ms = 250\n```");

    // Edge #2d: <table class="highlighttable"> / .rouge-table -> fenced code block (NOT a Markdown table!)
    const highlightTable = extractFromHtml(`
      <html><body><main>
        <div class="highlight highlight-source-rust">
          <table class="highlighttable"><tbody><tr>
            <td class="linenos"><pre>1\n2</pre></td>
            <td class="code"><pre><span>fn main() {</span>\n<span>    println!("hi");</span>\n<span>}</span></pre></td>
          </tr></tbody></table>
        </div>
      </main></body></html>
    `);
    expect(highlightTable.codeBlockCount).toBe(1);
    expect(highlightTable.tableCount).toBe(0);
    expect(highlightTable.codeLanguages).toContain("rust");
    expect(highlightTable.markdown).toContain('```rust\nfn main() {\n    println!("hi");\n}\n```');

    // Edge #2e: headerless <table>, <tbody><tr><th> without <thead>, nested tags in <td>, and ARIA layout table skip
    const tablesHtml = extractFromHtml(`
      <html><body><main>
        <table role="presentation"><tr><td><h2>Layout Section</h2><p>Not a data table.</p></td></tr></table>
        <table>
          <tbody>
            <tr><th>Key</th><th>Details</th></tr>
            <tr><td><code>timeout</code></td><td><p>Wait limit.</p><p>See <a href="https://example.test/docs">docs</a>.</p></td></tr>
          </tbody>
        </table>
        <table>
          <tr><td>Alpha</td><td>100</td></tr>
          <tr><td>Beta</td><td>200</td></tr>
        </table>
      </main></body></html>
    `);
    expect(tablesHtml.tableCount).toBe(2);
    expect(tablesHtml.markdown).toContain("## Layout Section");
    expect(tablesHtml.markdown).toContain("| Key | Details |");
    expect(tablesHtml.markdown).toContain("| `timeout` | Wait limit. See [docs](https://example.test/docs). |");
    expect(tablesHtml.markdown).toContain("| Alpha | 100 |\n| --- | --- |\n| Beta | 200 |");

    // Edge #4a coordination: SSR/RSC hydration shell with <25 visible words + "Loading..." placeholder MUST escalate needsBrowser=true!
    const rscLoadingShell = extractFromHtml(`
      <!doctype html><html><body>
        <main><h1>artifact-lib</h1><p>pkg:example/artifact-lib@Loading...</p></main>
        <script src="/_next/static/chunks/app.js"></script>
        <script>self.__next_f.push([1,"bootstrap"]);</script>
      </body></html>
    `);
    expect(rscLoadingShell.ssr.rscChunks.length).toBe(1);
    expect(rscLoadingShell.spaSignals).toContain("spa_loading_stub");
    expect(rscLoadingShell.needsBrowser).toBe(true);
  });
});
