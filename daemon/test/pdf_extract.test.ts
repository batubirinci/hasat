import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isPdfBytes, isPdfContentType } from "@hasat/shared";
import { extractPdfBuffer } from "../src/pdf_extract";

const FIXTURES_DIR = path.resolve(process.cwd(), "daemon/test/fixtures/dev_replay/fixtures");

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

  it("Dal-3 G1: rejoins kerning/ligature-split LaTeX chunks, de-hyphenates wrapped prose, strips Type3 control chars, and keeps centered headers above 2-column prose", async () => {
    // Build a synthetic 1-page 2-column LaTeX-style PDF with:
    // - Full-width title + narrower centered affiliation crossing page center x=306
    // - Kerning/ligature splits via TJ adjustments ("al"+"gorithm", "fi"+"gure", "e"+"ffi"+"ciency")
    // - Wrapped prose hyphenation ("repli-\ncated", "under-\nstandable") AND compound hyphen ("high-\nspeed")
    // - Left column (x=68..280) and right column (x=325..540) at the same y coordinates
    const stream = [
      "BT",
      "/F1 16 Tf",
      "120 740 Td (Scalable Distributed Consensus Protocol) Tj",
      "/F1 11 Tf",
      "1 0 0 1 258 720 Tm (Systems Research Lab) Tj",
      "/F1 10 Tf",
      // Left column: kerning-split words + wrapped hyphenation + compound hyphen
      "1 0 0 1 68 680 Tm [(al) -5 (gorithm) -250 (e) -5 (ffi) -5 (ciency) -250 (repli-)] TJ",
      "1 0 0 1 68 666 Tm [(cated) -250 (across) -250 (nodes) -250 (with) -250 (high-)] TJ",
      "1 0 0 1 68 652 Tm [(speed) -250 (recovery) -250 (and) -250 (fi) -5 (gure) -250 (one.)] TJ",
      "1 0 0 1 68 638 Tm (LEFT_COL_END_TOKEN_101) Tj",
      // Right column at the exact same y coordinates: must appear AFTER all of left column!
      "1 0 0 1 328 680 Tm [(RIGHT_COL_START_TOKEN_202) -250 (under-)] TJ",
      "1 0 0 1 328 666 Tm (standable design simplifies) Tj",
      "1 0 0 1 328 652 Tm (leader election and safety) Tj",
      "1 0 0 1 328 638 Tm (RIGHT_COL_END_TOKEN_303) Tj",
      "ET",
    ].join("\n");

    const objs = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>",
      `<< /Length ${Buffer.byteLength(stream, "ascii")} >>\nstream\n${stream}\nendstream`,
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

    const res = await extractPdfBuffer(Buffer.from(pdf, "ascii"));
    expect(res.ok).toBe(true);
    // Kerning & ligature chunks joined without spurious spaces
    expect(res.markdown).toContain("algorithm");
    expect(res.markdown).toContain("efficiency");
    expect(res.markdown).toContain("figure");
    expect(res.markdown).not.toMatch(/\bal\s+gorithm\b/);
    expect(res.markdown).not.toMatch(/\bfi\s+gure\b/);
    // Wrapped prose words de-hyphenated; compound modifier keeps hyphen without extra space
    expect(res.markdown).toContain("replicated");
    expect(res.markdown).toContain("understandable");
    expect(res.markdown).toContain("high-speed");
    expect(res.markdown).not.toContain("repli- cated");
    expect(res.markdown).not.toContain("under- standable");
    // Centered affiliation stays before columns, and ALL of left column appears BEFORE right column!
    const idxTitle = res.markdown.indexOf("Scalable Distributed Consensus Protocol");
    const idxAffil = res.markdown.indexOf("Systems Research Lab");
    const idxLeftEnd = res.markdown.indexOf("LEFT_COL_END_TOKEN_101");
    const idxRightStart = res.markdown.indexOf("RIGHT_COL_START_TOKEN_202");
    const idxRightEnd = res.markdown.indexOf("RIGHT_COL_END_TOKEN_303");
    expect(idxTitle).toBeGreaterThan(-1);
    expect(idxAffil).toBeGreaterThan(idxTitle);
    expect(idxLeftEnd).toBeGreaterThan(idxAffil);
    expect(idxRightStart).toBeGreaterThan(idxLeftEnd);
    expect(idxRightEnd).toBeGreaterThan(idxRightStart);
  });

  it("paginates a 270-page PDF losslessly in 2 calls via page_cursor (1..250 -> 251..270) and rejects out-of-range cursor honestly", async () => {
    const build270PagePdf = (numPages: number): Buffer => {
      const objects: string[] = ["", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
      const addObj = (body: string) => {
        objects.push(body);
        return objects.length;
      };
      const pageIds: number[] = [];
      for (let p = 1; p <= numPages; p++) {
        const marker =
          p === 1
            ? " PDF_HEAD_CANARY_001"
            : p === 250
              ? " PDF_BOUNDARY_CANARY_250"
              : p === 251
                ? " PDF_RESUME_CANARY_251"
                : p === 265
                  ? " PDF_TAIL_CANARY_265"
                  : "";
        const stream = `BT\n/F1 12 Tf\n72 720 Td\n(Long Technical Specification Page ${p} of ${numPages}${marker}) Tj\nET\n`;
        const contentId = addObj(`<< /Length ${Buffer.byteLength(stream, "ascii")} >>\nstream\n${stream}endstream`);
        const pageId = addObj(
          `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`,
        );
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
      chunks.push(
        Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`, "ascii"),
      );
      return Buffer.concat(chunks);
    };

    const pdf270 = build270PagePdf(270);

    // Call 1: default window 1..250 -> truncated=true, nextPageCursor=251
    const part1 = await extractPdfBuffer(pdf270);
    expect(part1.ok).toBe(true);
    expect(part1.status).toBe("partial");
    expect(part1.totalPages).toBe(270);
    expect(part1.pages).toBe(270);
    expect(part1.pageStart).toBe(1);
    expect(part1.pageRange).toEqual([1, 250]);
    expect(part1.extractedPages).toBe(250);
    expect(part1.truncated).toBe(true);
    expect(part1.truncatedByPageCap).toBe(true);
    expect(part1.nextPageCursor).toBe(251);
    expect(part1.warning).toContain("next_page_cursor=251");
    expect(part1.markdown).toContain("PDF_HEAD_CANARY_001");
    expect(part1.markdown).toContain("PDF_BOUNDARY_CANARY_250");
    expect(part1.markdown).not.toContain("PDF_TAIL_CANARY_265");

    // Call 2: resume from nextPageCursor=251 -> pages 251..270, truncated=false, nextPageCursor=null
    const part2 = await extractPdfBuffer(pdf270, { pageStart: part1.nextPageCursor! });
    expect(part2.ok).toBe(true);
    expect(part2.status).toBe("ok");
    expect(part2.totalPages).toBe(270);
    expect(part2.pageStart).toBe(251);
    expect(part2.pageRange).toEqual([251, 270]);
    expect(part2.extractedPages).toBe(20);
    expect(part2.truncated).toBe(false);
    expect(part2.truncatedByPageCap).toBe(false);
    expect(part2.nextPageCursor).toBeNull();
    expect(part2.warning).toBeUndefined();
    expect(part2.markdown).toContain("PDF_RESUME_CANARY_251");
    expect(part2.markdown).toContain("PDF_TAIL_CANARY_265");

    // Out-of-range page_cursor -> honest empty, 0% fake-ok
    const pastEnd = await extractPdfBuffer(pdf270, { pageStart: 300 });
    expect(pastEnd.ok).toBe(false);
    expect(pastEnd.status).toBe("empty");
    expect(pastEnd.extractedPages).toBe(0);
    expect(pastEnd.pageRange).toBeNull();
    expect(pastEnd.nextPageCursor).toBeNull();
    expect(pastEnd.warning).toMatch(/exceeds total pages/i);
  });
});
