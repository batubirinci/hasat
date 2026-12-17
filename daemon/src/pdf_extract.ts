import { isPdfBytes } from "@hasat/shared";
import { getDocumentProxy } from "unpdf";
import { sanitizeTextPlane } from "./ipi_sanitize";
import { DEFAULT_OCR_MAX_PAGES, ocrPdfBuffer, type OcrBackend, type OcrPdfOptions } from "./pdf_ocr";

export const DEFAULT_PDF_MAX_PAGES = 250;

export type PdfExtractOptions = {
  /** 1-based starting page index (default: 1). */
  pageStart?: number;
  /** Maximum number of pages to extract starting at `pageStart` (default: 250). */
  maxPages?: number;
  /** Automatically run $0 local OCR when PDF has no/sparse text layer (default: true). */
  ocr?: boolean;
  /** Maximum pages to OCR in a single call when OCR triggers (default: 25). */
  ocrMaxPages?: number;
  /** Preferred OCR backend ("auto" | "apple_vision" | "tesseract"). */
  ocrBackend?: "auto" | "apple_vision" | "tesseract";
  /** Optional low-level OCR options (timeout, languages, signal, or test DI hooks). */
  ocrOptions?: Pick<
    OcrPdfOptions,
    "timeoutMs" | "signal" | "languages" | "cacheDir" | "platform" | "env" | "which" | "runCommand"
  >;
  disableIpiSanitize?: boolean;
};

export type PdfExtractResult = {
  ok: boolean;
  isPdf: boolean;
  isScanned: boolean;
  pages: number;
  totalPages: number;
  pageStart: number;
  /** 1-based inclusive [startPage, endPage] extracted in this call, or null if 0 pages extracted. */
  pageRange: [number, number] | null;
  extractedPages: number;
  /** True when more pages remain after `pageRange[1]` (use `nextPageCursor` to continue). */
  truncated: boolean;
  truncatedByPageCap: boolean;
  /** 1-based page number to pass as `pageStart` to continue reading if truncated, else null. */
  nextPageCursor: number | null;
  /** Whether $0 local OCR produced the returned text. */
  ocrUsed: boolean;
  /** OCR backend used ("apple_vision" | "tesseract" | "none"). */
  ocrBackend: OcrBackend;
  /** Average OCR confidence in [0..1] when `ocrUsed === true`. */
  ocrConfidence?: number;
  status: "ok" | "partial" | "empty" | "error";
  reason?: "unsupported_format" | "error";
  title: string;
  markdown: string;
  wordCount: number;
  tableCount: number;
  codeBlockCount: number;
  elapsedMs: number;
  warning?: string;
  error?: string;
};

type PdfSpan = {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  endX: number;
  fontName: string;
  isMonospace: boolean;
  spaceBefore?: boolean;
};

type PdfRow = {
  y: number;
  height: number;
  spans: PdfSpan[];
  minX: number;
  maxX: number;
  isMonospace: boolean;
};

const MONO_FONT_RE = /courier|mono|consolas|menlo|inconsolata|fira\s*code|jetbrains|source\s*code|fixed|typewriter|cmtt/i;
// Strip ASCII control characters (often emitted by Type3 math fonts without ToUnicode CMap) while keeping tab/space
const PDF_CTRL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;
const COMPOUND_HYPHEN_PREFIXES = new Set([
  "self",
  "non",
  "well",
  "high",
  "low",
  "real",
  "open",
  "full",
  "half",
  "long",
  "short",
  "large",
  "peer",
  "single",
  "double",
  "two",
  "three",
  "client",
  "server",
  "zero",
  "cross",
  "multi",
  "read",
  "write",
  "end",
]);

/** Character-length-weighted median height of a row's spans (prevents a single tall inline math glyph/superscript from turning prose into a heading). */
function weightedMedianHeight(spans: PdfSpan[]): number {
  if (!spans.length) return 10;
  const weighted = spans
    .map((s) => ({ h: s.height, w: Math.max(1, s.text.trim().length) }))
    .sort((a, b) => a.h - b.h);
  const totalW = weighted.reduce((acc, item) => acc + item.w, 0);
  let seen = 0;
  for (const item of weighted) {
    seen += item.w;
    if (seen >= totalW / 2) return item.h;
  }
  return weighted[weighted.length - 1].h;
}

function groupIntoRows(spans: PdfSpan[]): PdfRow[] {
  if (!spans.length) return [];
  // Sort top-to-bottom (descending PDF y), then left-to-right (ascending x)
  const sorted = [...spans].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: PdfRow[] = [];

  for (const sp of sorted) {
    const tol = Math.max(2.5, sp.height * 0.42);
    let target = rows.find((r) => Math.abs(r.y - sp.y) <= tol);
    if (!target) {
      target = { y: sp.y, height: sp.height, spans: [], minX: sp.x, maxX: sp.endX, isMonospace: true };
      rows.push(target);
    }
    target.spans.push(sp);
    if (sp.x < target.minX) target.minX = sp.x;
    if (sp.endX > target.maxX) target.maxX = sp.endX;
    if (!sp.isMonospace) target.isMonospace = false;
  }

  // Sort spans within each row left-to-right, compute dominant row height, and sort rows top-to-bottom
  for (const r of rows) {
    r.spans.sort((a, b) => a.x - b.x);
    r.height = weightedMedianHeight(r.spans);
  }
  rows.sort((a, b) => b.y - a.y);
  return rows;
}

/** Estimate median glyph advance width of a row's spans (0 if unavailable). */
function medianCharWidth(spans: PdfSpan[]): number {
  const widths: number[] = [];
  for (const sp of spans) {
    const len = sp.text.length;
    if (len >= 2 && sp.width > 0) widths.push(sp.width / len);
  }
  if (!widths.length) return 0;
  widths.sort((a, b) => a - b);
  return widths[Math.floor(widths.length / 2)];
}

/** Join horizontally adjacent spans on the same row using font-relative advance gap thresholds (fixes kerning/ligature/per-glyph splits). */
function joinSpans(spans: PdfSpan[], preserveIndent = false, baseX = 0): string {
  if (!spans.length) return "";
  const medCharW = medianCharWidth(spans);
  let out = "";
  if (preserveIndent && spans[0].x > baseX + 2) {
    const charW = medCharW > 1 ? medCharW : Math.max(spans[0].height * 0.55, 4);
    const spaces = Math.max(0, Math.min(32, Math.round((spans[0].x - baseX) / charW)));
    out += " ".repeat(spaces);
  }
  for (let i = 0; i < spans.length; i++) {
    const cur = spans[i];
    if (i > 0) {
      const prev = spans[i - 1];
      const gap = cur.x - prev.endX;
      const refFont = Math.min(prev.height, cur.height);
      const spaceThreshold =
        medCharW > 0
          ? Math.max(refFont * 0.16, Math.min(medCharW * 0.42, refFont * 0.25))
          : Math.max(1.2, refFont * 0.20);
      const hasExplicitSpace = Boolean(cur.spaceBefore && gap >= -refFont * 0.1);
      if ((gap >= spaceThreshold || hasExplicitSpace) && !out.endsWith(" ") && !cur.text.startsWith(" ")) {
        if (preserveIndent && gap >= spaceThreshold * 2) {
          const charW = medCharW > 1 ? medCharW : Math.max(refFont * 0.55, 4);
          const count = Math.max(1, Math.min(16, Math.round(gap / charW)));
          out += " ".repeat(count);
        } else {
          out += " ";
        }
      }
    }
    out += cur.text;
  }
  return preserveIndent ? out.replace(/\s+$/, "") : out.replace(/[ \t]+/g, " ").trim();
}

/** Split a row into distinct cells separated by wide horizontal gaps (for table detection). */
function splitRowCells(row: PdfRow, minGap = 12): { x: number; endX: number; text: string }[] {
  const cells: { x: number; endX: number; spans: PdfSpan[] }[] = [];
  for (const sp of row.spans) {
    const prev = cells[cells.length - 1];
    if (!prev || sp.x - prev.endX >= minGap) {
      cells.push({ x: sp.x, endX: sp.endX, spans: [sp] });
    } else {
      prev.spans.push(sp);
      if (sp.endX > prev.endX) prev.endX = sp.endX;
    }
  }
  return cells.map((c) => ({ x: c.x, endX: c.endX, text: joinSpans(c.spans) })).filter((c) => c.text.length > 0);
}

/** Find a clean vertical gutter splitting a contiguous row slice into two prose columns. */
function detectTwoColumnGutter(rows: PdfRow[], pageWidth: number, allowCrossing = false): number | null {
  if (rows.length < 3) return null;
  const lo = pageWidth * 0.36;
  const hi = pageWidth * 0.64;

  // Try candidate gutter positions in the middle band
  let bestGutter: number | null = null;
  let bestScore = -Infinity;

  for (let gx = Math.floor(lo); gx <= Math.ceil(hi); gx += 2) {
    let leftRows = 0;
    let rightRows = 0;
    let bothSides = 0;
    let crossedRows = 0;
    let minClearance = 30;

    for (const r of rows) {
      let hasLeft = false;
      let hasRight = false;
      let rowCrossed = false;
      for (const sp of r.spans) {
        if (sp.x < gx - 2 && sp.endX > gx + 2) {
          rowCrossed = true;
          break;
        }
        const mid = (sp.x + sp.endX) / 2;
        if (mid < gx) {
          hasLeft = true;
          minClearance = Math.min(minClearance, Math.max(0, gx - sp.endX));
        } else {
          hasRight = true;
          minClearance = Math.min(minClearance, Math.max(0, sp.x - gx));
        }
      }
      if (rowCrossed) {
        crossedRows++;
        if (!allowCrossing) break;
        continue;
      }
      if (hasLeft) leftRows++;
      if (hasRight) rightRows++;
      if (hasLeft && hasRight) bothSides++;
    }

    if (!allowCrossing && crossedRows > 0) continue;
    const minBoth = allowCrossing ? 3 : 2;
    const maxCrossed = allowCrossing ? Math.max(2, Math.floor(rows.length * 0.25)) : 0;
    if (
      leftRows >= 3 &&
      rightRows >= 3 &&
      bothSides >= minBoth &&
      crossedRows <= maxCrossed &&
      (!allowCrossing || bothSides >= crossedRows * 2)
    ) {
      const score =
        bothSides * 20 +
        Math.min(leftRows, rightRows) * 2 -
        crossedRows * 25 +
        Math.min(minClearance, 20) -
        Math.abs(gx - pageWidth * 0.5) * 0.05;
      if (score > bestScore) {
        bestScore = score;
        bestGutter = gx;
      }
    }
  }
  return bestGutter;
}

/** Whether a row looks like a structured table row (>= 3 horizontally separated cells with wide column gaps). */
function isTableCandidateRow(row: PdfRow): boolean {
  if (row.isMonospace) return false;
  const cells = splitRowCells(row, 18);
  return cells.length >= 3;
}

/** Whether a contiguous slice of rows forms a true multi-column table (3+ vertically aligned columns, not 2-column prose). */
function isTrueTableRun(rows: PdfRow[], pageWidth: number): boolean {
  if (rows.length < 2) return false;
  const parsed = rows.map((r) => splitRowCells(r, 18));
  const counts = parsed.map((c) => c.length);
  const minC = Math.min(...counts);
  const maxC = Math.max(...counts);
  if (minC < 3 || maxC - minC > 1) return false;

  // Verify vertical column alignment across rows (cell centers within tolerance of header column centers)
  const refCenters = parsed[0].map((c) => (c.x + c.endX) / 2);
  let alignedRows = 0;
  for (const cells of parsed) {
    let matchedCols = 0;
    for (const cell of cells) {
      const cx = (cell.x + cell.endX) / 2;
      if (refCenters.some((rc) => Math.abs(rc - cx) <= 22)) matchedCols++;
    }
    if (matchedCols >= Math.min(cells.length, refCenters.length)) alignedRows++;
  }
  if (alignedRows < Math.ceil(rows.length * 0.8)) return false;

  // If a clean 2-column prose gutter exists AND no span crosses the middle of the page,
  // only accept as a table if we have >= 4 uniformly aligned columns (eliminates justified 2-col prose false positives).
  const gutter = detectTwoColumnGutter(rows, pageWidth);
  if (gutter !== null && minC < 4) return false;

  return true;
}

function escapeMdCell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function renderPdfTable(rows: PdfRow[]): string {
  const parsed = rows.map((r) => splitRowCells(r, 18));
  const colCount = Math.max(...parsed.map((c) => c.length));
  if (colCount < 2) return rows.map((r) => joinSpans(r.spans)).join("\n");
  const pad = (cells: { text: string }[]) => Array.from({ length: colCount }, (_, i) => escapeMdCell(cells[i]?.text ?? ""));
  const header = pad(parsed[0]);
  const sep = Array.from({ length: colCount }, () => "---");
  const body = parsed.slice(1).map(pad);
  return [`| ${header.join(" | ")} |`, `| ${sep.join(" | ")} |`, ...body.map((r) => `| ${r.join(" | ")} |`)].join("\n");
}

/** How to join two consecutive wrapped prose lines in the same column when the first ends with a hyphen. */
function hyphenJoinMode(prevLine: string, nextLine: string): "strip" | "keep" | "space" {
  if (!prevLine.endsWith("-") || prevLine.endsWith("--")) return "space";
  if (/(?:https?:\/\/|\/[^\s]+-)$/.test(prevLine)) return "space";
  const prevMatch = /(?:^|[\s([{"'“])([A-Za-z]{2,})-$/.exec(prevLine);
  if (!prevMatch) return "space";
  const stem = prevMatch[1];
  if (/^[A-Z]{2,}$/.test(stem)) return "space";
  if (!/^[a-z]{2,}/.test(nextLine)) return "space";
  // Compound hyphenated modifiers ("high-\nspeed" -> "high-speed") keep the hyphen without injecting a space;
  // ordinary wrapped prose words ("algo-\nrithm" -> "algorithm") strip the soft line-break hyphen.
  return COMPOUND_HYPHEN_PREFIXES.has(stem.toLowerCase()) ? "keep" : "strip";
}

function appendProseLine(curPara: string[], nextLine: string): void {
  if (curPara.length > 0) {
    const mode = hyphenJoinMode(curPara[curPara.length - 1], nextLine);
    if (mode === "strip") {
      curPara[curPara.length - 1] = curPara[curPara.length - 1].slice(0, -1) + nextLine;
      return;
    }
    if (mode === "keep") {
      curPara[curPara.length - 1] = curPara[curPara.length - 1] + nextLine;
      return;
    }
  }
  curPara.push(nextLine);
}

function renderProseLines(rows: PdfRow[], bodyFontSize: number): string {
  if (!rows.length) return "";
  const paragraphs: string[] = [];
  let curPara: string[] = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const line = joinSpans(r.spans);
    if (!line) continue;

    const hasLettersOrDigits = /[A-Za-z0-9\p{L}]/u.test(line);
    const isHeading = hasLettersOrDigits && r.height >= bodyFontSize * 1.25 && line.length < 140;
    const prevY = i > 0 ? rows[i - 1].y : r.y;
    const yGap = prevY - r.y;
    const isParaBreak = i > 0 && yGap > Math.max(r.height * 1.75, 16);

    if (isHeading) {
      if (curPara.length) {
        paragraphs.push(curPara.join(" "));
        curPara = [];
      }
      const prefix = r.height >= bodyFontSize * 1.5 ? "# " : "## ";
      paragraphs.push(`${prefix}${line}`);
      continue;
    }

    if (isParaBreak && curPara.length) {
      paragraphs.push(curPara.join(" "));
      curPara = [];
    }

    // Numbered section heading inside body (e.g. "1. Executive Summary")
    if (/^\d+\.\s+[A-Z]/.test(line) && line.length < 90 && (i === 0 || isParaBreak)) {
      if (curPara.length) {
        paragraphs.push(curPara.join(" "));
        curPara = [];
      }
      paragraphs.push(`## ${line}`);
      continue;
    }

    appendProseLine(curPara, line);
  }
  if (curPara.length) paragraphs.push(curPara.join(" "));
  return paragraphs.join("\n\n");
}

function renderTwoColumnSlice(slice: PdfRow[], gutter: number, bodyFontSize: number, blocks: string[]): void {
  if (!slice.length) return;
  const leftRows: PdfRow[] = [];
  const rightRows: PdfRow[] = [];
  for (const r of slice) {
    const ls: PdfSpan[] = [];
    const rs: PdfSpan[] = [];
    for (const sp of r.spans) {
      if ((sp.x + sp.endX) / 2 < gutter) ls.push(sp);
      else rs.push(sp);
    }
    if (ls.length) {
      leftRows.push({
        y: r.y,
        height: weightedMedianHeight(ls),
        spans: ls,
        minX: Math.min(...ls.map((s) => s.x)),
        maxX: Math.max(...ls.map((s) => s.endX)),
        isMonospace: ls.every((s) => s.isMonospace),
      });
    }
    if (rs.length) {
      rightRows.push({
        y: r.y,
        height: weightedMedianHeight(rs),
        spans: rs,
        minX: Math.min(...rs.map((s) => s.x)),
        maxX: Math.max(...rs.map((s) => s.endX)),
        isMonospace: rs.every((s) => s.isMonospace),
      });
    }
  }
  const leftMd = renderProseLines(leftRows, bodyFontSize);
  const rightMd = renderProseLines(rightRows, bodyFontSize);
  if (leftMd) blocks.push(leftMd);
  if (rightMd) blocks.push(rightMd);
}

function reconstructPageMarkdown(
  rows: PdfRow[],
  pageWidth: number,
): { markdown: string; tableCount: number; codeBlockCount: number; firstTitle: string } {
  if (!rows.length) return { markdown: "", tableCount: 0, codeBlockCount: 0, firstTitle: "" };

  // Estimate median body font size
  const heights = rows.map((r) => r.height).sort((a, b) => a - b);
  const bodyFontSize = heights[Math.floor(heights.length / 2)] || 10;

  const blocks: string[] = [];
  let tableCount = 0;
  let codeBlockCount = 0;
  let firstTitle = "";

  let i = 0;
  while (i < rows.length) {
    const row = rows[i];

    // 1. Monospace code block run
    if (row.isMonospace) {
      const codeRows: PdfRow[] = [];
      while (i < rows.length && rows[i].isMonospace) {
        codeRows.push(rows[i]);
        i++;
      }
      const baseX = Math.min(...codeRows.map((r) => r.minX));
      const lines = codeRows.map((r) => joinSpans(r.spans, true, baseX));
      codeBlockCount++;
      blocks.push(`\`\`\`\n${lines.join("\n")}\n\`\`\``);
      continue;
    }

    // 2. Structured table run (>= 2 consecutive rows forming a true >= 3-column table, NOT 2-column justified prose)
    if (isTableCandidateRow(row) && i + 1 < rows.length && isTableCandidateRow(rows[i + 1])) {
      let j = i;
      const candidate: PdfRow[] = [];
      while (j < rows.length && isTableCandidateRow(rows[j])) {
        if (candidate.length > 0 && candidate[candidate.length - 1].y - rows[j].y > Math.max(rows[j].height * 3.5, 32)) {
          break;
        }
        candidate.push(rows[j]);
        j++;
      }
      if (isTrueTableRun(candidate, pageWidth)) {
        i = j;
        tableCount++;
        blocks.push(renderPdfTable(candidate));
        continue;
      }
    }

    // 3. Collect non-monospace prose band until a full-width line, monospace code block, or confirmed table run
    const bandStart = i;
    const band: PdfRow[] = [];
    while (i < rows.length && !rows[i].isMonospace) {
      if (band.length > 0 && isTableCandidateRow(rows[i]) && i + 1 < rows.length && isTableCandidateRow(rows[i + 1])) {
        let j = i;
        const cand: PdfRow[] = [];
        while (j < rows.length && isTableCandidateRow(rows[j])) {
          if (cand.length > 0 && cand[cand.length - 1].y - rows[j].y > Math.max(rows[j].height * 3.5, 32)) break;
          cand.push(rows[j]);
          j++;
        }
        if (isTrueTableRun(cand, pageWidth)) break;
      }
      // If a single span crosses the page center band (e.g. full-width title, centered affiliation, or wide caption), split the band
      const spansMiddle = rows[i].spans.some((sp) => sp.x < pageWidth * 0.48 && sp.endX > pageWidth * 0.52);
      if (spansMiddle) {
        if (band.length === 0) {
          band.push(rows[i]);
          i++;
        }
        break;
      }
      band.push(rows[i]);
      i++;
    }

    if (band.length === 0 && i === bandStart) {
      band.push(rows[i]);
      i++;
    }

    const gutter = detectTwoColumnGutter(band, pageWidth, true);
    if (gutter !== null) {
      // Partition band vertically around full-width / centered rows crossing the gutter (e.g. centered affiliation, captions, page footers)
      // so they stay in natural vertical order while contiguous 2-column regions emit LEFT column before RIGHT column!
      let twoColSlice: PdfRow[] = [];
      let fullWidthSlice: PdfRow[] = [];
      const flushTwoCol = () => {
        if (!twoColSlice.length) return;
        renderTwoColumnSlice(twoColSlice, gutter, bodyFontSize, blocks);
        twoColSlice = [];
      };
      const flushFullWidth = () => {
        if (!fullWidthSlice.length) return;
        const md = renderProseLines(fullWidthSlice, bodyFontSize);
        if (!firstTitle && fullWidthSlice[0] && fullWidthSlice[0].height >= bodyFontSize * 1.25) {
          firstTitle = joinSpans(fullWidthSlice[0].spans);
        }
        if (md) blocks.push(md);
        fullWidthSlice = [];
      };

      for (const r of band) {
        const crossesGutter = r.spans.some((sp) => sp.x < gutter - 2 && sp.endX > gutter + 2);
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
    } else {
      const md = renderProseLines(band, bodyFontSize);
      if (!firstTitle && band[0] && band[0].height >= bodyFontSize * 1.25) {
        firstTitle = joinSpans(band[0].spans);
      }
      if (md) blocks.push(md);
    }
  }

  return {
    markdown: blocks.join("\n\n").replace(/\n{3,}/g, "\n\n").trim(),
    tableCount,
    codeBlockCount,
    firstTitle,
  };
}

/**
 * Local $0 multi-column technical PDF extractor (H_6).
 * Preserves column reading order (left column before right column), tables as GFM Markdown,
 * monospace code blocks with indentation, and detects image-only scanned PDFs honestly.
 */
export async function extractPdfBuffer(bytes: Uint8Array | Buffer, opts: PdfExtractOptions = {}): Promise<PdfExtractResult> {
  const t0 = performance.now();
  const maxPages = Math.max(1, Math.floor(opts.maxPages ?? DEFAULT_PDF_MAX_PAGES));
  const requestedStart = Math.max(1, Math.floor(opts.pageStart ?? 1));
  const disableIpi = opts.disableIpiSanitize ?? process.env.HASAT_DISABLE_IPI_SANITIZE === "1";

  if (!isPdfBytes(bytes)) {
    return {
      ok: false,
      isPdf: false,
      isScanned: false,
      pages: 0,
      totalPages: 0,
      pageStart: requestedStart,
      pageRange: null,
      extractedPages: 0,
      truncated: false,
      truncatedByPageCap: false,
      nextPageCursor: null,
      ocrUsed: false,
      ocrBackend: "none",
      status: "error",
      reason: "unsupported_format",
      title: "",
      markdown: "",
      wordCount: 0,
      tableCount: 0,
      codeBlockCount: 0,
      elapsedMs: performance.now() - t0,
      error: "not a valid PDF file (missing %PDF- signature)",
    };
  }

  try {
    const doc = await getDocumentProxy(new Uint8Array(bytes));
    const totalPages = doc.numPages;
    const startPage = Math.min(requestedStart, Math.max(1, totalPages));
    const endPage = totalPages > 0 && requestedStart <= totalPages ? Math.min(totalPages, startPage + maxPages - 1) : startPage - 1;
    const extractedPages = endPage >= startPage ? endPage - startPage + 1 : 0;
    const pageRange: [number, number] | null = extractedPages > 0 ? [startPage, endPage] : null;
    const pageMarkdowns: string[] = [];
    let totalTables = 0;
    let totalCodeBlocks = 0;
    let detectedTitle = "";

    for (let p = startPage; p <= endPage; p++) {
      const page = await doc.getPage(p);
      const viewport = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      const styles = (tc.styles ?? {}) as Record<string, { fontFamily?: string }>;
      const spans: PdfSpan[] = [];

      let pendingSpaceY: number | null = null;
      for (const rawItem of tc.items) {
        if (!("str" in rawItem)) continue;
        const cleaned = rawItem.str.replace(PDF_CTRL_RE, "");
        const transform = rawItem.transform as number[];
        const x = transform[4] ?? 0;
        const y = transform[5] ?? 0;
        if (!cleaned) continue;
        if (!cleaned.trim()) {
          // Preserve explicit PDF space glyphs so tight italic/math word boundaries don't glue together
          if (cleaned.length > 0) pendingSpaceY = y;
          continue;
        }
        const scaleX = Math.hypot(transform[0] ?? 0, transform[1] ?? 0);
        const scaleY = Math.hypot(transform[2] ?? 0, transform[3] ?? 0);
        const rawH = Math.abs(rawItem.height || 0);
        const height = scaleX >= 1 ? scaleX : rawH >= 1 ? rawH : scaleY >= 1 ? scaleY : 10;
        const width = rawItem.width > 0 ? rawItem.width : cleaned.length * height * 0.5;
        const fontName = rawItem.fontName ?? "";
        const fam = styles[fontName]?.fontFamily ?? "";
        const isMonospace = fam === "monospace" || MONO_FONT_RE.test(fontName);
        const spaceBefore = pendingSpaceY !== null && Math.abs(pendingSpaceY - y) <= Math.max(2.5, height * 0.42);
        pendingSpaceY = null;
        spans.push({ text: cleaned, x, y, width, height, endX: x + width, fontName, isMonospace, ...(spaceBefore ? { spaceBefore: true } : {}) });
      }

      const rows = groupIntoRows(spans);
      const reconstructed = reconstructPageMarkdown(rows, viewport.width || 595);
      if (reconstructed.markdown) {
        pageMarkdowns.push(totalPages > 1 ? `<!-- page ${p} -->\n${reconstructed.markdown}` : reconstructed.markdown);
      }
      totalTables += reconstructed.tableCount;
      totalCodeBlocks += reconstructed.codeBlockCount;
      if (!detectedTitle && reconstructed.firstTitle) detectedTitle = reconstructed.firstTitle;
    }

    const joined = pageMarkdowns.join("\n\n").trim();
    const markdown = disableIpi ? joined : sanitizeTextPlane(joined);
    const wordCount = (markdown.match(/\S+/g) ?? []).length;
    const nonWsChars = markdown.replace(/\s+/g, "").length;
    const textLayerMissing = totalPages > 0 && extractedPages > 0 && nonWsChars < 20;
    const scannedOrSparse = totalPages > 0 && extractedPages > 0 && (textLayerMissing || wordCount < 15);
    const ocrEnabled = opts.ocr !== false;

    // Automatic $0 local OCR when PDF appears scanned / image-only (zero or sparse selectable text)
    let ocrAttemptedBackend: OcrBackend = "none";
    let ocrDetailWarning: string | undefined;

    if (scannedOrSparse && ocrEnabled) {
      const ocrMaxPages = Math.max(1, Math.floor(opts.ocrMaxPages ?? DEFAULT_OCR_MAX_PAGES));
      const ocrEndPage = Math.min(endPage, startPage + ocrMaxPages - 1);
      const ocrRes = await ocrPdfBuffer(bytes, {
        pageStart: startPage,
        pageEnd: ocrEndPage,
        maxPages: ocrMaxPages,
        totalPagesHint: totalPages,
        backend: opts.ocrBackend,
        ...opts.ocrOptions,
      });
      ocrAttemptedBackend = ocrRes.backend;

      if (ocrRes.ok && ocrRes.markdown) {
        const sanitizedOcrMd = disableIpi ? ocrRes.markdown : sanitizeTextPlane(ocrRes.markdown);
        const ocrWordCount = (sanitizedOcrMd.match(/\S+/g) ?? []).length;
        if (ocrWordCount > 0 && (textLayerMissing || ocrWordCount > wordCount)) {
          const actualEndPage = ocrRes.pageRange ? Math.min(totalPages, ocrRes.pageRange[1]) : ocrEndPage;
          const ocrExtractedPages = actualEndPage >= startPage ? actualEndPage - startPage + 1 : ocrRes.pages.length;
          const ocrPageRange: [number, number] | null = ocrExtractedPages > 0 ? [startPage, actualEndPage] : null;
          const ocrTruncated = actualEndPage < totalPages;
          const ocrNextCursor = ocrTruncated ? actualEndPage + 1 : null;
          const headingMatch = /^#{1,2}\s+(.+)$/m.exec(sanitizedOcrMd);
          const ocrTitle = detectedTitle || headingMatch?.[1]?.trim() || "";
          const ocrWarning = ocrTruncated
            ? `PDF truncated at page cap: OCR extracted pages ${startPage}..${actualEndPage} of ${totalPages} via ${ocrRes.backend} (next_page_cursor=${ocrNextCursor})`
            : undefined;

          return {
            ok: true,
            isPdf: true,
            isScanned: true,
            pages: totalPages,
            totalPages,
            pageStart: startPage,
            pageRange: ocrPageRange,
            extractedPages: ocrExtractedPages,
            truncated: ocrTruncated,
            truncatedByPageCap: ocrTruncated,
            nextPageCursor: ocrNextCursor,
            ocrUsed: true,
            ocrBackend: ocrRes.backend,
            ocrConfidence: ocrRes.avgConfidence,
            status: ocrTruncated ? "partial" : "ok",
            title: disableIpi ? ocrTitle : sanitizeTextPlane(ocrTitle),
            markdown: sanitizedOcrMd,
            wordCount: ocrWordCount,
            tableCount: 0,
            codeBlockCount: 0,
            elapsedMs: performance.now() - t0,
            ...(ocrWarning ? { warning: ocrWarning } : {}),
          };
        }
      }

      if (!ocrRes.available) {
        ocrDetailWarning = ocrRes.warning ?? "local OCR unavailable";
      } else if (ocrRes.error) {
        ocrDetailWarning = ocrRes.error;
      } else {
        ocrDetailWarning = `local OCR via ${ocrRes.backend} found no readable text`;
      }
    }

    const isScanned = textLayerMissing;
    const truncated = extractedPages > 0 && endPage < totalPages;
    const truncatedByPageCap = truncated;
    const nextPageCursor = truncated ? endPage + 1 : null;

    let warning: string | undefined;
    if (extractedPages === 0 && totalPages > 0 && requestedStart > totalPages) {
      warning = `Requested page_cursor=${requestedStart} exceeds total pages (${totalPages})`;
    } else if (isScanned) {
      const suffix = !ocrEnabled
        ? "OCR disabled"
        : ocrDetailWarning
          ? ocrDetailWarning
          : "local OCR unavailable";
      warning = `PDF appears to be image-only/scanned (no selectable text layer; ${suffix})`;
    } else if (truncated) {
      warning = `PDF truncated at page cap: extracted pages ${startPage}..${endPage} of ${totalPages} (next_page_cursor=${nextPageCursor})`;
    }

    const ok = !isScanned && extractedPages > 0;
    const status: PdfExtractResult["status"] = ok ? (truncated ? "partial" : "ok") : "empty";
    const reason: PdfExtractResult["reason"] = ok ? undefined : isScanned ? "unsupported_format" : undefined;

    return {
      ok,
      isPdf: true,
      isScanned,
      pages: totalPages,
      totalPages,
      pageStart: startPage,
      pageRange,
      extractedPages,
      truncated,
      truncatedByPageCap,
      nextPageCursor,
      ocrUsed: false,
      ocrBackend: ocrAttemptedBackend,
      status,
      ...(reason ? { reason } : {}),
      title: disableIpi ? detectedTitle : sanitizeTextPlane(detectedTitle),
      markdown,
      wordCount,
      tableCount: totalTables,
      codeBlockCount: totalCodeBlocks,
      elapsedMs: performance.now() - t0,
      ...(warning ? { warning } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      isPdf: true,
      isScanned: false,
      pages: 0,
      totalPages: 0,
      pageStart: requestedStart,
      pageRange: null,
      extractedPages: 0,
      truncated: false,
      truncatedByPageCap: false,
      nextPageCursor: null,
      ocrUsed: false,
      ocrBackend: "none",
      status: "error",
      reason: "error",
      title: "",
      markdown: "",
      wordCount: 0,
      tableCount: 0,
      codeBlockCount: 0,
      elapsedMs: performance.now() - t0,
      error: `PDF extraction failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
