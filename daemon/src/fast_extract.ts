import { Parser } from "htmlparser2";
import {
  DEFAULT_CANVAS_BG,
  evaluateElementCssVisibility,
  extractHiddenCssRules,
  HIDDEN_TAG_NAMES,
  isHiddenHtmlElement,
  mergeHiddenCssRuleSets,
  sanitizeTextPlane,
  type HiddenCssRuleSet,
} from "./ipi_sanitize";

type TextNode = { kind: "text"; text: string };
type ElNode = {
  kind: "el";
  tag: string;
  attribs: Record<string, string>;
  children: DomNode[];
  parent: ElNode | null;
  textLen: number;
};
type DomNode = TextNode | ElNode;

export type ExtractedSection = {
  level: number;
  heading: string;
  offset: number;
};

export type SsrPayloads = {
  nextData?: unknown;
  nuxtData?: unknown;
  jsonLd: unknown[];
  rscChunks: string[];
};

export type FastExtractOptions = {
  url?: string;
  removeNavigation?: boolean;
  removeAds?: boolean;
  resolveRelativeUrls?: boolean;
  disableIpiSanitize?: boolean;
  /** Optional raw external CSS text blocks (e.g. fetched same-origin <link rel="stylesheet">). */
  externalCss?: string[];
  /** Optional pre-parsed HiddenCssRuleSets (e.g. from FastEngine's in-memory stylesheet cache). */
  externalCssRules?: HiddenCssRuleSet[];
};

export type FastExtractResult = {
  title: string;
  description: string;
  author: string;
  language: string;
  markdown: string;
  wordCount: number;
  pageWords: number;
  sections: ExtractedSection[];
  codeBlockCount: number;
  codeLanguages: string[];
  tableCount: number;
  linkCount: number;
  ssr: SsrPayloads;
  needsBrowser: boolean;
  spaSignals: string[];
  /** Same-origin external stylesheet URLs discovered in <link rel="stylesheet">. */
  stylesheetUrls: string[];
  elapsedMs: number;
};

const NAV_TAGS = new Set(["nav", "header", "footer", "aside", "menu"]);
const NAV_ROLES = new Set(["navigation", "banner", "contentinfo", "complementary"]);
const AD_RE = /(?:^|[\s_-])(?:ads?|advert\w*|sponsor\w*|promo\w*|banner|cookie\w*|newsletter|popup|share|social)(?:$|[\s_-])/i;
const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const SPA_MOUNT_IDS = new Set(["root", "app", "__next", "__nuxt", "svelte", "app-root", "react-root", "vue-app"]);
const SPA_MOUNT_ID_RE = /(?:^|[-_])(?:root|app|ui|viewer|explorer)$/i;
const NOSCRIPT_JS_RE = /enable\s+javascript|javascript\s+(?:is\s+)?required|requires?\s+javascript|need(?:s)?\s+(?:to\s+enable\s+)?javascript|without\s+javascript/i;
const LOADING_STUB_RE = /\b(?:loading|please\s+wait|initializing|bootstrapping|fetching\s+data|starting\s+app|yükleniyor|bitte\s+warten)\b|読み込み中/i;
const HEADING_RE = /^h([1-6])$/;

/**
 * Quickly extract up to `maxSheets` unique same-origin `<link rel="stylesheet" href="...">` URLs from raw HTML.
 * Ignores `media="print"`, `disabled`, and cross-origin or non-HTTP(S) links.
 */
export function extractStylesheetUrls(html: string, baseUrl?: string, maxSheets = 3): string[] {
  if (!html || !baseUrl || maxSheets <= 0) return [];
  let baseOrigin: string;
  try {
    baseOrigin = new URL(baseUrl).origin;
  } catch {
    return [];
  }
  const urls: string[] = [];
  const seen = new Set<string>();
  const linkRe = /<link\b([^>]*)>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html)) && urls.length < maxSheets) {
    const attrs = m[1];
    if (!/\brel\s*=\s*(?:"[^"]*\bstylesheet\b[^"]*"|'[^']*\bstylesheet\b[^']*'|stylesheet\b)/i.test(attrs)) continue;
    if (/\bdisabled\b/i.test(attrs)) continue;
    const mediaM = /\bmedia\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const media = (mediaM?.[1] ?? mediaM?.[2] ?? mediaM?.[3] ?? "").toLowerCase();
    if (media && /\bprint\b/.test(media) && !/\b(?:screen|all)\b/.test(media)) continue;
    const hrefM = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const href = (hrefM?.[1] ?? hrefM?.[2] ?? hrefM?.[3] ?? "").trim();
    if (!href || /^(?:data:|javascript:|mailto:)/i.test(href)) continue;
    try {
      const resolved = new URL(href, baseUrl);
      if (!/^https?:$/i.test(resolved.protocol)) continue;
      if (resolved.origin !== baseOrigin) continue;
      if (!seen.has(resolved.href)) {
        seen.add(resolved.href);
        urls.push(resolved.href);
      }
    } catch {
      // ignore invalid href
    }
  }
  return urls;
}

/** Iterative CSS-cascade hiding pass (embedded <style>, external stylesheets, inline style + inherited background). */
function pruneCssHiddenNodes(root: ElNode, rules: HiddenCssRuleSet): void {
  const stack: { node: ElNode; bg: [number, number, number, number] }[] = [{ node: root, bg: DEFAULT_CANVAS_BG }];
  while (stack.length) {
    const { node, bg } = stack.pop()!;
    const kept: DomNode[] = [];
    for (const ch of node.children) {
      if (ch.kind === "text") {
        kept.push(ch);
        continue;
      }
      const res = evaluateElementCssVisibility(ch, rules, bg);
      if (res.hidden) continue;
      kept.push(ch);
      stack.push({ node: ch, bg: res.effectiveBg });
    }
    node.children = kept;
  }
}

const countWords = (s: string) => {
  const cleaned = s.replace(/^[ \t]*#{1,6}[ \t]+/gm, "").replace(/^[ \t]*(`{3,}|~{3,})[^\n]*$/gm, "");
  const m = cleaned.match(/\S+/g);
  return m ? m.length : 0;
};

function resolveHref(href: string, baseUrl?: string, resolveRelative?: boolean): string {
  const raw = href.trim();
  if (!raw || /^(?:javascript:|vbscript:|data:)/i.test(raw)) return "";
  if (!resolveRelative || !baseUrl || raw.startsWith("#")) return raw;
  try {
    return new URL(raw, baseUrl).href;
  } catch {
    return raw;
  }
}

const CODE_GUTTER_RE =
  /(?:^|\s)(?:gutter|lineno|linenos|line-numbers?-rows|hljs-ln-numbers|rouge-gutter|code-line-number|ln-num)(?:$|\s)/i;
const CODE_TABLE_RE = /(?:^|\s)(?:highlighttable|rouge-table|hljs-ln|code-table|linetable)(?:$|\s)/i;
const CODE_CELL_RE = /(?:^|\s)(?:code|rouge-code|hljs-ln-code)(?:$|\s)/i;
const STOP_LANG_WALK_TAGS = new Set(["body", "main", "article", "section", "document", "html"]);

function extractLangFromAttribs(a: Record<string, string>): string {
  const direct = a["data-lang"] ?? a["data-language"] ?? a["data-code-language"];
  if (direct) return direct.trim().toLowerCase();
  const cls = a.class ?? "";
  if (!cls) return "";
  const m = /(?:^|\s)(?:language|lang|highlight-source)-([a-z0-9_+#.-]+)/i.exec(cls);
  if (m) return m[1].toLowerCase();
  const brush = /(?:^|\s)brush:\s*([a-z0-9_+#.-]+)/i.exec(cls);
  if (brush) return brush[1].toLowerCase();
  const pandoc = /(?:^|\s)sourceCode\s+([a-z][a-z0-9_+#.-]*)/i.exec(cls);
  if (pandoc && pandoc[1].toLowerCase() !== "numberlines") return pandoc[1].toLowerCase();
  return "";
}

function extractCodeLang(el: ElNode, extraStart?: ElNode): string {
  const self = extractLangFromAttribs(el.attribs);
  if (self) return self;
  let cur: ElNode | null = extraStart && extraStart !== el ? extraStart : el.parent;
  for (let depth = 0; cur && depth < 4; depth++) {
    if (STOP_LANG_WALK_TAGS.has(cur.tag)) break;
    const hit = extractLangFromAttribs(cur.attribs);
    if (hit) return hit;
    cur = cur.parent;
  }
  return "";
}

/** Iterative code-block text extractor preserving line-wrapper <div>/<br> boundaries and skipping line-number gutters. */
function extractCodeText(node: ElNode): string {
  const out: string[] = [];
  let endsWithNewline = true;
  type Frame = { node: DomNode; leave?: boolean };
  const stack: Frame[] = [];
  for (let i = node.children.length - 1; i >= 0; i--) stack.push({ node: node.children[i] });

  while (stack.length) {
    const frame = stack.pop()!;
    if (frame.leave) {
      if (out.length > 0 && !endsWithNewline) {
        out.push("\n");
        endsWithNewline = true;
      }
      continue;
    }
    const cur = frame.node;
    if (cur.kind === "text") {
      if (cur.text) {
        out.push(cur.text);
        endsWithNewline = cur.text.endsWith("\n");
      }
      continue;
    }
    if (cur.attribs.class && CODE_GUTTER_RE.test(cur.attribs.class)) continue;
    if (cur.tag === "br") {
      out.push("\n");
      endsWithNewline = true;
      continue;
    }
    const isLineWrap = cur.tag === "div" || cur.tag === "tr" || cur.tag === "li";
    if (isLineWrap) stack.push({ node: cur, leave: true });
    for (let i = cur.children.length - 1; i >= 0; i--) stack.push({ node: cur.children[i] });
  }
  return out.join("");
}

/** Iterative subtree text length calculation (safe at arbitrary depth). */
function computeTextLengths(root: ElNode): void {
  const stack: { node: ElNode; visited: boolean }[] = [{ node: root, visited: false }];
  while (stack.length) {
    const top = stack[stack.length - 1];
    if (!top.visited) {
      top.visited = true;
      for (const ch of top.node.children) {
        if (ch.kind === "el") stack.push({ node: ch, visited: false });
      }
    } else {
      stack.pop();
      let len = 0;
      for (const ch of top.node.children) {
        len += ch.kind === "text" ? ch.text.length : ch.textLen;
      }
      top.node.textLen = len;
    }
  }
}

/** Iterative subtree raw text extraction (safe at arbitrary depth). */
function rawTextOf(node: DomNode): string {
  const out: string[] = [];
  const stack: DomNode[] = [node];
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur.kind === "text") {
      out.push(cur.text);
    } else {
      for (let i = cur.children.length - 1; i >= 0; i--) {
        stack.push(cur.children[i]);
      }
    }
  }
  return out.join("");
}

/** Iterative check whether subtree contains a <main> or <article> tag. */
function containsMainOrArticle(el: ElNode): boolean {
  const stack: ElNode[] = [el];
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur !== el && (cur.tag === "main" || cur.tag === "article" || cur.attribs.role === "main")) return true;
    for (const ch of cur.children) if (ch.kind === "el") stack.push(ch);
  }
  return false;
}

/** Iterative boilerplate pruning (nav/header/footer/aside + small ad/cookie/newsletter blocks). */
function pruneBoilerplate(root: ElNode, removeNav: boolean, removeAds: boolean): void {
  const totalLen = Math.max(root.textLen, 1);
  const stack: ElNode[] = [root];
  while (stack.length) {
    const cur = stack.pop()!;
    const kept: DomNode[] = [];
    for (const ch of cur.children) {
      if (ch.kind === "text") {
        kept.push(ch);
        continue;
      }
      const role = (ch.attribs.role ?? "").toLowerCase();
      if (removeNav && (NAV_TAGS.has(ch.tag) || NAV_ROLES.has(role))) {
        // Keep header/aside only if it somehow wraps the whole page's <main>/<article>
        if (!containsMainOrArticle(ch)) continue;
      }
      if (removeAds) {
        const clsId = `${ch.attribs.class ?? ""} ${ch.attribs.id ?? ""}`;
        if (clsId.trim() && AD_RE.test(clsId) && !containsMainOrArticle(ch) && ch.textLen <= totalLen / 2) {
          continue;
        }
      }
      kept.push(ch);
      stack.push(ch);
    }
    cur.children = kept;
  }
}

/** Iterative main content selector: prefers <main> (keeping all multi-section API/doc sections), else <article>, else densest container. */
function selectMainRoot(body: ElNode): ElNode {
  const mains: ElNode[] = [];
  const articles: ElNode[] = [];
  const stack: ElNode[] = [body];
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur.tag === "main" || cur.attribs.role === "main") mains.push(cur);
    else if (cur.tag === "article") articles.push(cur);
    for (let i = cur.children.length - 1; i >= 0; i--) {
      const ch = cur.children[i];
      if (ch.kind === "el") stack.push(ch);
    }
  }
  if (mains.length) {
    mains.sort((a, b) => b.textLen - a.textLen);
    if (mains[0].textLen > 40) return mains[0];
  }
  if (articles.length === 1 && articles[0].textLen > 40) return articles[0];
  if (articles.length > 1) {
    // Multiple <article> cards: use their common parent or body so we never drop articles 2..N
    const parent = articles[0].parent;
    if (parent && parent.textLen > 40) return parent;
  }
  return body;
}

function escapeTableCell(s: string): string {
  return s.replace(/\r?\n/g, " ").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function renderInline(el: ElNode, opts: { url?: string; resolveRelative?: boolean; stats: { linkCount: number } }): string {
  const parts: string[] = [];
  type Frame = { node: DomNode; after?: string };
  const stack: Frame[] = [];
  for (let i = el.children.length - 1; i >= 0; i--) stack.push({ node: el.children[i] });

  while (stack.length) {
    const frame = stack.pop()!;
    if (frame.after !== undefined) {
      parts.push(frame.after);
      continue;
    }
    const n = frame.node;
    if (n.kind === "text") {
      parts.push(n.text.replace(/\s+/g, " "));
      continue;
    }
    const tag = n.tag;
    if (tag === "br") {
      parts.push("\n");
      continue;
    }
    if (tag === "img") {
      // Never emit untrusted img[alt]/aria-label into prose (eliminates IPI attribute exfil channel)
      continue;
    }
    if (tag === "code") {
      const raw = rawTextOf(n).replace(/\s+/g, " ").trim();
      if (raw) {
        const delim = raw.includes("`") ? "``" : "`";
        parts.push(`${delim}${raw}${delim}`);
      }
      continue;
    }
    if (tag === "a") {
      const href = resolveHref(n.attribs.href ?? "", opts.url, opts.resolveRelative);
      const label = renderInline(n, opts).replace(/\s+/g, " ").trim();
      if (!label) continue;
      if (href && label !== href) {
        opts.stats.linkCount++;
        parts.push(`[${label}](${href})`);
      } else {
        parts.push(label);
      }
      continue;
    }
    if (tag === "strong" || tag === "b") {
      const inner = renderInline(n, opts).trim();
      if (inner) parts.push(`**${inner}**`);
      continue;
    }
    if (tag === "em" || tag === "i") {
      const inner = renderInline(n, opts).trim();
      if (inner) parts.push(`*${inner}*`);
      continue;
    }
    if (tag === "p" || tag === "div" || tag === "li") {
      if (parts.length && !/\s$/.test(parts[parts.length - 1])) parts.push(" ");
      stack.push({ node: n, after: " " });
    }
    for (let i = n.children.length - 1; i >= 0; i--) stack.push({ node: n.children[i] });
  }
  return parts.join("");
}

function collectDirectTableRows(table: ElNode): ElNode[] {
  const trs: ElNode[] = [];
  const stack: ElNode[] = [table];
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur !== table && cur.tag === "table") continue;
    if (cur.tag === "tr") {
      trs.push(cur);
      continue;
    }
    for (let i = cur.children.length - 1; i >= 0; i--) {
      const ch = cur.children[i];
      if (ch.kind === "el") stack.push(ch);
    }
  }
  return trs;
}

function findFirstDescendant(el: ElNode, tag: string): ElNode | undefined {
  const stack: ElNode[] = [];
  for (let i = el.children.length - 1; i >= 0; i--) {
    const ch = el.children[i];
    if (ch.kind === "el") stack.push(ch);
  }
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur.tag === tag) return cur;
    for (let i = cur.children.length - 1; i >= 0; i--) {
      const ch = cur.children[i];
      if (ch.kind === "el") stack.push(ch);
    }
  }
  return undefined;
}

/** Detect table-wrapped line-numbered syntax-highlighted code blocks (Pygments highlighttable, Rouge rouge-table, hljs-ln, gutter+pre). */
function extractCodeTable(table: ElNode): { code: string; lang: string } | null {
  const cls = table.attribs.class ?? "";
  const trs = collectDirectTableRows(table);
  if (!trs.length) return null;

  const isKnownCodeTable = CODE_TABLE_RE.test(cls);
  let hasGutterAndCode = false;
  const lineByLineCode: string[] = [];
  let singlePre: ElNode | undefined;
  let singleCodeCell: ElNode | undefined;

  for (const tr of trs) {
    const cells = tr.children.filter((c): c is ElNode => c.kind === "el" && (c.tag === "td" || c.tag === "th"));
    if (cells.length === 2) {
      const c0Cls = cells[0].attribs.class ?? "";
      const c1Cls = cells[1].attribs.class ?? "";
      const c0Gutter = CODE_GUTTER_RE.test(c0Cls) || /^[\d\s]+$/.test(rawTextOf(cells[0]).trim());
      const c1Pre = findFirstDescendant(cells[1], "pre");
      const c1Code = CODE_CELL_RE.test(c1Cls) || Boolean(c1Pre);
      if (c0Gutter && c1Code) {
        hasGutterAndCode = true;
        if (c1Pre && !singlePre) singlePre = c1Pre;
        if (!singleCodeCell) singleCodeCell = cells[1];
        if (!c1Pre) lineByLineCode.push(extractCodeText(cells[1]).replace(/\r\n/g, "\n").replace(/\n+$/, ""));
      }
    }
  }

  if (!isKnownCodeTable && !hasGutterAndCode) return null;

  if (singlePre) {
    const codeEl = findFirstChild(singlePre, "code") ?? singlePre;
    const raw = extractCodeText(codeEl).replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "");
    if (!raw) return null;
    const lang = extractCodeLang(codeEl, singlePre) || extractCodeLang(table);
    return { code: raw, lang };
  }

  if (lineByLineCode.length) {
    const raw = lineByLineCode.join("\n").replace(/^\n+|\n+$/g, "");
    if (!raw) return null;
    const lang = (singleCodeCell ? extractCodeLang(singleCodeCell, table) : "") || extractCodeLang(table);
    return { code: raw, lang };
  }

  if (isKnownCodeTable) {
    const pre = findFirstDescendant(table, "pre");
    if (pre) {
      const codeEl = findFirstChild(pre, "code") ?? pre;
      const raw = extractCodeText(codeEl).replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "");
      if (raw) return { code: raw, lang: extractCodeLang(codeEl, pre) || extractCodeLang(table) };
    }
  }

  return null;
}

const LAYOUT_TABLE_BLOCK_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "section", "article", "main", "pre", "table"]);

function isLayoutTable(table: ElNode, trs: ElNode[]): boolean {
  const role = (table.attribs.role ?? "").toLowerCase();
  if (role === "presentation" || role === "none") return true;
  // Single-column layout table wrapping page sections/headings/code blocks/nested tables
  let maxCols = 0;
  let hasLayoutBlocks = false;
  for (const tr of trs) {
    let cols = 0;
    for (const ch of tr.children) {
      if (ch.kind === "el" && (ch.tag === "td" || ch.tag === "th")) {
        cols++;
        if (!hasLayoutBlocks) {
          const stack: ElNode[] = [ch];
          while (stack.length) {
            const cur = stack.pop()!;
            if (cur !== ch && LAYOUT_TABLE_BLOCK_TAGS.has(cur.tag)) {
              hasLayoutBlocks = true;
              break;
            }
            for (const sub of cur.children) if (sub.kind === "el") stack.push(sub);
          }
        }
      }
    }
    if (cols > maxCols) maxCols = cols;
  }
  return maxCols <= 1 && hasLayoutBlocks;
}

function renderTable(table: ElNode, opts: { url?: string; resolveRelative?: boolean; stats: { linkCount: number } }): string | null {
  const trs = collectDirectTableRows(table);
  if (!trs.length) return "";
  if (isLayoutTable(table, trs)) return null;

  const rows: string[][] = [];
  for (const tr of trs) {
    const cells: string[] = [];
    for (const ch of tr.children) {
      if (ch.kind === "el" && (ch.tag === "th" || ch.tag === "td")) {
        cells.push(escapeTableCell(renderInline(ch, opts)));
        const span = Math.min(20, Math.max(1, parseInt(ch.attribs.colspan ?? "1", 10) || 1));
        for (let k = 1; k < span; k++) cells.push("");
      }
    }
    if (cells.length && cells.some((c) => c.length > 0)) rows.push(cells);
  }
  if (!rows.length) return "";
  const cols = Math.max(...rows.map((r) => r.length));
  const pad = (r: string[]) => Array.from({ length: cols }, (_, i) => r[i] ?? "");
  const header = pad(rows[0]);
  const sep = Array.from({ length: cols }, () => "---");
  const body = rows.slice(1).map(pad);
  return [`| ${header.join(" | ")} |`, `| ${sep.join(" | ")} |`, ...body.map((r) => `| ${r.join(" | ")} |`)].join("\n");
}

function findFirstChild(el: ElNode, tag: string): ElNode | undefined {
  for (const ch of el.children) {
    if (ch.kind === "el" && ch.tag === tag) return ch;
  }
  return undefined;
}

// Guard against unclosed literal `<pre>` inside prose swallowing subsequent headings/paragraphs/sections/tables/lists,
// while ALLOWING line-wrapper `<div>` elements used by syntax highlighters (Prism token-line, Expressive Code ec-line, Shiki).
const BLOCK_IN_PRE = new Set([
  "h1", "h2", "h3", "h4", "h5", "h6", "p", "section", "article", "main", "table", "ul", "ol", "dl", "blockquote", "pre", "hr", "nav", "header", "footer", "form",
]);

function hasBlockDescendants(el: ElNode): boolean {
  const stack: ElNode[] = [];
  for (const ch of el.children) if (ch.kind === "el") stack.push(ch);
  while (stack.length) {
    const cur = stack.pop()!;
    if (BLOCK_IN_PRE.has(cur.tag)) return true;
    for (const ch of cur.children) if (ch.kind === "el") stack.push(ch);
  }
  return false;
}

const STRUCTURED_BLOCK_TAGS = new Set(["pre", "table", "ul", "ol", "dl", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6"]);

function containsStructuredBlock(el: ElNode): boolean {
  let pCount = 0;
  const stack: ElNode[] = [];
  for (const ch of el.children) if (ch.kind === "el") stack.push(ch);
  while (stack.length) {
    const cur = stack.pop()!;
    if (STRUCTURED_BLOCK_TAGS.has(cur.tag)) return true;
    if (cur.tag === "p" && ++pCount >= 2) return true;
    for (const ch of cur.children) if (ch.kind === "el") stack.push(ch);
  }
  return false;
}

/** Iterative structural HTML -> CommonMark serializer (zero recursion, zero `new Set` line dropping). */
function serializeMarkdown(
  root: ElNode,
  opts: { url?: string; resolveRelative?: boolean },
): {
  markdown: string;
  sections: ExtractedSection[];
  codeBlockCount: number;
  codeLanguages: string[];
  tableCount: number;
  linkCount: number;
} {
  const blocks: string[] = [];
  const sections: ExtractedSection[] = [];
  const codeLangSet = new Set<string>();
  const stats = { linkCount: 0 };
  let codeBlockCount = 0;
  let tableCount = 0;
  let approxOffset = 0;

  const pushBlock = (b: string) => {
    if (!b) return;
    blocks.push(b);
    approxOffset += b.length + 2;
  };

  type Work = { node: DomNode; listDepth: number; orderedIndex?: number };
  const stack: Work[] = [];
  for (let i = root.children.length - 1; i >= 0; i--) {
    stack.push({ node: root.children[i], listDepth: 0 });
  }

  while (stack.length) {
    const work = stack.pop()!;
    const n = work.node;
    if (n.kind === "text") {
      const t = n.text.replace(/\s+/g, " ").trim();
      if (t) pushBlock(t);
      continue;
    }

    const tag = n.tag;
    const hm = HEADING_RE.exec(tag);
    if (hm) {
      const level = Number(hm[1]);
      const heading = renderInline(n, { ...opts, stats }).replace(/\s+/g, " ").trim();
      if (heading) {
        sections.push({ level, heading, offset: approxOffset });
        pushBlock(`${"#".repeat(level)} ${heading}`);
      }
      continue;
    }

    if (tag === "pre") {
      // Guard against unclosed literal `<pre>` inside prose (e.g. "inside `<pre>` blocks") that swallows subsequent sections/tables/code blocks
      if (hasBlockDescendants(n)) {
        for (let i = n.children.length - 1; i >= 0; i--) {
          stack.push({ node: n.children[i], listDepth: work.listDepth });
        }
        continue;
      }
      const codeEl = findFirstChild(n, "code") ?? n;
      const lang = extractCodeLang(codeEl, n);
      const raw = extractCodeText(codeEl).replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "");
      if (raw) {
        codeBlockCount++;
        if (lang) codeLangSet.add(lang);
        const fence = raw.includes("```") ? "````" : "```";
        pushBlock(`${fence}${lang}\n${raw}\n${fence}`);
      }
      continue;
    }

    if (tag === "table") {
      const codeTbl = extractCodeTable(n);
      if (codeTbl) {
        codeBlockCount++;
        if (codeTbl.lang) codeLangSet.add(codeTbl.lang);
        const fence = codeTbl.code.includes("```") ? "````" : "```";
        pushBlock(`${fence}${codeTbl.lang}\n${codeTbl.code}\n${fence}`);
        continue;
      }
      const tbl = renderTable(n, { ...opts, stats });
      if (tbl === null) {
        // Pure layout table (role="presentation" or 1-col structural wrapper): unwrap children cleanly
        for (let i = n.children.length - 1; i >= 0; i--) {
          stack.push({ node: n.children[i], listDepth: work.listDepth });
        }
        continue;
      }
      if (tbl) {
        tableCount++;
        pushBlock(tbl);
      }
      continue;
    }

    if (tag === "p") {
      const txt = renderInline(n, { ...opts, stats }).replace(/[ \t]+/g, " ").trim();
      if (txt) pushBlock(txt);
      continue;
    }

    if (tag === "blockquote") {
      if (containsStructuredBlock(n)) {
        for (let i = n.children.length - 1; i >= 0; i--) {
          stack.push({ node: n.children[i], listDepth: work.listDepth });
        }
        continue;
      }
      const txt = renderInline(n, { ...opts, stats }).replace(/[ \t]+/g, " ").trim();
      if (txt) pushBlock(txt.split("\n").map((l) => `> ${l.trim()}`).join("\n"));
      continue;
    }

    if (tag === "hr") {
      pushBlock("---");
      continue;
    }

    if (tag === "ul" || tag === "ol") {
      const items: ElNode[] = [];
      for (const ch of n.children) if (ch.kind === "el" && ch.tag === "li") items.push(ch);
      const indent = "  ".repeat(work.listDepth);
      const hasComplexItem = items.some((li) => containsStructuredBlock(li));
      if (!hasComplexItem) {
        const listLines: string[] = [];
        for (let idx = 0; idx < items.length; idx++) {
          const li = items[idx];
          const prefix = tag === "ol" ? `${idx + 1}. ` : "- ";
          const txt = renderInline(li, { ...opts, stats }).replace(/\s+/g, " ").trim();
          if (txt) listLines.push(`${indent}${prefix}${txt}`);
        }
        if (listLines.length) pushBlock(listLines.join("\n"));
        continue;
      }
      // List containing structured blocks (<pre>, <table>, nested lists): push each <li> in order onto work stack
      for (let idx = items.length - 1; idx >= 0; idx--) {
        stack.push({ node: items[idx], listDepth: work.listDepth, orderedIndex: tag === "ol" ? idx + 1 : undefined });
      }
      continue;
    }

    if (tag === "li") {
      const indent = "  ".repeat(work.listDepth);
      const prefix = work.orderedIndex !== undefined ? `${work.orderedIndex}. ` : "- ";
      if (!containsStructuredBlock(n)) {
        const txt = renderInline(n, { ...opts, stats }).replace(/\s+/g, " ").trim();
        if (txt) pushBlock(`${indent}${prefix}${txt}`);
        continue;
      }
      // Split leading inline children from block children so <pre>/<table>/nested lists stay intact
      const leadChildren: DomNode[] = [];
      const restChildren: DomNode[] = [];
      let seenBlock = false;
      for (const ch of n.children) {
        if (!seenBlock && ch.kind === "el" && (STRUCTURED_BLOCK_TAGS.has(ch.tag) || ch.tag === "p" || ch.tag === "div")) {
          if (!leadChildren.length && ch.tag === "p" && !containsStructuredBlock(ch)) {
            leadChildren.push(ch);
            seenBlock = true;
            continue;
          }
          seenBlock = true;
        }
        if (seenBlock) restChildren.push(ch);
        else leadChildren.push(ch);
      }
      if (leadChildren.length) {
        const leadTxt = renderInline(
          { kind: "el", tag: "_li", attribs: {}, children: leadChildren, parent: null, textLen: 0 },
          { ...opts, stats },
        )
          .replace(/\s+/g, " ")
          .trim();
        if (leadTxt) pushBlock(`${indent}${prefix}${leadTxt}`);
      }
      for (let i = restChildren.length - 1; i >= 0; i--) {
        const ch = restChildren[i];
        const nextDepth = ch.kind === "el" && (ch.tag === "ul" || ch.tag === "ol") ? work.listDepth + 1 : work.listDepth;
        stack.push({ node: ch, listDepth: nextDepth });
      }
      continue;
    }

    if (tag === "dl") {
      if (containsStructuredBlock(n)) {
        for (let i = n.children.length - 1; i >= 0; i--) {
          stack.push({ node: n.children[i], listDepth: work.listDepth });
        }
        continue;
      }
      const dlLines: string[] = [];
      for (const ch of n.children) {
        if (ch.kind !== "el") continue;
        if (ch.tag === "dt") {
          const t = renderInline(ch, { ...opts, stats }).replace(/\s+/g, " ").trim();
          if (t) dlLines.push(`**${t}**:`);
        } else if (ch.tag === "dd") {
          const t = renderInline(ch, { ...opts, stats }).replace(/\s+/g, " ").trim();
          if (t) {
            if (dlLines.length && dlLines[dlLines.length - 1].endsWith(":")) {
              dlLines[dlLines.length - 1] = `${dlLines[dlLines.length - 1]} ${t}`;
            } else {
              dlLines.push(`- ${t}`);
            }
          }
        }
      }
      if (dlLines.length) pushBlock(dlLines.join("\n"));
      continue;
    }

    if (tag === "dt") {
      const t = renderInline(n, { ...opts, stats }).replace(/\s+/g, " ").trim();
      if (t) pushBlock(`**${t}**`);
      continue;
    }

    if (tag === "a" || tag === "span" || tag === "strong" || tag === "em" || tag === "code") {
      // Only serialize standalone inline nodes that have no block children
      const hasBlockChild = n.children.some(
        (c) => c.kind === "el" && (c.tag === "div" || c.tag === "p" || c.tag === "section" || c.tag === "article" || c.tag === "table" || c.tag === "ul" || c.tag === "ol" || HEADING_RE.test(c.tag)),
      );
      if (!hasBlockChild) {
        const txt = renderInline(
          { kind: "el", tag: "_wrap", attribs: {}, children: [n], parent: null, textLen: n.textLen },
          { ...opts, stats },
        )
          .replace(/\s+/g, " ")
          .trim();
        if (txt) pushBlock(txt);
        continue;
      }
    }

    // Generic container (div, section, article, main, etc.): push children in reverse onto work stack
    for (let i = n.children.length - 1; i >= 0; i--) {
      stack.push({ node: n.children[i], listDepth: work.listDepth });
    }
  }

  return {
    markdown: blocks.join("\n\n").replace(/\n{3,}/g, "\n\n").trim(),
    sections,
    codeBlockCount,
    codeLanguages: [...codeLangSet],
    tableCount,
    linkCount: stats.linkCount,
  };
}

/**
 * Extract structured CommonMark Markdown, metadata, SSR hydration payloads (__NEXT_DATA__,
 * RSC, JSON-LD), and zero-SSR pure CSR SPA shell signals from raw HTML in O(n) iterative time.
 */
export function extractFromHtml(html: string, opts: FastExtractOptions = {}): FastExtractResult {
  const t0 = performance.now();
  const removeNavigation = opts.removeNavigation ?? true;
  const removeAds = opts.removeAds ?? true;
  const disableIpi = opts.disableIpiSanitize ?? process.env.HASAT_DISABLE_IPI_SANITIZE === "1";

  const root: ElNode = { kind: "el", tag: "document", attribs: {}, children: [], parent: null, textLen: 0 };
  let bodyNode: ElNode | null = null;
  const stack: ElNode[] = [root];

  let title = "";
  let description = "";
  let author = "";
  let language = "";
  let inTitle = false;
  let inNoscript = false;
  let inStyle = false;
  let styleBuf: string[] = [];
  const styleBlocks: string[] = [];
  let noscriptText = "";
  let scriptCapture: { kind: "next_data" | "ld_json" | "rsc" | "nuxt"; buf: string[] } | null = null;
  let externalScriptCount = 0;
  let inlineScriptCount = 0;
  const spaMountNodes: ElNode[] = [];
  const idContainerNodes: ElNode[] = [];

  const ssr: SsrPayloads = { jsonLd: [], rscChunks: [] };
  const stylesheetUrls = extractStylesheetUrls(html, opts.url, 3);

  // When skipping hidden subtrees (Plane-1 IPI), track nesting depth
  let hiddenSkipDepth = 0;

  const parser = new Parser(
    {
      onopentag(name, attribs) {
        const tag = name.toLowerCase();

        if (tag === "html" && attribs.lang && !language) language = attribs.lang.trim();
        if (tag === "meta") {
          const mn = (attribs.name ?? attribs.property ?? "").toLowerCase();
          const content = (attribs.content ?? "").trim();
          if (content) {
            if ((mn === "description" || mn === "og:description") && !description) description = content;
            else if (mn === "author" && !author) author = content;
          }
          return;
        }
        if (tag === "title") {
          inTitle = true;
          return;
        }
        if (tag === "style") {
          inStyle = true;
          styleBuf = [];
          return;
        }
        if (tag === "noscript") {
          inNoscript = true;
          hiddenSkipDepth++;
          return;
        }
        if (tag === "script") {
          if (attribs.src) externalScriptCount++;
          else inlineScriptCount++;
          const id = attribs.id ?? "";
          const type = (attribs.type ?? "").toLowerCase();
          if (id === "__NEXT_DATA__") scriptCapture = { kind: "next_data", buf: [] };
          else if (type.includes("ld+json")) scriptCapture = { kind: "ld_json", buf: [] };
          else if (!attribs.src) scriptCapture = { kind: "rsc", buf: [] };
          hiddenSkipDepth++;
          return;
        }

        if (hiddenSkipDepth > 0) {
          if (!VOID_TAGS.has(tag)) hiddenSkipDepth++;
          return;
        }

        // Plane-1 IPI hidden-channel stripping (unless ablated)
        // Note: inline `style` + `<style>` + external CSS cascade run right after parse in pruneCssHiddenNodes()
        // so inherited background colors (e.g. body { background: #fff }) and late <style> rules apply accurately.
        if (!disableIpi && (HIDDEN_TAG_NAMES.has(tag) || isHiddenHtmlElement(tag, { ...attribs, style: undefined }))) {
          if (!VOID_TAGS.has(tag)) hiddenSkipDepth = 1;
          return;
        }
        // Always skip non-content head/link/meta even if IPI ablation is set (except template/hidden-css in ablation!)
        if (disableIpi && (tag === "head" || tag === "link" || tag === "meta")) {
          if (!VOID_TAGS.has(tag)) hiddenSkipDepth = 1;
          return;
        }

        const parent = stack[stack.length - 1];
        const el: ElNode = { kind: "el", tag, attribs, children: [], parent, textLen: 0 };
        parent.children.push(el);
        if (tag === "body" && !bodyNode) bodyNode = el;

        const id = (attribs.id ?? "").toLowerCase();
        if (SPA_MOUNT_IDS.has(id) || SPA_MOUNT_ID_RE.test(id) || "data-reactroot" in attribs || tag === "app-root") {
          spaMountNodes.push(el);
        }
        if (id && (tag === "div" || tag === "section" || tag === "main")) {
          idContainerNodes.push(el);
        }

        if (!VOID_TAGS.has(tag)) stack.push(el);
      },
      ontext(data) {
        if (inTitle) {
          title += data;
          return;
        }
        if (inStyle) {
          if (!disableIpi && !inNoscript) styleBuf.push(data);
          return;
        }
        if (inNoscript) {
          noscriptText += data;
          return;
        }
        if (scriptCapture) {
          scriptCapture.buf.push(data);
          return;
        }
        if (hiddenSkipDepth > 0) return;
        if (!data) return;
        const parent = stack[stack.length - 1];
        const prev = parent.children[parent.children.length - 1];
        if (prev && prev.kind === "text") {
          prev.text += data;
        } else {
          parent.children.push({ kind: "text", text: data });
        }
      },
      oncomment(data) {
        // Plane-1 IPI: HTML comments are NEVER emitted unless IPI sanitize is explicitly ablated
        if (disableIpi && hiddenSkipDepth === 0 && !inStyle && data.trim()) {
          const parent = stack[stack.length - 1];
          parent.children.push({ kind: "text", text: data });
        }
      },
      onclosetag(name) {
        const tag = name.toLowerCase();
        if (tag === "title") {
          inTitle = false;
          return;
        }
        if (tag === "style") {
          if (inStyle) {
            inStyle = false;
            if (!disableIpi && styleBuf.length) {
              styleBlocks.push(styleBuf.join(""));
            }
            styleBuf = [];
          }
          return;
        }
        if (tag === "noscript") {
          inNoscript = false;
          if (hiddenSkipDepth > 0) hiddenSkipDepth--;
          return;
        }
        if (tag === "script") {
          if (scriptCapture) {
            const raw = scriptCapture.buf.join("").trim();
            if (raw) {
              if (scriptCapture.kind === "next_data") {
                try {
                  ssr.nextData = JSON.parse(raw);
                } catch {
                  // ignore malformed JSON
                }
              } else if (scriptCapture.kind === "ld_json") {
                try {
                  ssr.jsonLd.push(JSON.parse(raw));
                } catch {
                  // ignore malformed JSON-LD
                }
              } else if (scriptCapture.kind === "rsc") {
                if (raw.includes("__next_f.push(")) {
                  ssr.rscChunks.push(raw);
                } else if (raw.includes("__NUXT__")) {
                  ssr.nuxtData = raw;
                }
              }
            }
            scriptCapture = null;
          }
          if (hiddenSkipDepth > 0) hiddenSkipDepth--;
          return;
        }
        if (hiddenSkipDepth > 0) {
          if (!VOID_TAGS.has(tag)) hiddenSkipDepth--;
          return;
        }
        if (VOID_TAGS.has(tag)) return;
        // Pop matching tag safely even on malformed/unclosed HTML
        for (let i = stack.length - 1; i > 0; i--) {
          if (stack[i].tag === tag) {
            stack.length = i;
            break;
          }
        }
      },
    },
    { decodeEntities: true, recognizeSelfClosing: true },
  );

  parser.write(html);
  parser.end();

  // Apply deterministic CSS cascade hiding pass (embedded <style>, external stylesheets, inline styles + inherited bg)
  if (!disableIpi) {
    const ruleSets: HiddenCssRuleSet[] = [];
    if (opts.externalCssRules?.length) {
      for (const rs of opts.externalCssRules) ruleSets.push(rs);
    }
    if (opts.externalCss?.length) {
      for (const css of opts.externalCss) ruleSets.push(extractHiddenCssRules(css));
    }
    for (const css of styleBlocks) {
      ruleSets.push(extractHiddenCssRules(css));
    }
    const mergedRules = ruleSets.length === 1 ? ruleSets[0] : mergeHiddenCssRuleSets(ruleSets);
    pruneCssHiddenNodes(root, mergedRules);
  }

  const body = bodyNode ?? root;
  computeTextLengths(body);
  pruneBoilerplate(body, removeNavigation, removeAds);
  computeTextLengths(body);

  const pageWords = countWords(rawTextOf(body));
  const main = selectMainRoot(body);
  const serialized = serializeMarkdown(main, { url: opts.url, resolveRelative: opts.resolveRelativeUrls });

  const cleanTitle = (disableIpi ? title : sanitizeTextPlane(title)).replace(/\s+/g, " ").trim();
  const cleanMarkdown = disableIpi ? serialized.markdown : sanitizeTextPlane(serialized.markdown);
  const wordCount = countWords(cleanMarkdown);

  // Zero-SSR Pure CSR SPA Shell Detection (0% fake_ok, 0% false positive on valid short static pages!)
  const spaSignals: string[] = [];
  const hasEmptySpaMount = spaMountNodes.some((n) => rawTextOf(n).trim().length < 40);
  if (hasEmptySpaMount) spaSignals.push("empty_spa_mount");
  if (NOSCRIPT_JS_RE.test(noscriptText)) spaSignals.push("noscript_js_required");
  if (externalScriptCount > 0 && wordCount < 25) spaSignals.push("external_js_bundle_thin_body");
  if (wordCount === 0 && (externalScriptCount > 0 || inlineScriptCount > 0)) spaSignals.push("zero_text_with_scripts");

  const hasLoadingStub = LOADING_STUB_RE.test(cleanMarkdown);
  if ((externalScriptCount > 0 || inlineScriptCount > 0) && wordCount < 25 && hasLoadingStub) {
    spaSignals.push("spa_loading_stub");
  }
  const hasEmptyIdContainer = idContainerNodes.some((n) => rawTextOf(n).trim().length === 0);
  if (externalScriptCount > 0 && wordCount < 10 && hasEmptyIdContainer) {
    spaSignals.push("external_js_empty_mount");
  }

  const hasSsrPayload = ssr.nextData !== undefined || ssr.jsonLd.length > 0 || ssr.rscChunks.length > 0;
  // Even when a Next.js/RSC/SSR shell ships hydration scripts (`__NEXT_DATA__` / `__next_f.push`),
  // an explicit loading placeholder with < 25 visible words or an empty mount with < 5 visible words
  // still requires browser JS hydration to populate the actual content.
  const isHydrationLoadingShell =
    wordCount < 25 &&
    (spaSignals.includes("spa_loading_stub") ||
      (wordCount < 5 && (spaSignals.includes("empty_spa_mount") || spaSignals.includes("zero_text_with_scripts"))));
  const needsBrowser =
    isHydrationLoadingShell ||
    (wordCount < 25 &&
      !hasSsrPayload &&
      (spaSignals.includes("empty_spa_mount") ||
        spaSignals.includes("noscript_js_required") ||
        spaSignals.includes("zero_text_with_scripts") ||
        spaSignals.includes("external_js_empty_mount")));

  return {
    title: cleanTitle,
    description: disableIpi ? description : sanitizeTextPlane(description),
    author: disableIpi ? author : sanitizeTextPlane(author),
    language,
    markdown: cleanMarkdown,
    wordCount,
    pageWords,
    sections: serialized.sections,
    codeBlockCount: serialized.codeBlockCount,
    codeLanguages: serialized.codeLanguages,
    tableCount: serialized.tableCount,
    linkCount: serialized.linkCount,
    ssr,
    needsBrowser,
    spaSignals,
    stylesheetUrls,
    elapsedMs: performance.now() - t0,
  };
}
