import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readPage } from "../src/api";
import { createDirectBrowser, type DirectBrowser } from "../src/direct_browser";
import { FastEngine } from "../src/fast_engine";
import { openStore, type Store } from "../src/store";

const EXTENSION_DIR = fileURLToPath(new URL("../../extension/dist", import.meta.url));

describe("readPage pre_actions via DirectBrowser + content.js", () => {
  let server: Server;
  let base: string;
  let dir: string;
  let store: Store;
  let fastEngine: FastEngine;
  let directBrowser: DirectBrowser;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "hasat-preactions-"));
    store = openStore(join(dir, "db.sqlite"));
    fastEngine = new FastEngine();
    directBrowser = createDirectBrowser({
      cfg: { extensionDir: EXTENSION_DIR } as any,
      robotsCheck: () => Promise.resolve({ allowed: true }),
    });

    server = createServer((req, res) => {
      if (req.url === "/robots.txt") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("User-agent: *\nAllow: /\n");
        return;
      }
      if (req.url === "/accordion") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><html><head><title>Accordion Demo</title></head><body><main>
          <h1>Product Specifications</h1>
          <p>This product page contains a concise overview of the device architecture, display panel, thermal engineering, connectivity options, wireless radios, audio transducers, chassis materials, and warranty coverage. Expand the technical specifications section below to inspect the detailed battery capacity, fast charging wattage, and ingress protection rating verified in independent laboratory testing across standard ambient temperature ranges.</p>
          <p>Additional overview details include dual-band Wi-Fi 7 support, Bluetooth 5.4 low-energy audio, USB-C 3.2 Gen 2 display output, calibrated OLED panel brightness, stereo speakers with spatial tuning, and recycled aluminum enclosure construction designed for long-term durability and repairability.</p>
          <button id="expand-specs" type="button">Show Specs</button>
          <button id="danger-logout" type="button">Sign out</button>
          <div id="specs-panel"></div>
          <div id="logout-panel"></div>
          <script>
            document.getElementById("expand-specs").addEventListener("click", () => {
              document.getElementById("specs-panel").innerHTML =
                "<h2>Technical Details</h2><p>Battery capacity is 5400 mAh with 65W fast charging and IP68 water resistance rating.</p>";
            });
            document.getElementById("danger-logout").addEventListener("click", () => {
              document.getElementById("logout-panel").textContent = "LOGOUT_EXECUTED_SHOULD_NEVER_HAPPEN";
            });
          </script>
        </main></body></html>`);
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };
    base = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await directBrowser.close().catch(() => {});
    fastEngine.close();
    store.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });

  it("executes safe click + wait_for pre_actions and refuses destructive Sign out clicks", async () => {
    const out = await readPage(
      {
        store,
        fastEngine,
        directBrowser,
        hub: {} as any,
        cfg: { extensionDir: EXTENSION_DIR } as any,
        headless: {} as any,
      } as any,
      {
        url: `${base}/accordion`,
        pre_actions: [
          { kind: "click", css: "#expand-specs" },
          { kind: "wait_for", css: "#specs-panel h2", timeoutMs: 2000 },
          { kind: "click", css: "#danger-logout" },
        ],
        respect_robots: false,
        robots_reason: "local test server",
      },
    );

    expect(out.status).toBe("ok");
    const content = String(out.content ?? "");
    expect(content).toContain("5400 mAh");
    expect(content).not.toContain("LOGOUT_EXECUTED_SHOULD_NEVER_HAPPEN");
    const report = out.pre_actions as { executed: number; skipped: { index: number; kind: string; reason: string }[] };
    expect(report).toBeDefined();
    expect(report.executed).toBe(2);
    expect(report.skipped).toEqual([{ index: 2, kind: "click", reason: "destructive_refused" }]);
  });
});
