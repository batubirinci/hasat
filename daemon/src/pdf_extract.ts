import { isPdfBytes } from "@hasat/shared";
import { getDocumentProxy } from "unpdf";
import { sanitizeTextPlane } from "./ipi_sanitize";

export const DEFAULT_PDF_MAX_PAGES = 250;

export type PdfExtractOptions = {
  /** 1-based starting page index (default: 1). */
  pageStart?: number;
  /** Maximum number of pages to extract starting at `pageStart` (default: 250). */
  maxPages?: number;
  disableIpiSanitize?: boolean;
};

export type PdfExtractResult = {
  ok: boolean;
  isPdf: boolean;
  isScanned: boolean;
  pages: number;
  pageStart: number;
  extractedPages: number;
  truncatedByPageCap: boolean;
  /** 1-based page number to pass as `pageStart` to continue reading if truncated, else null. */
  nextPageCursor: number | null;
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
    if (sp.height > target.height) target.height = sp.height;
    if (sp.x < target.minX) target.minX = sp.x;
    if (sp.endX > target.maxX) target.maxX = sp.endX;
    if (!sp.isMonospace) target.isMonospace = false;
  }

  // Sort spans within each row left-to-right and rows top-to-bottom
  for (const r of rows) r.spans.sort((a, b) => a.x - b.x);
  rows.sort((a, b) => b.y - a.y);
  return rows;
}

/** Join horizontally adjacent spans on the same row into logical cell/phrase segments. */
function joinSpans(spans: PdfSpan[], preserveIndent = false, baseX = 0): string {
  if (!spans.length) return "";
  let out = "";
  if (preserveIndent && spans[0].x > baseX + 2) {
    const charW = Math.max(spans[0].height * 0.55, 4);
    const spaces = Math.max(0, Math.min(32, Math.round((spans[0].x - baseX) / charW)));
    out += " ".repeat(spaces);
  }
  for (let i = 0; i < spans.length; i++) {
    const cur = spans[i];
    if (i > 0) {
      const prev = spans[i - 1];
      const gap = cur.x - prev.endX;
      const spaceW = Math.max(1.5, cur.height * 0.18);
      if (gap > spaceW && !out.endsWith(" ") && !cur.text.startsWith(" ")) {
        out += " ";
      }
    }
    out += cur.text;
  }
  return preserveIndent ? out.replace(/\s+$/, "") : out.replace(/\s+/g, " ").trim();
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
function detectTwoColumnGutter(rows: PdfRow[], pageWidth: number): number | null {
  if (rows.length < 3) return null;
  const lo = pageWidth * 0.36;
  const hi = pageWidth * 0.64;

  // Try candidate gutter positions in the middle band
  let bestGutter: number | null = null;
  let bestScore = 0;

  for (let gx = Math.floor(lo); gx <= Math.ceil(hi); gx += 4) {
    let leftRows = 0;
    let rightRows = 0;
    let bothSides = 0;
    let crossed = false;

    for (const r of rows) {
      let hasLeft = false;
      let hasRight = false;
      for (const sp of r.spans) {
        if (sp.x < gx && sp.endX > gx) {
          crossed = true;
          break;
        }
        if (sp.endX <= gx) hasLeft = true;
        else if (sp.x >= gx) hasRight = true;
      }
      if (crossed) break;
      if (hasLeft) leftRows++;
      if (hasRight) rightRows++;
      if (hasLeft && hasRight) bothSides++;
    }

    if (!crossed && leftRows >= 3 && rightRows >= 3 && bothSides >= 2) {
      const score = bothSides * 10 + Math.min(leftRows, rightRows);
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

function renderProseLines(rows: PdfRow[], bodyFontSize: number): string {
  if (!rows.length) return "";
  const paragraphs: string[] = [];
  let curPara: string[] = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const line = joinSpans(r.spans);
    if (!line) continue;

    const isHeading = r.height >= bodyFontSize * 1.25 && line.length < 140;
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

    curPara.push(line);
  }
  if (curPara.length) paragraphs.push(curPara.join(" "));
  return paragraphs.join("\n\n");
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
      // If a single span crosses the page center (e.g. full-width title or section header), split the band
      const spansMiddle = rows[i].spans.some((sp) => sp.x < pageWidth * 0.42 && sp.endX > pageWidth * 0.58);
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

    const gutter = detectTwoColumnGutter(band, pageWidth);
    if (gutter !== null) {
      const leftRows: PdfRow[] = [];
      const rightRows: PdfRow[] = [];
      for (const r of band) {
        const ls = r.spans.filter((sp) => sp.endX <= gutter);
        const rs = r.spans.filter((sp) => sp.x >= gutter);
        if (ls.length) {
          leftRows.push({
            y: r.y,
            height: Math.max(...ls.map((s) => s.height)),
            spans: ls,
            minX: Math.min(...ls.map((s) => s.x)),
            maxX: Math.max(...ls.map((s) => s.endX)),
            isMonospace: ls.every((s) => s.isMonospace),
          });
        }
        if (rs.length) {
          rightRows.push({
            y: r.y,
            height: Math.max(...rs.map((s) => s.height)),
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
      pageStart: requestedStart,
      extractedPages: 0,
      truncatedByPageCap: false,
      nextPageCursor: null,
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

      for (const rawItem of tc.items) {
        if (!("str" in rawItem)) continue;
        const text = rawItem.str;
        if (!text || !text.trim()) continue;
        const transform = rawItem.transform as number[];
        const x = transform[4] ?? 0;
        const y = transform[5] ?? 0;
        const height = Math.abs(rawItem.height || transform[3] || 10);
        const width = rawItem.width || text.length * height * 0.5;
        const fontName = rawItem.fontName ?? "";
        const fam = styles[fontName]?.fontFamily ?? "";
        const isMonospace = fam === "monospace" || MONO_FONT_RE.test(fontName);
        spans.push({ text, x, y, width, height, endX: x + width, fontName, isMonospace });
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
    const isScanned = totalPages > 0 && extractedPages > 0 && markdown.replace(/\s+/g, "").length < 20;
    const truncatedByPageCap = endPage < totalPages || requestedStart > 1;
    const nextPageCursor = endPage < totalPages ? endPage + 1 : null;

    let warning: string | undefined;
    if (isScanned) {
      warning = "PDF appears to be image-only/scanned (no selectable text layer)";
    } else if (truncatedByPageCap) {
      warning = `PDF truncated at page cap: extracted pages ${startPage}..${endPage} of ${totalPages}${nextPageCursor !== null ? ` (next_page_cursor=${nextPageCursor})` : ""}`;
    }

    return {
      ok: !isScanned && extractedPages > 0,
      isPdf: true,
      isScanned,
      pages: totalPages,
      pageStart: startPage,
      extractedPages,
      truncatedByPageCap,
      nextPageCursor,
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
      pageStart: requestedStart,
      extractedPages: 0,
      truncatedByPageCap: false,
      nextPageCursor: null,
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
