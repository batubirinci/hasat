import { isNoise, isObj } from "@hasat/shared";
import { sanitizeTextPlane } from "./ipi_sanitize";

export type CapturedPayload = {
  url: string;
  status: number;
  contentType: string;
  body: unknown;
};

export type PayloadKind = "openapi" | "document" | "collection" | "kv";

export type ScoredPayload = {
  url: string;
  kind: PayloadKind;
  score: number;
  body: unknown;
};

export type SynthesizedMarkdown = {
  title: string;
  markdown: string;
  wordCount: number;
  kind: PayloadKind;
  sourceUrl: string;
};

const BIDI_AND_ZW = /[\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g;
const PLUMBING_PATH_RE =
  /(?:^|\/)(?:manifest\.json|favicon|robots\.txt|locales?|i18n|translations?|messages\.json|strings\.json|hot-update|webpack|sourcemap|telemetry|analytics|metrics|healthz?|ping|version\.json|build-manifest|config\.json|env\.json|settings\.json|flags\.json)(?:$|[/?#.])/i;
const DOC_KEYS = [
  "markdown",
  "content",
  "body",
  "article",
  "text",
  "description",
  "summary",
  "sections",
  "chapters",
  "pages",
  "docs",
  "blocks",
  "entries",
  "posts",
];
const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "head", "options", "trace"]);

const cleanText = (s: string): string =>
  sanitizeTextPlane(s)
    .replace(BIDI_AND_ZW, "")
    .replace(/\r\n?/g, "\n")
    .trim();

const stripInlineHtml = (s: string): string =>
  cleanText(
    s
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/?(?:p|div|li|tr|h[1-6])[^>]*>/gi, "\n")
      .replace(/<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, label: string) => {
        const l = label.replace(/<[^>]+>/g, "").trim();
        return l ? `[${l}](${href})` : href;
      })
      .replace(/<code>([\s\S]*?)<\/code>/gi, "`$1`")
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/\n{3,}/g, "\n\n"),
  );

const escapePipe = (s: string): string => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

const countMarkdownWords = (s: string): number => {
  const cleaned = s.replace(/^[ \t]*#{1,6}[ \t]+/gm, "").replace(/^[ \t]*(`{3,}|~{3,})[^\n]*$/gm, "");
  const m = cleaned.match(/\S+/g);
  return m ? m.length : 0;
};

function urlPatternOf(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return `${u.origin}${u.pathname}`;
  } catch {
    return rawUrl;
  }
}

function pageHostOf(rawUrl: string): string | undefined {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return undefined;
  }
}

function humanizeUrlTitle(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const seg = u.pathname
      .split("/")
      .filter(Boolean)
      .pop()
      ?.replace(/\.(?:json|ya?ml)$/i, "");
    if (!seg) return u.hostname;
    return seg.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  } catch {
    return "Document";
  }
}

/** Measure extractable prose characters in a JSON value (bounded traversal). */
function measureProseChars(val: unknown, depth = 0, budget = { steps: 400 }): number {
  if (depth > 6 || budget.steps <= 0 || val == null) return 0;
  budget.steps--;
  if (typeof val === "string") {
    const t = val.trim();
    if (!t || /^https?:\/\/\S+$/.test(t) || /^[0-9a-f-]{24,}$/i.test(t)) return 0;
    return t.length;
  }
  if (Array.isArray(val)) {
    let total = 0;
    for (let i = 0; i < Math.min(val.length, 40) && budget.steps > 0; i++) {
      total += measureProseChars(val[i], depth + 1, budget);
    }
    return total;
  }
  if (isObj(val)) {
    let total = 0;
    for (const [k, v] of Object.entries(val)) {
      if (budget.steps <= 0) break;
      if (/^(?:id|_id|uuid|hash|etag|token|nonce|timestamp|created_?at|updated_?at)$/i.test(k)) continue;
      total += measureProseChars(v, depth + 1, budget);
    }
    return total;
  }
  return 0;
}

/** Locate the primary array of objects inside a REST/GraphQL JSON payload. */
function findPrimaryCollection(body: unknown): { items: Record<string, unknown>[]; key?: string } | null {
  if (Array.isArray(body)) {
    const objs = body.filter(isObj);
    return objs.length >= 2 ? { items: objs } : null;
  }
  if (!isObj(body)) return null;
  let best: { items: Record<string, unknown>[]; key: string; score: number } | null = null;
  const visit = (node: Record<string, unknown>, prefix: string, depth: number) => {
    if (depth > 3) return;
    for (const [k, v] of Object.entries(node)) {
      if (Array.isArray(v)) {
        const objs = v.filter(isObj);
        if (objs.length >= 2) {
          const avgKeys = objs.slice(0, 10).reduce((a, o) => a + Object.keys(o).length, 0) / Math.min(objs.length, 10);
          const score = objs.length * Math.max(1, avgKeys);
          if (!best || score > best.score) best = { items: objs, key: prefix ? `${prefix}.${k}` : k, score };
        }
      } else if (isObj(v)) {
        visit(v, prefix ? `${prefix}.${k}` : k, depth + 1);
      }
    }
  };
  visit(body, "", 0);
  return best ? { items: (best as { items: Record<string, unknown>[]; key: string }).items, key: (best as { key: string }).key } : null;
}

/**
 * Filter and score a captured XHR/fetch structured payload using Hasat's noise heuristics.
 * Returns null for telemetry, config, localization, or trivial blobs.
 */
export function classifyAndScorePayload(payload: CapturedPayload, pageUrl: string): ScoredPayload | null {
  if (payload.status < 200 || payload.status >= 300) return null;
  if (!payload.body || typeof payload.body !== "object") return null;

  const pattern = urlPatternOf(payload.url);
  if (PLUMBING_PATH_RE.test(pattern)) return null;
  if (isNoise(pattern, undefined, undefined, pageHostOf(pageUrl))) return null;

  const body = payload.body;

  // 1. OpenAPI 3.x / Swagger 2.x / AsyncAPI specification
  if (isObj(body)) {
    const isOpenApi = (typeof body.openapi === "string" || typeof body.swagger === "string") && isObj(body.paths);
    const isAsyncApi = typeof body.asyncapi === "string" && isObj(body.channels);
    if (isOpenApi || isAsyncApi) {
      const routeCount = Object.keys((isOpenApi ? body.paths : body.channels) as Record<string, unknown>).length;
      if (routeCount > 0) {
        const info = isObj(body.info) ? body.info : undefined;
        const score = 200 + Math.min(200, routeCount * 4) + (typeof info?.title === "string" ? 25 : 0);
        return { url: payload.url, kind: "openapi", score, body };
      }
    }

    // Reject pure header-echo or trivial status wrappers (e.g., { headers: {...} }, { ok: true })
    const topKeys = Object.keys(body);
    if (topKeys.length === 1 && /^(?:headers|ok|status|ping|pong|csrf|token)$/i.test(topKeys[0])) {
      return null;
    }

    // 2. Structured document / article / knowledge-base JSON
    const hasDocKey = DOC_KEYS.some((k) => k in body);
    const proseChars = measureProseChars(body);
    if (hasDocKey && proseChars >= 160) {
      const hasTitle = typeof body.title === "string" || typeof body.name === "string" || typeof body.heading === "string";
      const hasSections = Array.isArray(body.sections) || Array.isArray(body.chapters) || Array.isArray(body.pages) || Array.isArray(body.blocks);
      const score = 90 + Math.min(200, Math.floor(proseChars / 20)) + (hasTitle ? 25 : 0) + (hasSections ? 40 : 0);
      return { url: payload.url, kind: "document", score, body };
    }
  }

  // 3. Structured REST / GraphQL collection of objects
  const col = findPrimaryCollection(body);
  if (col && col.items.length >= 2) {
    const sample = col.items.slice(0, 10);
    const avgKeys = sample.reduce((a, o) => a + Object.keys(o).length, 0) / sample.length;
    const proseChars = measureProseChars(sample);
    if (avgKeys >= 2 && proseChars >= 100) {
      const score = 65 + Math.min(180, col.items.length * 4 + Math.round(avgKeys * 4) + Math.floor(proseChars / 40));
      return { url: payload.url, kind: "collection", score, body };
    }
  }

  // 4. Rich nested key-value structured object
  if (isObj(body)) {
    const keys = Object.keys(body);
    const proseChars = measureProseChars(body);
    if (keys.length >= 4 && proseChars >= 240) {
      const score = 40 + Math.min(120, Math.floor(proseChars / 25));
      if (score >= 55) return { url: payload.url, kind: "kv", score, body };
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Generic CommonMark Synthesizers
// ---------------------------------------------------------------------------

function synthesizeOpenApiMarkdown(spec: Record<string, unknown>, sourceUrl: string): { title: string; markdown: string } {
  const info = isObj(spec.info) ? spec.info : {};
  const rawTitle = typeof info.title === "string" && info.title.trim() ? cleanText(info.title) : humanizeUrlTitle(sourceUrl);
  const version = typeof info.version === "string" && info.version.trim() ? cleanText(info.version) : "";
  const lines: string[] = [];

  lines.push(`# ${rawTitle}${version ? ` (v${version})` : ""}`);

  if (typeof info.description === "string" && info.description.trim()) {
    lines.push("", stripInlineHtml(info.description));
  }

  // Base URLs (OpenAPI 3 servers or Swagger 2 host + basePath)
  const servers: string[] = [];
  if (Array.isArray(spec.servers)) {
    for (const s of spec.servers) {
      if (isObj(s) && typeof s.url === "string" && s.url.trim()) servers.push(cleanText(s.url));
    }
  } else if (typeof spec.host === "string" && spec.host.trim()) {
    const scheme = Array.isArray(spec.schemes) && typeof spec.schemes[0] === "string" ? spec.schemes[0] : "https";
    const basePath = typeof spec.basePath === "string" ? spec.basePath : "";
    servers.push(`${scheme}://${cleanText(spec.host)}${cleanText(basePath)}`);
  }
  if (servers.length) {
    lines.push("", `**Base URL:** ${servers.map((s) => `\`${s}\``).join(", ")}`);
  }

  // Tags
  if (Array.isArray(spec.tags) && spec.tags.length) {
    const tagLines: string[] = [];
    for (const t of spec.tags) {
      if (isObj(t) && typeof t.name === "string" && t.name.trim()) {
        const desc = typeof t.description === "string" && t.description.trim() ? ` — ${stripInlineHtml(t.description)}` : "";
        tagLines.push(`- **${cleanText(t.name)}**${desc}`);
      }
    }
    if (tagLines.length) {
      lines.push("", "## Tags", "", ...tagLines);
    }
  }

  // Endpoints table + detailed operations
  type OpEntry = {
    method: string;
    path: string;
    summary: string;
    description: string;
    operationId: string;
    tags: string[];
    params: string[];
    responses: string[];
  };
  const ops: OpEntry[] = [];
  const routeMap = isObj(spec.paths) ? spec.paths : isObj(spec.channels) ? spec.channels : {};

  for (const [routePath, pathItem] of Object.entries(routeMap)) {
    if (!isObj(pathItem)) continue;
    const sharedParams = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];
    for (const [method, rawOp] of Object.entries(pathItem)) {
      if (!HTTP_METHODS.has(method.toLowerCase()) || !isObj(rawOp)) continue;
      const summary = typeof rawOp.summary === "string" ? stripInlineHtml(rawOp.summary) : "";
      const description = typeof rawOp.description === "string" ? stripInlineHtml(rawOp.description) : "";
      const operationId = typeof rawOp.operationId === "string" ? cleanText(rawOp.operationId) : "";
      const tags = Array.isArray(rawOp.tags) ? rawOp.tags.filter((x): x is string => typeof x === "string").map(cleanText) : [];
      const rawParams = [...sharedParams, ...(Array.isArray(rawOp.parameters) ? rawOp.parameters : [])];
      const params: string[] = [];
      for (const p of rawParams) {
        if (!isObj(p) || typeof p.name !== "string") continue;
        const loc = typeof p.in === "string" ? p.in : "";
        const req = p.required ? ", required" : "";
        const pDesc = typeof p.description === "string" && p.description.trim() ? `: ${stripInlineHtml(p.description).slice(0, 140)}` : "";
        params.push(`\`${cleanText(p.name)}\`${loc ? ` (${loc}${req})` : ""}${pDesc}`);
      }
      const responses: string[] = [];
      if (isObj(rawOp.responses)) {
        for (const [code, resp] of Object.entries(rawOp.responses)) {
          const rDesc = isObj(resp) && typeof resp.description === "string" ? stripInlineHtml(resp.description).slice(0, 120) : "";
          responses.push(`\`${cleanText(code)}\`${rDesc ? ` ${rDesc}` : ""}`);
        }
      }
      ops.push({ method: method.toUpperCase(), path: cleanText(routePath), summary, description, operationId, tags, params, responses });
    }
  }

  if (ops.length) {
    lines.push("", "## Endpoints", "", "| Method | Path | Summary | Tags |", "| --- | --- | --- | --- |");
    for (const op of ops) {
      lines.push(
        `| ${escapePipe(op.method)} | \`${escapePipe(op.path)}\` | ${escapePipe(op.summary || op.operationId || "-")} | ${escapePipe(op.tags.join(", ") || "-")} |`,
      );
    }

    lines.push("", "## Operations");
    for (const op of ops.slice(0, 100)) {
      lines.push("", `### ${op.method} \`${op.path}\``);
      if (op.summary) lines.push("", op.summary);
      if (op.description && op.description !== op.summary) lines.push("", op.description);
      if (op.operationId) lines.push("", `- **Operation ID:** \`${op.operationId}\``);
      if (op.params.length) lines.push(`- **Parameters:** ${op.params.join("; ")}`);
      if (op.responses.length) lines.push(`- **Responses:** ${op.responses.join(", ")}`);
    }
  }

  // Schemas / Definitions
  const schemas = isObj(spec.components) && isObj(spec.components.schemas) ? spec.components.schemas : isObj(spec.definitions) ? spec.definitions : undefined;
  if (schemas) {
    const entries = Object.entries(schemas);
    if (entries.length) {
      lines.push("", "## Schemas", "");
      for (const [name, def] of entries.slice(0, 60)) {
        if (!isObj(def)) continue;
        const props = isObj(def.properties) ? Object.keys(def.properties).slice(0, 16) : [];
        const propList = props.length ? `: ${props.map((p) => `\`${cleanText(p)}\``).join(", ")}` : "";
        lines.push(`- **${cleanText(name)}**${propList}`);
      }
    }
  }

  return { title: rawTitle, markdown: lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() };
}

function renderSectionNode(node: unknown, level: number, lines: string[]): void {
  if (typeof node === "string") {
    const t = stripInlineHtml(node);
    if (t) lines.push("", t);
    return;
  }
  if (!isObj(node)) return;

  const heading =
    typeof node.heading === "string"
      ? node.heading
      : typeof node.title === "string"
        ? node.title
        : typeof node.name === "string"
          ? node.name
          : "";
  if (heading.trim()) {
    lines.push("", `${"#".repeat(Math.min(6, Math.max(2, level)))} ${cleanText(heading)}`);
  }

  for (const key of ["summary", "description", "markdown", "content", "body", "text"]) {
    const v = node[key];
    if (typeof v === "string" && v.trim()) {
      const txt = /<[a-z][\s\S]*>/i.test(v) ? stripInlineHtml(v) : cleanText(v);
      if (txt) lines.push("", txt);
    }
  }

  if (typeof node.code === "string" && node.code.trim()) {
    const lang = typeof node.language === "string" ? cleanText(node.language) : typeof node.lang === "string" ? cleanText(node.lang) : "";
    lines.push("", `\`\`\`${lang}`, cleanText(node.code), "```");
  }

  if (Array.isArray(node.items) && node.items.length) {
    for (const item of node.items.slice(0, 50)) {
      if (typeof item === "string") {
        lines.push(`- ${cleanText(item)}`);
      } else if (isObj(item)) {
        renderSectionNode(item, level + 1, lines);
      }
    }
  }

  for (const childKey of ["sections", "subsections", "chapters", "blocks", "pages", "entries"]) {
    if (Array.isArray(node[childKey])) {
      for (const child of (node[childKey] as unknown[]).slice(0, 60)) {
        renderSectionNode(child, level + 1, lines);
      }
    }
  }
}

function synthesizeDocumentMarkdown(doc: Record<string, unknown>, sourceUrl: string): { title: string; markdown: string } {
  const rawTitle =
    typeof doc.title === "string" && doc.title.trim()
      ? cleanText(doc.title)
      : typeof doc.name === "string" && doc.name.trim()
        ? cleanText(doc.name)
        : typeof doc.heading === "string" && doc.heading.trim()
          ? cleanText(doc.heading)
          : humanizeUrlTitle(sourceUrl);
  const lines: string[] = [`# ${rawTitle}`];

  for (const key of ["subtitle", "summary", "description", "markdown", "content", "body", "text"]) {
    const v = doc[key];
    if (typeof v === "string" && v.trim()) {
      const txt = /<[a-z][\s\S]*>/i.test(v) ? stripInlineHtml(v) : cleanText(v);
      if (txt && txt !== rawTitle) lines.push("", txt);
    }
  }

  if (isObj(doc.article)) renderSectionNode(doc.article, 2, lines);
  for (const childKey of ["sections", "chapters", "pages", "docs", "blocks", "entries", "posts"]) {
    if (Array.isArray(doc[childKey])) {
      for (const child of (doc[childKey] as unknown[]).slice(0, 80)) {
        renderSectionNode(child, 2, lines);
      }
    }
  }

  return { title: rawTitle, markdown: lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() };
}

function synthesizeCollectionMarkdown(body: unknown, sourceUrl: string): { title: string; markdown: string } {
  const col = findPrimaryCollection(body);
  const title =
    isObj(body) && typeof body.title === "string" && body.title.trim()
      ? cleanText(body.title)
      : isObj(body) && typeof body.name === "string" && body.name.trim()
        ? cleanText(body.name)
        : humanizeUrlTitle(sourceUrl);
  const lines: string[] = [`# ${title}`];
  if (isObj(body) && typeof body.description === "string" && body.description.trim()) {
    lines.push("", stripInlineHtml(body.description));
  }
  if (!col || !col.items.length) return { title, markdown: lines.join("\n").trim() };

  const items = col.items.slice(0, 100);
  const scalarCols: string[] = [];
  const colSet = new Set<string>();
  let hasLongOrNested = false;
  for (const item of items.slice(0, 20)) {
    for (const [k, v] of Object.entries(item)) {
      if (v === null || v === undefined) continue;
      if (typeof v === "object") {
        hasLongOrNested = true;
        continue;
      }
      const s = String(v);
      if (s.length > 140 || s.includes("\n")) hasLongOrNested = true;
      if (!colSet.has(k) && scalarCols.length < 6) {
        colSet.add(k);
        scalarCols.push(k);
      }
    }
  }

  if (scalarCols.length >= 2 && !hasLongOrNested) {
    lines.push("", `| ${scalarCols.map(escapePipe).join(" | ")} |`, `| ${scalarCols.map(() => "---").join(" | ")} |`);
    for (const item of items) {
      const cells = scalarCols.map((c) => escapePipe(item[c] == null ? "" : cleanText(String(item[c]))));
      lines.push(`| ${cells.join(" | ")} |`);
    }
  } else {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const name =
        typeof item.title === "string" && item.title.trim()
          ? cleanText(item.title)
          : typeof item.name === "string" && item.name.trim()
            ? cleanText(item.name)
            : `Item ${i + 1}`;
      lines.push("", `## ${name}`);
      for (const [k, v] of Object.entries(item)) {
        if (v == null || v === "" || k === "title" || k === "name") continue;
        if (typeof v === "string") {
          const txt = /<[a-z][\s\S]*>/i.test(v) ? stripInlineHtml(v) : cleanText(v);
          if (txt) lines.push(txt.includes("\n") || txt.length > 120 ? `\n${txt}` : `- **${cleanText(k)}:** ${txt}`);
        } else if (typeof v === "number" || typeof v === "boolean") {
          lines.push(`- **${cleanText(k)}:** ${v}`);
        } else if (Array.isArray(v) && v.every((x) => typeof x === "string" || typeof x === "number")) {
          lines.push(`- **${cleanText(k)}:** ${v.map((x) => cleanText(String(x))).join(", ")}`);
        }
      }
    }
  }

  return { title, markdown: lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() };
}

function synthesizeKvMarkdown(obj: Record<string, unknown>, sourceUrl: string): { title: string; markdown: string } {
  const title =
    typeof obj.title === "string" && obj.title.trim()
      ? cleanText(obj.title)
      : typeof obj.name === "string" && obj.name.trim()
        ? cleanText(obj.name)
        : humanizeUrlTitle(sourceUrl);
  const lines: string[] = [`# ${title}`, ""];

  const emit = (node: Record<string, unknown>, depth: number) => {
    for (const [k, v] of Object.entries(node)) {
      if (v == null || v === "") continue;
      if (typeof v === "string") {
        const txt = stripInlineHtml(v);
        if (txt) lines.push(`${"  ".repeat(depth)}- **${cleanText(k)}:** ${txt}`);
      } else if (typeof v === "number" || typeof v === "boolean") {
        lines.push(`${"  ".repeat(depth)}- **${cleanText(k)}:** ${v}`);
      } else if (Array.isArray(v) && v.length) {
        if (v.every((x) => typeof x === "string" || typeof x === "number")) {
          lines.push(`${"  ".repeat(depth)}- **${cleanText(k)}:** ${v.map((x) => cleanText(String(x))).join(", ")}`);
        }
      } else if (isObj(v) && depth < 2) {
        lines.push("", `${"#".repeat(Math.min(6, depth + 2))} ${cleanText(k)}`, "");
        emit(v, depth + 1);
      }
    }
  };
  emit(obj, 0);
  return { title, markdown: lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() };
}

/** Synthesize clean, IPI-sanitized CommonMark Markdown from a scored structured XHR/fetch payload. */
export function synthesizePayloadMarkdown(scored: ScoredPayload): SynthesizedMarkdown {
  let out: { title: string; markdown: string };
  if (scored.kind === "openapi" && isObj(scored.body)) {
    out = synthesizeOpenApiMarkdown(scored.body, scored.url);
  } else if (scored.kind === "document" && isObj(scored.body)) {
    out = synthesizeDocumentMarkdown(scored.body, scored.url);
  } else if (scored.kind === "collection") {
    out = synthesizeCollectionMarkdown(scored.body, scored.url);
  } else {
    out = synthesizeKvMarkdown(isObj(scored.body) ? scored.body : {}, scored.url);
  }
  const markdown = cleanText(out.markdown);
  return {
    title: cleanText(out.title),
    markdown,
    wordCount: countMarkdownWords(markdown),
    kind: scored.kind,
    sourceUrl: scored.url,
  };
}

/**
 * Lightweight parser for captured XHR/fetch response text: supports JSON directly and basic top-level
 * OpenAPI/Swagger YAML detection if a spec is served as YAML.
 */
export function parseStructuredPayloadBody(text: string, contentType: string, url: string): unknown | undefined {
  const trimmed = text.replace(/^\uFEFF/, "").trimStart();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      return parsed && typeof parsed === "object" ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  // Minimal zero-dependency OpenAPI/Swagger YAML summary extraction when served as YAML
  if (/\b(?:yaml|yml)\b/i.test(contentType) || /\.ya?ml(?:$|\?)/i.test(url)) {
    const openapiMatch = /^(?:openapi|swagger)\s*:\s*["']?([^"'\n]+)["']?/m.exec(trimmed);
    if (openapiMatch) {
      const titleMatch = /^\s+title\s*:\s*["']?([^"'\n]+)["']?/m.exec(trimmed);
      const versionMatch = /^\s+version\s*:\s*["']?([^"'\n]+)["']?/m.exec(trimmed);
      const paths: Record<string, Record<string, { summary: string }>> = {};
      const lines = trimmed.split(/\r?\n/);
      let inPaths = false;
      let curPath = "";
      let curMethod = "";
      for (const line of lines) {
        if (/^paths\s*:/.test(line)) {
          inPaths = true;
          continue;
        }
        if (inPaths && /^[a-zA-Z]/.test(line)) {
          inPaths = false;
          continue;
        }
        if (!inPaths) continue;
        const pm = /^  (\/[^:\s]*)\s*:/.exec(line);
        if (pm) {
          curPath = pm[1];
          curMethod = "";
          paths[curPath] ??= {};
          continue;
        }
        const mm = /^    (get|post|put|patch|delete|head|options|trace)\s*:/i.exec(line);
        if (mm && curPath) {
          curMethod = mm[1].toLowerCase();
          paths[curPath][curMethod] = { summary: "" };
          continue;
        }
        const sm = /^      summary\s*:\s*["']?(.+?)["']?\s*$/.exec(line);
        if (sm && curPath && curMethod && paths[curPath]?.[curMethod]) {
          paths[curPath][curMethod].summary = sm[1];
        }
      }
      if (Object.keys(paths).length > 0) {
        return {
          openapi: openapiMatch[1].trim(),
          info: { title: titleMatch?.[1]?.trim() ?? humanizeUrlTitle(url), version: versionMatch?.[1]?.trim() ?? "" },
          paths,
        };
      }
    }
  }
  return undefined;
}
