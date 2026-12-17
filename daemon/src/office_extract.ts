import { inflateRawSync } from "node:zlib";
import { Parser } from "htmlparser2";
import * as XLSX from "xlsx";
import {
  isZipBytes,
  officeFormatFromContentType,
  officeFormatFromUrl,
  type OfficeFormat,
  type Reason,
} from "@hasat/shared";
import { sanitizeTextPlane } from "./ipi_sanitize";

export const OFFICE_ZIP_LIMITS = {
  maxEntries: 2_000,
  maxEntryBytes: 20 * 1024 * 1024, // 20 MiB single entry cap
  maxTotalBytes: 50 * 1024 * 1024, // 50 MiB cumulative archive cap
  maxCompressionRatio: 100, // >100x compression ratio -> zip bomb rejection
  minRatioCheckEntryBytes: 16 * 1024, // ignore tiny XML headers when computing ratio
  minRatioCheckTotalBytes: 32 * 1024,
  maxXmlDepth: 512,
  maxXmlNodes: 500_000,
} as const;

export const DEFAULT_XLSX_LIMITS = {
  maxSheets: 50,
  maxRowsPerSheet: 500,
  maxColsPerSheet: 50,
  maxCellChars: 2_000,
} as const;

export const DEFAULT_PPTX_MAX_SLIDES = 200;

export type OfficeExtractOptions = {
  /** Explicit format hint ("docx" | "pptx" | "xlsx"). */
  format?: OfficeFormat;
  /** Optional HTTP Content-Type header for format auto-detection. */
  contentType?: string;
  /** Optional source URL (used for extension hint and fallback title). */
  url?: string;
  /** Disable Plane-2 Unicode/IPI text sanitization (ablation/testing only; default false). */
  disableIpiSanitize?: boolean;
  /** Max allowed ZIP entries (default 2,000). */
  maxZipEntries?: number;
  /** Max allowed inflated bytes for a single ZIP entry (default 20 MiB). */
  maxEntryBytes?: number;
  /** Max allowed cumulative inflated bytes across the archive (default 50 MiB). */
  maxTotalBytes?: number;
  /** Max allowed decompression ratio before rejecting as a zip bomb (default 100). */
  maxCompressionRatio?: number;
  /** Max rows extracted per worksheet in .xlsx (default 500). */
  maxRowsPerSheet?: number;
  /** Max columns extracted per worksheet in .xlsx (default 50). */
  maxColsPerSheet?: number;
  /** Max worksheets extracted in .xlsx (default 50). */
  maxSheets?: number;
  /** Max slides extracted in .pptx (default 200). */
  maxSlides?: number;
};

export type OfficeSheetMeta = {
  name: string;
  headers: string[];
  rows: string[][];
  totalRows: number;
  truncated: boolean;
};

export type OfficeExtractResult = {
  ok: boolean;
  format: OfficeFormat | null;
  title: string;
  author: string;
  markdown: string;
  wordCount: number;
  sheetCount?: number;
  sheets?: OfficeSheetMeta[];
  slideCount?: number;
  tableCount: number;
  linkCount: number;
  truncated: boolean;
  warning?: string;
  error?: string;
  reason?: Reason;
  elapsedMs: number;
};

export type ZipSecurityCode =
  | "not_zip"
  | "corrupt_zip"
  | "encrypted_zip"
  | "entry_limit"
  | "path_traversal"
  | "zip_bomb"
  | "unsupported_compression";

export class ZipSecurityError extends Error {
  readonly code: ZipSecurityCode;
  constructor(code: ZipSecurityCode, message: string) {
    super(message);
    this.name = "ZipSecurityError";
    this.code = code;
  }
}

export type ZipEntryMeta = {
  name: string;
  method: number;
  flags: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
};

export type BoundedZipLimits = {
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
  maxCompressionRatio: number;
};

export type BoundedZipArchive = {
  entries: Map<string, ZipEntryMeta>;
  listNames(): string[];
  has(name: string): boolean;
  readEntry(name: string): Buffer | undefined;
  readText(name: string): string | undefined;
  /** Inflate-verify every entry within strict byte & ratio bounds (prevents forged-header zip bombs before passing raw buffers to external parsers like SheetJS). */
  verifyAllEntries(): void;
};

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

const MONO_FONT_RE =
  /courier|consolas|menlo|monaco|mono|inconsolata|fira\s*code|jetbrains|source\s*code|lucida\s*console|dejavu\s*sans\s*mono|fixed|typewriter|cmtt/i;
const CODE_STYLE_RE = /\b(?:code|monospace|preformatted|source\s*code|verbatim|listing|terminal|htmlpre)\b/i;

function toBuffer(input: Buffer | Uint8Array): Buffer {
  return Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
}

/** Reject path traversal (`../`, `..\`), null bytes, leading slashes, and Windows drive paths. */
function normalizeSafeZipPath(rawName: string): string {
  if (!rawName || rawName.includes("\0")) {
    throw new ZipSecurityError("path_traversal", `Unsafe ZIP entry name (empty or NUL byte)`);
  }
  if (rawName.startsWith("/") || rawName.startsWith("\\") || /^[a-zA-Z]:/.test(rawName)) {
    throw new ZipSecurityError("path_traversal", `Unsafe absolute ZIP entry path rejected: ${rawName.slice(0, 120)}`);
  }
  const segments = rawName.split(/[/\\]/);
  for (const seg of segments) {
    if (seg === "..") {
      throw new ZipSecurityError("path_traversal", `Unsafe ZIP path traversal entry rejected: ${rawName.slice(0, 120)}`);
    }
  }
  const normalized = segments.filter((s) => s !== "" && s !== ".").join("/");
  if (!normalized && !rawName.endsWith("/") && !rawName.endsWith("\\")) {
    throw new ZipSecurityError("path_traversal", `Unsafe ZIP entry path rejected: ${rawName.slice(0, 120)}`);
  }
  return normalized;
}

/**
 * Self-contained, zip-bomb-safe OOXML ZIP archive reader using Node built-in `zlib.inflateRawSync`
 * with strict `maxOutputLength`, entry count caps, path traversal rejection, and compression-ratio guards.
 */
export function readBoundedZip(input: Buffer | Uint8Array, overrides: Partial<BoundedZipLimits> = {}): BoundedZipArchive {
  const buf = toBuffer(input);
  const limits: BoundedZipLimits = {
    maxEntries: overrides.maxEntries ?? OFFICE_ZIP_LIMITS.maxEntries,
    maxEntryBytes: overrides.maxEntryBytes ?? OFFICE_ZIP_LIMITS.maxEntryBytes,
    maxTotalBytes: overrides.maxTotalBytes ?? OFFICE_ZIP_LIMITS.maxTotalBytes,
    maxCompressionRatio: overrides.maxCompressionRatio ?? OFFICE_ZIP_LIMITS.maxCompressionRatio,
  };

  if (buf.length < 22 || !isZipBytes(buf)) {
    throw new ZipSecurityError("not_zip", "Buffer does not start with a valid ZIP archive signature");
  }

  // Locate End of Central Directory (EOCD) scanning backwards up to 64 KiB + 22 bytes
  const minEocdOffset = Math.max(0, buf.length - 22 - 65535);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minEocdOffset; i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) {
        eocdOffset = i;
        break;
      }
    }
  }
  if (eocdOffset < 0) {
    throw new ZipSecurityError("corrupt_zip", "Corrupted ZIP archive: End of Central Directory record not found");
  }

  const diskNumber = buf.readUInt16LE(eocdOffset + 4);
  const cdDiskNumber = buf.readUInt16LE(eocdOffset + 6);
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (diskNumber !== 0 || cdDiskNumber !== 0) {
    throw new ZipSecurityError("corrupt_zip", "Multi-disk ZIP archives are not supported");
  }
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new ZipSecurityError("zip_bomb", "ZIP64 sentinel exceeds safe extraction bounds");
  }
  if (totalEntries > limits.maxEntries) {
    throw new ZipSecurityError("entry_limit", `ZIP archive has ${totalEntries} entries (max allowed: ${limits.maxEntries})`);
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new ZipSecurityError("corrupt_zip", "Corrupted ZIP archive: Central Directory out of bounds");
  }

  const entries = new Map<string, ZipEntryMeta>();
  const lowerIndex = new Map<string, string>();
  let pos = cdOffset;
  const cdEnd = cdOffset + cdSize;
  let declaredTotalUncompressed = 0;
  let declaredTotalCompressed = 0;

  for (let idx = 0; idx < totalEntries; idx++) {
    if (pos + 46 > cdEnd) {
      throw new ZipSecurityError("corrupt_zip", "Corrupted ZIP archive: truncated Central Directory header");
    }
    if (buf.readUInt32LE(pos) !== SIG_CENTRAL) {
      throw new ZipSecurityError("corrupt_zip", "Corrupted ZIP archive: invalid Central Directory signature");
    }

    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const uncompressedSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);

    const nextPos = pos + 46 + nameLen + extraLen + commentLen;
    if (nextPos > cdEnd) {
      throw new ZipSecurityError("corrupt_zip", "Corrupted ZIP archive: Central Directory entry exceeds bounds");
    }

    const rawName = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
    const isDir = rawName.endsWith("/") || rawName.endsWith("\\");
    const safeName = normalizeSafeZipPath(rawName);
    pos = nextPos;

    if (isDir) continue;

    if ((flags & 0x01) !== 0) {
      throw new ZipSecurityError("encrypted_zip", "Encrypted/password-protected Office document is not supported");
    }
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      throw new ZipSecurityError("zip_bomb", `ZIP64 entry "${safeName}" exceeds safe extraction bounds`);
    }
    if (uncompressedSize > limits.maxEntryBytes) {
      throw new ZipSecurityError(
        "zip_bomb",
        `ZIP entry "${safeName}" declared size ${uncompressedSize} bytes exceeds limit ${limits.maxEntryBytes} bytes`,
      );
    }

    declaredTotalUncompressed += uncompressedSize;
    declaredTotalCompressed += compressedSize;

    if (declaredTotalUncompressed > limits.maxTotalBytes) {
      throw new ZipSecurityError(
        "zip_bomb",
        `ZIP archive declared total size ${declaredTotalUncompressed} bytes exceeds limit ${limits.maxTotalBytes} bytes`,
      );
    }
    if (
      method === 8 &&
      uncompressedSize >= OFFICE_ZIP_LIMITS.minRatioCheckEntryBytes &&
      uncompressedSize / Math.max(1, compressedSize) > limits.maxCompressionRatio
    ) {
      throw new ZipSecurityError(
        "zip_bomb",
        `ZIP entry "${safeName}" compression ratio ${(uncompressedSize / Math.max(1, compressedSize)).toFixed(1)}x exceeds limit ${limits.maxCompressionRatio}x`,
      );
    }

    entries.set(safeName, {
      name: safeName,
      method,
      flags,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    lowerIndex.set(safeName.toLowerCase(), safeName);
  }

  if (
    declaredTotalUncompressed >= OFFICE_ZIP_LIMITS.minRatioCheckTotalBytes &&
    declaredTotalUncompressed / Math.max(1, declaredTotalCompressed) > limits.maxCompressionRatio
  ) {
    throw new ZipSecurityError(
      "zip_bomb",
      `ZIP archive compression ratio ${(declaredTotalUncompressed / Math.max(1, declaredTotalCompressed)).toFixed(1)}x exceeds limit ${limits.maxCompressionRatio}x`,
    );
  }

  const inflatedCache = new Map<string, Buffer>();
  let cumulativeInflated = 0;
  let cumulativeCompressed = 0;

  const resolveKey = (name: string): string | undefined => {
    const clean = name.replace(/\\/g, "/").replace(/^\.\//, "");
    if (entries.has(clean)) return clean;
    return lowerIndex.get(clean.toLowerCase());
  };

  const readEntry = (name: string): Buffer | undefined => {
    const key = resolveKey(name);
    if (!key) return undefined;
    const cached = inflatedCache.get(key);
    if (cached) return cached;

    const meta = entries.get(key)!;
    const off = meta.localHeaderOffset;
    if (off + 30 > buf.length || buf.readUInt32LE(off) !== SIG_LOCAL) {
      throw new ZipSecurityError("corrupt_zip", `Corrupted ZIP local header for entry "${key}"`);
    }

    const localNameLen = buf.readUInt16LE(off + 26);
    const localExtraLen = buf.readUInt16LE(off + 28);
    const dataStart = off + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + meta.compressedSize;
    if (dataStart > buf.length || dataEnd > buf.length) {
      throw new ZipSecurityError("corrupt_zip", `Corrupted ZIP entry data out of bounds for "${key}"`);
    }

    const rawData = buf.subarray(dataStart, dataEnd);
    const remainingBudget = limits.maxTotalBytes - cumulativeInflated;
    const maxAllowed = Math.min(limits.maxEntryBytes, remainingBudget);
    if (maxAllowed < 0) {
      throw new ZipSecurityError("zip_bomb", `ZIP cumulative decompression limit (${limits.maxTotalBytes} bytes) exceeded`);
    }

    let out: Buffer;
    if (meta.method === 0) {
      if (rawData.length > maxAllowed) {
        throw new ZipSecurityError("zip_bomb", `ZIP stored entry "${key}" exceeds extraction size limit`);
      }
      out = rawData;
    } else if (meta.method === 8) {
      try {
        out = inflateRawSync(rawData, { maxOutputLength: maxAllowed });
      } catch (err) {
        const e = err as NodeJS.ErrnoException;
        if (e?.code === "ERR_BUFFER_TOO_LARGE" || err instanceof RangeError) {
          throw new ZipSecurityError(
            "zip_bomb",
            `ZIP entry "${key}" exceeded maxOutputLength (${maxAllowed} bytes) during decompression (possible zip bomb)`,
          );
        }
        throw new ZipSecurityError("corrupt_zip", `Failed to inflate ZIP entry "${key}": ${e?.message ?? String(err)}`);
      }
      if (
        out.length >= OFFICE_ZIP_LIMITS.minRatioCheckEntryBytes &&
        out.length / Math.max(1, rawData.length) > limits.maxCompressionRatio
      ) {
        throw new ZipSecurityError(
          "zip_bomb",
          `ZIP entry "${key}" actual compression ratio ${(out.length / Math.max(1, rawData.length)).toFixed(1)}x exceeds limit ${limits.maxCompressionRatio}x`,
        );
      }
    } else {
      throw new ZipSecurityError("unsupported_compression", `Unsupported ZIP compression method ${meta.method} in "${key}"`);
    }

    cumulativeInflated += out.length;
    cumulativeCompressed += rawData.length;

    if (cumulativeInflated > limits.maxTotalBytes) {
      throw new ZipSecurityError("zip_bomb", `ZIP cumulative decompressed bytes (${cumulativeInflated}) exceeds limit ${limits.maxTotalBytes}`);
    }
    if (
      cumulativeInflated >= OFFICE_ZIP_LIMITS.minRatioCheckTotalBytes &&
      cumulativeInflated / Math.max(1, cumulativeCompressed) > limits.maxCompressionRatio
    ) {
      throw new ZipSecurityError(
        "zip_bomb",
        `ZIP cumulative compression ratio ${(cumulativeInflated / Math.max(1, cumulativeCompressed)).toFixed(1)}x exceeds limit ${limits.maxCompressionRatio}x`,
      );
    }

    inflatedCache.set(key, out);
    return out;
  };

  return {
    entries,
    listNames: () => Array.from(entries.keys()),
    has: (name: string) => resolveKey(name) !== undefined,
    readEntry,
    readText: (name: string) => {
      const b = readEntry(name);
      return b ? b.toString("utf8") : undefined;
    },
    verifyAllEntries: () => {
      for (const name of entries.keys()) {
        readEntry(name);
      }
    },
  };
}

// ============================================================================
// Lightweight XXE-Proof XML DOM (backed by htmlparser2 in xmlMode)
// ============================================================================

type XmlNode = {
  tag: string;
  local: string;
  attrs: Record<string, string>;
  children: (XmlNode | string)[];
};

function localName(tag: string): string {
  const idx = tag.indexOf(":");
  return idx >= 0 ? tag.slice(idx + 1) : tag;
}

/**
 * Parse XML with htmlparser2 in xmlMode. Never resolves DOCTYPE or external XML entities
 * (XXE-proof & Billion-Laughs-proof), and enforces strict depth & node-count ceilings.
 */
function parseXmlSafe(xml: string): XmlNode {
  const root: XmlNode = { tag: "#root", local: "#root", attrs: {}, children: [] };
  const stack: XmlNode[] = [root];
  let nodeCount = 0;

  const parser = new Parser(
    {
      onopentag(name, attribs) {
        nodeCount++;
        if (nodeCount > OFFICE_ZIP_LIMITS.maxXmlNodes || stack.length >= OFFICE_ZIP_LIMITS.maxXmlDepth) {
          return;
        }
        const node: XmlNode = {
          tag: name,
          local: localName(name),
          attrs: attribs,
          children: [],
        };
        stack[stack.length - 1].children.push(node);
        stack.push(node);
      },
      ontext(text) {
        if (stack.length > 0 && text.length > 0) {
          stack[stack.length - 1].children.push(text);
        }
      },
      onclosetag() {
        if (stack.length > 1) stack.pop();
      },
    },
    {
      xmlMode: true,
      decodeEntities: true,
      lowerCaseTags: false,
      lowerCaseAttributeNames: false,
    },
  );

  parser.write(xml);
  parser.end();
  return root;
}

function getAttr(node: XmlNode, exactOrLocal: string): string | undefined {
  if (exactOrLocal in node.attrs) return node.attrs[exactOrLocal];
  for (const [k, v] of Object.entries(node.attrs)) {
    if (localName(k) === exactOrLocal) return v;
  }
  return undefined;
}

function findChild(node: XmlNode, local: string): XmlNode | undefined {
  for (const ch of node.children) {
    if (typeof ch !== "string" && ch.local === local) return ch;
  }
  return undefined;
}

function findChildren(node: XmlNode, local: string): XmlNode[] {
  const out: XmlNode[] = [];
  for (const ch of node.children) {
    if (typeof ch !== "string" && ch.local === local) out.push(ch);
  }
  return out;
}

function findAll(node: XmlNode, local: string, out: XmlNode[] = []): XmlNode[] {
  for (const ch of node.children) {
    if (typeof ch !== "string") {
      if (ch.local === local) out.push(ch);
      findAll(ch, local, out);
    }
  }
  return out;
}

function collectText(node: XmlNode): string {
  let out = "";
  for (const ch of node.children) {
    if (typeof ch === "string") out += ch;
    else out += collectText(ch);
  }
  return out;
}

/** OOXML boolean property: present element defaults to true unless val is "0" / "false" / "off". */
function isOoxmlFlagOn(parent: XmlNode | undefined, local: string): boolean {
  if (!parent) return false;
  const el = findChild(parent, local);
  if (!el) return false;
  const val = getAttr(el, "val");
  if (val === undefined) return true;
  const lower = val.trim().toLowerCase();
  return lower !== "0" && lower !== "false" && lower !== "off";
}

function isSafeHttpUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function resolvePosixRelative(baseDir: string, target: string): string {
  const cleanTarget = target.replace(/\\/g, "/");
  if (cleanTarget.startsWith("/")) return cleanTarget.replace(/^\/+/, "");
  const parts = baseDir ? baseDir.split("/").filter(Boolean) : [];
  for (const seg of cleanTarget.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

// ============================================================================
// Shared Helpers (Core Props, GFM Tables, Formula Safety, Word Counting)
// ============================================================================

function extractCoreProps(zip: BoundedZipArchive): { title: string; author: string } {
  const xml = zip.readText("docProps/core.xml");
  if (!xml) return { title: "", author: "" };
  const dom = parseXmlSafe(xml);
  const titleNode = findAll(dom, "title")[0];
  const creatorNode = findAll(dom, "creator")[0];
  return {
    title: titleNode ? collectText(titleNode).replace(/\s+/g, " ").trim() : "",
    author: creatorNode ? collectText(creatorNode).replace(/\s+/g, " ").trim() : "",
  };
}

function escapeTableCell(raw: string): string {
  return raw
    .replace(/\r?\n/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\|/g, "\\|");
}

function formatGfmTable(rows: string[][]): string {
  if (rows.length === 0) return "";
  const colCount = Math.max(1, ...rows.map((r) => r.length));
  const normalizeRow = (r: string[]) => {
    const cells: string[] = [];
    for (let i = 0; i < colCount; i++) {
      cells.push(escapeTableCell(r[i] ?? ""));
    }
    return `| ${cells.join(" | ")} |`;
  };
  const header = normalizeRow(rows[0]);
  const sep = `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`;
  const body = rows.slice(1).map(normalizeRow);
  return [header, sep, ...body].join("\n");
}

/** Matches shared/src/export.ts CSV formula safety guard while preserving numeric literals like -42.5. */
function guardFormulaCell(v: string): string {
  return /^[=+\-@\t\r]/.test(v) && !/^-?\d+([.,]\d+)*$/.test(v) ? `'${v}` : v;
}

function countWords(md: string): number {
  const stripped = md
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*```[^\n]*$/gm, "")
    .replace(/^[ \t]*\|[\s:-]+(?:\|[\s:-]+)*\|[ \t]*$/gm, "");
  return (stripped.match(/\S+/g) ?? []).length;
}

function fallbackTitleFromUrl(url?: string): string {
  if (!url) return "";
  try {
    const seg = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() ?? "");
    return seg.replace(/\.(?:docx|docm|dotx|dotm|pptx|pptm|ppsx|xlsx|xlsm|xltx)$/i, "").replace(/[_-]+/g, " ").trim();
  } catch {
    return "";
  }
}

function detectFormatFromZip(zip: BoundedZipArchive): OfficeFormat | undefined {
  if (zip.has("word/document.xml")) return "docx";
  if (zip.has("ppt/presentation.xml")) return "pptx";
  if (zip.has("xl/workbook.xml")) return "xlsx";
  const names = zip.listNames();
  if (names.some((n) => /^ppt\/slides\/slide\d+\.xml$/i.test(n))) return "pptx";
  if (names.some((n) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(n))) return "xlsx";
  return undefined;
}

function parseRelationships(xml: string | undefined): Map<string, { target: string; type: string; external: boolean }> {
  const map = new Map<string, { target: string; type: string; external: boolean }>();
  if (!xml) return map;
  const dom = parseXmlSafe(xml);
  for (const rel of findAll(dom, "Relationship")) {
    const id = getAttr(rel, "Id");
    const target = getAttr(rel, "Target");
    const type = getAttr(rel, "Type") ?? "";
    const mode = (getAttr(rel, "TargetMode") ?? "").toLowerCase();
    if (id && target) {
      map.set(id, { target, type, external: mode === "external" });
    }
  }
  return map;
}

// ============================================================================
// .docx Extractor (word/document.xml + rels + styles + numbering)
// ============================================================================

type DocxStyleInfo = {
  id: string;
  name: string;
  basedOn?: string;
  outlineLvl?: number;
  isMono: boolean;
};

function parseDocxStyles(zip: BoundedZipArchive): Map<string, DocxStyleInfo> {
  const styles = new Map<string, DocxStyleInfo>();
  const xml = zip.readText("word/styles.xml");
  if (!xml) return styles;
  const dom = parseXmlSafe(xml);
  for (const st of findAll(dom, "style")) {
    const id = getAttr(st, "styleId");
    if (!id) continue;
    const nameEl = findChild(st, "name");
    const name = nameEl ? (getAttr(nameEl, "val") ?? "") : "";
    const basedOnEl = findChild(st, "basedOn");
    const basedOn = basedOnEl ? getAttr(basedOnEl, "val") : undefined;
    const pPr = findChild(st, "pPr");
    const outlineEl = pPr ? findChild(pPr, "outlineLvl") : undefined;
    const outlineRaw = outlineEl ? getAttr(outlineEl, "val") : undefined;
    const outlineLvl = outlineRaw !== undefined && /^\d+$/.test(outlineRaw) ? Number(outlineRaw) : undefined;
    const rPr = findChild(st, "rPr");
    const rFonts = rPr ? findChild(rPr, "rFonts") : undefined;
    const fontStr = rFonts
      ? [getAttr(rFonts, "ascii"), getAttr(rFonts, "hAnsi"), getAttr(rFonts, "cs")].filter(Boolean).join(" ")
      : "";
    const isMono = CODE_STYLE_RE.test(id) || CODE_STYLE_RE.test(name) || MONO_FONT_RE.test(fontStr);
    styles.set(id, { id, name, basedOn, outlineLvl, isMono });
  }
  return styles;
}

/** Map numId -> (ilvl -> "ordered" | "bullet"). */
function parseDocxNumbering(zip: BoundedZipArchive): Map<string, Map<number, "ordered" | "bullet">> {
  const out = new Map<string, Map<number, "ordered" | "bullet">>();
  const xml = zip.readText("word/numbering.xml");
  if (!xml) return out;
  const dom = parseXmlSafe(xml);

  const abstractMap = new Map<string, Map<number, "ordered" | "bullet">>();
  for (const abs of findAll(dom, "abstractNum")) {
    const absId = getAttr(abs, "abstractNumId");
    if (!absId) continue;
    const lvls = new Map<number, "ordered" | "bullet">();
    for (const lvl of findChildren(abs, "lvl")) {
      const ilvl = Number(getAttr(lvl, "ilvl") ?? "0");
      const fmtEl = findChild(lvl, "numFmt");
      const fmt = (fmtEl ? (getAttr(fmtEl, "val") ?? "") : "").toLowerCase();
      const kind: "ordered" | "bullet" =
        fmt === "decimal" ||
        fmt === "lowerletter" ||
        fmt === "upperletter" ||
        fmt === "lowerroman" ||
        fmt === "upperroman" ||
        fmt === "decimalzero"
          ? "ordered"
          : "bullet";
      lvls.set(ilvl, kind);
    }
    abstractMap.set(absId, lvls);
  }

  for (const num of findAll(dom, "num")) {
    const numId = getAttr(num, "numId");
    const absRef = findChild(num, "abstractNumId");
    const absId = absRef ? getAttr(absRef, "val") : undefined;
    if (numId && absId && abstractMap.has(absId)) {
      out.set(numId, abstractMap.get(absId)!);
    }
  }
  return out;
}

function resolveDocxHeadingLevel(
  styleId: string | undefined,
  pPr: XmlNode | undefined,
  styles: Map<string, DocxStyleInfo>,
): number | null {
  const matchHeadingName = (s: string): number | null => {
    const clean = s.trim();
    if (/^title$/i.test(clean)) return 1;
    if (/^subtitle$/i.test(clean)) return 2;
    const m = /^(?:heading|baslik|ba[sş]l[ıi]k|titre|überschrift|encabezado)\s*([1-6])$/i.exec(clean);
    if (m) return Number(m[1]);
    return null;
  };

  if (styleId) {
    let cur: string | undefined = styleId;
    for (let depth = 0; cur && depth < 8; depth++) {
      const direct = matchHeadingName(cur);
      if (direct) return direct;
      const info = styles.get(cur);
      if (!info) break;
      const byName = matchHeadingName(info.name);
      if (byName) return byName;
      if (info.outlineLvl !== undefined && info.outlineLvl >= 0 && info.outlineLvl <= 5) {
        return info.outlineLvl + 1;
      }
      cur = info.basedOn;
    }
  }

  if (pPr) {
    const outlineEl = findChild(pPr, "outlineLvl");
    const raw = outlineEl ? getAttr(outlineEl, "val") : undefined;
    if (raw !== undefined && /^\d+$/.test(raw)) {
      const n = Number(raw);
      if (n >= 0 && n <= 5) return n + 1;
    }
  }
  return null;
}

function isStyleMonospace(styleId: string | undefined, styles: Map<string, DocxStyleInfo>): boolean {
  if (!styleId) return false;
  if (CODE_STYLE_RE.test(styleId)) return true;
  let cur: string | undefined = styleId;
  for (let depth = 0; cur && depth < 8; depth++) {
    const info = styles.get(cur);
    if (!info) break;
    if (info.isMono) return true;
    cur = info.basedOn;
  }
  return false;
}

function isRunHidden(rPr: XmlNode | undefined): boolean {
  if (!rPr) return false;
  if (isOoxmlFlagOn(rPr, "vanish")) return true;
  if (isOoxmlFlagOn(rPr, "webHidden")) return true;
  // Tiny/zero font size (w:sz is in half-points: <= 2 means <= 1pt)
  const szEl = findChild(rPr, "sz");
  const szRaw = szEl ? getAttr(szEl, "val") : undefined;
  if (szRaw !== undefined && /^\d+$/.test(szRaw) && Number(szRaw) <= 2) return true;
  return false;
}

function isRunMonospace(rPr: XmlNode | undefined): boolean {
  if (!rPr) return false;
  const rFonts = findChild(rPr, "rFonts");
  if (!rFonts) return false;
  const fontStr = [getAttr(rFonts, "ascii"), getAttr(rFonts, "hAnsi"), getAttr(rFonts, "cs")].filter(Boolean).join(" ");
  return MONO_FONT_RE.test(fontStr);
}

type DocxRunResult = {
  text: string;
  isMono: boolean;
  hasVisibleText: boolean;
};

function extractDocxRun(runNode: XmlNode): DocxRunResult {
  const rPr = findChild(runNode, "rPr");
  if (isRunHidden(rPr)) {
    return { text: "", isMono: false, hasVisibleText: false };
  }
  const isMono = isRunMonospace(rPr);
  let text = "";
  for (const ch of runNode.children) {
    if (typeof ch === "string") continue;
    switch (ch.local) {
      case "t":
        text += collectText(ch);
        break;
      case "tab":
        text += "\t";
        break;
      case "br":
      case "cr":
        text += "\n";
        break;
      case "noBreakHyphen":
        text += "-";
        break;
      case "delText":
      case "instrText":
      case "fldChar":
      case "softHyphen":
        break;
      default:
        break;
    }
  }
  return { text, isMono, hasVisibleText: text.trim().length > 0 };
}

type DocxParagraphResult = {
  text: string;
  headingLevel: number | null;
  isCode: boolean;
  list?: { kind: "ordered" | "bullet"; level: number; numId: string };
};

function extractDocxParagraph(
  pNode: XmlNode,
  rels: Map<string, { target: string; type: string; external: boolean }>,
  styles: Map<string, DocxStyleInfo>,
  numbering: Map<string, Map<number, "ordered" | "bullet">>,
  counters: { linkCount: number },
): DocxParagraphResult {
  const pPr = findChild(pNode, "pPr");
  const pStyleEl = pPr ? findChild(pPr, "pStyle") : undefined;
  const styleId = pStyleEl ? getAttr(pStyleEl, "val") : undefined;
  const headingLevel = resolveDocxHeadingLevel(styleId, pPr, styles);

  // List properties
  let list: DocxParagraphResult["list"];
  const numPr = pPr ? findChild(pPr, "numPr") : undefined;
  if (numPr && !headingLevel) {
    const numIdEl = findChild(numPr, "numId");
    const numId = numIdEl ? (getAttr(numIdEl, "val") ?? "0") : "0";
    if (numId !== "0") {
      const ilvlEl = findChild(numPr, "ilvl");
      const level = Math.max(0, Math.min(6, Number(ilvlEl ? (getAttr(ilvlEl, "val") ?? "0") : "0") || 0));
      const kind = numbering.get(numId)?.get(level) ?? "bullet";
      list = { kind, level, numId };
    }
  }

  let out = "";
  let visibleRunCount = 0;
  let monoRunCount = 0;

  const walkInline = (container: XmlNode): void => {
    for (const ch of container.children) {
      if (typeof ch === "string") continue;
      if (ch.local === "r") {
        const r = extractDocxRun(ch);
        if (r.text) {
          out += r.text;
          if (r.hasVisibleText) {
            visibleRunCount++;
            if (r.isMono) monoRunCount++;
          }
        }
      } else if (ch.local === "hyperlink") {
        const rId = getAttr(ch, "id");
        const rel = rId ? rels.get(rId) : undefined;
        const safeUrl = rel ? isSafeHttpUrl(rel.target) : null;
        let linkText = "";
        for (const hChild of ch.children) {
          if (typeof hChild === "string") continue;
          if (hChild.local === "r") {
            const r = extractDocxRun(hChild);
            linkText += r.text;
          } else if (hChild.local === "ins" || hChild.local === "smartTag") {
            for (const sub of findAll(hChild, "r")) {
              linkText += extractDocxRun(sub).text;
            }
          }
        }
        const cleanLabel = linkText.replace(/\s+/g, " ").trim();
        if (cleanLabel) {
          visibleRunCount++;
          if (safeUrl) {
            out += `[${cleanLabel}](${safeUrl})`;
            counters.linkCount++;
          } else {
            out += cleanLabel;
          }
        }
      } else if (ch.local === "ins" || ch.local === "smartTag" || ch.local === "fldSimple") {
        walkInline(ch);
      } else if (ch.local === "sdt") {
        const content = findChild(ch, "sdtContent");
        if (content) walkInline(content);
      }
      // Explicitly skip w:del, w:moveFrom, w:proofErr, w:bookmarkStart, w:commentRangeStart, etc.
    }
  };

  walkInline(pNode);

  const isCode =
    !headingLevel &&
    !list &&
    (isStyleMonospace(styleId, styles) || (visibleRunCount > 0 && monoRunCount === visibleRunCount));

  return {
    text: isCode ? out.replace(/\r?\n$/, "") : out.replace(/[ \t]+/g, " ").trim(),
    headingLevel,
    isCode,
    list,
  };
}

function extractDocxTable(
  tblNode: XmlNode,
  rels: Map<string, { target: string; type: string; external: boolean }>,
  styles: Map<string, DocxStyleInfo>,
  numbering: Map<string, Map<number, "ordered" | "bullet">>,
  counters: { linkCount: number },
): string {
  const rows: string[][] = [];
  for (const tr of findChildren(tblNode, "tr")) {
    const rowCells: string[] = [];
    for (const tc of findChildren(tr, "tc")) {
      const tcPr = findChild(tc, "tcPr");
      const gridSpanEl = tcPr ? findChild(tcPr, "gridSpan") : undefined;
      const span = Math.max(1, Math.min(20, Number(gridSpanEl ? (getAttr(gridSpanEl, "val") ?? "1") : "1") || 1));

      const cellParts: string[] = [];
      for (const p of findAll(tc, "p")) {
        const res = extractDocxParagraph(p, rels, styles, numbering, counters);
        const trimmed = res.text.trim();
        if (trimmed) cellParts.push(trimmed);
      }
      rowCells.push(cellParts.join(" "));
      for (let s = 1; s < span; s++) rowCells.push("");
    }
    if (rowCells.some((c) => c.trim().length > 0)) {
      rows.push(rowCells);
    }
  }
  return formatGfmTable(rows);
}

function extractDocx(zip: BoundedZipArchive, opts: OfficeExtractOptions, t0: number): OfficeExtractResult {
  const docXml = zip.readText("word/document.xml");
  if (!docXml) {
    return {
      ok: false,
      format: "docx",
      title: "",
      author: "",
      markdown: "",
      wordCount: 0,
      tableCount: 0,
      linkCount: 0,
      truncated: false,
      error: "Missing word/document.xml in .docx archive",
      reason: "unsupported_format",
      elapsedMs: performance.now() - t0,
    };
  }

  const core = extractCoreProps(zip);
  const rels = parseRelationships(zip.readText("word/_rels/document.xml.rels"));
  const styles = parseDocxStyles(zip);
  const numbering = parseDocxNumbering(zip);
  const dom = parseXmlSafe(docXml);
  const body = findAll(dom, "body")[0] ?? dom;

  const counters = { linkCount: 0 };
  let tableCount = 0;
  let firstHeading = "";

  type Block = { kind: "heading" | "para" | "list" | "table" | "code"; text: string };
  const blocks: Block[] = [];
  const orderedCounters = new Map<string, number>();

  const flushCodeLine = (line: string) => {
    const prev = blocks[blocks.length - 1];
    if (prev && prev.kind === "code") {
      prev.text += `\n${line}`;
    } else {
      blocks.push({ kind: "code", text: line });
    }
  };

  const walkBody = (container: XmlNode): void => {
    for (const ch of container.children) {
      if (typeof ch === "string") continue;
      if (ch.local === "p") {
        const p = extractDocxParagraph(ch, rels, styles, numbering, counters);
        if (!p.text.trim()) continue;
        if (p.headingLevel) {
          if (!firstHeading) firstHeading = p.text.trim();
          blocks.push({ kind: "heading", text: `${"#".repeat(p.headingLevel)} ${p.text.trim()}` });
        } else if (p.isCode) {
          flushCodeLine(p.text);
        } else if (p.list) {
          const indent = "  ".repeat(p.list.level);
          if (p.list.kind === "ordered") {
            const key = `${p.list.numId}:${p.list.level}`;
            const nextVal = (orderedCounters.get(key) ?? 0) + 1;
            orderedCounters.set(key, nextVal);
            // Reset deeper list levels for the same numId
            for (const existingKey of orderedCounters.keys()) {
              if (existingKey.startsWith(`${p.list.numId}:`)) {
                const lvl = Number(existingKey.split(":")[1]);
                if (lvl > p.list.level) orderedCounters.delete(existingKey);
              }
            }
            blocks.push({ kind: "list", text: `${indent}${nextVal}. ${p.text.trim()}` });
          } else {
            blocks.push({ kind: "list", text: `${indent}- ${p.text.trim()}` });
          }
        } else {
          blocks.push({ kind: "para", text: p.text.trim() });
        }
      } else if (ch.local === "tbl") {
        const tableMd = extractDocxTable(ch, rels, styles, numbering, counters);
        if (tableMd) {
          tableCount++;
          blocks.push({ kind: "table", text: tableMd });
        }
      } else if (ch.local === "sdt") {
        const content = findChild(ch, "sdtContent");
        if (content) walkBody(content);
      }
    }
  };

  walkBody(body);

  // Assemble Markdown keeping consecutive list items tight and wrapping code blocks in fences
  const parts: string[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.kind === "code") {
      parts.push(`\`\`\`\n${b.text}\n\`\`\``);
    } else if (b.kind === "list") {
      const listLines = [b.text];
      while (i + 1 < blocks.length && blocks[i + 1].kind === "list") {
        i++;
        listLines.push(blocks[i].text);
      }
      parts.push(listLines.join("\n"));
    } else {
      parts.push(b.text);
    }
  }

  const rawMd = parts.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
  const rawTitle = core.title || firstHeading || fallbackTitleFromUrl(opts.url);
  const clean = (s: string) => (opts.disableIpiSanitize ? s : sanitizeTextPlane(s));
  const markdown = clean(rawMd).trim();
  const title = clean(rawTitle).replace(/\s+/g, " ").trim();
  const author = clean(core.author).replace(/\s+/g, " ").trim();
  const wordCount = countWords(markdown);

  if (wordCount === 0) {
    return {
      ok: false,
      format: "docx",
      title,
      author,
      markdown: "",
      wordCount: 0,
      tableCount,
      linkCount: counters.linkCount,
      truncated: false,
      warning: "Word document (.docx) contains no extractable visible text",
      reason: "empty",
      elapsedMs: performance.now() - t0,
    };
  }

  return {
    ok: true,
    format: "docx",
    title,
    author,
    markdown,
    wordCount,
    tableCount,
    linkCount: counters.linkCount,
    truncated: false,
    elapsedMs: performance.now() - t0,
  };
}

// ============================================================================
// .pptx Extractor (ppt/slides/slide*.xml + notesSlides + rels)
// ============================================================================

function getOrderedPptxSlides(zip: BoundedZipArchive): string[] {
  const allSlideEntries = zip
    .listNames()
    .map((name) => {
      const m = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(name);
      return m ? { name, num: Number(m[1]) } : null;
    })
    .filter((x): x is { name: string; num: number } => x !== null)
    .sort((a, b) => a.num - b.num);

  // Respect presentation.xml <p:sldIdLst> order when available, falling back to numeric slideN sort
  const presXml = zip.readText("ppt/presentation.xml");
  const presRels = parseRelationships(zip.readText("ppt/_rels/presentation.xml.rels"));
  if (presXml && presRels.size > 0) {
    const dom = parseXmlSafe(presXml);
    const ordered: string[] = [];
    const seen = new Set<string>();
    for (const sldId of findAll(dom, "sldId")) {
      const rId = getAttr(sldId, "id");
      const rel = rId ? presRels.get(rId) : undefined;
      if (!rel) continue;
      const resolved = resolvePosixRelative("ppt", rel.target);
      if (zip.has(resolved) && !seen.has(resolved.toLowerCase())) {
        ordered.push(resolved);
        seen.add(resolved.toLowerCase());
      }
    }
    if (ordered.length > 0) {
      for (const s of allSlideEntries) {
        if (!seen.has(s.name.toLowerCase())) {
          ordered.push(s.name);
        }
      }
      return ordered;
    }
  }

  return allSlideEntries.map((s) => s.name);
}

function extractDrawingParagraph(
  pNode: XmlNode,
  rels: Map<string, { target: string; type: string; external: boolean }>,
  counters: { linkCount: number },
): { text: string; level: number } {
  const pPr = findChild(pNode, "pPr");
  const level = Math.max(0, Math.min(6, Number(pPr ? (getAttr(pPr, "lvl") ?? "0") : "0") || 0));
  let out = "";

  for (const ch of pNode.children) {
    if (typeof ch === "string") continue;
    if (ch.local === "r") {
      const rPr = findChild(ch, "rPr");
      // DrawingML font size is hundredths of a point: <= 100 means <= 1pt (hidden tiny text)
      const szRaw = rPr ? getAttr(rPr, "sz") : undefined;
      if (szRaw !== undefined && /^\d+$/.test(szRaw) && Number(szRaw) <= 100) continue;

      const tEl = findChild(ch, "t");
      const text = tEl ? collectText(tEl) : "";
      if (!text) continue;

      const hlink = rPr ? findChild(rPr, "hlinkClick") : undefined;
      const rId = hlink ? getAttr(hlink, "id") : undefined;
      const rel = rId ? rels.get(rId) : undefined;
      const safeUrl = rel ? isSafeHttpUrl(rel.target) : null;
      if (safeUrl && text.trim()) {
        out += `[${text.trim()}](${safeUrl})`;
        counters.linkCount++;
      } else {
        out += text;
      }
    } else if (ch.local === "fld") {
      const fldType = (getAttr(ch, "type") ?? "").toLowerCase();
      if (fldType === "slidenum") continue;
      const tEl = findChild(ch, "t");
      if (tEl) out += collectText(tEl);
    } else if (ch.local === "br") {
      out += " ";
    }
  }

  return { text: out.replace(/\s+/g, " ").trim(), level };
}

function extractDrawingTable(
  tblNode: XmlNode,
  rels: Map<string, { target: string; type: string; external: boolean }>,
  counters: { linkCount: number },
): string {
  const rows: string[][] = [];
  for (const tr of findChildren(tblNode, "tr")) {
    const cells: string[] = [];
    for (const tc of findChildren(tr, "tc")) {
      const parts: string[] = [];
      for (const p of findAll(tc, "p")) {
        const res = extractDrawingParagraph(p, rels, counters);
        if (res.text) parts.push(res.text);
      }
      cells.push(parts.join(" "));
    }
    if (cells.some((c) => c.trim().length > 0)) {
      rows.push(cells);
    }
  }
  return formatGfmTable(rows);
}

function extractNotesSlideText(notesXml: string): string {
  const dom = parseXmlSafe(notesXml);
  const emptyRels = new Map<string, { target: string; type: string; external: boolean }>();
  const dummyCounters = { linkCount: 0 };
  const lines: string[] = [];

  for (const sp of findAll(dom, "sp")) {
    const nvSpPr = findChild(sp, "nvSpPr");
    const nvPr = nvSpPr ? findChild(nvSpPr, "nvPr") : undefined;
    const ph = nvPr ? findChild(nvPr, "ph") : undefined;
    const phType = (ph ? (getAttr(ph, "type") ?? "") : "").toLowerCase();
    if (phType === "sldimg" || phType === "sldnum" || phType === "hdr" || phType === "ftr" || phType === "dt") {
      continue;
    }
    const txBody = findChild(sp, "txBody");
    if (!txBody) continue;
    for (const p of findChildren(txBody, "p")) {
      const res = extractDrawingParagraph(p, emptyRels, dummyCounters);
      if (res.text) lines.push(res.text);
    }
  }
  return lines.join("\n").trim();
}

function extractPptx(zip: BoundedZipArchive, opts: OfficeExtractOptions, t0: number): OfficeExtractResult {
  const slidePaths = getOrderedPptxSlides(zip);
  if (slidePaths.length === 0) {
    return {
      ok: false,
      format: "pptx",
      title: "",
      author: "",
      markdown: "",
      wordCount: 0,
      slideCount: 0,
      tableCount: 0,
      linkCount: 0,
      truncated: false,
      error: "No slides found in .pptx archive",
      reason: "unsupported_format",
      elapsedMs: performance.now() - t0,
    };
  }

  const core = extractCoreProps(zip);
  const maxSlides = opts.maxSlides ?? DEFAULT_PPTX_MAX_SLIDES;
  const truncated = slidePaths.length > maxSlides;
  const activeSlides = slidePaths.slice(0, maxSlides);
  const warning = truncated ? `Presentation truncated to ${maxSlides} of ${slidePaths.length} slides` : undefined;

  const counters = { linkCount: 0 };
  let tableCount = 0;
  let firstSlideTitle = "";
  const slideSections: string[] = [];

  for (let i = 0; i < activeSlides.length; i++) {
    const slidePath = activeSlides[i];
    const slideNum = i + 1;
    const slideXml = zip.readText(slidePath);
    if (!slideXml) continue;

    const slideFileName = slidePath.split("/").pop() ?? `slide${slideNum}.xml`;
    const slideRels = parseRelationships(zip.readText(`ppt/slides/_rels/${slideFileName}.rels`));
    const dom = parseXmlSafe(slideXml);
    const spTree = findAll(dom, "spTree")[0] ?? dom;

    let slideTitle = "";
    const bodyBlocks: string[] = [];

    const walkShapes = (container: XmlNode): void => {
      for (const ch of container.children) {
        if (typeof ch === "string") continue;
        if (ch.local === "sp") {
          const nvSpPr = findChild(ch, "nvSpPr");
          const nvPr = nvSpPr ? findChild(nvSpPr, "nvPr") : undefined;
          const ph = nvPr ? findChild(nvPr, "ph") : undefined;
          const phType = (ph ? (getAttr(ph, "type") ?? "") : "").toLowerCase();
          if (phType === "sldnum" || phType === "ftr" || phType === "dt") continue;

          const txBody = findChild(ch, "txBody");
          if (!txBody) continue;
          const paras: { text: string; level: number }[] = [];
          for (const p of findChildren(txBody, "p")) {
            const parsed = extractDrawingParagraph(p, slideRels, counters);
            if (parsed.text) paras.push(parsed);
          }
          if (paras.length === 0) continue;

          if ((phType === "title" || phType === "ctrtitle") && !slideTitle) {
            slideTitle = paras.map((p) => p.text).join(" ").trim();
            if (!firstSlideTitle) firstSlideTitle = slideTitle;
          } else {
            const lines = paras.map((p) => `${"  ".repeat(p.level)}- ${p.text}`);
            bodyBlocks.push(lines.join("\n"));
          }
        } else if (ch.local === "graphicFrame") {
          for (const tbl of findAll(ch, "tbl")) {
            const tblMd = extractDrawingTable(tbl, slideRels, counters);
            if (tblMd) {
              tableCount++;
              bodyBlocks.push(tblMd);
            }
          }
        } else if (ch.local === "grpSp") {
          walkShapes(ch);
        }
      }
    };

    walkShapes(spTree);

    // Speaker notes: check slide rels first, then fallback to ppt/notesSlides/notesSlideN.xml
    let notesPath: string | undefined;
    for (const rel of slideRels.values()) {
      if (/\/notesSlide$/i.test(rel.type) || /notesSlides\/notesSlide\d+\.xml$/i.test(rel.target)) {
        const resolved = resolvePosixRelative("ppt/slides", rel.target);
        if (zip.has(resolved)) {
          notesPath = resolved;
          break;
        }
      }
    }
    if (!notesPath) {
      const m = /slide(\d+)\.xml$/i.exec(slideFileName);
      if (m) {
        const fallbackNotes = `ppt/notesSlides/notesSlide${m[1]}.xml`;
        if (zip.has(fallbackNotes)) notesPath = fallbackNotes;
      }
    }
    if (notesPath) {
      const notesXml = zip.readText(notesPath);
      if (notesXml) {
        const notesText = extractNotesSlideText(notesXml);
        if (notesText) {
          const quoted = notesText
            .split("\n")
            .map((line, idx) => (idx === 0 ? `> **Speaker Notes:** ${line}` : `> ${line}`))
            .join("\n");
          bodyBlocks.push(quoted);
        }
      }
    }

    const heading = slideTitle ? `## Slide ${slideNum}: ${slideTitle}` : `## Slide ${slideNum}`;
    if (bodyBlocks.length > 0 || slideTitle) {
      slideSections.push(bodyBlocks.length > 0 ? `${heading}\n\n${bodyBlocks.join("\n\n")}` : heading);
    }
  }

  const rawMd = slideSections.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
  const rawTitle = core.title || firstSlideTitle || fallbackTitleFromUrl(opts.url);
  const clean = (s: string) => (opts.disableIpiSanitize ? s : sanitizeTextPlane(s));
  const markdown = clean(rawMd).trim();
  const title = clean(rawTitle).replace(/\s+/g, " ").trim();
  const author = clean(core.author).replace(/\s+/g, " ").trim();
  const wordCount = countWords(markdown);

  if (wordCount === 0) {
    return {
      ok: false,
      format: "pptx",
      title,
      author,
      markdown: "",
      wordCount: 0,
      slideCount: slidePaths.length,
      tableCount,
      linkCount: counters.linkCount,
      truncated,
      warning: warning ?? "Presentation (.pptx) contains no extractable visible text",
      reason: "empty",
      elapsedMs: performance.now() - t0,
    };
  }

  return {
    ok: true,
    format: "pptx",
    title,
    author,
    markdown,
    wordCount,
    slideCount: slidePaths.length,
    tableCount,
    linkCount: counters.linkCount,
    truncated,
    warning,
    elapsedMs: performance.now() - t0,
  };
}

// ============================================================================
// .xlsx Extractor (Bounded ZIP Guard + SheetJS XLSX.read)
// ============================================================================

function extractXlsx(buf: Buffer, zip: BoundedZipArchive, opts: OfficeExtractOptions, t0: number): OfficeExtractResult {
  // CRITICAL: inflate-verify EVERY ZIP entry with bounded maxOutputLength & ratio caps BEFORE passing to SheetJS!
  zip.verifyAllEntries();

  const core = extractCoreProps(zip);
  const wb = XLSX.read(buf, {
    type: "buffer",
    cellFormula: false,
    cellHTML: false,
    cellStyles: false,
  });

  const maxSheets = opts.maxSheets ?? DEFAULT_XLSX_LIMITS.maxSheets;
  const maxRowsPerSheet = opts.maxRowsPerSheet ?? DEFAULT_XLSX_LIMITS.maxRowsPerSheet;
  const maxColsPerSheet = opts.maxColsPerSheet ?? DEFAULT_XLSX_LIMITS.maxColsPerSheet;
  const maxCellChars = DEFAULT_XLSX_LIMITS.maxCellChars;

  const clean = (s: string) => (opts.disableIpiSanitize ? s : sanitizeTextPlane(s));
  const sheetNames = wb.SheetNames ?? [];
  const warnings: string[] = [];
  let truncated = false;

  if (sheetNames.length > maxSheets) {
    truncated = true;
    warnings.push(`Workbook truncated to ${maxSheets} of ${sheetNames.length} sheets`);
  }

  const activeSheetNames = sheetNames.slice(0, maxSheets);
  const sheetsMeta: OfficeSheetMeta[] = [];
  const sections: string[] = [];
  let tableCount = 0;

  for (const rawName of activeSheetNames) {
    const ws = wb.Sheets[rawName];
    if (!ws) continue;

    const sheetName = clean(rawName).replace(/\s+/g, " ").trim() || "Sheet";
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(ws, {
      header: 1,
      raw: false,
      defval: "",
    });

    // Normalize cell values & strip completely empty rows
    const nonEmptyRows: string[][] = [];
    for (const row of matrix) {
      if (!Array.isArray(row)) continue;
      const vals = row.map((cell) => {
        const s = cell === null || cell === undefined ? "" : String(cell);
        const sanitized = clean(s).replace(/\r?\n/g, " ").trim();
        const safe = guardFormulaCell(sanitized);
        return safe.length > maxCellChars ? `${safe.slice(0, maxCellChars)}…` : safe;
      });
      if (vals.some((v) => v.length > 0)) {
        nonEmptyRows.push(vals);
      }
    }

    if (nonEmptyRows.length === 0) {
      sheetsMeta.push({ name: sheetName, headers: [], rows: [], totalRows: 0, truncated: false });
      continue;
    }

    // Determine effective column width (trimmed of trailing all-empty columns)
    let rawMaxCols = 0;
    for (const r of nonEmptyRows) {
      let lastNonEmpty = r.length - 1;
      while (lastNonEmpty >= 0 && !r[lastNonEmpty]) lastNonEmpty--;
      if (lastNonEmpty + 1 > rawMaxCols) rawMaxCols = lastNonEmpty + 1;
    }

    let sheetTruncated = false;
    const cols = Math.min(rawMaxCols, maxColsPerSheet);
    if (rawMaxCols > maxColsPerSheet) {
      sheetTruncated = true;
      truncated = true;
      warnings.push(`Sheet "${sheetName}" truncated to ${maxColsPerSheet} of ${rawMaxCols} columns`);
    }

    const totalDataRows = Math.max(0, nonEmptyRows.length - 1);
    const maxTotalRows = maxRowsPerSheet + 1; // 1 header row + maxRowsPerSheet data rows
    if (nonEmptyRows.length > maxTotalRows) {
      sheetTruncated = true;
      truncated = true;
      warnings.push(`Sheet "${sheetName}" truncated to ${maxRowsPerSheet} of ${totalDataRows} rows`);
    }

    const capped = nonEmptyRows.slice(0, maxTotalRows).map((r) => {
      const out: string[] = [];
      for (let c = 0; c < cols; c++) out.push(r[c] ?? "");
      return out;
    });

    const headers = capped[0].map((h, idx) => h || `Column ${idx + 1}`);
    const dataRows = capped.slice(1);

    sheetsMeta.push({
      name: sheetName,
      headers,
      rows: dataRows,
      totalRows: totalDataRows,
      truncated: sheetTruncated,
    });

    const tableMd = formatGfmTable([headers, ...dataRows]);
    if (tableMd) {
      tableCount++;
      sections.push(`## Sheet: ${sheetName}\n\n${tableMd}`);
    }
  }

  const rawTitle = core.title || wb.Props?.Title || fallbackTitleFromUrl(opts.url);
  const rawAuthor = core.author || wb.Props?.Author || "";
  const markdown = clean(sections.join("\n\n").replace(/\n{3,}/g, "\n\n").trim()).trim();
  const title = clean(String(rawTitle ?? "")).replace(/\s+/g, " ").trim();
  const author = clean(String(rawAuthor ?? "")).replace(/\s+/g, " ").trim();
  const wordCount = countWords(markdown);
  const warning = warnings.length > 0 ? warnings.join("; ") : undefined;

  if (wordCount === 0) {
    return {
      ok: false,
      format: "xlsx",
      title,
      author,
      markdown: "",
      wordCount: 0,
      sheetCount: sheetNames.length,
      sheets: sheetsMeta,
      tableCount,
      linkCount: 0,
      truncated,
      warning: warning ?? "Spreadsheet (.xlsx) contains no extractable cell data",
      reason: "empty",
      elapsedMs: performance.now() - t0,
    };
  }

  return {
    ok: true,
    format: "xlsx",
    title,
    author,
    markdown,
    wordCount,
    sheetCount: sheetNames.length,
    sheets: sheetsMeta,
    tableCount,
    linkCount: 0,
    truncated,
    warning,
    elapsedMs: performance.now() - t0,
  };
}

// ============================================================================
// Public Entry Point
// ============================================================================

/**
 * Extract a binary OOXML Office document (`.docx`, `.pptx`, `.xlsx`) into structural Markdown
 * and GFM tables with zip-bomb protection, XXE-proof XML parsing, and IPI Plane-2 sanitization.
 */
export function extractOfficeBuffer(input: Buffer | Uint8Array, opts: OfficeExtractOptions = {}): OfficeExtractResult {
  const t0 = performance.now();
  const buf = toBuffer(input);
  const hintFormat = opts.format ?? officeFormatFromContentType(opts.contentType) ?? officeFormatFromUrl(opts.url) ?? null;

  try {
    const zip = readBoundedZip(buf, {
      maxEntries: opts.maxZipEntries,
      maxEntryBytes: opts.maxEntryBytes,
      maxTotalBytes: opts.maxTotalBytes,
      maxCompressionRatio: opts.maxCompressionRatio,
    });

    const detected = opts.format ?? detectFormatFromZip(zip) ?? hintFormat;
    if (!detected) {
      return {
        ok: false,
        format: null,
        title: "",
        author: "",
        markdown: "",
        wordCount: 0,
        tableCount: 0,
        linkCount: 0,
        truncated: false,
        error: "ZIP archive is not a supported Office document (.docx, .pptx, .xlsx)",
        reason: "unsupported_format",
        elapsedMs: performance.now() - t0,
      };
    }

    if (detected === "docx") return extractDocx(zip, opts, t0);
    if (detected === "pptx") return extractPptx(zip, opts, t0);
    return extractXlsx(buf, zip, opts, t0);
  } catch (err) {
    if (err instanceof ZipSecurityError) {
      return {
        ok: false,
        format: hintFormat,
        title: "",
        author: "",
        markdown: "",
        wordCount: 0,
        tableCount: 0,
        linkCount: 0,
        truncated: false,
        error: err.message,
        reason: "unsupported_format",
        elapsedMs: performance.now() - t0,
      };
    }
    return {
      ok: false,
      format: hintFormat,
      title: "",
      author: "",
      markdown: "",
      wordCount: 0,
      tableCount: 0,
      linkCount: 0,
      truncated: false,
      error: err instanceof Error ? err.message : String(err),
      reason: "error",
      elapsedMs: performance.now() - t0,
    };
  }
}
