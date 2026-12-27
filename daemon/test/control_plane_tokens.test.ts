import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import type { Config } from "../src/config";
import { formatHelp } from "../src/cli";
import { buildServer, getHelpText } from "../src/mcp";
import { scrape, type Deps } from "../src/api";
import { HELP_TOPICS, readArgs } from "../src/schemas";
import { openStore } from "../src/store";
import type { Hub, RunEvent } from "../src/hub";

const REPO = process.cwd();
const VENV_PY = join(REPO, ".edd", "baselines", ".venv", "bin", "python");
const TOKEN_PY = join(REPO, ".edd", "baselines", "token_count.py");

function countO200k(items: Record<string, string>): {
  exact: boolean;
  results: Record<string, { o200k_base: number; cl100k_base: number; bytes: number }>;
} {
  if (existsSync(VENV_PY) && existsSync(TOKEN_PY)) {
    const res = spawnSync(VENV_PY, [TOKEN_PY], {
      input: JSON.stringify({ items }),
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
    });
    if (res.status === 0) return { exact: true, results: JSON.parse(res.stdout).results };
  }
  return {
    exact: false,
    results: Object.fromEntries(
      Object.entries(items).map(([k, v]) => [
        k,
        { o200k_base: Math.ceil(v.length / 3.5), cl100k_base: Math.ceil(v.length / 3.5), bytes: Buffer.byteLength(v) },
      ]),
    ),
  };
}

async function listSurface(opts: Parameters<typeof buildServer>[1] = {}) {
  const server = buildServer({ port: 1, token: "t", home: "/tmp" } as Config, opts);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "tok-test", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const { tools } = await client.listTools();
  const instructions = client.getInstructions() ?? "";
  await client.close();
  return { tools, instructions };
}

describe("Codex-compliant compact control plane & progressive disclosure (H_4, H_10)", () => {
  it("keeps idle MCP tools/list + INSTRUCTIONS <= 3,500 o200k tokens, SKILL.md <= 1,500, combined <= 5,000, and --help < 350", async () => {
    const { tools, instructions } = await listSurface();
    const skillMd = readFileSync(join(REPO, "skill", "SKILL.md"), "utf8");
    const helpText = formatHelp();

    const { exact, results: tok } = countO200k({
      tools_json: JSON.stringify(tools),
      instructions,
      skill_md: skillMd,
      cli_help: helpText,
    });

    const idleMcp = tok.tools_json.o200k_base + tok.instructions.o200k_base;
    const idleBytes = tok.tools_json.bytes + tok.instructions.bytes;
    const skillTok = tok.skill_md.o200k_base;
    const combined = idleMcp + skillTok;

    expect(idleMcp, `idle MCP o200k=${idleMcp} (exact=${exact})`).toBeLessThanOrEqual(exact ? 2_650 : 3_500);
    expect(idleBytes, `idle MCP bytes=${idleBytes}`).toBeLessThanOrEqual(11_000);
    expect(skillTok, `SKILL.md o200k=${skillTok}`).toBeLessThanOrEqual(1_500);
    expect(combined, `combined idle MCP + SKILL.md o200k=${combined}`).toBeLessThanOrEqual(5_000);
    expect(tok.cli_help.o200k_base, `hasat --help o200k=${tok.cli_help.o200k_base}`).toBeLessThan(350);

    // Every legacy tool + new read & hasat_help remain accessible
    const names = new Set(tools.map((t) => t.name));
    for (const required of [
      "read",
      "hasat_help",
      "detect_lists",
      "scrape",
      "get_run",
      "list_runs",
      "cancel_run",
      "export_run",
      "save_recipe",
      "list_recipes",
      "get_recipe",
      "delete_recipe",
      "import_recipe",
      "run_recipe",
      "diff_runs",
      "capture_api",
      "discover_urls",
    ]) {
      expect(names.has(required), `missing tool ${required}`).toBe(true);
    }
  });

  it("supports verboseSchemas ablation mode for controlled baseline comparison", async () => {
    const compact = await listSurface({ verboseSchemas: false });
    const verbose = await listSurface({ verboseSchemas: true });
    const { results: tok } = countO200k({
      compact: JSON.stringify(compact.tools),
      verbose: JSON.stringify(verbose.tools),
    });
    expect(tok.verbose.o200k_base).toBeGreaterThan(tok.compact.o200k_base * 2.5);
  });

  it("hasat_help serves all topics locally without requiring a running daemon", async () => {
    const server = buildServer({ port: 1, token: "t", home: "/tmp" } as Config, {});
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "help-test", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);

    for (const topic of HELP_TOPICS) {
      const r = await client.callTool({ name: "hasat_help", arguments: { topic } });
      expect(r.isError).toBeFalsy();
      const text = (r.content as { text: string }[])[0].text;
      expect(text.length).toBeGreaterThan(80);
      expect(text).toBe(getHelpText(topic));
    }
    await client.close();
  });

  it("appends a concise hasat_help topic pointer on HTTP 400 validation errors to prevent retry loops (H_4 Counterexample #1)", async () => {
    const s = createServer((req, res) => {
      req.resume();
      if (req.url === "/health" || req.url === "/api/mcp_hello" || req.url === "/api/mcp_bye") {
        return void res.end(JSON.stringify({ ok: true, name: "hasat", boot: "b1" }));
      }
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "join recipes need base {recipeId}" }));
    });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    const server = buildServer({ port: (s.address() as AddressInfo).port, token: "t", home: "/tmp" } as Config, {});
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "err-test", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);

    const r = await client.callTool({ name: "save_recipe", arguments: { name: "bad", mode: "join" } });
    expect(r.isError).toBe(true);
    const msg = (r.content as { text: string }[])[0].text;
    expect(msg).toContain("join recipes need base {recipeId}");
    expect(msg).toContain('hasat_help {topic: "recipes"}');

    await client.close();
    await new Promise((r) => s.close(r));
  });

  it("read tool enforces safe bounded preview limits (H_10 Counterexample #2) and supports use override (Counterexample #1)", () => {
    expect(readArgs.safeParse({ url: "https://example.test/docs", section: "Auth", cursor: 0, max_items: 20, max_pages: 2, persist: false }).success).toBe(true);
    expect(readArgs.safeParse({ url: "https://example.test/list", use: { item: "li.product", candidate: 1 } }).success).toBe(true);
    // Rejects unbounded list previews > 50 items or > 5 pages
    expect(readArgs.safeParse({ url: "https://example.test/list", max_items: 500 }).success).toBe(false);
    expect(readArgs.safeParse({ url: "https://example.test/list", max_pages: 50 }).success).toBe(false);
    // Rejects non-http(s) URLs
    expect(readArgs.safeParse({ url: "file:///etc/passwd" }).success).toBe(false);
  });

  it("ships modular on-demand reference docs under skill/references/", () => {
    for (const ref of ["modes.md", "recipes-and-sinks.md", "api-and-joins.md", "troubleshooting.md"]) {
      const p = join(REPO, "skill", "references", ref);
      expect(existsSync(p), `missing ${p}`).toBe(true);
      expect(readFileSync(p, "utf8").length).toBeGreaterThan(1000);
    }
  });

  it("keeps single-document scrape(mode='text') useful content ratio >= 0.80 on static docs and >= 0.90 on >100KB chunked docs (H_5 v2)", async () => {
    const makeDeps = (events: RunEvent[]): Deps => {
      const store = openStore(":memory:");
      const hub = {
        run: (_conn: unknown, _runId: string, _job: unknown, on: (e: RunEvent) => void) => {
          queueMicrotask(() => {
            for (const ev of events) on(ev);
          });
        },
        pick: () => undefined,
        list: () => [],
      } as unknown as Hub;
      return {
        cfg: { port: 1, token: "t", home: "/tmp", extensionDir: "/tmp" } as Config,
        store,
        hub,
        instance: async () => ({ id: "h", kind: "headless", sock: {} as never, runs: new Set(), queue: [] }),
      };
    };

    const staticMd = [
      "# Deterministic Extraction Pipeline Guide",
      "",
      "Anchor: `S1_STATIC_DOC_ANCHOR_101`. This guide explains how coding agents fetch static technical documentation with minimal token overhead.",
      "",
      "## Core Stages",
      "",
      "1. Inspect content-type and negotiate `text/markdown` when supported.",
      "2. Strip boilerplate navigation, cookie banners, and duplicate footers.",
      "3. Preserve headings, code blocks, links, and tables intact.",
      "",
      "```python",
      'def extract(url: str) -> dict:',
      '    return {"url": url, "status": "ok", "anchor": "S1_STATIC_DOC_CODE_102"}',
      "```",
      "",
      "| Stage | Budget (ms) | Output |",
      "| --- | --- | --- |",
      "| Fetch | 45 | UTF-8 stream |",
      "| Normalize | 12 | CommonMark |",
    ].join("\n");

    const largeMd = Array.from(
      { length: 30 },
      (_, i) =>
        `## ${i + 1}. Subsystem ${String(i + 1).padStart(2, "0")}\n\n` +
        `Stage ${i + 1} enforces strict bounded-memory ingestion with checksum verification and canonical CommonMark output.\n\n` +
        "```typescript\nexport function stage" + i + "() { return true; }\n```\n\n" +
        Array.from({ length: 12 }, (_, j) => `- Invariant INV-${i}-${j}: preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity.`).join("\n"),
    ).join("\n\n");

    const dStatic = makeDeps([
      {
        type: "rows",
        startIdx: 0,
        rows: [
          {
            _url: "http://127.0.0.1:18901/s1/static-doc",
            title: "Deterministic Extraction Pipeline Guide",
            description: "Guide",
            text: staticMd,
            word_count: 85,
            _status: "ok",
            _http_status: 200,
            _final_url: "http://127.0.0.1:18901/s1/static-doc",
            _fetched_at: "2026-12-09T00:00:00.000Z",
          },
        ],
      },
      { type: "done", status: "completed" },
    ]);
    const rStatic = await scrape(dStatic, { mode: "text", urls: ["http://127.0.0.1:18901/s1/static-doc"] });
    const staticRaw = JSON.stringify(rStatic);
    const staticText = String(rStatic.rows[0].text ?? "");

    const dLarge = makeDeps([
      {
        type: "rows",
        startIdx: 0,
        rows: [
          {
            _url: "http://127.0.0.1:18901/s1/large-tech-doc",
            title: "Large Doc",
            text: largeMd,
            word_count: 8000,
            _status: "ok",
            _http_status: 200,
            _final_url: "http://127.0.0.1:18901/s1/large-tech-doc",
            _fetched_at: "2026-12-09T00:00:00.000Z",
          },
        ],
      },
      { type: "done", status: "completed" },
    ]);
    const rLarge = await scrape(dLarge, { mode: "text", urls: ["http://127.0.0.1:18901/s1/large-tech-doc"] });
    const largeRaw = JSON.stringify(rLarge);
    const largeText = String(rLarge.rows[0].text ?? "");

    expect(rLarge.truncated).toBe(true);
    expect(rLarge.run_id).toBeTruthy();
    expect(rLarge.rows[0]._status).toBe("partial");
    expect((rLarge as { next_cursor?: number | null }).next_cursor).toBeGreaterThan(15_000);
    expect((rLarge as { total_chars?: number }).total_chars).toBe(largeMd.length);

    const { results: tok } = countO200k({ staticRaw, staticText, largeRaw, largeText });
    const staticRatio = tok.staticText.o200k_base / tok.staticRaw.o200k_base;
    const largeRatio = tok.largeText.o200k_base / tok.largeRaw.o200k_base;
    expect(staticRatio, `S1_static ratio=${staticRatio.toFixed(4)} (${tok.staticText.o200k_base}/${tok.staticRaw.o200k_base})`).toBeGreaterThanOrEqual(0.8);
    expect(largeRatio, `S1_large ratio=${largeRatio.toFixed(4)} (${tok.largeText.o200k_base}/${tok.largeRaw.o200k_base})`).toBeGreaterThanOrEqual(0.9);
    dStatic.store.close();
    dLarge.store.close();
  });
});
