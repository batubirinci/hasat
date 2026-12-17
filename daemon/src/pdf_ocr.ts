import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_OCR_MAX_PAGES = 25;
export const DEFAULT_OCR_TIMEOUT_MS = 45_000;
const COMPILE_TIMEOUT_MS = 30_000;

export type OcrBackend = "apple_vision" | "tesseract" | "none";

export type OcrAvailability = {
  available: boolean;
  backend: OcrBackend;
  reason?: "ocr_unavailable";
  detail?: string;
};

export type OcrObservation = {
  text: string;
  /** Normalized left coordinate in [0..1]. */
  x: number;
  /** Normalized bottom-origin coordinate in [0..1] (Vision/PDF convention). */
  y: number;
  /** Normalized box width in [0..1]. */
  w: number;
  /** Normalized box height in [0..1]. */
  h: number;
  /** Recognition confidence in [0..1]. */
  confidence: number;
};

export type OcrPageResult = {
  /** 1-based page number. */
  page: number;
  markdown: string;
  confidence: number;
  wordCount: number;
  observationCount: number;
};

export type OcrPdfResult = {
  ok: boolean;
  available: boolean;
  backend: OcrBackend;
  reason?: "ocr_unavailable" | "ocr_empty" | "ocr_timeout" | "ocr_error";
  pages: OcrPageResult[];
  totalPages: number;
  pageRange: [number, number] | null;
  markdown: string;
  wordCount: number;
  avgConfidence: number;
  elapsedMs: number;
  warning?: string;
  error?: string;
};

export type OcrExecResult = {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut?: boolean;
};

export type OcrCommandRunner = (
  cmd: string,
  args: string[],
  opts: { timeoutMs: number; signal?: AbortSignal; cwd?: string },
) => Promise<OcrExecResult>;

export type OcrWhichFn = (cmd: string) => string | null;

export type OcrPdfOptions = {
  /** 1-based inclusive start page (default: 1). */
  pageStart?: number;
  /** 1-based inclusive end page (optional; capped by maxPages). */
  pageEnd?: number;
  /** Maximum pages to OCR in a single call (default: 25). */
  maxPages?: number;
  /** Total page count if already known (used for tesseract fallback metadata). */
  totalPagesHint?: number;
  /** Per-call timeout in milliseconds (default: 45,000). */
  timeoutMs?: number;
  /** Optional AbortSignal for cancellation. */
  signal?: AbortSignal;
  /** Preferred recognition languages for Apple Vision (default: ["en-US", "tr-TR"]). */
  languages?: string[];
  /** Force a specific backend or auto-detect (default: "auto"). */
  backend?: "auto" | "apple_vision" | "tesseract";
  /** Optional cache directory for the compiled Swift binary. */
  cacheDir?: string;
  /** Injectable test hooks (never touch globals). */
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  which?: OcrWhichFn;
  runCommand?: OcrCommandRunner;
};

/**
 * Self-contained macOS Apple Vision + PDFKit OCR helper.
 * Uses only built-in macOS frameworks (Foundation, PDFKit, Vision, CoreGraphics) — zero external dependencies,
 * zero AppKit GUI initialization, $0 local Apple Neural Engine acceleration.
 */
export const APPLE_VISION_SWIFT_SOURCE = `import Foundation
import PDFKit
import Vision
import CoreGraphics

struct PagePayload: Encodable {
    let page: Int
    let width: Double
    let height: Double
    let observations: [ObsPayload]
}

struct ObsPayload: Encodable {
    let text: String
    let x: Double
    let y: Double
    let w: Double
    let h: Double
    let confidence: Double
}

struct OutputPayload: Encodable {
    let totalPages: Int
    let pages: [PagePayload]
}

func fail(_ msg: String) -> Never {
    FileHandle.standardError.write(Data((msg + "\\n").utf8))
    exit(1)
}

let args = CommandLine.arguments
guard args.count >= 4 else {
    fail("usage: hasat-ocr <pdfPath> <pageStart> <pageEnd> [languagesCsv]")
}

let pdfPath = args[1]
let reqStart = max(1, Int(args[2]) ?? 1)
let reqEnd = max(reqStart, Int(args[3]) ?? reqStart)
let requestedLangs: [String] = args.count >= 5
    ? args[4].split(separator: ",").map { String($0).trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    : []

guard let doc = PDFDocument(url: URL(fileURLWithPath: pdfPath)) else {
    fail("failed to open PDF document")
}

let totalPages = doc.pageCount
let startPage = min(reqStart, max(1, totalPages))
let endPage = totalPages > 0 && reqStart <= totalPages ? min(reqEnd, totalPages) : startPage - 1

var pagesOut: [PagePayload] = []

if endPage >= startPage {
    for p in startPage...endPage {
        autoreleasepool {
            guard let page = doc.page(at: p - 1) else { return }
            let box = page.bounds(for: .mediaBox)
            let rotation = ((page.rotation % 360) + 360) % 360
            let swapped = (rotation == 90 || rotation == 270)
            let rawW = max(1.0, swapped ? box.height : box.width)
            let rawH = max(1.0, swapped ? box.width : box.height)

            var scale: CGFloat = 2.0
            let maxDim: CGFloat = 4096.0
            if rawW * scale > maxDim || rawH * scale > maxDim {
                scale = min(maxDim / rawW, maxDim / rawH)
            }
            let pxW = max(1, Int((rawW * scale).rounded()))
            let pxH = max(1, Int((rawH * scale).rounded()))

            let colorSpace = CGColorSpaceCreateDeviceRGB()
            let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue
            guard let ctx = CGContext(
                data: nil,
                width: pxW,
                height: pxH,
                bitsPerComponent: 8,
                bytesPerRow: 0,
                space: colorSpace,
                bitmapInfo: bitmapInfo
            ) else { return }

            ctx.setFillColor(CGColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0))
            ctx.fill(CGRect(x: 0, y: 0, width: pxW, height: pxH))
            ctx.saveGState()
            ctx.interpolationQuality = .high
            let sx = CGFloat(pxW) / rawW
            let sy = CGFloat(pxH) / rawH
            ctx.scaleBy(x: sx, y: sy)
            let xform = page.transform(for: .mediaBox)
            ctx.concatenate(xform)
            page.draw(with: .mediaBox, to: ctx)
            ctx.restoreGState()

            guard let cgImage = ctx.makeImage() else { return }

            let request = VNRecognizeTextRequest()
            request.recognitionLevel = .accurate
            request.usesLanguageCorrection = true
            if #available(macOS 13.0, *) {
                request.automaticallyDetectsLanguage = true
            }
            if !requestedLangs.isEmpty {
                let supported = Set((try? request.supportedRecognitionLanguages()) ?? [])
                let filtered = requestedLangs.filter { supported.contains($0) }
                if !filtered.isEmpty {
                    request.recognitionLanguages = filtered
                }
            }

            let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
            do {
                try handler.perform([request])
            } catch {
                return
            }

            var obsOut: [ObsPayload] = []
            for obs in request.results ?? [] {
                guard let cand = obs.topCandidates(1).first else { continue }
                let text = cand.string.trimmingCharacters(in: .whitespacesAndNewlines)
                if text.isEmpty { continue }
                let bb = obs.boundingBox
                obsOut.append(ObsPayload(
                    text: text,
                    x: Double(bb.origin.x),
                    y: Double(bb.origin.y),
                    w: Double(bb.size.width),
                    h: Double(bb.size.height),
                    confidence: Double(cand.confidence)
                ))
            }

            pagesOut.append(PagePayload(
                page: p,
                width: Double(rawW),
                height: Double(rawH),
                observations: obsOut
            ))
        }
    }
}

let payload = OutputPayload(totalPages: totalPages, pages: pagesOut)
let encoder = JSONEncoder()
guard let data = try? encoder.encode(payload), let json = String(data: data, encoding: .utf8) else {
    fail("failed to encode OCR output JSON")
}
FileHandle.standardOutput.write(Data(json.utf8))
`;

const SWIFT_SOURCE_HASH = createHash("sha256").update(APPLE_VISION_SWIFT_SOURCE).digest("hex").slice(0, 12);

/** In-process compilation dedupe so concurrent OCR calls share a single swiftc compile. */
const compileInFlight = new Map<string, Promise<string | null>>();

function defaultWhich(cmd: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const pathEnv = env.PATH ?? "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin";
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, cmd);
    try {
      const st = statSync(candidate);
      if (st.isFile() && (st.mode & 0o111) !== 0) return candidate;
    } catch {
      // ignore missing path entry
    }
  }
  return null;
}

function defaultRunCommand(
  cmd: string,
  args: string[],
  opts: { timeoutMs: number; signal?: AbortSignal; cwd?: string },
): Promise<OcrExecResult> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        cwd: opts.cwd,
        timeout: Math.max(500, opts.timeoutMs),
        maxBuffer: 32 * 1024 * 1024,
        signal: opts.signal,
        encoding: "utf8",
      },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({ stdout: stdout ?? "", stderr: stderr ?? "", exitCode: 0 });
          return;
        }
        const e = err as NodeJS.ErrnoException & { killed?: boolean; code?: number | string; signal?: string };
        const timedOut = Boolean(e.killed || e.code === "ABORT_ERR" || e.signal === "SIGTERM");
        const exitCode = typeof e.code === "number" ? e.code : 1;
        resolve({
          stdout: stdout ?? "",
          stderr: stderr || e.message || String(err),
          exitCode,
          timedOut,
        });
      },
    );
  });
}

/**
 * Resolve a safe cache directory for the compiled Apple Vision binary.
 * NEVER touches `~/.hasat` when `HASAT_HOME` is unset or points to `~/.hasat`.
 */
export function resolveOcrCacheDir(opts: { cacheDir?: string; env?: NodeJS.ProcessEnv } = {}): string {
  if (opts.cacheDir) return opts.cacheDir;
  const env = opts.env ?? process.env;
  const homeHasat = path.resolve(os.homedir(), ".hasat");
  if (env.HASAT_HOME) {
    const resolved = path.resolve(env.HASAT_HOME);
    if (resolved !== homeHasat && !resolved.startsWith(`${homeHasat}${path.sep}`)) {
      return path.join(resolved, "cache", "ocr");
    }
  }
  return path.join(os.tmpdir(), "hasat-ocr-cache");
}

/**
 * Detect the best available $0 local OCR backend on this host without side effects.
 */
export function detectOcrBackend(
  opts: Pick<OcrPdfOptions, "backend" | "platform" | "env" | "which"> = {},
): OcrAvailability {
  const env = opts.env ?? process.env;
  if (env.HASAT_DISABLE_OCR === "1") {
    return {
      available: false,
      backend: "none",
      reason: "ocr_unavailable",
      detail: "local OCR disabled via HASAT_DISABLE_OCR=1",
    };
  }

  const platform = opts.platform ?? process.platform;
  const which = opts.which ?? ((cmd: string) => defaultWhich(cmd, env));
  const requested = opts.backend ?? "auto";

  const hasSwift = () => Boolean(which("swiftc") || which("swift"));
  const hasTesseract = () => Boolean(which("tesseract") && (which("pdftoppm") || which("pdftocairo")));

  if (requested === "apple_vision") {
    if (platform === "darwin" && hasSwift()) {
      return { available: true, backend: "apple_vision", detail: "macOS Apple Vision + PDFKit" };
    }
    return {
      available: false,
      backend: "none",
      reason: "ocr_unavailable",
      detail: "Apple Vision OCR requires macOS with swift/swiftc",
    };
  }

  if (requested === "tesseract") {
    if (hasTesseract()) {
      return { available: true, backend: "tesseract", detail: "local tesseract + poppler" };
    }
    return {
      available: false,
      backend: "none",
      reason: "ocr_unavailable",
      detail: "tesseract OCR requires both tesseract and pdftoppm/pdftocairo in PATH",
    };
  }

  // Auto-detection: macOS Apple Vision first, then cross-platform tesseract
  if (platform === "darwin" && hasSwift()) {
    return { available: true, backend: "apple_vision", detail: "macOS Apple Vision + PDFKit" };
  }
  if (hasTesseract()) {
    return { available: true, backend: "tesseract", detail: "local tesseract + poppler" };
  }
  return {
    available: false,
    backend: "none",
    reason: "ocr_unavailable",
    detail: "no local OCR backend found (requires macOS Apple Vision or tesseract + pdftoppm)",
  };
}

type OcrRow = {
  y: number;
  h: number;
  items: OcrObservation[];
  minX: number;
  maxX: number;
};

function groupOcrRows(observations: OcrObservation[]): OcrRow[] {
  if (!observations.length) return [];
  const sorted = [...observations].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: OcrRow[] = [];

  for (const obs of sorted) {
    const midY = obs.y + obs.h / 2;
    const tol = Math.max(0.008, obs.h * 0.55);
    let target = rows.find((r) => Math.abs(r.y - midY) <= tol);
    if (!target) {
      target = { y: midY, h: obs.h, items: [], minX: obs.x, maxX: obs.x + obs.w };
      rows.push(target);
    }
    target.items.push(obs);
    if (obs.x < target.minX) target.minX = obs.x;
    if (obs.x + obs.w > target.maxX) target.maxX = obs.x + obs.w;
  }

  for (const r of rows) {
    r.items.sort((a, b) => a.x - b.x);
    const hs = r.items.map((it) => it.h).sort((a, b) => a - b);
    r.h = hs[Math.floor(hs.length / 2)] || r.h;
    r.y = r.items.reduce((acc, it) => acc + it.y + it.h / 2, 0) / r.items.length;
  }

  rows.sort((a, b) => b.y - a.y);
  return rows;
}

function detectOcrTwoColumnGutter(rows: OcrRow[]): number | null {
  if (rows.length < 4) return null;
  let bestGutter: number | null = null;
  let bestScore = -Infinity;

  for (let gx = 0.38; gx <= 0.62; gx += 0.01) {
    let leftRows = 0;
    let rightRows = 0;
    let bothSides = 0;
    let crossedRows = 0;

    for (const r of rows) {
      let hasLeft = false;
      let hasRight = false;
      let crossed = false;
      for (const it of r.items) {
        const endX = it.x + it.w;
        if (it.x < gx - 0.005 && endX > gx + 0.005) {
          crossed = true;
          break;
        }
        const midX = (it.x + endX) / 2;
        if (midX < gx) hasLeft = true;
        else hasRight = true;
      }
      if (crossed) {
        crossedRows++;
        continue;
      }
      if (hasLeft) leftRows++;
      if (hasRight) rightRows++;
      if (hasLeft && hasRight) bothSides++;
    }

    const maxCrossed = Math.max(2, Math.floor(rows.length * 0.25));
    if (leftRows >= 3 && rightRows >= 3 && bothSides >= 3 && crossedRows <= maxCrossed && bothSides >= crossedRows * 2) {
      const score = bothSides * 20 + Math.min(leftRows, rightRows) * 2 - crossedRows * 25 - Math.abs(gx - 0.5) * 10;
      if (score > bestScore) {
        bestScore = score;
        bestGutter = gx;
      }
    }
  }
  return bestGutter;
}

function renderOcrProseRows(rows: OcrRow[], bodyH: number): string {
  if (!rows.length) return "";
  const paragraphs: string[] = [];
  let curPara: string[] = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const line = r.items
      .map((it) => it.text.trim())
      .filter(Boolean)
      .join(" ")
      .replace(/[ \t]+/g, " ")
      .trim();
    if (!line) continue;

    const prevY = i > 0 ? rows[i - 1].y : r.y;
    const yGap = prevY - r.y;
    const isParaBreak = i > 0 && yGap > Math.max(r.h * 1.85, 0.024);
    const isHeading = r.h >= bodyH * 1.35 && line.length < 120 && /[A-Za-z0-9\p{L}]/u.test(line);

    if (isHeading) {
      if (curPara.length) {
        paragraphs.push(curPara.join(" "));
        curPara = [];
      }
      const prefix = r.h >= bodyH * 1.65 ? "# " : "## ";
      paragraphs.push(`${prefix}${line}`);
      continue;
    }

    if (isParaBreak && curPara.length) {
      paragraphs.push(curPara.join(" "));
      curPara = [];
    }

    if (
      curPara.length > 0 &&
      curPara[curPara.length - 1].endsWith("-") &&
      !curPara[curPara.length - 1].endsWith("--") &&
      /[A-Za-z]{2,}-$/.test(curPara[curPara.length - 1]) &&
      /^[a-z]{2,}/.test(line)
    ) {
      curPara[curPara.length - 1] = curPara[curPara.length - 1].slice(0, -1) + line;
    } else {
      curPara.push(line);
    }
  }

  if (curPara.length) paragraphs.push(curPara.join(" "));
  return paragraphs.join("\n\n");
}

/**
 * Reconstruct reading-order Markdown from normalized OCR bounding-box observations,
 * respecting 2-column page splits and full-width headers/captions.
 */
export function reconstructOcrPageMarkdown(observations: OcrObservation[]): string {
  const rows = groupOcrRows(observations);
  if (!rows.length) return "";

  const heights = rows.map((r) => r.h).sort((a, b) => a - b);
  const bodyH = heights[Math.floor(heights.length / 2)] || 0.015;

  const gutter = detectOcrTwoColumnGutter(rows);
  if (gutter === null) {
    return renderOcrProseRows(rows, bodyH).trim();
  }

  const blocks: string[] = [];
  let fullWidthSlice: OcrRow[] = [];
  let twoColSlice: OcrRow[] = [];

  const flushFullWidth = () => {
    if (!fullWidthSlice.length) return;
    const md = renderOcrProseRows(fullWidthSlice, bodyH);
    if (md) blocks.push(md);
    fullWidthSlice = [];
  };

  const flushTwoCol = () => {
    if (!twoColSlice.length) return;
    const leftRows: OcrRow[] = [];
    const rightRows: OcrRow[] = [];
    for (const r of twoColSlice) {
      const leftItems = r.items.filter((it) => it.x + it.w / 2 < gutter);
      const rightItems = r.items.filter((it) => it.x + it.w / 2 >= gutter);
      if (leftItems.length) {
        leftRows.push({
          y: r.y,
          h: r.h,
          items: leftItems,
          minX: Math.min(...leftItems.map((it) => it.x)),
          maxX: Math.max(...leftItems.map((it) => it.x + it.w)),
        });
      }
      if (rightItems.length) {
        rightRows.push({
          y: r.y,
          h: r.h,
          items: rightItems,
          minX: Math.min(...rightItems.map((it) => it.x)),
          maxX: Math.max(...rightItems.map((it) => it.x + it.w)),
        });
      }
    }
    const leftMd = renderOcrProseRows(leftRows, bodyH);
    const rightMd = renderOcrProseRows(rightRows, bodyH);
    if (leftMd) blocks.push(leftMd);
    if (rightMd) blocks.push(rightMd);
    twoColSlice = [];
  };

  for (const r of rows) {
    const crossesGutter = r.items.some((it) => it.x < gutter - 0.005 && it.x + it.w > gutter + 0.005);
    if (crossesGutter) {
      flushTwoCol();
      fullWidthSlice.push(r);
    } else {
      flushFullWidth();
      twoColSlice.push(r);
    }
  }
  flushFullWidth();
  flushTwoCol();

  return blocks.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
}

async function ensureCompiledAppleVisionBinary(opts: {
  cacheDir: string;
  swiftcPath: string;
  runCommand: OcrCommandRunner;
  signal?: AbortSignal;
}): Promise<string | null> {
  const binPath = path.join(opts.cacheDir, `hasat-vision-ocr-${SWIFT_SOURCE_HASH}`);
  if (existsSync(binPath)) return binPath;

  const existing = compileInFlight.get(binPath);
  if (existing) return existing;

  const compilePromise = (async (): Promise<string | null> => {
    let tempDir: string | null = null;
    try {
      mkdirSync(opts.cacheDir, { recursive: true });
      if (existsSync(binPath)) return binPath;

      tempDir = mkdtempSync(path.join(os.tmpdir(), "hasat-ocr-build-"));
      const srcFile = path.join(tempDir, "vision_ocr.swift");
      const tmpOut = path.join(opts.cacheDir, `.hasat-vision-ocr-${SWIFT_SOURCE_HASH}.${process.pid}.${Date.now()}.tmp`);
      writeFileSync(srcFile, APPLE_VISION_SWIFT_SOURCE, "utf8");

      const res = await opts.runCommand(opts.swiftcPath, ["-O", srcFile, "-o", tmpOut], {
        timeoutMs: COMPILE_TIMEOUT_MS,
        signal: opts.signal,
      });

      if (res.exitCode === 0 && existsSync(tmpOut)) {
        try {
          renameSync(tmpOut, binPath);
        } catch {
          // Another process may have finished compiling concurrently
          if (existsSync(tmpOut)) rmSync(tmpOut, { force: true });
        }
        return existsSync(binPath) ? binPath : null;
      }

      if (existsSync(tmpOut)) rmSync(tmpOut, { force: true });
      return null;
    } catch {
      return null;
    } finally {
      if (tempDir) rmSync(tempDir, { recursive: true, force: true });
      compileInFlight.delete(binPath);
    }
  })();

  compileInFlight.set(binPath, compilePromise);
  return compilePromise;
}

async function runAppleVisionOcr(
  pdfBytes: Uint8Array | Buffer,
  pageStart: number,
  pageEnd: number,
  opts: {
    timeoutMs: number;
    signal?: AbortSignal;
    languages: string[];
    cacheDir: string;
    which: OcrWhichFn;
    runCommand: OcrCommandRunner;
    t0: number;
  },
): Promise<OcrPdfResult> {
  let workDir: string | null = null;
  try {
    workDir = mkdtempSync(path.join(os.tmpdir(), "hasat-ocr-pdf-"));
    const pdfPath = path.join(workDir, "input.pdf");
    writeFileSync(pdfPath, pdfBytes);

    const langArg = opts.languages.join(",");
    const swiftcPath = opts.which("swiftc");
    const swiftPath = opts.which("swift");

    let execRes: OcrExecResult | null = null;
    let compiledBin: string | null = null;

    if (swiftcPath) {
      compiledBin = await ensureCompiledAppleVisionBinary({
        cacheDir: opts.cacheDir,
        swiftcPath,
        runCommand: opts.runCommand,
        signal: opts.signal,
      });
    }

    if (compiledBin) {
      execRes = await opts.runCommand(compiledBin, [pdfPath, String(pageStart), String(pageEnd), langArg], {
        timeoutMs: opts.timeoutMs,
        signal: opts.signal,
      });
    }

    // Graceful fallback to `swift <script>` if swiftc failed or binary invocation failed
    if ((!execRes || (execRes.exitCode !== 0 && !execRes.timedOut)) && swiftPath) {
      const scriptPath = path.join(workDir, "vision_ocr.swift");
      writeFileSync(scriptPath, APPLE_VISION_SWIFT_SOURCE, "utf8");
      execRes = await opts.runCommand(swiftPath, [scriptPath, pdfPath, String(pageStart), String(pageEnd), langArg], {
        timeoutMs: opts.timeoutMs,
        signal: opts.signal,
      });
    }

    if (!execRes) {
      return {
        ok: false,
        available: false,
        backend: "none",
        reason: "ocr_unavailable",
        pages: [],
        totalPages: 0,
        pageRange: null,
        markdown: "",
        wordCount: 0,
        avgConfidence: 0,
        elapsedMs: performance.now() - opts.t0,
        error: "no swift or swiftc executable available for Apple Vision OCR",
      };
    }

    if (execRes.timedOut) {
      return {
        ok: false,
        available: true,
        backend: "apple_vision",
        reason: "ocr_timeout",
        pages: [],
        totalPages: 0,
        pageRange: null,
        markdown: "",
        wordCount: 0,
        avgConfidence: 0,
        elapsedMs: performance.now() - opts.t0,
        error: `Apple Vision OCR timed out after ${opts.timeoutMs}ms`,
      };
    }

    if (execRes.exitCode !== 0) {
      return {
        ok: false,
        available: true,
        backend: "apple_vision",
        reason: "ocr_error",
        pages: [],
        totalPages: 0,
        pageRange: null,
        markdown: "",
        wordCount: 0,
        avgConfidence: 0,
        elapsedMs: performance.now() - opts.t0,
        error: `Apple Vision OCR exited with code ${execRes.exitCode}: ${execRes.stderr.trim() || "unknown error"}`,
      };
    }

    const parsed = JSON.parse(execRes.stdout) as {
      totalPages: number;
      pages: { page: number; width: number; height: number; observations: OcrObservation[] }[];
    };

    const totalPages = parsed.totalPages ?? 0;
    const pages: OcrPageResult[] = [];
    const pageMarkdowns: string[] = [];
    let confSum = 0;
    let confCount = 0;

    for (const p of parsed.pages ?? []) {
      const obs = p.observations ?? [];
      const md = reconstructOcrPageMarkdown(obs);
      const avgConf = obs.length > 0 ? obs.reduce((acc, o) => acc + (o.confidence ?? 0), 0) / obs.length : 0;
      const wc = (md.match(/\S+/g) ?? []).length;
      if (obs.length > 0) {
        confSum += avgConf * obs.length;
        confCount += obs.length;
      }
      pages.push({
        page: p.page,
        markdown: md,
        confidence: avgConf,
        wordCount: wc,
        observationCount: obs.length,
      });
      if (md) {
        pageMarkdowns.push(totalPages > 1 ? `<!-- page ${p.page} -->\n${md}` : md);
      }
    }

    const markdown = pageMarkdowns.join("\n\n").trim();
    const wordCount = (markdown.match(/\S+/g) ?? []).length;
    const avgConfidence = confCount > 0 ? confSum / confCount : 0;
    const actualStart = pages.length > 0 ? pages[0].page : pageStart;
    const actualEnd = pages.length > 0 ? pages[pages.length - 1].page : Math.min(pageEnd, totalPages);
    const pageRange: [number, number] | null = pages.length > 0 ? [actualStart, actualEnd] : null;
    const ok = wordCount > 0;

    return {
      ok,
      available: true,
      backend: "apple_vision",
      ...(ok ? {} : { reason: "ocr_empty" as const }),
      pages,
      totalPages,
      pageRange,
      markdown,
      wordCount,
      avgConfidence,
      elapsedMs: performance.now() - opts.t0,
      ...(ok ? {} : { warning: "Apple Vision OCR found no readable text on the requested pages" }),
    };
  } catch (err) {
    return {
      ok: false,
      available: true,
      backend: "apple_vision",
      reason: "ocr_error",
      pages: [],
      totalPages: 0,
      pageRange: null,
      markdown: "",
      wordCount: 0,
      avgConfidence: 0,
      elapsedMs: performance.now() - opts.t0,
      error: `Apple Vision OCR failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    if (workDir) rmSync(workDir, { recursive: true, force: true });
  }
}

async function runTesseractOcr(
  pdfBytes: Uint8Array | Buffer,
  pageStart: number,
  pageEnd: number,
  opts: {
    totalPagesHint?: number;
    timeoutMs: number;
    signal?: AbortSignal;
    which: OcrWhichFn;
    runCommand: OcrCommandRunner;
    t0: number;
  },
): Promise<OcrPdfResult> {
  const tesseractPath = opts.which("tesseract");
  const pdftoppmPath = opts.which("pdftoppm");
  const pdftocairoPath = opts.which("pdftocairo");
  const renderer = pdftoppmPath ?? pdftocairoPath;

  if (!tesseractPath || !renderer) {
    return {
      ok: false,
      available: false,
      backend: "none",
      reason: "ocr_unavailable",
      pages: [],
      totalPages: opts.totalPagesHint ?? 0,
      pageRange: null,
      markdown: "",
      wordCount: 0,
      avgConfidence: 0,
      elapsedMs: performance.now() - opts.t0,
      error: "tesseract OCR requires both tesseract and pdftoppm/pdftocairo",
    };
  }

  let workDir: string | null = null;
  try {
    workDir = mkdtempSync(path.join(os.tmpdir(), "hasat-ocr-tess-"));
    const pdfPath = path.join(workDir, "input.pdf");
    const outPrefix = path.join(workDir, "page");
    writeFileSync(pdfPath, pdfBytes);

    const deadline = Date.now() + opts.timeoutMs;
    const renderRes = await opts.runCommand(
      renderer,
      ["-png", "-r", "200", "-f", String(pageStart), "-l", String(pageEnd), pdfPath, outPrefix],
      { timeoutMs: Math.max(1000, deadline - Date.now()), signal: opts.signal },
    );

    if (renderRes.timedOut) {
      return {
        ok: false,
        available: true,
        backend: "tesseract",
        reason: "ocr_timeout",
        pages: [],
        totalPages: opts.totalPagesHint ?? 0,
        pageRange: null,
        markdown: "",
        wordCount: 0,
        avgConfidence: 0,
        elapsedMs: performance.now() - opts.t0,
        error: `PDF page rendering timed out after ${opts.timeoutMs}ms`,
      };
    }

    if (renderRes.exitCode !== 0) {
      return {
        ok: false,
        available: true,
        backend: "tesseract",
        reason: "ocr_error",
        pages: [],
        totalPages: opts.totalPagesHint ?? 0,
        pageRange: null,
        markdown: "",
        wordCount: 0,
        avgConfidence: 0,
        elapsedMs: performance.now() - opts.t0,
        error: `PDF renderer failed (exit ${renderRes.exitCode}): ${renderRes.stderr.trim() || "unknown error"}`,
      };
    }

    const renderedPngs = readdirSync(workDir)
      .filter((f) => /^page-\d+\.png$/i.test(f))
      .map((f) => ({
        file: path.join(workDir!, f),
        pageNum: Number.parseInt(/-(\d+)\.png$/i.exec(f)?.[1] ?? "0", 10),
      }))
      .sort((a, b) => a.pageNum - b.pageNum);

    const pages: OcrPageResult[] = [];
    const pageMarkdowns: string[] = [];
    const totalPages = Math.max(
      opts.totalPagesHint ?? 0,
      renderedPngs.length > 0 ? renderedPngs[renderedPngs.length - 1].pageNum : 0,
    );

    for (const img of renderedPngs) {
      const remaining = deadline - Date.now();
      if (remaining <= 200 || opts.signal?.aborted) {
        return {
          ok: false,
          available: true,
          backend: "tesseract",
          reason: "ocr_timeout",
          pages,
          totalPages,
          pageRange: pages.length > 0 ? [pages[0].page, pages[pages.length - 1].page] : null,
          markdown: pageMarkdowns.join("\n\n").trim(),
          wordCount: (pageMarkdowns.join("\n\n").match(/\S+/g) ?? []).length,
          avgConfidence: 0,
          elapsedMs: performance.now() - opts.t0,
          error: `tesseract OCR timed out after ${opts.timeoutMs}ms`,
        };
      }

      const tessRes = await opts.runCommand(tesseractPath, [img.file, "stdout", "--psm", "3"], {
        timeoutMs: remaining,
        signal: opts.signal,
      });

      if (tessRes.timedOut) {
        return {
          ok: false,
          available: true,
          backend: "tesseract",
          reason: "ocr_timeout",
          pages,
          totalPages,
          pageRange: pages.length > 0 ? [pages[0].page, pages[pages.length - 1].page] : null,
          markdown: pageMarkdowns.join("\n\n").trim(),
          wordCount: (pageMarkdowns.join("\n\n").match(/\S+/g) ?? []).length,
          avgConfidence: 0,
          elapsedMs: performance.now() - opts.t0,
          error: `tesseract OCR timed out on page ${img.pageNum}`,
        };
      }

      const cleaned = tessRes.exitCode === 0 ? tessRes.stdout.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim() : "";
      const wc = (cleaned.match(/\S+/g) ?? []).length;
      pages.push({
        page: img.pageNum || pageStart + pages.length,
        markdown: cleaned,
        confidence: wc > 0 ? 0.85 : 0,
        wordCount: wc,
        observationCount: cleaned ? cleaned.split("\n").length : 0,
      });
      if (cleaned) {
        pageMarkdowns.push(totalPages > 1 ? `<!-- page ${img.pageNum} -->\n${cleaned}` : cleaned);
      }
    }

    const markdown = pageMarkdowns.join("\n\n").trim();
    const wordCount = (markdown.match(/\S+/g) ?? []).length;
    const ok = wordCount > 0;

    return {
      ok,
      available: true,
      backend: "tesseract",
      ...(ok ? {} : { reason: "ocr_empty" as const }),
      pages,
      totalPages,
      pageRange: pages.length > 0 ? [pages[0].page, pages[pages.length - 1].page] : null,
      markdown,
      wordCount,
      avgConfidence: ok ? 0.85 : 0,
      elapsedMs: performance.now() - opts.t0,
      ...(ok ? {} : { warning: "tesseract OCR found no readable text on the requested pages" }),
    };
  } catch (err) {
    return {
      ok: false,
      available: true,
      backend: "tesseract",
      reason: "ocr_error",
      pages: [],
      totalPages: opts.totalPagesHint ?? 0,
      pageRange: null,
      markdown: "",
      wordCount: 0,
      avgConfidence: 0,
      elapsedMs: performance.now() - opts.t0,
      error: `tesseract OCR failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    if (workDir) rmSync(workDir, { recursive: true, force: true });
  }
}

/**
 * Run $0 local OCR on an image-only / scanned PDF buffer.
 * Primary backend on macOS: Apple Vision Framework (VNRecognizeTextRequest) + PDFKit.
 * Cross-platform fallback: local `tesseract` + `pdftoppm`/`pdftocairo`.
 * Honest degradation: returns `{ ok: false, available: false, backend: "none", reason: "ocr_unavailable" }`
 * when neither backend is installed or when `HASAT_DISABLE_OCR=1`.
 */
export async function ocrPdfBuffer(pdfBytes: Uint8Array | Buffer, opts: OcrPdfOptions = {}): Promise<OcrPdfResult> {
  const t0 = performance.now();
  const env = opts.env ?? process.env;
  const which = opts.which ?? ((cmd: string) => defaultWhich(cmd, env));
  const runCommand = opts.runCommand ?? defaultRunCommand;
  const avail = detectOcrBackend({
    backend: opts.backend,
    platform: opts.platform,
    env,
    which,
  });

  if (!avail.available || avail.backend === "none") {
    return {
      ok: false,
      available: false,
      backend: "none",
      reason: "ocr_unavailable",
      pages: [],
      totalPages: opts.totalPagesHint ?? 0,
      pageRange: null,
      markdown: "",
      wordCount: 0,
      avgConfidence: 0,
      elapsedMs: performance.now() - t0,
      warning: avail.detail ?? "local OCR unavailable",
    };
  }

  const maxPages = Math.max(1, Math.floor(opts.maxPages ?? DEFAULT_OCR_MAX_PAGES));
  const pageStart = Math.max(1, Math.floor(opts.pageStart ?? 1));
  const requestedEnd = opts.pageEnd !== undefined ? Math.max(pageStart, Math.floor(opts.pageEnd)) : pageStart + maxPages - 1;
  const pageEnd = Math.min(requestedEnd, pageStart + maxPages - 1);
  const timeoutMs = Math.max(1_000, opts.timeoutMs ?? DEFAULT_OCR_TIMEOUT_MS);

  if (avail.backend === "apple_vision") {
    return runAppleVisionOcr(pdfBytes, pageStart, pageEnd, {
      timeoutMs,
      signal: opts.signal,
      languages: opts.languages ?? ["en-US", "tr-TR"],
      cacheDir: resolveOcrCacheDir({ cacheDir: opts.cacheDir, env }),
      which,
      runCommand,
      t0,
    });
  }

  return runTesseractOcr(pdfBytes, pageStart, pageEnd, {
    totalPagesHint: opts.totalPagesHint,
    timeoutMs,
    signal: opts.signal,
    which,
    runCommand,
    t0,
  });
}
