import { parseCurrency, parseInStock, parsePrice, type Row } from "@hasat/shared";

/** An answer to an agent: ~8k tokens, string cells cut at 200 characters. 0 turns either off (the masa reads whole runs). */
export const BUDGET = { responseChars: 24_000, cellChars: 200 };
/** Default max characters for a single lossless document chunk (~5k tokens, leaves room for outline/meta inside 24k). */
export const DOC_DEFAULT_MAX_CHARS = 20_000;
/** Cap on inline section outline entries so metadata stays compact and useful content density stays >= 0.85. */
const MAX_OUTLINE_SECTIONS = 25;

/** What an agent asked for. cellChars undefined = not asked: the default (200), which a contacts run's data columns are spared. */
export type Budget = { responseChars: number; cellChars?: number };

/** s cut to n characters, "…(+k)" saying how many were left out; n = 0 keeps it whole. */
export const cutCell = (s: string, n: number) => (n && s.length > n ? `${s.slice(0, n)}…(+${s.length - n})` : s);

/** The row with its string cells cut to n characters (the columns keep accepts are left whole); cut.n counts the cells that were cut. */
export function cutRow(row: Row, n: number, cut = { n: 0 }, keep?: (column: string) => boolean): Row {
  if (!n) return row;
  return Object.fromEntries(
    Object.entries(row).map(([k, v]) => {
      const c = typeof v === "string" && !keep?.(k) ? cutCell(v, n) : v; // numbers and booleans are short
      if (c !== v) cut.n++;
      return [k, c];
    }),
  );
}

/**
 * Drops items from the end of obj's lists, the one with the most characters first, until JSON.stringify(obj) is at most
 * max characters (0 = no limit). Each list keeps at least `keep` items (a page of rows always advances). Mutates obj;
 * returns how many items each list lost.
 */
export function fit<T extends object>(obj: T, keys: (keyof T & string)[], max: number, keep = 0): Record<string, number> {
  const dropped: Record<string, number> = Object.fromEntries(keys.map((k) => [k, 0]));
  if (!max) return dropped;
  const lists = keys.map((k) => obj[k] as unknown[]);
  const sizes = lists.map((l) => l.map((x) => JSON.stringify(x).length));
  const totals = sizes.map((s) => s.reduce((a, b) => a + b, 0));
  let total = JSON.stringify(obj).length;
  while (total > max) {
    let i = -1;
    for (let j = 0; j < lists.length; j++) if (lists[j].length > keep && (i < 0 || totals[j] > totals[i])) i = j;
    if (i < 0) break;
    const size = sizes[i].pop() ?? 0;
    lists[i].pop();
    total -= size + (lists[i].length ? 1 : 0); // and its comma, unless it was the only item
    totals[i] -= size;
    dropped[keys[i]]++;
  }
  return dropped;
}

/** One Markdown heading section with exact character offsets into the full document. */
export type DocSection = {
  heading: string;
  level: number;
  start: number;
  end: number;
  length: number;
};

export type DocumentChunkOptions = {
  /** Maximum characters to return in `content` (default 20,000; 0 = unbounded). */
  maxChars?: number;
  /** Starting character offset in the document (default 0). */
  cursor?: number;
  /** Optional heading query (case-insensitive exact -> prefix -> substring match). */
  section?: string;
  /** Maximum outline entries included in `sections` (default 40). */
  maxOutline?: number;
};

export type DocumentChunk = {
  content: string;
  status: "ok" | "partial";
  truncated: boolean;
  total_chars: number;
  returned_range: [number, number];
  next_cursor: number | null;
  sections: DocSection[];
  sections_total?: number;
  matched_section?: DocSection;
  section_not_found?: true;
  useful_ratio: number;
};

type Range = [number, number];

/** Scans lines once to locate fenced code blocks (``` or ~~~) and ATX headings outside fences. */
function scanDocument(content: string): { fences: Range[]; headings: { heading: string; level: number; start: number }[] } {
  const fences: Range[] = [];
  const headings: { heading: string; level: number; start: number }[] = [];
  let pos = 0;
  let inFence: { char: string; len: number; start: number } | null = null;
  const n = content.length;

  while (pos < n) {
    const nl = content.indexOf("\n", pos);
    const lineEnd = nl === -1 ? n : nl + 1;
    const rawLine = content.slice(pos, nl === -1 ? n : nl);
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;

    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const ch = marker[0];
      const len = marker.length;
      if (!inFence) {
        inFence = { char: ch, len, start: pos };
      } else if (inFence.char === ch && len >= inFence.len && line.trim().slice(len).trim() === "") {
        fences.push([inFence.start, lineEnd]);
        inFence = null;
      }
    } else if (!inFence) {
      const h = line.match(/^\s{0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/);
      if (h) headings.push({ heading: h[2].trim(), level: h[1].length, start: pos });
    }
    pos = lineEnd;
  }

  if (inFence) fences.push([inFence.start, n]);
  return { fences, headings };
}

/** Extracts Markdown heading sections (ignoring headings inside fenced code blocks) with subtree char ranges. */
export function extractSections(content: string): DocSection[] {
  const { headings } = scanDocument(content);
  return headings.map((h, i) => {
    let end = content.length;
    for (let j = i + 1; j < headings.length; j++) {
      if (headings[j].level <= h.level) {
        end = headings[j].start;
        break;
      }
    }
    return { heading: h.heading, level: h.level, start: h.start, end, length: end - h.start };
  });
}

function enclosingFence(pos: number, fences: Range[]): Range | undefined {
  for (const f of fences) {
    if (pos > f[0] && pos < f[1]) return f;
    if (f[0] >= pos) break;
  }
  return undefined;
}

function isInsideFence(pos: number, fences: Range[]): boolean {
  return enclosingFence(pos, fences) !== undefined;
}

/** Finds a section matching a query: exact -> prefix -> substring (case-insensitive). */
export function findSection(sections: DocSection[], query: string): DocSection | undefined {
  const q = query.trim().toLowerCase();
  if (!q) return undefined;
  return (
    sections.find((s) => s.heading.toLowerCase() === q) ??
    sections.find((s) => s.heading.toLowerCase().startsWith(q)) ??
    sections.find((s) => s.heading.toLowerCase().includes(q))
  );
}

/**
 * Picks a deterministic split offset in (start, hardEnd] that avoids splitting fenced code blocks
 * and prefers heading -> paragraph -> line -> whitespace boundaries while keeping chunk utilization high.
 */
function pickSplitPoint(content: string, start: number, hardEnd: number, sections: DocSection[], fences: Range[]): number {
  const span = hardEnd - start;
  const minPrefer = start + Math.floor(span * 0.5);
  const minFencePre = start + Math.floor(span * 0.25);

  // 1. If hardEnd falls inside a fenced code block, prefer splitting right before the fence opens.
  const fence = enclosingFence(hardEnd, fences);
  if (fence && fence[0] >= minFencePre && fence[0] > start) {
    return fence[0];
  }

  // 2. Heading boundary outside fences (prefer last heading in [minPrefer, hardEnd]).
  for (let i = sections.length - 1; i >= 0; i--) {
    const pos = sections[i].start;
    if (pos <= hardEnd && pos >= minPrefer && !isInsideFence(pos, fences)) return pos;
  }

  // 3. Paragraph boundary (\n\n) outside fences.
  let idx = content.lastIndexOf("\n\n", hardEnd - 2);
  while (idx >= minPrefer) {
    const candidate = idx + 2;
    if (candidate <= hardEnd && !isInsideFence(candidate, fences)) return candidate;
    idx = idx > start ? content.lastIndexOf("\n\n", idx - 1) : -1;
  }

  // 4. Line boundary (\n) — if we are inside an oversized single code block, line-level split is safe & lossless.
  let nl = content.lastIndexOf("\n", hardEnd - 1);
  while (nl >= minPrefer) {
    const candidate = nl + 1;
    if (candidate <= hardEnd && (fence !== undefined || !isInsideFence(candidate, fences))) return candidate;
    nl = nl > start ? content.lastIndexOf("\n", nl - 1) : -1;
  }

  // Fallback: any earlier newline before hardEnd (even below 50%) if inside a fence or long line
  if (nl > start) return nl + 1;

  // 5. Whitespace boundary
  for (let p = hardEnd; p >= minPrefer; p--) {
    const ch = content.charCodeAt(p - 1);
    if (ch === 32 || ch === 9) return p;
  }

  // 6. Hard offset (single uninterrupted token > maxChars): guarantees forward progress & exact reassembly
  return hardEnd;
}

/**
 * Lossless, deterministic, section-indexed & code-block-aware document chunker.
 * Never collapses a large document into a stub while claiming `ok`: returns `status: "partial"`,
 * `truncated: true`, `returned_range: [start, end]`, `total_chars`, `next_cursor`, and `sections[]`.
 * Iterating `cursor = chunk.next_cursor` until `null` reconstructs the exact original document.
 */
export function chunkDocument(content: string, opts: DocumentChunkOptions = {}): DocumentChunk {
  const total_chars = content.length;
  const maxChars = opts.maxChars === undefined ? DOC_DEFAULT_MAX_CHARS : opts.maxChars;
  const maxOutline = opts.maxOutline ?? MAX_OUTLINE_SECTIONS;
  const { fences, headings } = scanDocument(content);
  const allSections: DocSection[] = headings.map((h, i) => {
    let end = total_chars;
    for (let j = i + 1; j < headings.length; j++) {
      if (headings[j].level <= h.level) {
        end = headings[j].start;
        break;
      }
    }
    return { heading: h.heading, level: h.level, start: h.start, end, length: end - h.start };
  });

  // Prefer major headings (level <= 2) when a large doc has many subsections so the outline stays dense & useful
  const preferredOutline = allSections.length > maxOutline ? allSections.filter((s) => s.level <= 2) : allSections;
  const baseOutline = preferredOutline.length >= 4 ? preferredOutline : allSections;
  const sections = baseOutline.slice(0, maxOutline);
  const sections_total = allSections.length > sections.length ? allSections.length : undefined;

  let windowStart = 0;
  let windowEnd = total_chars;
  let matched_section: DocSection | undefined;

  if (opts.section !== undefined && opts.section.trim() !== "") {
    matched_section = findSection(allSections, opts.section);
    if (!matched_section) {
      return {
        content: "",
        status: "partial",
        truncated: true,
        total_chars,
        returned_range: [0, 0],
        next_cursor: null,
        sections,
        ...(sections_total ? { sections_total } : {}),
        section_not_found: true,
        useful_ratio: 0,
      };
    }
    windowStart = matched_section.start;
    windowEnd = matched_section.end;
  }

  const requestedCursor = opts.cursor ?? windowStart;
  const start = Math.max(windowStart, Math.min(requestedCursor, windowEnd));
  const remaining = windowEnd - start;

  let end: number;
  if (!maxChars || remaining <= maxChars) {
    end = windowEnd;
  } else {
    end = pickSplitPoint(content, start, start + maxChars, allSections, fences);
    if (end <= start) end = Math.min(windowEnd, start + maxChars);
  }

  const slice = content.slice(start, end);
  const hasMore = end < windowEnd;
  const isPartialWindow = start > windowStart || hasMore;
  const next_cursor = hasMore ? end : null;

  // Compact metadata overhead estimation for useful content ratio
  const metaStub = {
    status: hasMore ? "partial" : "ok",
    truncated: hasMore,
    total_chars,
    returned_range: [start, end],
    next_cursor,
    sections: hasMore || matched_section ? sections : sections.slice(0, 10),
  };
  const metaChars = JSON.stringify(metaStub).length;
  const useful_ratio = slice.length + metaChars > 0 ? Number((slice.length / (slice.length + metaChars)).toFixed(4)) : 1;

  // Keep outline ultra-lean when document fits completely in one chunk so useful_ratio stays high on short docs too
  const returnedSections = isPartialWindow || matched_section ? sections : sections.slice(0, 12);

  return {
    content: slice,
    status: hasMore ? "partial" : "ok",
    truncated: hasMore,
    total_chars,
    returned_range: [start, end],
    next_cursor,
    sections: returnedSections,
    ...(sections_total ? { sections_total } : {}),
    ...(matched_section ? { matched_section } : {}),
    useful_ratio,
  };
}

/**
 * Fits a single document-bearing row (e.g. mode "text" or "read") into `maxResponseChars`
 * using lossless section-indexed chunking instead of collapsing the cell to a 209-char stub.
 */
export function fitDocumentRow(
  row: Row,
  opts: { textColumn?: string; maxResponseChars?: number; cursor?: number; section?: string; reserveOverhead?: number } = {},
): { row: Row; column: string; chunk: DocumentChunk } | null {
  const preferred = opts.textColumn ? [opts.textColumn] : ["markdown", "text", "content"];
  let col = preferred.find((k) => typeof row[k] === "string");
  if (!col) {
    let bestLen = BUDGET.cellChars;
    for (const [k, v] of Object.entries(row)) {
      if (!k.startsWith("_") && typeof v === "string" && v.length > bestLen) {
        bestLen = v.length;
        col = k;
      }
    }
  }
  if (!col) return null;
  const fullText = row[col] as string;
  const maxResp = opts.maxResponseChars ?? BUDGET.responseChars;
  const otherBytes = JSON.stringify({ ...row, [col]: "" }).length;
  const reserve = opts.reserveOverhead ?? 1500;
  const overhead = reserve + otherBytes;
  let maxChars = maxResp === 0 ? 0 : Math.max(1000, maxResp - overhead);
  let chunk = chunkDocument(fullText, { maxChars, cursor: opts.cursor, section: opts.section });
  // Account for JSON string escaping overhead (e.g. dense \n or \" in large llms.txt / Markdown files)
  if (maxResp > 0 && chunk.content.length > 1000) {
    const encodedLen = JSON.stringify({ ...row, [col]: chunk.content }).length + reserve;
    if (encodedLen > maxResp) {
      const excess = encodedLen - maxResp;
      maxChars = Math.max(1000, chunk.content.length - excess);
      chunk = chunkDocument(fullText, { maxChars, cursor: opts.cursor, section: opts.section });
    }
  }
  return {
    row: { ...row, [col]: chunk.content },
    column: col,
    chunk,
  };
}

export type FocusedDocument = {
  content: string;
  query_matched: boolean;
  matched_sections: string[];
  omitted_sections: string[];
  total_chars: number;
  returned_chars: number;
  truncated: boolean;
};

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "have", "has", "not", "but", "you", "your",
  "bir", "ve", "ile", "için", "olan", "olarak", "gibi", "daha", "çok", "veya", "ama", "fakat", "ise", "bu", "şu",
]);

function queryTerms(q: string): string[] {
  const raw = q
    .toLocaleLowerCase("tr")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
  return [...new Set(raw)];
}

/**
 * Query-focused Markdown extractor: scores heading sections (or paragraphs when headingless)
 * by BM25-like term frequency + 3x heading match boost and packs the highest-scoring blocks
 * in original document order within `maxChars`.
 */
export function focusDocument(content: string, query: string, maxChars = DOC_DEFAULT_MAX_CHARS): FocusedDocument {
  const total_chars = content.length;
  const terms = queryTerms(query);
  if (!terms.length || !content.trim()) {
    const cap = maxChars > 0 ? Math.min(total_chars, maxChars) : total_chars;
    return {
      content: content.slice(0, cap),
      query_matched: false,
      matched_sections: [],
      omitted_sections: [],
      total_chars,
      returned_chars: cap,
      truncated: cap < total_chars,
    };
  }

  const sections = extractSections(content);
  type Block = { id: number; label: string; text: string; start: number; score: number };
  const blocks: Block[] = [];

  if (sections.length >= 2) {
    // Include preamble before first heading if non-empty
    if (sections[0].start > 0) {
      const pre = content.slice(0, sections[0].start).trim();
      if (pre) blocks.push({ id: -1, label: "(intro)", text: pre, start: 0, score: 0 });
    }
    // Use leaf/non-overlapping heading spans so parent+child don't duplicate text
    for (let i = 0; i < sections.length; i++) {
      const s = sections[i];
      const nextStart = i + 1 < sections.length ? sections[i + 1].start : content.length;
      const text = content.slice(s.start, nextStart).trim();
      if (text) blocks.push({ id: i, label: `${s.start}:${s.heading}`, text, start: s.start, score: 0 });
    }
  } else {
    const paras = content.split(/\n{2,}/);
    let offset = 0;
    paras.forEach((p, i) => {
      const t = p.trim();
      if (t) blocks.push({ id: i, label: `p${i + 1}`, text: t, start: offset, score: 0 });
      offset += p.length + 2;
    });
  }

  // Inverse document frequency across blocks
  const N = Math.max(1, blocks.length);
  const lowerBlocks = blocks.map((b) => b.text.toLocaleLowerCase("tr"));
  const lowerLabels = blocks.map((b) => b.label.toLocaleLowerCase("tr"));
  const df = new Map<string, number>();
  for (const term of terms) {
    let count = 0;
    for (let i = 0; i < blocks.length; i++) if (lowerBlocks[i].includes(term)) count++;
    df.set(term, count);
  }

  const avgLen = blocks.reduce((acc, b) => acc + b.text.length, 0) / N || 1;
  for (let i = 0; i < blocks.length; i++) {
    const body = lowerBlocks[i];
    const head = lowerLabels[i];
    const lenNorm = 1 - 0.5 + 0.5 * (body.length / avgLen);
    let score = 0;
    for (const term of terms) {
      const hits = body.split(term).length - 1;
      if (!hits) continue;
      const idf = Math.log(1 + (N - (df.get(term) ?? 0) + 0.5) / ((df.get(term) ?? 0) + 0.5));
      const tf = (hits * 2.2) / (hits + 1.2 * lenNorm);
      const headingBoost = head.includes(term) ? 3.0 : 1.0;
      score += idf * tf * headingBoost;
    }
    blocks[i].score = score;
  }

  const ranked = blocks.filter((b) => b.score > 0).sort((a, b) => b.score - a.score || a.start - b.start);
  if (!ranked.length) {
    const cap = maxChars > 0 ? Math.min(total_chars, maxChars) : total_chars;
    return {
      content: content.slice(0, cap),
      query_matched: false,
      matched_sections: [],
      omitted_sections: blocks.slice(0, 12).map((b) => b.label),
      total_chars,
      returned_chars: cap,
      truncated: cap < total_chars,
    };
  }

  const cap = maxChars > 0 ? maxChars : Infinity;
  const picked: Block[] = [];
  let used = 0;
  for (const b of ranked) {
    const piece = b.text.length > cap && picked.length === 0 ? b.text.slice(0, cap) : b.text;
    const cost = piece.length + (picked.length ? 2 : 0);
    if (used + cost > cap) continue;
    picked.push({ ...b, text: piece });
    used += cost;
  }
  picked.sort((a, b) => a.start - b.start);
  const pickedIds = new Set(picked.map((b) => b.id));
  const out = picked.map((b) => b.text).join("\n\n");
  const omitted = blocks.filter((b) => !pickedIds.has(b.id) && b.id >= 0).slice(0, 12).map((b) => b.label);

  return {
    content: out,
    query_matched: true,
    matched_sections: picked.map((b) => b.label),
    omitted_sections: omitted,
    total_chars,
    returned_chars: out.length,
    truncated: omitted.length > 0 || out.length < total_chars,
  };
}

export type StructuredSummary = {
  type: string;
  name?: string;
  brand?: string;
  sku?: string;
  price?: string | number;
  currency?: string;
  availability?: string;
  rating?: number;
  review_count?: number;
  price_amount?: number;
  price_currency?: string;
  in_stock?: boolean;
  author?: string;
  date_published?: string;
  date_modified?: string;
  faq_count?: number;
  faq_sample?: string[];
};

function flattenJsonLd(items: unknown[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const el of node) visit(el);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (Array.isArray(obj["@graph"])) {
      for (const g of obj["@graph"]) visit(g);
    }
    if (obj["@type"]) out.push(obj);
  };
  for (const it of items) visit(it);
  return out;
}

const strOf = (v: unknown): string | undefined => {
  if (typeof v === "string" && v.trim()) return v.trim();
  if (v && typeof v === "object" && !Array.isArray(v) && typeof (v as Record<string, unknown>).name === "string") {
    return ((v as Record<string, unknown>).name as string).trim() || undefined;
  }
  return undefined;
};

const numOf = (v: unknown): number | undefined => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() && !Number.isNaN(Number(v))) return Number(v);
  return undefined;
};

/** Extracts a compact, deduplicated structured metadata summary from parsed JSON-LD blocks. */
export function summarizeJsonLd(jsonLd: unknown[] | undefined): StructuredSummary | undefined {
  if (!jsonLd?.length) return undefined;
  const nodes = flattenJsonLd(jsonLd);
  const typeOf = (n: Record<string, unknown>) => {
    const t = n["@type"];
    return Array.isArray(t) ? String(t[0] ?? "") : String(t ?? "");
  };

  const product = nodes.find((n) => /^Product$/i.test(typeOf(n)));
  if (product) {
    const offersRaw = Array.isArray(product.offers) ? product.offers[0] : product.offers;
    const offers = offersRaw && typeof offersRaw === "object" ? (offersRaw as Record<string, unknown>) : undefined;
    const agg = product.aggregateRating && typeof product.aggregateRating === "object" ? (product.aggregateRating as Record<string, unknown>) : undefined;
    const rawPriceVal = offers?.price ?? offers?.lowPrice;
    const parsedPrice = typeof rawPriceVal === "number" || typeof rawPriceVal === "string" ? parsePrice(rawPriceVal) : undefined;
    const price = parsedPrice?.amount ?? numOf(rawPriceVal) ?? strOf(rawPriceVal);
    const rawCurrency = strOf(offers?.priceCurrency);
    const normalizedCurrency = (rawCurrency ? parseCurrency(rawCurrency) || rawCurrency.toUpperCase() : undefined) ?? parsedPrice?.currency;
    const avail = strOf(offers?.availability)?.replace(/^https?:\/\/schema\.org\//i, "");
    const inStock = parseInStock(offers?.availability);
    return {
      type: "Product",
      ...(strOf(product.name) ? { name: strOf(product.name) } : {}),
      ...(strOf(product.brand) ? { brand: strOf(product.brand) } : {}),
      ...(strOf(product.sku) ? { sku: strOf(product.sku) } : {}),
      ...(price !== undefined ? { price } : {}),
      ...(parsedPrice !== undefined ? { price_amount: parsedPrice.amount } : {}),
      ...(normalizedCurrency ? { currency: normalizedCurrency, price_currency: normalizedCurrency } : {}),
      ...(avail ? { availability: avail } : {}),
      ...(inStock !== undefined ? { in_stock: inStock } : {}),
      ...(numOf(agg?.ratingValue) !== undefined ? { rating: numOf(agg?.ratingValue) } : {}),
      ...(numOf(agg?.reviewCount ?? agg?.ratingCount) !== undefined ? { review_count: numOf(agg?.reviewCount ?? agg?.ratingCount) } : {}),
    };
  }

  const article = nodes.find((n) => /^(Article|NewsArticle|BlogPosting|TechArticle)$/i.test(typeOf(n)));
  if (article) {
    const authorRaw = Array.isArray(article.author) ? article.author[0] : article.author;
    return {
      type: typeOf(article),
      ...(strOf(article.headline ?? article.name) ? { name: strOf(article.headline ?? article.name) } : {}),
      ...(strOf(authorRaw) ? { author: strOf(authorRaw) } : {}),
      ...(strOf(article.datePublished) ? { date_published: strOf(article.datePublished) } : {}),
      ...(strOf(article.dateModified) ? { date_modified: strOf(article.dateModified) } : {}),
    };
  }

  const faq = nodes.find((n) => /^FAQPage$/i.test(typeOf(n)));
  if (faq && Array.isArray(faq.mainEntity)) {
    const qs = faq.mainEntity
      .map((q) => (q && typeof q === "object" ? strOf((q as Record<string, unknown>).name) : undefined))
      .filter((s): s is string => !!s);
    if (qs.length) return { type: "FAQPage", faq_count: qs.length, faq_sample: qs.slice(0, 3) };
  }

  return undefined;
}

export type NumericSummary = {
  count: number;
  min: number;
  max: number;
  avg: number;
  median: number;
};

export type CompactResult = {
  columns: string[];
  rows: Row[];
  constants: Record<string, string | number | boolean>;
  dropped_columns: string[];
  numeric_summary: Record<string, NumericSummary>;
  bytes_before: number;
  bytes_after: number;
  savings_pct: number;
};

const COMPACT_NOISE_COLS = new Set(["_fetched_at", "_note", "_duplicate_of"]);

const isEmptyCell = (v: unknown): boolean => v === undefined || v === null || (typeof v === "string" && v.trim() === "");

function numericValue(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const s = v.trim();
    if (/^-?\d+(?:\.\d+)?$/.test(s)) {
      const n = Number(s);
      if (Number.isFinite(n)) return n;
    }
  }
  return undefined;
}

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/**
 * Compresses tabular rows for agent context windows:
 * - Drops empty columns and noisy fetch-time metadata (`_fetched_at`, `_note`, `_duplicate_of`)
 * - Hoists columns whose non-empty value is identical across >= 2 rows into `constants`
 * - Strips empty fields from each row object
 * - Summarizes numeric columns (`price_amount`, `rating`, etc.) with count/min/max/avg/median
 */
export function compactRows(rows: Row[], columns: string[]): CompactResult {
  const bytes_before = JSON.stringify(rows).length;
  if (!rows.length) {
    return { columns, rows, constants: {}, dropped_columns: [], numeric_summary: {}, bytes_before, bytes_after: bytes_before, savings_pct: 0 };
  }

  const allCols = columns.length ? columns : [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const constants: Record<string, string | number | boolean> = {};
  const dropped_columns: string[] = [];
  const keptCols: string[] = [];
  const numeric_summary: Record<string, NumericSummary> = {};

  for (const col of allCols) {
    if (COMPACT_NOISE_COLS.has(col)) {
      dropped_columns.push(col);
      continue;
    }
    const vals: (string | number | boolean)[] = [];
    for (const r of rows) {
      const v = r[col];
      if (!isEmptyCell(v) && (typeof v === "string" || typeof v === "number" || typeof v === "boolean")) {
        vals.push(v);
      }
    }
    if (vals.length === 0) {
      dropped_columns.push(col);
      continue;
    }
    // Summarize numeric columns even if constant or varying
    const nums = vals.map(numericValue).filter((n): n is number => n !== undefined);
    if (nums.length > 0 && nums.length / vals.length >= 0.8) {
      nums.sort((a, b) => a - b);
      const mid = Math.floor(nums.length / 2);
      const median = nums.length % 2 === 1 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
      const sum = nums.reduce((a, b) => a + b, 0);
      numeric_summary[col] = {
        count: nums.length,
        min: round4(nums[0]),
        max: round4(nums[nums.length - 1]),
        avg: round4(sum / nums.length),
        median: round4(median),
      };
    }
    // Hoist constant columns when there are >= 2 rows and every row has the same value (or all non-empty match and cover >= 80% of rows)
    if (rows.length >= 2 && vals.length === rows.length) {
      const first = vals[0];
      if (vals.every((v) => v === first)) {
        constants[col] = first;
        continue;
      }
    }
    keptCols.push(col);
  }

  const outRows: Row[] = rows.map((r) => {
    const o: Row = {};
    for (const c of keptCols) {
      const v = r[c];
      if (!isEmptyCell(v)) o[c] = v;
    }
    return o;
  });

  const bytes_after = JSON.stringify(outRows).length;
  const savings_pct = bytes_before > 0 ? Math.max(0, Math.round(((bytes_before - bytes_after) / bytes_before) * 1000) / 10) : 0;

  return {
    columns: keptCols,
    rows: outRows,
    constants,
    dropped_columns,
    numeric_summary,
    bytes_before,
    bytes_after,
    savings_pct,
  };
}


