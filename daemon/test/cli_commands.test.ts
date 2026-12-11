import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Config } from "../src/config";
import { formatHelp, parseCliArgs, runCli, runDoctor } from "../src/cli";
import { parseSetupTarget, setup, type SetupOpts } from "../src/setup";

const dummyCfg = (home: string): Config => ({ home, port: 17988, token: "test-tok" } as Config);

describe("First-class Hasat CLI commands (H_4, H_5, H_10)", () => {
  it("parses positional arguments and flags cleanly", () => {
    const p = parseCliArgs(["read", "https://example.test/doc", "--format", "json", "--max-chars=8000", "--section", "API", "--no-browser", "--persist"]);
    expect(p.cmd).toBe("read");
    expect(p.positionals).toEqual(["https://example.test/doc"]);
    expect(p.flags).toEqual({ format: "json", "max-chars": "8000", section: "API", "no-browser": true, persist: true });
  });

  it("prints crisp --help to stdout and exits 0", async () => {
    const out: string[] = [];
    const code = await runCli(["--help"], { stdout: (s) => out.push(s), stderr: () => {} });
    expect(code).toBe(0);
    expect(out.join("\n")).toBe(formatHelp());
    expect(out.join("\n")).toContain("read <url>");
    expect(out.join("\n")).toContain("doctor");
  });

  it("read outputs clean Markdown directly to stdout (no forced disk write) and supports lossless cursor/section chunking", async () => {
    const largeDoc =
      "# Guide\n\nIntro overview.\n\n" +
      Array.from({ length: 20 }, (_, i) => `## Chapter ${i + 1}\n\n` + `Content for chapter ${i + 1}. `.repeat(80) + "\n\n").join("");

    const out1: string[] = [];
    const writes: string[] = [];
    const fastRead = async (url: string) => ({ status: "ok" as const, url, markdown: largeDoc });

    // Section query
    const cSec = await runCli(["read", "https://example.test/guide", "--section", "Chapter 5", "--format", "md"], {
      cfg: dummyCfg("/tmp/hasat-cli-test"),
      fastRead,
      stdout: (s) => out1.push(s),
      writeOut: (p) => writes.push(p),
    });
    expect(cSec).toBe(0);
    expect(writes).toEqual([]); // zero disk writes when --out is omitted
    expect(out1.join("\n")).toContain("## Chapter 5");
    expect(out1.join("\n")).not.toContain("## Chapter 6");

    // Lossless JSON chunk pagination over full doc
    let rebuilt = "";
    let cursor: number | null = 0;
    while (cursor !== null) {
      const buf: string[] = [];
      const code = await runCli(
        ["read", "https://example.test/guide", "--format", "json", "--max-chars", "10000", "--cursor", String(cursor)],
        { cfg: dummyCfg("/tmp/hasat-cli-test"), fastRead, stdout: (s) => buf.push(s) },
      );
      expect(code).toBe(0);
      const parsed = JSON.parse(buf.join("\n"));
      expect(parsed.ephemeral).toBe(true);
      rebuilt += parsed.content;
      cursor = parsed.next_cursor;
    }
    expect(rebuilt).toBe(largeDoc);
  });

  it("fetch reads JSON directly over HTTP without launching a browser or daemon", async () => {
    const srv = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ items: [{ id: 1, name: "alpha" }, { id: 2, name: "beta" }] }));
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as AddressInfo).port;

    const out: string[] = [];
    const code = await runCli(["fetch", `http://127.0.0.1:${port}/data.json`], {
      cfg: dummyCfg("/tmp/hasat-cli-fetch"),
      stdout: (s) => out.push(s),
      stderr: () => {},
    });
    await new Promise((r) => srv.close(r));

    expect(code).toBe(0);
    const parsed = JSON.parse(out.join("\n"));
    expect(parsed.status).toBe("ok");
    expect(parsed.data.items).toHaveLength(2);
    expect(parsed.ephemeral).toBe(true);
  });

  it("read --persist, list, api, and sitemap forward flags cleanly to daemon API and support --out", async () => {
    const calls: { tool: string; args: Record<string, unknown> }[] = [];
    const callDaemon = async (tool: string, args: Record<string, unknown>) => {
      calls.push({ tool, args });
      return { ok: true, tool, count: 3 };
    };
    const written: Record<string, string> = {};
    const deps = {
      cfg: dummyCfg("/tmp/hasat-cli-daemon"),
      callDaemon,
      stdout: () => {},
      stderr: () => {},
      writeOut: (p: string, c: string) => void (written[p] = c),
    };

    expect(await runCli(["read", "https://a.test/p", "--persist", "--section", "Intro"], deps)).toBe(0);
    expect(await runCli(["list", "https://a.test/items", "--max-pages", "3", "--max-items", "15", "--where", "price < 50", "--columns", "title,price"], deps)).toBe(0);
    expect(await runCli(["api", "https://a.test/app", "--detail", "--endpoint", "/v1/items"], deps)).toBe(0);
    expect(await runCli(["sitemap", "https://a.test/", "--pattern", "/docs/", "--max", "250", "--out", "/tmp/urls.json"], deps)).toBe(0);

    expect(calls).toEqual([
      { tool: "read", args: { url: "https://a.test/p", intent: "auto", format: "md", section: "Intro", max_chars: 20_000, persist: true } },
      { tool: "scrape", args: { mode: "list", url: "https://a.test/items", pagination: { method: "auto", max_pages: 3 }, max_items: 15, where: "price < 50", columns: ["title", "price"] } },
      { tool: "capture_api", args: { url: "https://a.test/app", detail: true, endpoint: "/v1/items" } },
      { tool: "discover_urls", args: { url: "https://a.test/", source: "sitemap", pattern: "/docs/", max: 250 } },
    ]);
    expect(JSON.parse(written["/tmp/urls.json"])).toEqual({ ok: true, tool: "discover_urls", count: 3 });
  });

  it("doctor checks Node, env isolation, Chromium, and harnesses with zero side effects", async () => {
    const out: string[] = [];
    const cfg = dummyCfg("/tmp/isolated-hasat-home");
    const code = await runCli(["doctor", "--json"], {
      cfg,
      envMap: { HASAT_HOME: "/tmp/isolated-hasat-home", HASAT_PORT: "17988" },
      probeCmd: (cmd) => ({ missing: cmd === "codex", status: cmd === "codex" ? null : 0 }),
      stdout: (s) => out.push(s),
    });
    expect(code).toBe(0);
    const report = JSON.parse(out.join("\n"));
    expect(report.ok).toBe(true);
    expect(report.node.ok).toBe(true);
    expect(report.env.isolated).toBe(true);
    expect(report.harnesses.claude).toBe(true);
    expect(report.harnesses.codex).toBe(false);

    const direct = runDoctor(cfg, { probeCmd: () => ({ missing: true, status: null }), envMap: {} });
    expect(direct.env.isolated).toBe(false);
  });

  it("D5-01/02/03 & RT-10: doctor checks real Chromium executable & agy in PATH without side effects, and read exits non-zero on browser_unavailable", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "hasat-doctor-d5-"));
    try {
      const emptyPw = join(tmp, "empty-pw");
      const fakeBin = join(tmp, "bin");
      mkdirSync(emptyPw, { recursive: true });
      mkdirSync(fakeBin, { recursive: true });
      writeFileSync(join(fakeBin, "agy"), "#!/bin/sh\necho 1.0.0\n", { mode: 0o755 });

      const cfg = dummyCfg(join(tmp, "home"));
      // Empty PLAYWRIGHT_BROWSERS_PATH MUST report chromium.available = false; agy detected via PATH
      const rEmpty = runDoctor(cfg, {
        homeDir: tmp,
        envMap: { PLAYWRIGHT_BROWSERS_PATH: emptyPw, PATH: fakeBin },
      });
      expect(rEmpty.chromium.available).toBe(false);
      expect(rEmpty.harnesses.agy).toBe(true);
      expect(rEmpty.harnesses.codex).toBe(false);
      expect(existsSync(join(tmp, ".codex"))).toBe(false); // zero side-effect!

      // When a real Playwright Chromium executable exists, chromium.available = true
      const chromeDir = join(emptyPw, "chromium-1200", "chrome-linux");
      mkdirSync(chromeDir, { recursive: true });
      writeFileSync(join(chromeDir, "chrome"), "#!/bin/sh\n", { mode: 0o755 });
      const rFound = runDoctor(cfg, {
        homeDir: tmp,
        envMap: { PLAYWRIGHT_BROWSERS_PATH: emptyPw, PATH: fakeBin },
      });
      expect(rFound.chromium.available).toBe(true);

      // CLI `hasat read <spa>` MUST exit non-zero (1) when daemon reports browser_unavailable!
      const outErr: string[] = [];
      const exitCode = await runCli(["read", "https://spa.example.test/"], {
        cfg,
        fastRead: async (url) => ({ status: "empty", url, needs_browser: true }),
        callDaemon: async () => ({ status: "error", _reason: "browser_unavailable", _error: "Chromium missing" }),
        stdout: (s) => outErr.push(s),
        stderr: () => {},
      });
      expect(exitCode).toBe(1);
      expect(outErr.join("\n")).toContain("browser_unavailable");

      // CLI `hasat read` wraps untrusted content with <hasat_untrusted_content> by default and tags content_trust in JSON
      const outMd: string[] = [];
      const mdCode = await runCli(["read", "https://example.test/doc", "--format", "md"], {
        cfg,
        fastRead: async (url) => ({ status: "ok", url, content_type: "text/html", markdown: "# Hello\n\nWorld" }),
        stdout: (s) => outMd.push(s),
      });
      expect(mdCode).toBe(0);
      expect(outMd.join("\n")).toContain('<hasat_untrusted_content url="https://example.test/doc"');
      expect(outMd.join("\n")).toContain("</hasat_untrusted_content>");

      const outJson: string[] = [];
      const jsonCode = await runCli(["read", "https://example.test/doc", "--format", "json"], {
        cfg,
        fastRead: async (url) => ({ status: "partial", url, truncated: true, _warning: "byte cap", markdown: "# Partial" }),
        stdout: (s) => outJson.push(s),
      });
      expect(jsonCode).toBe(0);
      const parsedJson = JSON.parse(outJson.join("\n"));
      expect(parsedJson.status).toBe("partial");
      expect(parsedJson.truncated).toBe(true);
      expect(parsedJson._warning).toBe("byte cap");
      expect(parsedJson.content_trust).toBe("untrusted_web");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("Multi-harness setup (--target claude|codex|agy|all, --dry-run)", () => {
  function makeWorld() {
    const root = mkdtempSync(join(tmpdir(), "hasat-multi-setup-"));
    const repo = join(root, "repo");
    const homeDir = join(root, "home");
    mkdirSync(join(repo, "skill", "references"), { recursive: true });
    writeFileSync(join(repo, "skill", "SKILL.md"), "---\nname: hasat\n---\ncompact skill\n");
    writeFileSync(join(repo, "skill", "references", "modes.md"), "# Modes\n");
    mkdirSync(join(homeDir, ".hasat"), { recursive: true });
    const ran: string[][] = [];
    const opts: SetupOpts = {
      repo,
      homeDir,
      hasatHome: join(homeDir, ".hasat"),
      nodePath: "/opt/node/bin/node",
      cliPath: join(repo, "daemon", "dist", "cli.mjs"),
      env: {},
      run: (cmd, args) => {
        ran.push([cmd, ...args]);
        return { missing: false, status: 0 };
      },
      installNative: () => ["/tmp/native-host"],
      now: () => new Date("2026-12-09T10:00:00Z"),
    };
    return { root, repo, homeDir, ran, opts };
  }

  it("validates --target values cleanly", () => {
    expect(parseSetupTarget(undefined)).toBe("claude");
    expect(parseSetupTarget("codex")).toBe("codex");
    expect(parseSetupTarget("agy")).toBe("agy");
    expect(parseSetupTarget("all")).toBe("all");
    expect(() => parseSetupTarget("unknown")).toThrow(/unknown --target/);
  });

  it("supports --target all with --dry-run touching zero files and running zero external commands", async () => {
    const w = makeWorld();
    try {
      const res = await setup({ ...w.opts, target: "all", dryRun: true });
      expect(res.ok).toBe(true);
      expect(w.ran).toEqual([]);
      expect(existsSync(join(w.homeDir, ".claude", "skills", "hasat"))).toBe(false);
      expect(existsSync(join(w.homeDir, ".codex", "skills", "hasat"))).toBe(false);
      expect(existsSync(join(w.homeDir, ".agents", "skills", "hasat"))).toBe(false);
      const text = res.lines.join("\n");
      expect(text).toContain("[dry-run] MCP: would run: claude");
      expect(text).toContain("[dry-run] MCP (codex): would run: codex");
      expect(text).toContain("[dry-run] MCP (agy):");
    } finally {
      rmSync(w.root, { recursive: true, force: true });
    }
  });

  it("installs progressive skill + references to codex and agy when --target all is executed in isolated temp home", async () => {
    const w = makeWorld();
    try {
      const res = await setup({ ...w.opts, target: "all" });
      expect(res.ok).toBe(true);
      expect(w.ran.some((r) => r[0] === "claude" && r[2] === "add")).toBe(true);
      expect(w.ran.some((r) => r[0] === "codex" && r[2] === "add")).toBe(true);
      for (const dir of [
        join(w.homeDir, ".claude", "skills", "hasat"),
        join(w.homeDir, ".codex", "skills", "hasat"),
        join(w.homeDir, ".agents", "skills", "hasat"),
      ]) {
        expect(readFileSync(join(dir, "SKILL.md"), "utf8")).toContain("compact skill");
        expect(existsSync(join(dir, "references", "modes.md"))).toBe(true);
      }
    } finally {
      rmSync(w.root, { recursive: true, force: true });
    }
  });
});
