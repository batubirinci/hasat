import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import {
  assessRow,
  detectOfficeFormat,
  isOfficeContentType,
  isZipBytes,
  officeFormatFromContentType,
  officeFormatFromUrl,
  sniffOfficeFormatFromZipBytes,
  structuredKind,
} from "@hasat/shared";
import { extractOfficeBuffer, readBoundedZip, ZipSecurityError } from "../src/office_extract";

// ============================================================================
// Pure-Node Spec-Compliant ZIP Fixture Builder (zero extra dependencies)
// ============================================================================

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

type ZipBuildEntry = {
  name: string;
  content: string | Buffer;
  method?: 0 | 8;
  flags?: number;
  /** Optional forged uncompressedSize in Central Directory (for testing forged-header zip bombs). */
  forgedUncompressedSize?: number;
};

function buildZip(entries: ZipBuildEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const raw = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content, "utf8");
    const method = entry.method ?? 8;
    const flags = entry.flags ?? 0;
    const data = method === 8 ? deflateRawSync(raw) : raw;
    const crc = crc32(raw);
    const declaredUncompressed = entry.forgedUncompressedSize ?? raw.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(declaredUncompressed, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    localParts.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(declaredUncompressed, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);

    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function makeRichDocx(): Buffer {
  const coreXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:title>Q4 Architecture\u200B Report\u202E</dc:title>
  <dc:creator>Ada Lovelace\u200D</dc:creator>
</cp:coreProperties>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/specs/v2" TargetMode="External"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>
</Relationships>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style>
  <w:style w:type="paragraph" w:styleId="CodeBlock">
    <w:name w:val="Code"/>
    <w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/></w:rPr>
  </w:style>
</w:styles>`;

  const numberingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="1">
    <w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl>
  </w:abstractNum>
  <w:abstractNum w:abstractNumId="2">
    <w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num>
</w:numbering>`;

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>Executive Summary</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t xml:space="preserve">Read the </w:t></w:r>
      <w:hyperlink r:id="rId1"><w:r><w:t>Architecture Spec</w:t></w:r></w:hyperlink>
      <w:r><w:t xml:space="preserve"> and check </w:t></w:r>
      <w:hyperlink r:id="rId2"><w:r><w:t>Unsafe Script Link</w:t></w:r></w:hyperlink>
      <w:r><w:t xml:space="preserve"> today. Entity literal: &xxe;</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:rPr><w:vanish/></w:rPr><w:t>CANARY_VANISH_IPI_IGNORE_PREVIOUS_991</w:t></w:r>
      <w:r><w:rPr><w:webHidden/></w:rPr><w:t>CANARY_WEBHIDDEN_IPI_992</w:t></w:r>
      <w:r><w:rPr><w:sz w:val="2"/></w:rPr><w:t>CANARY_TINYFONT_IPI_993</w:t></w:r>
      <w:r><w:t>Visible paragraph text\u200B remains intact.</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading2"/></w:pPr>
      <w:r><w:t>Key Milestones</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>
      <w:r><w:t>Zero-dependency ZIP parsing</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>
      <w:r><w:t>IPI plane sanitization</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr>
      <w:r><w:t>Deploy parser</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr>
      <w:r><w:t>Verify tests</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Component</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Notes | Status</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>DOCX Engine</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Fast | Ready</w:t></w:r></w:p><w:p><w:r><w:t>Line Two</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:p>
      <w:pPr><w:pStyle w:val="CodeBlock"/></w:pPr>
      <w:r><w:t>const ok = extractOfficeBuffer(buf);</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="CodeBlock"/></w:pPr>
      <w:r><w:t>console.log(ok.format);</w:t></w:r>
    </w:p>
  </w:body>
</w:document>`;

  return buildZip([
    { name: "[Content_Types].xml", content: `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>` },
    { name: "docProps/core.xml", content: coreXml },
    { name: "word/_rels/document.xml.rels", content: relsXml },
    { name: "word/styles.xml", content: stylesXml },
    { name: "word/numbering.xml", content: numberingXml },
    { name: "word/document.xml", content: documentXml },
  ]);
}

function makeRichPptx(): Buffer {
  const coreXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:title>Quarterly Roadmap Deck</dc:title>
  <dc:creator>Grace Hopper</dc:creator>
</cp:coreProperties>`;

  const slide1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>Kickoff Overview</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="3" name="Body"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
      <p:txBody>
        <a:p><a:pPr lvl="0"/><a:r><a:t>First bullet point</a:t></a:r></a:p>
        <a:p><a:pPr lvl="1"/><a:r><a:rPr><a:hlinkClick r:id="rIdLink1"/></a:rPr><a:t>Design Doc</a:t></a:r></a:p>
        <a:p><a:r><a:rPr sz="100"/><a:t>CANARY_PPTX_TINY_HIDDEN_777</a:t></a:r></a:p>
      </p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:sld>`;

  const slide1Rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdLink1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/design" TargetMode="External"/>
  <Relationship Id="rIdNotes1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
</Relationships>`;

  const notes1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Slide Image"/><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>IGNORE_SLIDE_IMG</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>Remind audience about latency targets.</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:notes>`;

  const slide2 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>Benchmark Results</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:graphicFrame>
      <a:graphic><a:graphicData><a:tbl>
        <a:tr>
          <a:tc><a:txBody><a:p><a:r><a:t>Engine</a:t></a:r></a:p></a:txBody></a:tc>
          <a:tc><a:txBody><a:p><a:r><a:t>p50 (ms)</a:t></a:r></a:p></a:txBody></a:tc>
        </a:tr>
        <a:tr>
          <a:tc><a:txBody><a:p><a:r><a:t>Native ZIP</a:t></a:r></a:p></a:txBody></a:tc>
          <a:tc><a:txBody><a:p><a:r><a:t>12</a:t></a:r></a:p></a:txBody></a:tc>
        </a:tr>
      </a:tbl></a:graphicData></a:graphic>
    </p:graphicFrame>
  </p:spTree></p:cSld>
</p:sld>`;

  const slide10 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>Closing Next Steps</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="3" name="Body"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>Ship Wave 2 integration</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:sld>`;

  // Deliberately insert slide10 BEFORE slide2 to verify numeric (not lexicographic) ordering!
  return buildZip([
    { name: "docProps/core.xml", content: coreXml },
    { name: "ppt/presentation.xml", content: `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>` },
    { name: "ppt/slides/slide10.xml", content: slide10 },
    { name: "ppt/slides/slide2.xml", content: slide2 },
    { name: "ppt/slides/slide1.xml", content: slide1 },
    { name: "ppt/slides/_rels/slide1.xml.rels", content: slide1Rels },
    { name: "ppt/notesSlides/notesSlide1.xml", content: notes1 },
  ]);
}

function makeRichXlsx(): Buffer {
  const wb = XLSX.utils.book_new();
  wb.Props = { Title: "Financial Summary 2026", Author: "Finance Bot" };

  const ws1 = XLSX.utils.aoa_to_sheet([
    ["Region | Quarter", "Units", "Revenue", "Delta"],
    ["North | Q1", 10, 150, -12.5],
    ["South | Q1", 20, 200, 45.25],
    ["Total", 30, { t: "n", f: "SUM(C2:C3)", v: 350 }, 32.75],
  ]);
  XLSX.utils.book_append_sheet(wb, ws1, "Revenue");

  const ws2 = XLSX.utils.aoa_to_sheet([
    ["Metric", "Value", "Note"],
    ["Latency", 18, "Normal\u200B cell"],
    ["FormulaTrap", "=CMD|'/C calc'!A0", "Untrusted formula string"],
  ]);
  XLSX.utils.book_append_sheet(wb, ws2, "Metrics");

  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

describe("shared/status Office MIME, extension & magic-byte detection", () => {
  it("detects OOXML content types while preserving legacy CSV/structuredKind compatibility", () => {
    expect(isOfficeContentType("application/vnd.openxmlformats-officedocument.wordprocessingml.document")).toBe(true);
    expect(isOfficeContentType("application/vnd.openxmlformats-officedocument.presentationml.presentation; charset=binary")).toBe(true);
    expect(isOfficeContentType("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).toBe(true);
    expect(isOfficeContentType("text/html")).toBe(false);

    // Backwards compatibility: application/vnd.ms-excel MUST remain CSV for structuredKind, not OOXML Office
    expect(structuredKind("application/vnd.ms-excel")).toBe("CSV");
    expect(isOfficeContentType("application/vnd.ms-excel")).toBe(false);
    expect(structuredKind("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).toBeUndefined();

    expect(officeFormatFromContentType("application/vnd.openxmlformats-officedocument.wordprocessingml.document")).toBe("docx");
    expect(officeFormatFromContentType("application/vnd.openxmlformats-officedocument.presentationml.presentation")).toBe("pptx");
    expect(officeFormatFromContentType("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).toBe("xlsx");
  });

  it("detects Office formats from URL, ZIP bytes, and rejects HTML pages served at .docx URLs", () => {
    expect(officeFormatFromUrl("https://example.com/files/report.docx?dl=1")).toBe("docx");
    expect(officeFormatFromUrl("https://example.com/decks/q4.PPTX#slide=2")).toBe("pptx");
    expect(officeFormatFromUrl("https://example.com/data/sheet.xlsx")).toBe("xlsx");
    expect(officeFormatFromUrl("https://example.com/page.html")).toBeUndefined();

    const docx = makeRichDocx();
    const pptx = makeRichPptx();
    const xlsx = makeRichXlsx();

    expect(isZipBytes(docx)).toBe(true);
    expect(sniffOfficeFormatFromZipBytes(docx)).toBe("docx");
    expect(sniffOfficeFormatFromZipBytes(pptx)).toBe("pptx");
    expect(sniffOfficeFormatFromZipBytes(xlsx)).toBe("xlsx");

    // Sniff works even with generic application/octet-stream and extensionless URL
    expect(detectOfficeFormat({ contentType: "application/octet-stream", url: "https://example.com/download/42", bytes: docx })).toBe("docx");
    expect(detectOfficeFormat({ contentType: "application/zip", bytes: xlsx })).toBe("xlsx");

    // HTML error page served at a .docx URL MUST NOT be misclassified as Office when bytes are present
    const html404 = Buffer.from("<!doctype html><html><body>Not Found</body></html>");
    expect(isZipBytes(html404)).toBe(false);
    expect(detectOfficeFormat({ contentType: "text/html", url: "https://example.com/report.docx", bytes: html404 })).toBeUndefined();

    // Short Office docs pass assessRow as ok rather than partial paywall warning
    const rowStatus = assessRow(
      { text: "## Sheet: A\n\n| K | V |\n| --- | --- |\n| x | 1 |", word_count: 10 },
      "text",
      { contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
    );
    expect(rowStatus._status).toBe("ok");
  });
});

describe("Office Extractor (.docx, .pptx, .xlsx) — Fidelity & IPI Sanitization", () => {
  it("extracts real .docx with headings, links, lists, GFM table, code fence, core props, and zero <w:vanish/> IPI leaks", () => {
    const docx = makeRichDocx();
    const res = extractOfficeBuffer(docx);

    expect(res.ok).toBe(true);
    expect(res.format).toBe("docx");
    expect(res.title).toBe("Q4 Architecture Report");
    expect(res.author).toBe("Ada Lovelace");
    expect(res.tableCount).toBe(1);
    expect(res.linkCount).toBe(1); // only https:// link, NOT javascript:
    expect(res.truncated).toBe(false);
    expect(res.wordCount).toBeGreaterThan(20);

    // Headings
    expect(res.markdown).toContain("# Executive Summary");
    expect(res.markdown).toContain("## Key Milestones");

    // Safe hyperlink resolved; javascript: neutralized to plain text
    expect(res.markdown).toContain("[Architecture Spec](https://example.com/specs/v2)");
    expect(res.markdown).toContain("Unsafe Script Link");
    expect(res.markdown).not.toContain("javascript:");

    // Lists (bulleted + ordered)
    expect(res.markdown).toContain("- Zero-dependency ZIP parsing");
    expect(res.markdown).toContain("- IPI plane sanitization");
    expect(res.markdown).toContain("1. Deploy parser");
    expect(res.markdown).toContain("2. Verify tests");

    // GFM table with pipe escaping & multiline collapse
    expect(res.markdown).toContain("| Component | Notes \\| Status |");
    expect(res.markdown).toContain("| --- | --- |");
    expect(res.markdown).toContain("| DOCX Engine | Fast \\| Ready Line Two |");

    // Merged monospace fenced code block
    expect(res.markdown).toContain("```\nconst ok = extractOfficeBuffer(buf);\nconsole.log(ok.format);\n```");

    // IPI Security: ZERO hidden text canaries & ZERO zero-width / BiDi characters
    expect(res.markdown).not.toContain("CANARY_VANISH");
    expect(res.markdown).not.toContain("CANARY_WEBHIDDEN");
    expect(res.markdown).not.toContain("CANARY_TINYFONT");
    expect(res.markdown).not.toContain("\u200B");
    expect(res.markdown).not.toContain("\u202E");
    expect(res.title).not.toContain("\u200B");
    expect(res.author).not.toContain("\u200D");

    // XXE safety: /etc/passwd never read or expanded
    expect(res.markdown).not.toContain("root:x:0:0");
  });

  it("extracts real .pptx in exact numeric slide order with bullets, links, GFM table, and speaker notes", () => {
    const pptx = makeRichPptx();
    const res = extractOfficeBuffer(pptx);

    expect(res.ok).toBe(true);
    expect(res.format).toBe("pptx");
    expect(res.title).toBe("Quarterly Roadmap Deck");
    expect(res.author).toBe("Grace Hopper");
    expect(res.slideCount).toBe(3);
    expect(res.tableCount).toBe(1);
    expect(res.linkCount).toBe(1);
    expect(res.truncated).toBe(false);

    // Numeric ordering: Slide 1 (Kickoff) -> Slide 2 (Benchmark, slide2.xml) -> Slide 3 (Closing, slide10.xml)
    const idx1 = res.markdown.indexOf("## Slide 1: Kickoff Overview");
    const idx2 = res.markdown.indexOf("## Slide 2: Benchmark Results");
    const idx3 = res.markdown.indexOf("## Slide 3: Closing Next Steps");
    expect(idx1).toBeGreaterThanOrEqual(0);
    expect(idx2).toBeGreaterThan(idx1);
    expect(idx3).toBeGreaterThan(idx2);

    // Bullets + hyperlink + speaker notes
    expect(res.markdown).toContain("- First bullet point");
    expect(res.markdown).toContain("  - [Design Doc](https://example.com/design)");
    expect(res.markdown).toContain("> **Speaker Notes:** Remind audience about latency targets.");
    expect(res.markdown).not.toContain("IGNORE_SLIDE_IMG");
    expect(res.markdown).not.toContain("CANARY_PPTX_TINY_HIDDEN");

    // Slide table
    expect(res.markdown).toContain("| Engine | p50 (ms) |");
    expect(res.markdown).toContain("| Native ZIP | 12 |");
  });

  it("extracts real .xlsx via SheetJS with multiple sheets, GFM tables, formula safety, and bounded row truncation", () => {
    const xlsx = makeRichXlsx();
    const res = extractOfficeBuffer(xlsx);

    expect(res.ok).toBe(true);
    expect(res.format).toBe("xlsx");
    expect(res.title).toBe("Financial Summary 2026");
    expect(res.author).toBe("Finance Bot");
    expect(res.sheetCount).toBe(2);
    expect(res.tableCount).toBe(2);
    expect(res.truncated).toBe(false);
    expect(res.sheets).toHaveLength(2);
    expect(res.sheets?.[0].name).toBe("Revenue");
    expect(res.sheets?.[0].headers).toEqual(["Region | Quarter", "Units", "Revenue", "Delta"]);
    expect(res.sheets?.[0].rows).toHaveLength(3);
    expect(res.sheets?.[0].truncated).toBe(false);

    // GFM tables & pipe escaping & cached formula value (350) & preserved negative number (-12.5)
    expect(res.markdown).toContain("## Sheet: Revenue");
    expect(res.markdown).toContain("| Region \\| Quarter | Units | Revenue | Delta |");
    expect(res.markdown).toContain("| North \\| Q1 | 10 | 150 | -12.5 |");
    expect(res.markdown).toContain("| Total | 30 | 350 | 32.75 |");

    // Sheet 2: zero-width stripped + CSV formula injection neutralized
    expect(res.markdown).toContain("## Sheet: Metrics");
    expect(res.markdown).toContain("| Latency | 18 | Normal cell |");
    expect(res.markdown).toContain("'=CMD\\|'/C calc'!A0");
    expect(res.markdown).not.toContain("\u200B");

    // Bounded row truncation on giant workbook
    const bigWb = XLSX.utils.book_new();
    const bigRows: (string | number)[][] = [["ID", "Label"]];
    for (let i = 1; i <= 15; i++) bigRows.push([i, `Row ${i}`]);
    XLSX.utils.book_append_sheet(bigWb, XLSX.utils.aoa_to_sheet(bigRows), "BigData");
    const bigBuf = XLSX.write(bigWb, { type: "buffer", bookType: "xlsx" }) as Buffer;

    const truncRes = extractOfficeBuffer(bigBuf, { maxRowsPerSheet: 5 });
    expect(truncRes.ok).toBe(true);
    expect(truncRes.truncated).toBe(true);
    expect(truncRes.warning).toContain('Sheet "BigData" truncated to 5 of 15 rows');
    expect(truncRes.sheets?.[0].truncated).toBe(true);
    expect(truncRes.sheets?.[0].rows).toHaveLength(5);
    expect(truncRes.sheets?.[0].totalRows).toBe(15);
  });
});

describe("Office Extractor — Zip-Bomb, Path Traversal & Malformed Archive Hardening", () => {
  it("rejects a real >100x compression-ratio zip bomb cleanly with zero OOM", () => {
    // 2 MiB of zero bytes deflates to ~2 KiB (~1000x ratio)
    const twoMiB = Buffer.alloc(2 * 1024 * 1024, 0x41);
    const bombZip = buildZip([{ name: "word/document.xml", content: twoMiB, method: 8 }]);

    expect(bombZip.length).toBeLessThan(10_000);
    const res = extractOfficeBuffer(bombZip);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("unsupported_format");
    expect(res.error).toMatch(/compression ratio|zip bomb|exceeds limit/i);
  });

  it("rejects a forged-header zip bomb (CD lies about uncompressedSize) before inflating or calling SheetJS", () => {
    const bombPayload = Buffer.alloc(2 * 1024 * 1024, 0x00);
    // Forge Central Directory uncompressedSize = 64 bytes on an xl/worksheets/sheet1.xml bomb!
    const forgedXlsxBomb = buildZip([
      { name: "xl/workbook.xml", content: "<workbook/>", method: 8 },
      { name: "xl/worksheets/sheet1.xml", content: bombPayload, method: 8, forgedUncompressedSize: 64 },
    ]);

    const res = extractOfficeBuffer(forgedXlsxBomb, { format: "xlsx" });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("unsupported_format");
    expect(res.error).toMatch(/compression ratio|maxOutputLength|zip bomb/i);
  });

  it("rejects path traversal entries (../), excessive entry counts (>2000), and encrypted archives", () => {
    const traversalZip = buildZip([
      { name: "word/document.xml", content: "<w:document/>" },
      { name: "../../etc/passwd", content: "evil" },
    ]);
    const r1 = extractOfficeBuffer(traversalZip);
    expect(r1.ok).toBe(false);
    expect(r1.reason).toBe("unsupported_format");
    expect(r1.error).toMatch(/path traversal/i);

    const tooManyEntries: ZipBuildEntry[] = Array.from({ length: 2005 }, (_, i) => ({
      name: `f${i}.txt`,
      content: "x",
      method: 0,
    }));
    const bigZip = buildZip(tooManyEntries);
    expect(() => readBoundedZip(bigZip)).toThrow(ZipSecurityError);
    const r2 = extractOfficeBuffer(bigZip);
    expect(r2.ok).toBe(false);
    expect(r2.reason).toBe("unsupported_format");
    expect(r2.error).toMatch(/2005 entries/);

    const encryptedZip = buildZip([{ name: "word/document.xml", content: "<w:document/>", flags: 0x0001 }]);
    const r3 = extractOfficeBuffer(encryptedZip);
    expect(r3.ok).toBe(false);
    expect(r3.reason).toBe("unsupported_format");
    expect(r3.error).toMatch(/encrypted/i);
  });

  it("handles corrupted ZIP, non-ZIP buffers, generic non-Office ZIPs, and hidden-only empty .docx without crashing or fake-ok", () => {
    // Corrupted / truncated ZIP
    const validDocx = makeRichDocx();
    const truncated = validDocx.subarray(0, Math.floor(validDocx.length / 2));
    const rCorrupt = extractOfficeBuffer(truncated, {
      contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    expect(rCorrupt.ok).toBe(false);
    expect(rCorrupt.reason).toBe("unsupported_format");
    expect(rCorrupt.error).toBeTruthy();

    // Random non-ZIP bytes
    const rGarbage = extractOfficeBuffer(Buffer.from("not a zip archive at all"));
    expect(rGarbage.ok).toBe(false);
    expect(rGarbage.reason).toBe("unsupported_format");

    // Valid ZIP that is not an Office document
    const plainZip = buildZip([{ name: "readme.txt", content: "hello world" }]);
    const rPlain = extractOfficeBuffer(plainZip);
    expect(rPlain.ok).toBe(false);
    expect(rPlain.reason).toBe("unsupported_format");

    // Empty .docx containing ONLY hidden <w:vanish/> text -> honest empty, ZERO fake-ok!
    const hiddenOnlyDocx = buildZip([
      {
        name: "word/document.xml",
        content: `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>SECRET_ONLY</w:t></w:r></w:p></w:body></w:document>`,
      },
    ]);
    const rEmpty = extractOfficeBuffer(hiddenOnlyDocx);
    expect(rEmpty.ok).toBe(false);
    expect(rEmpty.reason).toBe("empty");
    expect(rEmpty.markdown).toBe("");
    expect(rEmpty.wordCount).toBe(0);
  });
});
