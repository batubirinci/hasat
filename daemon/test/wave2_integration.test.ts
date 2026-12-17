import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import * as XLSX from "xlsx";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readPage, scrape, type Deps } from "../src/api";
import { runCli } from "../src/cli";
import type { Config } from "../src/config";
import { FastEngine } from "../src/fast_engine";
import type { Hub, RunEvent } from "../src/hub";
import { openStore } from "../src/store";

/** Minimal valid ZIP archive builder for programmatic OOXML test fixtures. */
function buildZip(entries: { name: string; data: Buffer | string; compress?: boolean }[]): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf8");
    const raw = typeof e.data === "string" ? Buffer.from(e.data, "utf8") : e.data;
    const compress = e.compress ?? true;
    const body = compress ? deflateRawSync(raw) : raw;
    const method = compress ? 8 : 0;
    const crc = crc32(raw);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    localParts.push(lh, nameBuf, body);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);

    offset += lh.length + nameBuf.length + body.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function makeDocxFixture(): Buffer {
  const docXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Architecture Brief 2026</w:t></w:r></w:p>
    <w:p><w:r><w:t>Visible summary paragraph with DOCX_CANARY_42 and </w:t></w:r><w:r><w:rPr><w:vanish/></w:rPr><w:t>HIDDEN_IPI_VANISH_SECRET</w:t></w:r><w:hyperlink r:id="rId1"><w:r><w:t>Spec Link</w:t></w:r></w:hyperlink></w:p>
    <w:tbl>
      <w:tr><w:tc><w:p><w:r><w:t>Module</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Status</w:t></w:r></w:p></w:tc></w:tr>
      <w:tr><w:tc><w:p><w:r><w:t>TLS</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Active</w:t></w:r></w:p></w:tc></w:tr>
    </w:tbl>
  </w:body>
</w:document>`;
  const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/spec" TargetMode="External"/>
</Relationships>`;
  const coreXml = `<?xml version="1.0" encoding="UTF-8"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:title>Architecture Brief 2026</dc:title>
  <dc:creator>Hasat QA</dc:creator>
</cp:coreProperties>`;
  return buildZip([
    { name: "word/document.xml", data: docXml },
    { name: "word/_rels/document.xml.rels", data: relsXml },
    { name: "docProps/core.xml", data: coreXml },
  ]);
}

function makeXlsxFixture(): Buffer {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ["Metric", "Value"],
    ["XLSX_CANARY_99", 42],
    ["LatencyMs", 18],
  ]);
  XLSX.utils.book_append_sheet(wb, ws, "Metrics");
  return Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer);
}

function makeZipBombDocx(): Buffer {
  // 2 MiB of zeros inside word/document.xml -> > 500x compression ratio -> rejected as zip bomb!
  const huge = Buffer.alloc(2 * 1024 * 1024, 0x20);
  return buildZip([{ name: "word/document.xml", data: huge, compress: true }]);
}

function make270PagePdf(): Buffer {
  const numPages = 270;
  const objects: string[] = ["", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  const addObj = (body: string) => {
    objects.push(body);
    return objects.length;
  };
  const pageIds: number[] = [];
  for (let p = 1; p <= numPages; p++) {
    const marker = p === 1 ? " W2_HEAD_001" : p === 265 ? " W2_TAIL_CANARY_265" : "";
    const stream = `BT\n/F1 12 Tf\n72 720 Td\n(Wave2 PDF Page ${p} of ${numPages}${marker}) Tj\nET\n`;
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
  chunks.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`, "ascii"));
  return Buffer.concat(chunks);
}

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

describe("Wave 2 Integration: Office (.docx/.xlsx), Zip-Bomb Guard, & PDF page_cursor across FastEngine, API, and CLI", () => {
  let server: Server;
  let baseUrl: string;
  let tmpHome: string;
  let engine: FastEngine;
  let deps: Deps;

  const docxBuf = makeDocxFixture();
  const xlsxBuf = makeXlsxFixture();
  const bombBuf = makeZipBombDocx();
  const pdf270Buf = make270PagePdf();
  const blankPdfBuf = makeBlankPdf();

  beforeAll(async () => {
    tmpHome = mkdtempSync(path.join(os.tmpdir(), "hasat-w2-int-"));
    server = createServer((req, res) => {
      if (req.url === "/robots.txt") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("User-agent: *\nAllow: /\n");
        return;
      }
      if (req.url === "/brief.docx") {
        res.writeHead(200, { "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
        res.end(docxBuf);
        return;
      }
      if (req.url === "/metrics-download") {
        // Intentionally generic octet-stream & no extension -> proves ZIP magic-byte sniffing!
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(xlsxBuf);
        return;
      }
      if (req.url === "/bomb.docx") {
        res.writeHead(200, { "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
        res.end(bombBuf);
        return;
      }
      if (req.url === "/spec-270p.pdf") {
        res.writeHead(200, { "content-type": "application/pdf" });
        res.end(pdf270Buf);
        return;
      }
      if (req.url === "/blank-scanned.pdf") {
        res.writeHead(200, { "content-type": "application/pdf" });
        res.end(blankPdfBuf);
        return;
      }
      res.writeHead(404).end("not found");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    engine = new FastEngine();
    const store = openStore(path.join(tmpHome, "runs.db"));
    const stubHub = {
      pick: () => undefined,
      detect: async () => [],
      start: () => ({ stop: () => {} }),
      capture: async () => ({ endpoints: [] }),
      discover: () => ({ stop: () => {} }),
      on: (_fn: (e: RunEvent) => void) => () => {},
    } as unknown as Hub;
    deps = {
      cfg: { port: 1, token: "t", home: tmpHome } as Config,
      store,
      hub: stubHub,
      fastEngine: engine,
      instance: async () => ({ id: "none", kind: "headless" }),
    } as unknown as Deps;
  });

  afterAll(async () => {
    engine.close();
    deps.store.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(tmpHome, { recursive: true, force: true });
  });

  it("extracts .docx and magic-sniffed .xlsx seamlessly across FastEngine, readPage, and scrape(mode='text') with 0 hidden IPI leaks", async () => {
    // 1. FastEngine direct .docx
    const feDocx = await engine.read(`${baseUrl}/brief.docx`, { allowPrivate: true });
    expect(feDocx.status).toBe("ok");
    expect(feDocx.mediaKind).toBe("office");
    expect(feDocx.officeFormat).toBe("docx");
    expect(feDocx.markdown).toContain("DOCX_CANARY_42");
    expect(feDocx.markdown).toContain("[Spec Link](https://example.com/spec)");
    expect(feDocx.markdown).toContain("| TLS | Active |");
    expect(feDocx.markdown).not.toContain("HIDDEN_IPI_VANISH_SECRET");

    // 2. FastEngine magic-byte sniffed .xlsx (application/octet-stream, no extension)
    const feXlsx = await engine.read(`${baseUrl}/metrics-download`, { allowPrivate: true });
    expect(feXlsx.status).toBe("ok");
    expect(feXlsx.mediaKind).toBe("office");
    expect(feXlsx.officeFormat).toBe("xlsx");
    expect(feXlsx.office?.sheetCount).toBe(1);
    expect(feXlsx.markdown).toContain("XLSX_CANARY_99");

    // 3. readPage on .docx
    const readRes = (await readPage(deps, { url: `${baseUrl}/brief.docx` })) as Record<string, unknown>;
    expect(readRes.status).toBe("ok");
    expect(readRes.office_format).toBe("docx");
    expect(String(readRes.content)).toContain("DOCX_CANARY_42");
    expect(String(readRes.content)).not.toContain("HIDDEN_IPI_VANISH_SECRET");

    // 4. scrape(mode='text') on .docx
    const scrapeRes = (await scrape(deps, { mode: "text", urls: [`${baseUrl}/brief.docx`], wait_seconds: 15 })) as {
      status: string;
      rows: Record<string, unknown>[];
    };
    expect(scrapeRes.status).toBe("completed");
    expect(scrapeRes.rows[0]._status).toBe("ok");
    expect(String(scrapeRes.rows[0].text)).toContain("DOCX_CANARY_42");
  });

  it("rejects Office zip bombs honestly with unsupported_format and ZERO fake-ok across readPage & scrape(mode='text')", async () => {
    const readBomb = (await readPage(deps, { url: `${baseUrl}/bomb.docx` })) as Record<string, unknown>;
    expect(readBomb.status).toBe("unsupported_format");
    expect(readBomb._reason).toBe("unsupported_format");
    expect(readBomb.content).toBeUndefined();

    const scrapeBomb = (await scrape(deps, { mode: "text", urls: [`${baseUrl}/bomb.docx`], wait_seconds: 15 })) as {
      rows: Record<string, unknown>[];
    };
    expect(scrapeBomb.rows[0]._status).toBe("unsupported_format");
    expect(scrapeBomb.rows[0]._reason).toBe("unsupported_format");
  });

  it("paginates 270-page PDF via page_cursor across readPage, scrape(mode='text'), and CLI (--page-cursor & --no-ocr)", async () => {
    // 1. readPage call 1 -> pages 1..250, status=partial, next_page_cursor=251
    const r1 = (await readPage(deps, { url: `${baseUrl}/spec-270p.pdf`, max_chars: 200_000 })) as Record<string, unknown>;
    expect(r1.status).toBe("partial");
    expect(r1.pdf_pages).toBe(270);
    expect(r1.pdf_page_range).toEqual([1, 250]);
    expect(r1.next_page_cursor).toBe(251);
    expect(String(r1._warning)).toContain("next_page_cursor=251");
    expect(String(r1.content)).toContain("W2_HEAD_001");
    expect(String(r1.content)).not.toContain("W2_TAIL_CANARY_265");

    // 2. readPage call 2 with page_cursor=251 -> pages 251..270, status=ok, next_page_cursor=null
    const r2 = (await readPage(deps, { url: `${baseUrl}/spec-270p.pdf`, page_cursor: 251, max_chars: 200_000 })) as Record<string, unknown>;
    expect(r2.status).toBe("ok");
    expect(r2.pdf_pages).toBe(270);
    expect(r2.pdf_page_range).toEqual([251, 270]);
    expect(r2.next_page_cursor).toBeNull();
    expect(String(r2.content)).toContain("W2_TAIL_CANARY_265");

    // 3. scrape(mode='text', page_cursor=251) -> reaches page 265 canary
    const s2 = (await scrape(deps, { mode: "text", urls: [`${baseUrl}/spec-270p.pdf`], page_cursor: 251, wait_seconds: 15 })) as {
      status: string;
      rows: Record<string, unknown>[];
    };
    expect(s2.status).toBe("completed");
    expect(s2.rows[0]._status).toBe("ok");
    expect(String(s2.rows[0].text)).toContain("W2_TAIL_CANARY_265");

    // 4. CLI `hasat read <url> --page-cursor 251 --format json`
    const out1: string[] = [];
    const code1 = await runCli(["read", `${baseUrl}/spec-270p.pdf`, "--page-cursor", "251", "--format", "json"], {
      cfg: { port: 1, token: "t", home: tmpHome } as Config,
      stdout: (s) => out1.push(s),
      stderr: () => {},
    });
    expect(code1).toBe(0);
    const cliJson1 = JSON.parse(out1.join("\n")) as Record<string, unknown>;
    expect(cliJson1.status).toBe("ok");
    expect(cliJson1.pdf_page_range).toEqual([251, 270]);
    expect(cliJson1.next_page_cursor).toBeNull();
    expect(String(cliJson1.content)).toContain("W2_TAIL_CANARY_265");

    // 5. CLI `hasat read <blankPdf> --no-ocr --format json` -> honest empty, 0% fake-ok
    const out2: string[] = [];
    const code2 = await runCli(["read", `${baseUrl}/blank-scanned.pdf`, "--no-ocr", "--format", "json"], {
      cfg: { port: 1, token: "t", home: tmpHome } as Config,
      stdout: (s) => out2.push(s),
      stderr: () => {},
    });
    expect(code2).toBe(0);
    const cliJson2 = JSON.parse(out2.join("\n")) as Record<string, unknown>;
    expect(cliJson2.status).toBe("empty");
    expect(String(cliJson2._warning)).toMatch(/OCR disabled/i);
  });
});
