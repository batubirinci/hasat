import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isPdfBytes, isPdfContentType } from "@hasat/shared";
import { extractPdfBuffer } from "../src/pdf_extract";

const FIXTURES_DIR = path.resolve(process.cwd(), ".edd/datasets/dev_replay/fixtures");

/** Minimal valid 1-page PDF with NO text operators (simulates an image-only scanned PDF). */
function makeEmptyScannedPdf(): Buffer {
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

function tokenF1(actual: string, expectedTokens: string[]): number {
  const norm = actual.toLowerCase();
  const hits = expectedTokens.filter((t) => norm.includes(t.toLowerCase())).length;
  return hits / expectedTokens.length;
}

describe("Local $0 Multi-Column Technical PDF Extractor (H_6 / S6)", () => {
  it("recognizes application/pdf content-type and %PDF- magic bytes", () => {
    expect(isPdfContentType("application/pdf")).toBe(true);
    expect(isPdfContentType("application/pdf; charset=binary")).toBe(true);
    expect(isPdfContentType("text/html")).toBe(false);

    const pdfBuf = readFileSync(path.join(FIXTURES_DIR, "s6_technical_report.pdf"));
    expect(isPdfBytes(pdfBuf)).toBe(true);
    expect(isPdfBytes(Buffer.from("<!doctype html><html></html>"))).toBe(false);
  });

  it("extracts Dev-Replay s6_technical_report.pdf with multi-column reading order, tables, code blocks, and p50 <= 500ms", async () => {
    const pdfBuf = readFileSync(path.join(FIXTURES_DIR, "s6_technical_report.pdf"));
    const res = await extractPdfBuffer(pdfBuf);

    expect(res.ok).toBe(true);
    expect(res.isPdf).toBe(true);
    expect(res.isScanned).toBe(false);
    expect(res.pages).toBe(1);
    expect(res.elapsedMs).toBeLessThanOrEqual(500);

    // Every verified anchor, table token, and code snippet token must be extracted
    const requiredTokens = [
      "S6_PDF_DOC_ID_2026",
      "S6_PDF_LEFT_COL_ANCHOR_31415",
      "S6_PDF_RIGHT_COL_ANCHOR_27182",
      "DirectHTTP",
      "ProtocolMD",
      "WarmBrowser",
      "PDFParser",
      "verify_pdf_extraction",
      "S6_PDF_TAIL_ANCHOR_88421",
    ];
    for (const tok of requiredTokens) {
      expect(res.markdown, `missing token ${tok}`).toContain(tok);
    }

    // Multi-column reading order invariant: ALL of left column (Section 1 + Section 2) appears BEFORE right column (Section 3 + Section 4)!
    const idxSec1 = res.markdown.indexOf("1. Executive Summary");
    const idxLeftAnchor = res.markdown.indexOf("S6_PDF_LEFT_COL_ANCHOR_31415");
    const idxSec2 = res.markdown.indexOf("2. Streaming & Memory Constraints");
    const idxSec3 = res.markdown.indexOf("3. Structured Tables & Code Preservation");
    const idxRightAnchor = res.markdown.indexOf("S6_PDF_RIGHT_COL_ANCHOR_27182");
    const idxSec4 = res.markdown.indexOf("4. Security & Sanitization");
    expect(idxSec1).toBeGreaterThan(-1);
    expect(idxLeftAnchor).toBeGreaterThan(idxSec1);
    expect(idxSec2).toBeGreaterThan(idxLeftAnchor);
    expect(idxSec3).toBeGreaterThan(idxSec2);
    expect(idxRightAnchor).toBeGreaterThan(idxSec3);
    expect(idxSec4).toBeGreaterThan(idxRightAnchor);

    // Table & code block preservation
    expect(res.tableCount).toBeGreaterThanOrEqual(1);
    expect(res.codeBlockCount).toBeGreaterThanOrEqual(1);
    expect(res.markdown).toContain("| DirectHTTP |");
    expect(res.markdown).toContain("```");

    const tableCodeTokens = ["Engine", "Transport", "DirectHTTP", "HTTP/2 fetch", "42", "0.94", "ProtocolMD", "WarmBrowser", "PDFParser", "135", "0.91", "def verify_pdf_extraction", "S6_PDF_TAIL_ANCHOR_88421"];
    expect(tokenF1(res.markdown, tableCodeTokens)).toBeGreaterThanOrEqual(0.95);
  });

  it("honestly detects image-only / scanned PDFs with ZERO fake_ok", async () => {
    const scanned = makeEmptyScannedPdf();
    const res = await extractPdfBuffer(scanned);
    expect(res.isPdf).toBe(true);
    expect(res.isScanned).toBe(true);
    expect(res.ok).toBe(false);
    expect(res.warning).toMatch(/scanned|image-only/i);
  });

  it("rejects non-PDF binary buffers cleanly without crashing", async () => {
    const png = readFileSync(path.join(FIXTURES_DIR, "s6_diagram.png"));
    const res = await extractPdfBuffer(png);
    expect(res.isPdf).toBe(false);
    expect(res.ok).toBe(false);
  });

  it("RT-07: extracts 130-page PDF completely under default maxPages=250 and emits mandatory warning + nextPageCursor when capped", async () => {
    const buildMultiPagePdf = (numPages: number): Buffer => {
      const objects: string[] = ["", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
      const addObj = (body: string) => {
        objects.push(body);
        return objects.length;
      };
      const pageIds: number[] = [];
      for (let p = 1; p <= numPages; p++) {
        const marker = p === 125 ? " PDF_PAGE_125_CANARY" : "";
        const stream = `BT\n/F1 12 Tf\n72 720 Td\n(Document Page ${p} of ${numPages}${marker}) Tj\nET\n`;
        const contentId = addObj(`<< /Length ${Buffer.byteLength(stream, "ascii")} >>\nstream\n${stream}endstream`);
        const pageId = addObj(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`);
        pageIds.push(pageId);
      }
      objects[0] = "<< /Type /Catalog /Pages 2 0 R >>";
      objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${numPages} >>`;
      const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n", "ascii")];
      const offsets: number[] = [0];
      let pos = chunks[0].length;
      for (let i = 0; i < objects.length; i++) {
        offsets.push(pos);
        const b = Buffer.from(`${i + 1} 0 obj\n${objects[i]}\nendobj\n`, "ascii");
        chunks.push(b);
        pos += b.length;
      }
      const xrefOffset = pos;
      let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
      for (let i = 1; i <= objects.length; i++) xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
      chunks.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`, "ascii"));
      return Buffer.concat(chunks);
    };

    const pdf130 = buildMultiPagePdf(130);
    const full = await extractPdfBuffer(pdf130);
    expect(full.ok).toBe(true);
    expect(full.pages).toBe(130);
    expect(full.extractedPages).toBe(130);
    expect(full.truncatedByPageCap).toBe(false);
    expect(full.nextPageCursor).toBeNull();
    expect(full.markdown).toContain("PDF_PAGE_125_CANARY");

    // Explicit smaller page cap MUST set truncatedByPageCap, non-null warning, and nextPageCursor
    const capped = await extractPdfBuffer(pdf130, { maxPages: 50 });
    expect(capped.ok).toBe(true);
    expect(capped.pages).toBe(130);
    expect(capped.extractedPages).toBe(50);
    expect(capped.truncatedByPageCap).toBe(true);
    expect(capped.nextPageCursor).toBe(51);
    expect(capped.warning).toMatch(/truncated at page cap/i);

    // Continue from pageStart=121 -> reaches page 125 canary!
    const tail = await extractPdfBuffer(pdf130, { pageStart: 121, maxPages: 20 });
    expect(tail.ok).toBe(true);
    expect(tail.pageStart).toBe(121);
    expect(tail.extractedPages).toBe(10);
    expect(tail.nextPageCursor).toBeNull();
    expect(tail.markdown).toContain("PDF_PAGE_125_CANARY");
  });
});
