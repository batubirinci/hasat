#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { accessSync, constants as fsConstants, existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DAEMON_CALL_TIMEOUT_MS } from "@hasat/shared";
import { chunkDocument, DOC_DEFAULT_MAX_CHARS } from "./budget";
import { env, loadConfig, type Config } from "./config";
import { startDaemon } from "./daemon";
import { FastEngine, wrapUntrustedContent } from "./fast_engine";
import { ensureDaemon, runMcp } from "./mcp";
import { installNative, removeLegacyNative, runNativeHost, stableNodePath, uninstallNative } from "./native";
import { parseSetupTarget, registrationEnv, setup } from "./setup";
import { pathTree, sitemapUrls } from "./sitemap";

/** Crisp help text kept strictly < 350 o200k tokens for minimal CLI discovery cost (H_4). */
export const HELP_TEXT = `hasat — fast local web reader & scraper

Usage: hasat <command> [args] [flags]

Commands:
  read <url>       Read doc/PDF/JSON/page to stdout (ephemeral; chunked)
  fetch <url>      Fetch structured JSON/CSV/XML/MD/PDF directly
  list <url>       Extract repeating list items (bounded preview)
  api <url>        Inspect SPA XHR/fetch JSON & embedded data
  sitemap <url>    Discover site URLs (.xml and .xml.gz)
  doctor           Check Node, Chromium, env and harness readiness
  setup            Register MCP, skill & native host (--target claude|codex|agy|all)
  daemon | mcp | stop | token | install-native | uninstall-native

Flags:
  --format md|json|text   --section <q>    --cursor <n>     --max-chars <n>
  --max-items <n>         --max-pages <n>  --where <expr>   --columns <a,b>
  --items-path <p>        --filter <expr>  --detail         --endpoint <pat>
  --pattern <re>          --max <n>        --persist        --no-browser
  --page-cursor <n>       --no-ocr         --out <file>     --target <name>
  --dry-run               --json`;

export function formatHelp(): string {
  return HELP_TEXT;
}

export type ParsedArgs = {
  cmd: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
};

const BOOL_FLAGS = new Set(["persist", "no-browser", "no-ocr", "detail", "dry-run", "json", "help", "h"]);

export function parseCliArgs(argv: string[]): ParsedArgs {
  const cmd = argv[0] ?? "";
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 1; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === "--help" || tok === "-h") {
      flags.help = true;
      continue;
    }
    if (tok.startsWith("--")) {
      const eq = tok.indexOf("=");
      if (eq !== -1) {
        flags[tok.slice(2, eq)] = tok.slice(eq + 1);
      } else {
        const key = tok.slice(2);
        if (BOOL_FLAGS.has(key)) {
          flags[key] = true;
        } else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
          flags[key] = argv[++i];
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(tok);
    }
  }
  return { cmd, positionals, flags };
}

const numFlag = (flags: Record<string, string | boolean>, k: string): number | undefined => {
  const v = flags[k];
  if (v === undefined || typeof v === "boolean") return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`invalid --${k}: ${v}`);
  return Math.floor(n);
};

const strFlag = (flags: Record<string, string | boolean>, k: string): string | undefined => {
  const v = flags[k];
  return typeof v === "string" ? v : undefined;
};

export type FastReadResult = {
  status: "ok" | "partial" | "empty" | "blocked" | "error";
  url: string;
  final_url?: string;
  content_type?: string;
  title?: string;
  markdown?: string;
  text?: string;
  data?: unknown;
  needs_browser?: boolean;
  truncated?: boolean;
  pdf_pages?: number;
  pdf_page_range?: [number, number] | null;
  next_page_cursor?: number | null;
  ocr_used?: boolean;
  ocr_backend?: string;
  office_format?: string;
  _warning?: string;
  _reason?: string;
  _next?: string;
  run_id?: string;
};

export type ProbeResult = { missing: boolean; status: number | null; stdout?: string; stderr?: string };

export type CliDeps = {
  cfg?: Config;
  stdout?: (s: string) => void;
  stderr?: (s: string) => void;
  /** Optional direct fast-engine hook (Wave 2 connects eng-core's fast_engine.ts for sub-50ms reads). */
  fastRead?: (
    url: string,
    opts: { format?: "md" | "json" | "text"; noBrowser?: boolean; itemsPath?: string; filter?: string; pageCursor?: number; ocr?: boolean },
  ) => Promise<FastReadResult>;
  /** Optional daemon API caller (defaults to ensureDaemon + HTTP POST /api/<tool>). */
  callDaemon?: (tool: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  /** Command runner for doctor/setup checks. */
  probeCmd?: (cmd: string, args: string[]) => ProbeResult;
  /** File writer for --out. */
  writeOut?: (path: string, content: string) => void;
  /** Current environment for doctor checks. */
  envMap?: NodeJS.ProcessEnv;
};

function defaultProbe(cmd: string, args: string[]): ProbeResult {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  return {
    missing: (r.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT",
    status: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
  };
}

function postDaemon(cfg: Config, tool: string, body: string, timeoutMs = DAEMON_CALL_TIMEOUT_MS): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port: cfg.port,
        path: `/api/${tool}`,
        method: "POST",
        headers: {
          authorization: `Bearer ${cfg.token}`,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", reject);
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`daemon timed out after ${Math.round(timeoutMs / 1000)} s`)));
    req.on("error", reject);
    req.end(body);
  });
}

async function defaultCallDaemon(cfg: Config, tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  await ensureDaemon(cfg);
  const r = await postDaemon(cfg, tool, JSON.stringify(args));
  const parsed = JSON.parse(r.text || "{}") as Record<string, unknown>;
  if (r.status < 200 || r.status >= 300) {
    throw new Error(typeof parsed.error === "string" ? parsed.error : `HTTP ${r.status}`);
  }
  return parsed;
}

/** Direct zero-daemon, zero-Chromium read powered by Track A FastEngine (H_1, H_3, H_6, H_7, H_8, H_9). */
async function directFastEngineRead(
  cfg: Config,
  url: string,
  opts: { format: "md" | "json" | "text"; noBrowser: boolean; mode: "read" | "json"; pageCursor?: number; ocr?: boolean },
): Promise<FastReadResult> {
  const parsedUrl = new URL(url);
  if (!/^https?:$/.test(parsedUrl.protocol)) throw new Error("must be an http(s) URL");
  const dbPath = existsSync(cfg.home) ? join(cfg.home, "robots-cache.db") : undefined;
  const engine = new FastEngine({ robots: dbPath ? { dbPath } : undefined });
  try {
    const res = await engine.read(url, {
      mode: opts.mode,
      noBrowser: opts.noBrowser,
      respectRobots: true,
      ...(opts.pageCursor !== undefined ? { pageCursor: opts.pageCursor } : {}),
      ...(opts.ocr !== undefined ? { ocr: opts.ocr } : {}),
    });
    if (res.needsBrowser) {
      return {
        status: "empty",
        url,
        final_url: res.finalUrl,
        content_type: res.contentType,
        needs_browser: true,
        _reason: res.reason ?? "empty",
        _next: res.next,
      };
    }
    if (
      res.status === "blocked" ||
      res.status === "robots_disallowed" ||
      res.status === "http_error" ||
      res.status === "unsupported_format" ||
      res.status === "error"
    ) {
      return {
        status: res.status === "blocked" || res.status === "robots_disallowed" ? "blocked" : "error",
        url,
        final_url: res.finalUrl,
        content_type: res.contentType,
        _reason: res.reason,
        _next: res.next ?? res.error,
      };
    }
    let data: unknown;
    if (res.mediaKind === "json") {
      try {
        data = JSON.parse(res.rawBody ?? res.markdown);
      } catch {
        // leave as text
      }
    }
    return {
      status: res.status === "partial" ? "partial" : res.status === "empty" ? "empty" : "ok",
      url,
      final_url: res.finalUrl,
      content_type: res.contentType,
      title: res.title || undefined,
      markdown: res.markdown,
      text: res.markdown,
      ...(res.truncatedByByteCap || res.pdf?.truncatedByPageCap ? { truncated: true } : {}),
      ...(res.pdf && (res.pdf.truncatedByPageCap || opts.pageCursor !== undefined || res.pdf.ocrUsed)
        ? {
            pdf_pages: res.pdf.totalPages,
            pdf_page_range: res.pdf.pageRange,
            next_page_cursor: res.pdf.nextPageCursor,
            ...(res.pdf.ocrUsed ? { ocr_used: true, ocr_backend: res.pdf.ocrBackend } : {}),
          }
        : {}),
      ...(res.officeFormat ? { office_format: res.officeFormat } : {}),
      ...(res.warning ? { _warning: res.warning } : {}),
      ...(data !== undefined ? { data } : {}),
    };
  } finally {
    engine.close();
  }
}

export type DoctorReport = {
  ok: boolean;
  node: { version: string; ok: boolean; required: string };
  env: { hasat_home: string; hasat_port: number; isolated: boolean };
  chromium: { available: boolean; hint?: string };
  harnesses: { claude: boolean; codex: boolean; agy: boolean; agy_skills_dir: boolean };
  sandbox_ready: boolean;
};

const CHROMIUM_BIN_NAMES = new Set([
  "Chromium",
  "Google Chrome for Testing",
  "chrome",
  "chrome.exe",
  "chrome-headless-shell",
  "chrome-headless-shell.exe",
  "headless_shell",
]);

function isExecutableFile(p: string): boolean {
  try {
    if (!statSync(p).isFile()) return false;
    if (process.platform !== "win32") accessSync(p, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Side-effect-free PATH lookup (never spawns `codex --version` which would create `$HOME/.codex/tmp`). */
function binaryInPath(cmd: string, envPath?: string): boolean {
  if (!cmd || !envPath) return false;
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of envPath.split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      if (isExecutableFile(join(dir, `${cmd}${ext}`))) return true;
    }
  }
  return false;
}

/** Verify an actual Playwright Chromium executable exists inside `pwCacheDir` (returns false on empty dirs!). */
function hasPlaywrightChromiumExecutable(pwCacheDir: string): boolean {
  if (!pwCacheDir || !existsSync(pwCacheDir)) return false;
  let topEntries: string[];
  try {
    topEntries = readdirSync(pwCacheDir);
  } catch {
    return false;
  }
  const chromiumDirs = topEntries.filter((name) => /^chromium(?:_headless_shell)?-/i.test(name));
  if (!chromiumDirs.length) return false;

  const findBinary = (dir: string, depth: number): boolean => {
    if (depth > 5) return false;
    let items: string[];
    try {
      items = readdirSync(dir);
    } catch {
      return false;
    }
    for (const name of items.slice(0, 60)) {
      const full = join(dir, name);
      if (CHROMIUM_BIN_NAMES.has(name) && isExecutableFile(full)) return true;
      try {
        if (statSync(full).isDirectory() && findBinary(full, depth + 1)) return true;
      } catch {
        // ignore unreadable entries
      }
    }
    return false;
  };

  for (const dirName of chromiumDirs) {
    if (findBinary(join(pwCacheDir, dirName), 0)) return true;
  }
  return false;
}

/** Zero-side-effect environment & harness readiness check (does not launch Chromium or touch ~/.hasat / :7878). */
export function runDoctor(cfg: Config, opts: { probeCmd?: (cmd: string, args: string[]) => ProbeResult; envMap?: NodeJS.ProcessEnv; homeDir?: string } = {}): DoctorReport {
  const envMap = opts.envMap ?? process.env;
  const home = opts.homeDir ?? homedir();
  const [maj, min] = process.versions.node.split(".").map(Number);
  const nodeOk = maj > 22 || (maj === 22 && min >= 13);

  // Check real Playwright Chromium executable existence without launching a browser
  const pwCache =
    envMap.PLAYWRIGHT_BROWSERS_PATH ??
    (process.platform === "darwin" ? resolve(home, "Library", "Caches", "ms-playwright") : resolve(home, ".cache", "ms-playwright"));
  const explicitChromium = Boolean(envMap.HASAT_CHROMIUM_PATH && isExecutableFile(envMap.HASAT_CHROMIUM_PATH));
  const chromiumAvailable = explicitChromium || hasPlaywrightChromiumExecutable(pwCache);

  // Use injected probeCmd in unit tests; otherwise perform side-effect-free PATH lookups (no $HOME/.codex/tmp creation)
  const hasBin = (name: string) =>
    opts.probeCmd ? !opts.probeCmd(name, ["--version"]).missing : binaryInPath(name, envMap.PATH ?? process.env.PATH);

  const hasClaude = hasBin("claude");
  const hasCodex = hasBin("codex");
  const hasAgyBin = hasBin("agy");
  const hasAgySkillsDir = existsSync(resolve(home, ".agents", "skills"));
  const isolated = Boolean(envMap.HASAT_HOME || envMap.HASAT_PORT);

  return {
    ok: nodeOk,
    node: { version: process.version, ok: nodeOk, required: ">=22.13.0" },
    env: { hasat_home: cfg.home, hasat_port: cfg.port, isolated },
    chromium: {
      available: chromiumAvailable,
      ...(chromiumAvailable ? {} : { hint: "run `npx playwright install chromium` for JS/SPA fallback" }),
    },
    harnesses: { claude: hasClaude, codex: hasCodex, agy: hasAgyBin, agy_skills_dir: hasAgySkillsDir },
    sandbox_ready: nodeOk,
  };
}

function emitOutput(text: string, outPath: string | undefined, stdout: (s: string) => void, writeOut: (p: string, c: string) => void) {
  if (outPath) {
    writeOut(outPath, text);
    stdout(JSON.stringify({ ok: true, written: outPath, bytes: Buffer.byteLength(text) }));
  } else {
    stdout(text);
  }
}

/** Runs a parsed Hasat CLI command. Returns exit code (0 on success, 1 on error). */
export async function runCli(argv: string[], deps: CliDeps = {}): Promise<number> {
  const stdout = deps.stdout ?? ((s: string) => console.log(s));
  const stderr = deps.stderr ?? ((s: string) => console.error(s));
  const writeOut = deps.writeOut ?? ((p: string, c: string) => writeFileSync(p, c, "utf8"));
  const probe = deps.probeCmd ?? defaultProbe;
  const parsed = parseCliArgs(argv);
  const { cmd, positionals, flags } = parsed;

  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h" || flags.help) {
    stdout(HELP_TEXT);
    return 0;
  }

  let cfg: Config;
  try {
    cfg = deps.cfg ?? loadConfig();
  } catch (e) {
    stderr(`hasat: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }

  const callDaemon = deps.callDaemon ?? ((tool, args) => defaultCallDaemon(cfg, tool, args));
  const outPath = strFlag(flags, "out");

  try {
    if (cmd === "doctor") {
      const report = runDoctor(cfg, { probeCmd: deps.probeCmd, envMap: deps.envMap });
      if (flags.json) {
        stdout(JSON.stringify(report, null, 2));
      } else {
        stdout(
          [
            `node: ${report.node.version} (${report.node.ok ? "ok" : `need ${report.node.required}`})`,
            `env: home=${report.env.hasat_home} port=${report.env.hasat_port} isolated=${report.env.isolated}`,
            `chromium: ${report.chromium.available ? "available" : `missing (${report.chromium.hint})`}`,
            `harnesses: claude=${report.harnesses.claude} codex=${report.harnesses.codex} agy=${report.harnesses.agy}`,
            `status: ${report.ok ? "ok" : "issues found"}`,
          ].join("\n"),
        );
      }
      return report.ok ? 0 : 1;
    }

    if (cmd === "read" || cmd === "fetch") {
      const url = positionals[0];
      if (!url) {
        stderr(`usage: hasat ${cmd} <url> [--format md|json|text] [--section <q>] [--cursor <n>] [--max-chars <n>] [--persist] [--no-browser] [--out <file>]`);
        return 1;
      }
      const fmtRaw = strFlag(flags, "format") ?? (cmd === "fetch" || flags.json ? "json" : "md");
      if (fmtRaw !== "md" && fmtRaw !== "json" && fmtRaw !== "text") throw new Error(`invalid --format "${fmtRaw}" (expected md, json, or text)`);
      const format = fmtRaw as "md" | "json" | "text";
      const cursor = numFlag(flags, "cursor");
      const pageCursor = numFlag(flags, "page-cursor");
      if (pageCursor !== undefined && pageCursor < 1) throw new Error(`invalid --page-cursor: ${flags["page-cursor"]} (must be >= 1)`);
      const noOcr = Boolean(flags["no-ocr"]);
      const maxChars = numFlag(flags, "max-chars") ?? DOC_DEFAULT_MAX_CHARS;
      const section = strFlag(flags, "section");
      const persist = Boolean(flags.persist);
      const explicitNoBrowser = Boolean(flags["no-browser"]);
      const noBrowser = explicitNoBrowser || cmd === "fetch";
      const itemsPath = strFlag(flags, "items-path");
      const filter = strFlag(flags, "filter");

      const isDaemonFailure = (r: Record<string, unknown>) =>
        r.status === "error" ||
        r.status === "blocked" ||
        r.status === "http_error" ||
        r.status === "robots_disallowed" ||
        r.status === "unsupported_format" ||
        r._reason === "browser_unavailable";

      if (persist && !explicitNoBrowser) {
        const res = await callDaemon("read", {
          url,
          intent: cmd === "fetch" ? "data" : "auto",
          format,
          ...(section ? { section } : {}),
          ...(cursor !== undefined ? { cursor } : {}),
          ...(pageCursor !== undefined ? { page_cursor: pageCursor } : {}),
          max_chars: maxChars,
          persist: true,
        });
        emitOutput(JSON.stringify(res), outPath, stdout, writeOut);
        return isDaemonFailure(res) ? 1 : 0;
      }

      const fast = deps.fastRead
        ? await deps.fastRead(url, { format, noBrowser, itemsPath, filter, ...(pageCursor !== undefined ? { pageCursor } : {}), ...(noOcr ? { ocr: false } : {}) })
        : await directFastEngineRead(cfg, url, {
            format,
            noBrowser,
            mode: cmd === "fetch" ? "json" : "read",
            ...(pageCursor !== undefined ? { pageCursor } : {}),
            ...(noOcr ? { ocr: false } : {}),
          });

      // Auto-escalate zero-SSR SPAs / browser-needed targets to daemon DirectBrowser unless --no-browser was set
      if (fast.needs_browser && !noBrowser) {
        const res = await callDaemon("read", {
          url,
          intent: "doc",
          format,
          ...(section ? { section } : {}),
          ...(cursor !== undefined ? { cursor } : {}),
          ...(pageCursor !== undefined ? { page_cursor: pageCursor } : {}),
          max_chars: maxChars,
          persist,
        });
        if (format === "json") {
          emitOutput(JSON.stringify(res), outPath, stdout, writeOut);
        } else {
          const textOut = typeof res.content === "string" ? res.content : JSON.stringify(res);
          const footer =
            res.truncated && typeof res.next_cursor === "number"
              ? `\n\n<!-- partial: ${Array.isArray(res.returned_range) ? `${res.returned_range[0]}..${res.returned_range[1]}` : ""}/${res.total_chars ?? ""} next_cursor=${res.next_cursor} -->`
              : "";
          emitOutput(`${textOut}${footer}`, outPath, stdout, writeOut);
        }
        return isDaemonFailure(res) ? 1 : 0;
      }

      if (fast.status === "blocked" || fast.status === "error") {
        const payload = JSON.stringify({ status: fast.status, url: fast.url, _reason: fast._reason, _next: fast._next });
        emitOutput(payload, outPath, stdout, writeOut);
        return 1;
      }

      const rawText = fast.markdown ?? fast.text ?? (fast.data !== undefined ? JSON.stringify(fast.data, null, 2) : "");
      const chunk = chunkDocument(rawText, { maxChars, cursor, section });
      const sourcePartial = fast.status === "partial" || Boolean(fast.truncated);
      const outStatus = fast.status === "empty" ? "empty" : sourcePartial ? "partial" : chunk.status;
      const outTruncated = chunk.truncated || sourcePartial;

      if (format === "json") {
        const payload = JSON.stringify({
          status: outStatus,
          content_trust: "untrusted_web",
          url: fast.final_url ?? fast.url,
          ...(fast.title ? { title: fast.title } : {}),
          ...(fast.content_type ? { content_type: fast.content_type } : {}),
          ...(fast.data !== undefined && !outTruncated ? { data: fast.data } : { content: chunk.content }),
          truncated: outTruncated,
          total_chars: chunk.total_chars,
          returned_range: chunk.returned_range,
          next_cursor: chunk.next_cursor,
          ...(fast.pdf_pages !== undefined ? { pdf_pages: fast.pdf_pages } : {}),
          ...(fast.pdf_page_range !== undefined ? { pdf_page_range: fast.pdf_page_range } : {}),
          ...(fast.next_page_cursor !== undefined ? { next_page_cursor: fast.next_page_cursor } : {}),
          ...(fast.ocr_used ? { ocr_used: true, ocr_backend: fast.ocr_backend } : {}),
          ...(fast.office_format ? { office_format: fast.office_format } : {}),
          sections: chunk.sections,
          ...(chunk.matched_section ? { matched_section: chunk.matched_section } : {}),
          ...(chunk.section_not_found ? { section_not_found: true } : {}),
          ...(fast._warning ? { _warning: fast._warning } : {}),
          ephemeral: !persist,
        });
        emitOutput(payload, outPath, stdout, writeOut);
        return 0;
      }

      const wrapDefault = cmd === "read" && process.env.HASAT_DISABLE_UNTRUSTED_WRAP !== "1";
      const bodyOut =
        wrapDefault && chunk.content
          ? wrapUntrustedContent(chunk.content, { url: fast.final_url ?? fast.url, contentType: fast.content_type })
          : chunk.content;
      const footer = chunk.truncated
        ? `\n\n<!-- partial: ${chunk.returned_range[0]}..${chunk.returned_range[1]}/${chunk.total_chars} next_cursor=${chunk.next_cursor} -->`
        : sourcePartial && fast._warning
          ? `\n\n<!-- partial: ${fast._warning} -->`
          : "";
      emitOutput(`${bodyOut}${footer}`, outPath, stdout, writeOut);
      return 0;
    }

    if (cmd === "list") {
      const url = positionals[0];
      if (!url) {
        stderr("usage: hasat list <url> [--max-pages <n>] [--max-items <n>] [--where <expr>] [--columns <a,b>] [--out <file>]");
        return 1;
      }
      const maxPages = numFlag(flags, "max-pages") ?? 2;
      const maxItems = numFlag(flags, "max-items") ?? 20;
      const where = strFlag(flags, "where");
      const cols = strFlag(flags, "columns")?.split(",").map((s) => s.trim()).filter(Boolean);
      const res = await callDaemon("scrape", {
        mode: "list",
        url,
        pagination: { method: "auto", max_pages: maxPages },
        max_items: maxItems,
        ...(where ? { where } : {}),
        ...(cols?.length ? { columns: cols } : {}),
      });
      emitOutput(JSON.stringify(res), outPath, stdout, writeOut);
      return 0;
    }

    if (cmd === "api") {
      const url = positionals[0];
      if (!url) {
        stderr("usage: hasat api <url> [--detail] [--endpoint <pat>] [--out <file>]");
        return 1;
      }
      const endpoint = strFlag(flags, "endpoint");
      const res = await callDaemon("capture_api", {
        url,
        detail: Boolean(flags.detail),
        ...(endpoint ? { endpoint } : {}),
      });
      emitOutput(JSON.stringify(res), outPath, stdout, writeOut);
      return 0;
    }

    if (cmd === "sitemap") {
      const url = positionals[0];
      if (!url) {
        stderr("usage: hasat sitemap <url> [--pattern <re>] [--max <n>] [--out <file>]");
        return 1;
      }
      const pattern = strFlag(flags, "pattern");
      const max = numFlag(flags, "max");
      // Direct zero-daemon sitemap discovery (.xml and .xml.gz) unless caller injected callDaemon
      if (!deps.callDaemon && !flags.persist) {
        const r = await sitemapUrls(url, max ?? 1000, pattern ? new RegExp(pattern) : undefined, true);
        emitOutput(
          JSON.stringify({
            url,
            source: "sitemap",
            count: r.urls.length,
            tree: pathTree(r.urls),
            sitemaps: r.sitemaps,
            ...(r.warnings.length ? { warnings: r.warnings } : {}),
            urls: r.urls,
          }),
          outPath,
          stdout,
          writeOut,
        );
        return 0;
      }
      const res = await callDaemon("discover_urls", {
        url,
        source: "sitemap",
        ...(pattern ? { pattern } : {}),
        ...(max !== undefined ? { max } : {}),
      });
      emitOutput(JSON.stringify(res), outPath, stdout, writeOut);
      return 0;
    }

    if (cmd === "daemon") {
      const d = await startDaemon(cfg);
      stderr(`Hasat daemon listening on http://127.0.0.1:${cfg.port}`);
      for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => void d.close().finally(() => process.exit(0)));
      return 0;
    }

    if (cmd === "mcp") {
      await runMcp(cfg);
      return 0;
    }

    if (cmd === "native") {
      return (await runNativeHost(cfg, argv[1], process.stdin, process.stdout).catch(() => false)) ? 0 : 1;
    }

    if (cmd === "install-native" || cmd === "uninstall-native") {
      const o = { platform: process.platform, homeDir: homedir(), scraperHome: cfg.home, port: cfg.port, nodePath: stableNodePath(process.execPath), cliPath: fileURLToPath(import.meta.url) };
      if (cmd === "install-native") {
        for (const f of installNative(o)) stdout(f);
        for (const f of removeLegacyNative(o)) stdout(`removed ${f} (the old scraper61 host)`);
        stdout(`Pinned HASAT_HOME=${cfg.home} HASAT_PORT=${cfg.port} — run install-native with the same HASAT_HOME/HASAT_PORT your daemon / MCP config uses.`);
        stdout("Done — reload the Hasat extension (chrome://extensions) and it pairs by itself.");
      } else {
        const { kept, ...r } = uninstallNative(o);
        const removed = [...r.removed, ...removeLegacyNative(o)];
        for (const f of removed) stdout(f);
        for (const f of kept) stdout(`left ${f}: it points at another install's host`);
        stdout(removed.length ? "Removed." : "Nothing to remove.");
      }
      return 0;
    }

    if (cmd === "setup") {
      const cliPath = fileURLToPath(import.meta.url);
      const target = parseSetupTarget(strFlag(flags, "target"));
      const dryRun = Boolean(flags["dry-run"]);
      const o = { platform: process.platform, homeDir: homedir(), scraperHome: cfg.home, port: cfg.port, nodePath: stableNodePath(process.execPath), cliPath };
      const { lines, ok } = await setup({
        repo: resolve(dirname(cliPath), "../.."),
        homeDir: o.homeDir,
        hasatHome: cfg.home,
        nodePath: o.nodePath,
        cliPath,
        env: registrationEnv(cfg, env),
        target,
        dryRun,
        run: (c, args) => {
          const r = probe(c, args);
          return { missing: r.missing, status: r.status, stderr: r.stderr };
        },
        installNative: () => [...installNative(o), ...removeLegacyNative(o).map((f) => `removed ${f} (the old scraper61 host)`)],
        now: () => new Date(),
      });
      for (const l of lines) stdout(l);
      return ok ? 0 : 1;
    }

    if (cmd === "token") {
      stdout(cfg.token);
      return 0;
    }

    if (cmd === "stop") {
      const r = await fetch(`http://127.0.0.1:${cfg.port}/api/shutdown`, { method: "POST", headers: { authorization: `Bearer ${cfg.token}` } }).catch(() => null);
      stderr(r?.ok ? "Hasat daemon stopped" : "Hasat daemon is not running");
      return 0;
    }

    stderr(`unknown command: ${cmd}\nRun \`hasat --help\` for usage.`);
    return 1;
  } catch (e) {
    stderr(`hasat: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  runCli(process.argv.slice(2)).then((code) => {
    if (code !== 0) process.exit(code);
  });
}
