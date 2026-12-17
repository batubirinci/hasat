import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  detectOcrBackend,
  ocrPdfBuffer,
  reconstructOcrPageMarkdown,
  resolveOcrCacheDir,
  type OcrCommandRunner,
} from "../src/pdf_ocr";
import { extractPdfBuffer } from "../src/pdf_extract";

/** Minimal valid 1-page blank PDF with zero text operators. */
function makeBlankPdf(): Buffer {
  const objs = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n",
    "4 0 obj\n<< /Length 0 >>\nstream\n\nendstream\nendobj\n",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const o of objs) {
    offsets.push(Buffer.byteLength(pdf, "ascii"));
    pdf += o;
  }
  const xrefOffset = Buffer.byteLength(pdf, "ascii");
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${String(off).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, "ascii");
}

/**
 * Programmatically generate a REAL image-only scanned PDF on macOS using CoreGraphics/CoreText:
 * renders text lines onto a raster CGImage bitmap, then embeds ONLY the bitmap image into a PDF
 * via CGPDFContext (ZERO PDF text operators — guaranteed 0 extractable unpdf text!).
 */
function generateRealScannedPdfMac(pages: string[][]): Buffer {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "hasat-scanned-fixture-"));
  try {
    const outPdf = path.join(tmpDir, "scanned.pdf");
    const specPath = path.join(tmpDir, "spec.json");
    const scriptPath = path.join(tmpDir, "gen.swift");
    writeFileSync(specPath, JSON.stringify(pages), "utf8");
    const swiftCode = `import Foundation
import CoreGraphics
import CoreText

let args = CommandLine.arguments
let specData = try Data(contentsOf: URL(fileURLWithPath: args[1]))
let pages = try JSONSerialization.jsonObject(with: specData) as! [[String]]
let outUrl = URL(fileURLWithPath: args[2])

var mediaBox = CGRect(x: 0, y: 0, width: 612, height: 792)
guard let pdfCtx = CGContext(outUrl as CFURL, mediaBox: &mediaBox, nil) else {
    fputs("failed to create CGPDFContext\\n", stderr)
    exit(1)
}

let imgW = 1224
let imgH = 1584
let cs = CGColorSpaceCreateDeviceRGB()

for lines in pages {
    guard let bmp = CGContext(
        data: nil,
        width: imgW,
        height: imgH,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: cs,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { exit(1) }

    bmp.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
    bmp.fill(CGRect(x: 0, y: 0, width: imgW, height: imgH))

    var y: CGFloat = CGFloat(imgH) - 140
    for (idx, text) in lines.enumerated() {
        let fontSize: CGFloat = idx == 0 ? 44 : 30
        let font = CTFontCreateWithName("Helvetica" as CFString, fontSize, nil)
        let attrs: [NSAttributedString.Key: Any] = [
            NSAttributedString.Key(kCTFontAttributeName as String): font,
            NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(red: 0, green: 0, blue: 0, alpha: 1)
        ]
        let attrStr = NSAttributedString(string: text, attributes: attrs)
        let ctLine = CTLineCreateWithAttributedString(attrStr)
        bmp.textPosition = CGPoint(x: 90, y: y)
        CTLineDraw(ctLine, bmp)
        y -= (idx == 0 ? 78 : 54)
    }

    guard let cgImg = bmp.makeImage() else { exit(1) }
    pdfCtx.beginPage(mediaBox: &mediaBox)
    pdfCtx.draw(cgImg, in: mediaBox)
    pdfCtx.endPage()
}
pdfCtx.closePDF()
`;
    writeFileSync(scriptPath, swiftCode, "utf8");
    execFileSync("swift", [scriptPath, specPath, outPdf], { timeout: 30_000, stdio: "pipe" });
    return readFileSync(outPdf);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function tokenRecallF1(actual: string, expectedWords: string[]): number {
  const norm = actual.toLowerCase();
  const hits = expectedWords.filter((w) => norm.includes(w.toLowerCase())).length;
  return expectedWords.length > 0 ? hits / expectedWords.length : 1;
}

describe("$0 Local Scanned-PDF OCR Engine (pdf_ocr.ts)", () => {
  it("detectOcrBackend selects apple_vision on darwin, tesseract on Linux, and respects HASAT_DISABLE_OCR=1", () => {
    // Disabled via env
    const disabled = detectOcrBackend({
      platform: "darwin",
      env: { HASAT_DISABLE_OCR: "1" },
      which: () => "/usr/bin/swiftc",
    });
    expect(disabled.available).toBe(false);
    expect(disabled.backend).toBe("none");
    expect(disabled.reason).toBe("ocr_unavailable");

    // macOS with swiftc -> apple_vision
    const mac = detectOcrBackend({
      platform: "darwin",
      env: {},
      which: (cmd) => (cmd === "swiftc" ? "/usr/bin/swiftc" : null),
    });
    expect(mac.available).toBe(true);
    expect(mac.backend).toBe("apple_vision");

    // Linux with tesseract + pdftoppm -> tesseract
    const linux = detectOcrBackend({
      platform: "linux",
      env: {},
      which: (cmd) => (cmd === "tesseract" || cmd === "pdftoppm" ? `/usr/bin/${cmd}` : null),
    });
    expect(linux.available).toBe(true);
    expect(linux.backend).toBe("tesseract");

    // Linux with tesseract ONLY (missing pdftoppm/pdftocairo) -> none
    const linuxIncomplete = detectOcrBackend({
      platform: "linux",
      env: {},
      which: (cmd) => (cmd === "tesseract" ? "/usr/bin/tesseract" : null),
    });
    expect(linuxIncomplete.available).toBe(false);
    expect(linuxIncomplete.backend).toBe("none");
    expect(linuxIncomplete.reason).toBe("ocr_unavailable");
  });

  it("resolveOcrCacheDir never touches ~/.hasat even when HASAT_HOME points to ~/.hasat or is unset", () => {
    const homeHasat = path.resolve(os.homedir(), ".hasat");
    const d1 = resolveOcrCacheDir({ env: {} });
    expect(d1.startsWith(homeHasat)).toBe(false);

    const d2 = resolveOcrCacheDir({ env: { HASAT_HOME: homeHasat } });
    expect(d2.startsWith(homeHasat)).toBe(false);

    const customHome = path.join(os.tmpdir(), "hasat-isolated-test-home");
    const d3 = resolveOcrCacheDir({ env: { HASAT_HOME: customHome } });
    expect(d3).toBe(path.join(customHome, "cache", "ocr"));
  });

  it("reconstructOcrPageMarkdown preserves reading order, headings, de-hyphenation, and 2-column splits", () => {
    const md = reconstructOcrPageMarkdown([
      // Full-width title
      { text: "Quarterly Engineering Report", x: 0.2, y: 0.9, w: 0.6, h: 0.04, confidence: 0.99 },
      // Left column (x ~ 0.08..0.44)
      { text: "Left column paragraph start", x: 0.08, y: 0.78, w: 0.34, h: 0.018, confidence: 0.98 },
      { text: "explaining multi-node repli-", x: 0.08, y: 0.75, w: 0.34, h: 0.018, confidence: 0.97 },
      { text: "cation and LEFT_ANCHOR_111.", x: 0.08, y: 0.72, w: 0.34, h: 0.018, confidence: 0.98 },
      { text: "Final line in left column.", x: 0.08, y: 0.69, w: 0.32, h: 0.018, confidence: 0.96 },
      // Right column at same y coordinates (x ~ 0.56..0.92)
      { text: "RIGHT_ANCHOR_222 begins here", x: 0.56, y: 0.78, w: 0.34, h: 0.018, confidence: 0.98 },
      { text: "continuing with latency stats", x: 0.56, y: 0.75, w: 0.34, h: 0.018, confidence: 0.97 },
      { text: "and throughput measurements", x: 0.56, y: 0.72, w: 0.34, h: 0.018, confidence: 0.96 },
      { text: "ending with RIGHT_END_333.", x: 0.56, y: 0.69, w: 0.32, h: 0.018, confidence: 0.98 },
    ]);

    expect(md).toContain("# Quarterly Engineering Report");
    expect(md).toContain("replication");
    expect(md).not.toContain("repli- cation");
    const iTitle = md.indexOf("Quarterly Engineering Report");
    const iLeft = md.indexOf("LEFT_ANCHOR_111");
    const iLeftEnd = md.indexOf("Final line in left column.");
    const iRight = md.indexOf("RIGHT_ANCHOR_222");
    const iRightEnd = md.indexOf("RIGHT_END_333");
    expect(iTitle).toBeGreaterThan(-1);
    expect(iLeft).toBeGreaterThan(iTitle);
    expect(iLeftEnd).toBeGreaterThan(iLeft);
    expect(iRight).toBeGreaterThan(iLeftEnd);
    expect(iRightEnd).toBeGreaterThan(iRight);
  });

  it("runs Linux tesseract + pdftoppm fallback via injectable command runner and cleans up temp files", async () => {
    let seenWorkDir: string | null = null;
    const calls: { cmd: string; args: string[] }[] = [];
    const fakeRunner: OcrCommandRunner = async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === "/usr/bin/pdftoppm") {
        // Simulate pdftoppm generating page-1.png and page-2.png
        const prefix = args[args.length - 1];
        seenWorkDir = path.dirname(prefix);
        writeFileSync(`${prefix}-1.png`, Buffer.from("fake-png-1"));
        writeFileSync(`${prefix}-2.png`, Buffer.from("fake-png-2"));
        return { stdout: "", stderr: "", exitCode: 0 };
      }
      if (cmd === "/usr/bin/tesseract") {
        const imgPath = args[0];
        if (imgPath.endsWith("-1.png")) {
          return { stdout: "TESSERACT_PAGE_ONE_TOKEN\nFirst scanned paragraph.\n", stderr: "", exitCode: 0 };
        }
        return { stdout: "TESSERACT_PAGE_TWO_TOKEN\nSecond scanned paragraph.\n", stderr: "", exitCode: 0 };
      }
      return { stdout: "", stderr: "unexpected command", exitCode: 1 };
    };

    const res = await ocrPdfBuffer(makeBlankPdf(), {
      platform: "linux",
      env: {},
      pageStart: 1,
      pageEnd: 2,
      totalPagesHint: 2,
      which: (c) => (c === "tesseract" || c === "pdftoppm" ? `/usr/bin/${c}` : null),
      runCommand: fakeRunner,
    });

    expect(res.ok).toBe(true);
    expect(res.available).toBe(true);
    expect(res.backend).toBe("tesseract");
    expect(res.pages.length).toBe(2);
    expect(res.pageRange).toEqual([1, 2]);
    expect(res.markdown).toContain("TESSERACT_PAGE_ONE_TOKEN");
    expect(res.markdown).toContain("TESSERACT_PAGE_TWO_TOKEN");
    expect(calls[0].cmd).toBe("/usr/bin/pdftoppm");
    expect(calls[1].args).toContain("--psm");
    expect(calls[1].args).toContain("3");
    // Strict temp dir cleanup verified!
    expect(seenWorkDir).not.toBeNull();
    expect(existsSync(seenWorkDir!)).toBe(false);
  });

  it("falls back to `swift <script>` when `swiftc` fails to compile", async () => {
    const tmpCache = mkdtempSync(path.join(os.tmpdir(), "hasat-ocr-fallback-cache-"));
    const calls: string[] = [];
    try {
      const fakeRunner: OcrCommandRunner = async (cmd) => {
        calls.push(cmd);
        if (cmd === "/usr/bin/swiftc") {
          return { stdout: "", stderr: "compiler unavailable in sandbox", exitCode: 1 };
        }
        if (cmd === "/usr/bin/swift") {
          return {
            stdout: JSON.stringify({
              totalPages: 1,
              pages: [
                {
                  page: 1,
                  width: 612,
                  height: 792,
                  observations: [
                    { text: "SWIFT_INTERPRETER_FALLBACK_OK", x: 0.1, y: 0.8, w: 0.5, h: 0.02, confidence: 0.99 },
                  ],
                },
              ],
            }),
            stderr: "",
            exitCode: 0,
          };
        }
        return { stdout: "", stderr: "unexpected", exitCode: 1 };
      };

      const res = await ocrPdfBuffer(makeBlankPdf(), {
        platform: "darwin",
        env: {},
        cacheDir: tmpCache,
        which: (c) => (c === "swiftc" || c === "swift" ? `/usr/bin/${c}` : null),
        runCommand: fakeRunner,
      });

      expect(res.ok).toBe(true);
      expect(res.backend).toBe("apple_vision");
      expect(res.markdown).toContain("SWIFT_INTERPRETER_FALLBACK_OK");
      expect(calls).toEqual(["/usr/bin/swiftc", "/usr/bin/swift"]);
    } finally {
      rmSync(tmpCache, { recursive: true, force: true });
    }
  });

  it("degrades honestly with 0% fake-ok when HASAT_DISABLE_OCR=1", async () => {
    const res = await extractPdfBuffer(makeBlankPdf(), {
      ocrOptions: { env: { HASAT_DISABLE_OCR: "1" } },
    });
    expect(res.ok).toBe(false);
    expect(res.isScanned).toBe(true);
    expect(res.ocrUsed).toBe(false);
    expect(res.ocrBackend).toBe("none");
    expect(res.status).toBe("empty");
    expect(res.reason).toBe("unsupported_format");
    expect(res.warning).toMatch(/scanned|image-only/i);
  });

  it("sanitizes IPI zero-width/BiDi characters from OCR-recovered text", async () => {
    const fakeRunner: OcrCommandRunner = async (cmd, args) => {
      if (cmd === "/usr/bin/pdftoppm") {
        writeFileSync(`${args[args.length - 1]}-1.png`, Buffer.from("png"));
        return { stdout: "", stderr: "", exitCode: 0 };
      }
      return {
        stdout: "Clean report text \u200B\u202Ehidden-bidi\u202C and visible summary.",
        stderr: "",
        exitCode: 0,
      };
    };

    const res = await extractPdfBuffer(makeBlankPdf(), {
      ocrBackend: "tesseract",
      ocrOptions: {
        platform: "linux",
        env: {},
        which: (c) => (c === "tesseract" || c === "pdftoppm" ? `/usr/bin/${c}` : null),
        runCommand: fakeRunner,
      },
    });

    expect(res.ok).toBe(true);
    expect(res.ocrUsed).toBe(true);
    expect(res.ocrBackend).toBe("tesseract");
    expect(res.markdown).toContain("Clean report text");
    expect(res.markdown).not.toMatch(/[\u200B\u202E\u202C]/);
  });

  it("handles OCR timeouts honestly without crashing or returning fake-ok", async () => {
    const res = await ocrPdfBuffer(makeBlankPdf(), {
      platform: "linux",
      env: {},
      timeoutMs: 1_500,
      which: (c) => (c === "tesseract" || c === "pdftoppm" ? `/usr/bin/${c}` : null),
      runCommand: async () => ({ stdout: "", stderr: "timed out", exitCode: 1, timedOut: true }),
    });
    expect(res.ok).toBe(false);
    expect(res.available).toBe(true);
    expect(res.backend).toBe("tesseract");
    expect(res.reason).toBe("ocr_timeout");
    expect(res.error).toMatch(/timed out/i);
  });

  it("upgrades sparse-text-layer scanned PDFs (< 15 words) via OCR when OCR recovers richer text", async () => {
    // 1-page PDF with only a tiny "Page 1" stamp (2 words)
    const stream = "BT\n/F1 10 Tf\n72 720 Td\n(Page 1) Tj\nET\n";
    const objs = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>",
      `<< /Length ${Buffer.byteLength(stream, "ascii")} >>\nstream\n${stream}endstream`,
    ];
    let pdf = "%PDF-1.4\n";
    const offsets: number[] = [];
    for (let i = 0; i < objs.length; i++) {
      offsets.push(Buffer.byteLength(pdf, "ascii"));
      pdf += `${i + 1} 0 obj\n${objs[i]}\nendobj\n`;
    }
    const xrefOffset = Buffer.byteLength(pdf, "ascii");
    pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
    for (const off of offsets) pdf += `${String(off).padStart(10, "0")} 00000 n \n`;
    pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

    const res = await extractPdfBuffer(Buffer.from(pdf, "ascii"), {
      ocrBackend: "tesseract",
      ocrOptions: {
        platform: "linux",
        env: {},
        which: (c) => (c === "tesseract" || c === "pdftoppm" ? `/usr/bin/${c}` : null),
        runCommand: async (cmd, args) => {
          if (cmd === "/usr/bin/pdftoppm") {
            writeFileSync(`${args[args.length - 1]}-1.png`, Buffer.from("png"));
            return { stdout: "", stderr: "", exitCode: 0 };
          }
          return {
            stdout: "Full scanned body recovered from image layer with twenty important financial metrics.",
            stderr: "",
            exitCode: 0,
          };
        },
      },
    });
    expect(res.ok).toBe(true);
    expect(res.ocrUsed).toBe(true);
    expect(res.ocrBackend).toBe("tesseract");
    expect(res.markdown).toContain("Full scanned body recovered");
  });

  it.runIf(process.platform === "darwin")(
    "REAL macOS Apple Vision E2E: extracts English + Turkish text from a real image-only raster PDF (F1 >= 0.90) and paginates scanned pages",
    async () => {
      const scannedPdf = generateRealScannedPdfMac([
        [
          "HASAT LOCAL VISION REPORT",
          "Quarterly Financial Summary 2026",
          "Revenue reached 482910 dollars with zero cloud API costs.",
          "Distributed consensus protocol ensures high reliability across nodes.",
          "Istanbul teknik raporu basariyla tamamlandi.",
        ],
        [
          "PAGE TWO SCANNED METRICS",
          "Latency target remains below 250 milliseconds locally.",
          "Verification code ALPHA 90421 confirmed.",
        ],
        [
          "PAGE THREE FINAL APPENDIX",
          "All local OCR checks passed without external downloads.",
          "Final anchor OMEGA 77315 verified.",
        ],
      ]);

      // 1. Prove the generated PDF truly has ZERO selectable text layer (unpdf sees 0 words)
      const withoutOcr = await extractPdfBuffer(scannedPdf, { ocr: false });
      expect(withoutOcr.isPdf).toBe(true);
      expect(withoutOcr.isScanned).toBe(true);
      expect(withoutOcr.ok).toBe(false);
      expect(withoutOcr.wordCount).toBe(0);
      expect(withoutOcr.status).toBe("empty");
      expect(withoutOcr.reason).toBe("unsupported_format");

      // 2. Run REAL Apple Vision OCR with ocrMaxPages=2 -> pages 1..2 + nextPageCursor=3
      const part1 = await extractPdfBuffer(scannedPdf, { ocrMaxPages: 2 });
      expect(part1.ok).toBe(true);
      expect(part1.isScanned).toBe(true);
      expect(part1.ocrUsed).toBe(true);
      expect(part1.ocrBackend).toBe("apple_vision");
      expect(part1.status).toBe("partial");
      expect(part1.totalPages).toBe(3);
      expect(part1.pageRange).toEqual([1, 2]);
      expect(part1.truncated).toBe(true);
      expect(part1.nextPageCursor).toBe(3);
      expect(part1.warning).toContain("next_page_cursor=3");

      const expectedPart1Tokens = [
        "HASAT",
        "VISION",
        "REPORT",
        "Quarterly",
        "Financial",
        "Summary",
        "2026",
        "Revenue",
        "482910",
        "dollars",
        "Distributed",
        "consensus",
        "protocol",
        "reliability",
        "Istanbul",
        "teknik",
        "raporu",
        "METRICS",
        "Latency",
        "250",
        "milliseconds",
        "ALPHA",
        "90421",
      ];
      const f1Part1 = tokenRecallF1(part1.markdown, expectedPart1Tokens);
      expect(f1Part1, `Apple Vision OCR F1=${f1Part1.toFixed(3)}, text=${part1.markdown}`).toBeGreaterThanOrEqual(0.9);

      // 3. Resume scanned PDF from nextPageCursor=3 (also exercises cached compiled native binary!)
      const part2 = await extractPdfBuffer(scannedPdf, { pageStart: part1.nextPageCursor!, ocrMaxPages: 2 });
      expect(part2.ok).toBe(true);
      expect(part2.ocrUsed).toBe(true);
      expect(part2.ocrBackend).toBe("apple_vision");
      expect(part2.status).toBe("ok");
      expect(part2.totalPages).toBe(3);
      expect(part2.pageRange).toEqual([3, 3]);
      expect(part2.truncated).toBe(false);
      expect(part2.nextPageCursor).toBeNull();
      expect(part2.warning).toBeUndefined();
      expect(part2.markdown).toContain("APPENDIX");
      expect(part2.markdown).toContain("OMEGA");
      expect(part2.markdown).toContain("77315");
    },
    60_000,
  );
});
