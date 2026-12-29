import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PAGE_TOOLS, TOOLS } from "../src/api";
import { loadFileConfig, saveSinkConfig } from "../src/config";
import { testSink } from "../src/sinks";

const dirs: string[] = [];
const mkHome = () => {
  const d = mkdtempSync(join(tmpdir(), "hasat-sink-wiz-"));
  dirs.push(d);
  return d;
};

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("Phase 6 WP3: Sink Config Wizard & SSRF-safe test_sink", () => {
  it("saveSinkConfig writes 0600 config.json and preserves existing entries", () => {
    const home = mkHome();
    saveSinkConfig(home, "exports_csv", { type: "csv" });
    saveSinkConfig(home, "alerts", { type: "webhook", url: "https://hooks.example.com/hasat", secret: "top-secret-123" });

    const loaded = loadFileConfig(home);
    expect(Object.keys(loaded.sinks ?? {}).sort()).toEqual(["alerts", "exports_csv"]);
    expect(loaded.sinks?.alerts).toEqual({ type: "webhook", url: "https://hooks.example.com/hasat", secret: "top-secret-123" });
    const mode = statSync(join(home, "config.json")).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it("testSink blocks SSRF private/loopback/metadata webhook targets by default", async () => {
    for (const url of [
      "http://127.0.0.1:7878/api/read",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.5/internal",
      "http://[::1]:8080/hook",
    ]) {
      const res = await testSink({ type: "webhook", url });
      expect(res.ok).toBe(false);
      expect(res.detail).toMatch(/private|blocked|SSRF/i);
    }
  });

  it("testSink validates local file sinks, sheets JSON key, and signed webhook delivery", async () => {
    const home = mkHome();
    const exportsDir = join(home, "exports");

    const csvRes = await testSink({ type: "csv" }, { exportsDir });
    expect(csvRes.ok).toBe(true);

    // Sheets: missing file fails, valid JSON key succeeds
    const badSheets = await testSink({ type: "sheets", serviceAccountFile: join(home, "missing.json"), spreadsheetId: "1234567890abcdef", sheet: "Sheet1" });
    expect(badSheets.ok).toBe(false);

    const keyFile = join(home, "sa.json");
    writeFileSync(keyFile, JSON.stringify({ client_email: "bot@proj.iam.gserviceaccount.com", private_key: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n" }));
    const okSheets = await testSink({ type: "sheets", serviceAccountFile: keyFile, spreadsheetId: "1234567890abcdef", sheet: "Sheet1" });
    expect(okSheets.ok).toBe(true);

    // Webhook with HMAC signature against local test server (allowPrivate: true in test only)
    let gotSig = "";
    let gotTs = "";
    const server = createServer((req, res) => {
      gotSig = String(req.headers["x-hasat-signature"] ?? "");
      gotTs = String(req.headers["x-hasat-timestamp"] ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"received":true}');
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    try {
      const { port } = server.address() as AddressInfo;
      const hookRes = await testSink({ type: "webhook", url: `http://127.0.0.1:${port}/hook`, secret: "s3cr3t" }, { allowPrivate: true });
      expect(hookRes.ok).toBe(true);
      expect(hookRes.status).toBe(200);
      expect(gotTs).toMatch(/^\d+$/);
      expect(gotSig).toMatch(/^sha256=[a-f0-9]{64}$/);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("exposes save_sink and test_sink only on PAGE_TOOLS (not MCP TOOLS)", () => {
    expect(Object.hasOwn(PAGE_TOOLS, "save_sink")).toBe(true);
    expect(Object.hasOwn(PAGE_TOOLS, "test_sink")).toBe(true);
    expect(Object.hasOwn(TOOLS, "save_sink")).toBe(false);
    expect(Object.hasOwn(TOOLS, "test_sink")).toBe(false);
  });
});
