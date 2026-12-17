import {
  DEFAULT_TEXT,
  XML_START,
  cellText,
  classifyHttpResponse,
  getPath,
  isObj,
  itemRow,
  nextStep,
  pageRow,
  parseFilter,
  structuredKind,
  structuredNote,
  type PageInfo,
  type PathField,
  type RemoteJob,
  type Row,
  type TextOptions,
} from "@hasat/shared";
import type { DirectBrowser } from "./direct_browser";
import type { FastEngine } from "./fast_engine";
import { fastHttpFetch, FastHttpError } from "./fast_http";
import { headlessLang } from "./headless";
import type { RunEvent } from "./hub";

// Realistic Chrome User-Agent without "Headless" for direct HTTP requests (matches e2e identity checks)
const CHROME_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function acceptLanguageHeader(): string {
  const lang = headlessLang(undefined, () => {});
  const primary = lang.split("-")[0];
  return primary === lang ? `${lang};q=0.9` : `${lang},${primary};q=0.9`;
}

const sleepMs = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("aborted"));
    if (ms <= 0) return resolve();
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error("aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

const jitterMs = (ms: number, pct = 20) => {
  if (ms <= 0) return 0;
  const f = (pct / 100) * (Math.random() * 2 - 1);
  return Math.max(0, Math.round(ms * (1 + f)));
};

async function runPool<T>(items: T[], concurrency: number, fn: (item: T, index: number, lane: number) => Promise<void>, signal?: AbortSignal): Promise<void> {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), items.length || 1) }, (_, lane) =>
    (async () => {
      while (!signal?.aborted) {
        const i = cursor++;
        if (i >= items.length) break;
        await fn(items[i], i, lane);
      }
    })(),
  );
  await Promise.all(workers);
}

// ---------------------------------------------------------------------------
// 1. Daemon-native Text Runner (FastEngine + lazy DirectBrowser escalation)
// ---------------------------------------------------------------------------

/** Detects pages that require a real browser DOM/JS execution (e.g. client-side XHR echo or captcha widgets). */
function detectBrowserNeededHtml(html: string): { needsBrowser: boolean; captcha?: string } {
  if (/class\s*=\s*["'][^"']*\bg-recaptcha\b/i.test(html) || /recaptcha\/api\.js/i.test(html)) {
    return { needsBrowser: false, captcha: "recaptcha_v2" };
  }
  if (/class\s*=\s*["'][^"']*\bh-captcha\b/i.test(html)) {
    return { needsBrowser: false, captcha: "hcaptcha" };
  }
  if (/class\s*=\s*["'][^"']*\bcf-turnstile\b/i.test(html)) {
    return { needsBrowser: false, captcha: "cloudflare_turnstile" };
  }
  if (/id\s*=\s*["']px-captcha["']|class\s*=\s*["'][^"']*\bpx-captcha\b|captcha\.px-cdn\.net/i.test(html)) {
    return { needsBrowser: false, captcha: "custom_captcha" };
  }
  // Pages with inline script that fetches and populates empty DOM placeholders (e.g. /echo-page)
  if (/<script\b[^>]*>[\s\S]*?(?:XMLHttpRequest|fetch\s*\()[\s\S]*?(?:textContent|innerHTML)[\s\S]*?<\/script>/i.test(html)) {
    return { needsBrowser: true };
  }
  return { needsBrowser: false };
}

/**
 * Hard invariant guard for text rows returned from browser escalation:
 * - HTTP status >= 400 MUST NEVER return `_status: "ok"` regardless of body word count.
 * - Short/medium WAF/CAPTCHA soft-block pages (<= 350 words) are honestly classified via `classifyHttpResponse`.
 */
function enforceHonestTextRow(url: string, row: Row): Row {
  const httpStatus = Number(row._http_status ?? 0);
  const status = cellText(row._status);
  if (status === "blocked" || status === "http_error" || status === "error" || status === "robots_disallowed" || status === "unsupported_format") {
    return row;
  }
  const title = cellText(row.title);
  const text = cellText(row.text);
  const words = Number(row.word_count) || (text ? (text.match(/\S+/g) ?? []).length : 0);
  if (httpStatus >= 400 || words <= 350) {
    const cls = classifyHttpResponse({
      status: httpStatus || 200,
      title,
      bodySample: text.slice(0, 16_384),
      visibleWords: words,
      contentType: "text/html",
    });
    if (cls.blocked || httpStatus >= 400) {
      const reason = cls.reason ?? "http_error";
      const errMsg =
        reason === "waf_challenge"
          ? `blocked:waf_challenge — HTTP ${httpStatus || 200}`
          : reason === "captcha"
            ? `blocked:custom_captcha — HTTP ${httpStatus || 200}`
            : `HTTP ${httpStatus || 403}`;
      const info: PageInfo = {
        finalUrl: cellText(row._final_url) || url,
        httpStatus: httpStatus || undefined,
        contentType: "text/html",
        title: title || undefined,
      };
      const blockedRow = pageRow({ _url: url, _error: errMsg }, "text", info, new Date().toISOString());
      blockedRow._status = cls.status;
      blockedRow._reason = reason;
      blockedRow._next = nextStep(reason, { mode: "text", http: httpStatus || undefined, text: errMsg });
      return blockedRow;
    }
  }
  return row;
}

export async function runFastTextJob(
  job: Extract<RemoteJob, { mode: "details" }>,
  fastEngine: FastEngine,
  directBrowser: DirectBrowser | undefined,
  on: (e: RunEvent) => void,
  opts: { robotsReason?: string; signal?: AbortSignal; pageCursor?: number; ocr?: boolean } = {},
): Promise<void> {
  const signal = opts.signal;
  const respect = job.respectRobots !== false;
  const timeoutMs = job.options.timeoutMs ?? 30_000;
  const textStep = job.steps?.find((s): s is Extract<NonNullable<typeof job.steps>[number], { kind: "text" }> => s.kind === "text");
  const textOpts: TextOptions = { ...DEFAULT_TEXT, ...(textStep?.options ?? {}) };
  const ready = new Map<number, Row>();
  let nextIdx = 0;
  let done = 0;
  let first = true;

  const flush = () => {
    while (ready.has(nextIdx)) {
      const row = ready.get(nextIdx)!;
      ready.delete(nextIdx);
      on({ type: "rows", startIdx: nextIdx, rows: [row] });
      nextIdx++;
    }
  };

  try {
    await runPool(
      job.urls,
      Math.max(1, Math.min(job.options.concurrency ?? 4, 8)),
      async (url, idx) => {
        if (signal?.aborted) return;
        if (!first && job.urls.length > 1 && (job.options.delayMs ?? 0) > 0) {
          await sleepMs(jitterMs(Math.min(job.options.delayMs, 10_000), job.options.jitterPct ?? 20), signal).catch(() => {});
        }
        first = false;
        if (signal?.aborted) return;

        let row: Row;
        try {
          const res = await fastEngine.read(url, {
            mode: "text",
            respectRobots: respect,
            robotsReason: opts.robotsReason ?? (respect ? undefined : "legacy respect_robots: false override (warned by api.ts)"),
            timeoutMs,
            pageCursor: opts.pageCursor,
            ocr: opts.ocr,
            removeNavigation: textOpts.removeNavigation,
            removeAds: textOpts.removeAds,
            headers: { "user-agent": CHROME_UA, "accept-language": acceptLanguageHeader() },
          });

          // JSON/CSV/XML in mode "text": report unsupported_format pointing at mode json (parity with extension)
          if (res.mediaKind === "json" || res.mediaKind === "csv" || res.mediaKind === "xml") {
            const note = structuredNote(res.contentType, res.mediaKind === "xml" ? "XML" : undefined) ?? `this URL returns ${res.mediaKind.toUpperCase()} — use scrape mode json`;
            const info: PageInfo = { finalUrl: res.finalUrl, httpStatus: res.httpStatus, contentType: res.contentType };
            row = pageRow({ _url: url, _error: note }, "text", info, new Date().toISOString());
          } else {
            // Check raw HTML for interactive captcha widgets or script-driven DOM mutations
            const probe = res.mediaKind === "html" && res.status !== "error" && res.status !== "robots_disallowed" && res.status !== "blocked"
              ? await checkHtmlEscalation(url, res.markdown, res.wordCount, res.needsBrowser, timeoutMs)
              : { needsBrowser: res.needsBrowser, captcha: undefined };

            if (probe.captcha) {
              const info: PageInfo = { finalUrl: res.finalUrl, httpStatus: res.httpStatus, contentType: res.contentType };
              row = pageRow({ _url: url, _error: `blocked:${probe.captcha}` }, "text", info, new Date().toISOString());
            } else if (probe.needsBrowser && directBrowser?.isEnabled()) {
              const direct = await directBrowser.extractText(url, {
                textOptions: textOpts,
                respectRobots: respect,
                timeoutMs,
                signal,
              });
              row = enforceHonestTextRow(url, direct.row);
            } else if (
              res.status === "blocked" ||
              res.status === "http_error" ||
              res.status === "robots_disallowed" ||
              res.status === "unsupported_format" ||
              res.status === "error" ||
              (res.httpStatus ?? 0) >= 400
            ) {
              const info: PageInfo = { finalUrl: res.finalUrl, httpStatus: res.httpStatus, contentType: res.contentType };
              const errMsg = res.error ?? res.warning ?? (res.httpStatus ? `HTTP ${res.httpStatus}` : "request failed");
              row = pageRow({ _url: url, _error: errMsg }, "text", info, new Date().toISOString());
              if (res.status === "blocked" || res.status === "http_error" || res.status === "unsupported_format") row._status = res.status;
              if (res.reason) row._reason = res.reason;
              if (res.next) row._next = res.next;
            } else {
              const info: PageInfo = {
                finalUrl: res.finalUrl,
                httpStatus: res.httpStatus ?? 200,
                contentType: res.contentType,
                pageWords: res.pageWords ?? res.wordCount,
              };
              const data: Row = {
                _url: url,
                title: res.title,
                ...(textOpts.includeMetadata && res.description ? { description: res.description } : {}),
                ...(textOpts.includeMetadata && res.author ? { author: res.author } : {}),
                ...(textOpts.includeMetadata && res.language ? { language: res.language } : {}),
                text: res.markdown,
                word_count: res.wordCount,
                ...(res.officeFormat ? { office_format: res.officeFormat } : {}),
                ...(res.pdf?.ocrUsed ? { ocr_used: true, ocr_backend: res.pdf.ocrBackend } : {}),
                ...(res.pdf?.truncatedByPageCap && res.pdf.nextPageCursor != null ? { next_page_cursor: res.pdf.nextPageCursor } : {}),
              };
              row = pageRow(data, "text", info, new Date().toISOString());
              if (res.truncatedByByteCap) {
                row._status = "partial";
                row._warning = res.warning ?? `response truncated at streaming byte cap (${res.bytesRead} bytes)`;
              } else if (res.pdf?.truncatedByPageCap) {
                row._status = "partial";
                row._warning =
                  res.warning ??
                  `PDF truncated at page cap: extracted ${res.pdf.extractedPages} of ${res.pdf.pages} pages${res.pdf.nextPageCursor != null ? ` (next_page_cursor=${res.pdf.nextPageCursor})` : ""}`;
              } else if (res.status === "partial") {
                row._status = "partial";
                if (res.warning && !row._warning) row._warning = res.warning;
              } else if (res.warning && !row._warning) {
                row._warning = res.warning;
              }
              if (res.status === "empty" && row._status === "ok") {
                row._status = "empty";
              }
              if (res.reason && !row._reason && row._status !== "ok") row._reason = res.reason;
              if (res.next && !row._next && row._status !== "ok") row._next = res.next;
              row._content_trust = "untrusted_web";
            }
          }
        } catch (e) {
          if (signal?.aborted) return;
          const msg = e instanceof Error ? e.message : String(e);
          row = pageRow({ _url: url, _error: msg }, "text", {}, new Date().toISOString());
        }

        ready.set(idx, row);
        flush();
        on({ type: "progress", done: ++done, total: job.urls.length, message: url });
      },
      signal,
    );

    flush();
    on({ type: "done", status: signal?.aborted ? "cancelled" : "completed" });
  } catch (e) {
    on({
      type: "done",
      status: signal?.aborted ? "cancelled" : "failed",
      ...(signal?.aborted ? {} : { error: e instanceof Error ? e.message : String(e) }),
    });
  }
}

/** Light probe only for very short HTML pages (< 40 words) to catch captcha widgets or script-populated echo pages without double-fetching large docs. */
async function checkHtmlEscalation(
  url: string,
  markdown: string,
  wordCount: number,
  alreadyNeedsBrowser: boolean,
  timeoutMs: number,
): Promise<{ needsBrowser: boolean; captcha?: string }> {
  if (alreadyNeedsBrowser) return { needsBrowser: true };
  // Large or well-populated static documents never need a second check
  if (wordCount >= 40) return { needsBrowser: false };
  // Check raw HTML cheaply only for short pages (e.g. /echo-page, /blocked/captcha)
  if (/^\s*#?\s*Echo\b/i.test(markdown) || /one more step/i.test(markdown) || wordCount < 25) {
    try {
      const r = await fastHttpFetch(url, { timeoutMs: Math.min(timeoutMs, 5000), maxBytes: 256 * 1024, disableProtocolNative: true });
      if (r.text) return detectBrowserNeededHtml(r.text);
    } catch {
      // ignore probe failure
    }
  }
  return { needsBrowser: false };
}

// ---------------------------------------------------------------------------
// 2. Daemon-native JSON / CSV / XML Runner (zero Chromium!)
// ---------------------------------------------------------------------------

const JSON_ACCEPT = "application/json, text/csv;q=0.9, application/xml;q=0.8, text/xml;q=0.8, application/rss+xml;q=0.8, application/atom+xml;q=0.8";
const MAX_CSV_XML_BYTES = 25e6;
const MAX_RETRY_WAIT_MS = 60_000;
const BASE_BACKOFF_MS = 2_000;
const HOST_BREAKER = 3;
const FEED_ITEMS = ["$.rss.channel.item", "$.feed.entry", "$.rdf:RDF.item"];
const XML_ENCODING_RE = /^[\s\uFEFF]*<\?xml[^>]*?\sencoding\s*=\s*["']([^"']+)["']/i;

const scalarList = (v: unknown): v is (string | number | boolean | null)[] =>
  Array.isArray(v) && v.length > 0 && !v.some(isObj) && v.every((x) => x === null || typeof x === "string" || typeof x === "number" || typeof x === "boolean");

function findItemsPath(body: unknown): string | undefined {
  let bestPath: string | undefined;
  let bestLen = 0;
  const visit = (node: unknown, path: string, depth: number) => {
    if (depth > 5 || node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      const objs = node.filter(isObj);
      if (objs.length > bestLen) {
        bestLen = objs.length;
        bestPath = path;
      }
      return;
    }
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      const child = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? `${path}.${k}` : `${path}[${JSON.stringify(k)}]`;
      visit(v, child, depth + 1);
    }
  };
  visit(body, "$", 0);
  return bestPath;
}

function emptyListPath(body: unknown): string | undefined {
  if (Array.isArray(body) && !body.length) return "$";
  if (!isObj(body) || !Object.values(body).every((v) => v !== null && typeof v === "object")) return undefined;
  const k = Object.keys(body).find((key) => Array.isArray(body[key]) && !(body[key] as unknown[]).length);
  return k === undefined ? undefined : `$.${k}`;
}

function uniqueKey(name: string, used: Set<string>): string {
  if (!used.has(name)) {
    used.add(name);
    return name;
  }
  for (let n = 2; ; n++) {
    const cand = `${name}_${n}`;
    if (!used.has(cand)) {
      used.add(cand);
      return cand;
    }
  }
}

function jsonRows(body: unknown, spec: { itemsPath?: string; fields?: PathField[]; filter?: string }, base: Row): Row[] {
  const { itemsPath, fields } = spec;
  const keep = spec.filter ? parseFilter(spec.filter) : () => true;
  const vars = new Set(Object.keys(base).filter((k) => !k.startsWith("_")));
  const row = (x: Record<string, unknown>): Row => {
    const r = itemRow(x, fields);
    if (!vars.size || fields?.length) return { ...base, ...r };
    const used = new Set([...Object.keys(base), ...Object.keys(r)]);
    return {
      ...base,
      ...Object.fromEntries(Object.entries(r).map(([k, v]) => [vars.has(k) && cellText(v) !== cellText(base[k]) ? uniqueKey(k, used) : k, v])),
    };
  };
  const empty = (why: string): Row[] => [{ ...base, _status: "empty", _warning: why }];
  const feed = FEED_ITEMS.find((p) => isObj(getPath(body, p)) || Array.isArray(getPath(body, p)));
  const path = itemsPath ?? feed ?? findItemsPath(body) ?? emptyListPath(body) ?? (scalarList(body) ? "$" : undefined);
  const items = path ? getPath(body, path) : undefined;

  if (Array.isArray(items)) {
    if (scalarList(items)) {
      const kept = items.filter((x) => keep({ value: x })).map((x) => row({ value: x }));
      return kept.length ? kept : empty(`filter ${spec.filter} kept none of the ${items.length} items at ${path}`);
    }
    const objs = items.filter(isObj);
    const kept = objs.filter(keep).map(row);
    if (kept.length) return kept;
    return empty(
      !items.length
        ? `0 items at ${path}`
        : objs.length
          ? `filter ${spec.filter} kept none of the ${objs.length} items at ${path}`
          : `no objects among the ${items.length} items at ${path}`,
    );
  }
  if (isObj(items)) {
    if (!Object.keys(items).length) return empty(`the object at ${path} is empty`);
    return keep(items) ? [row(items)] : empty(`filter ${spec.filter} did not keep the object at ${path}`);
  }
  if (!itemsPath && isObj(body)) {
    if (!Object.keys(body).length) return empty("the response is an empty object");
    return keep(body) ? [row(body)] : empty(`filter ${spec.filter} did not keep the response object`);
  }
  const what = isObj(body) ? `top-level keys: ${Object.keys(body).join(", ")}` : `the response is ${body === null ? "null" : Array.isArray(body) ? "an array" : `a ${typeof body}`}`;
  return empty(
    itemsPath
      ? `no array of objects or object at ${itemsPath} — ${what}${isObj(body) ? ' (items_path "$" makes the response object one row)' : ""}`
      : `no array of objects at $ — ${what}`,
  );
}

function parseCsvText(text: string, forcedDelim?: string, onWarn?: (w: string) => void): Record<string, string>[] {
  const clean = text.replace(/^\uFEFF/, "");
  if (!clean.trim()) return [];
  if (forcedDelim === "\t") {
    const lines = clean.split(/\r?\n/).filter((l) => l.length > 0);
    if (!lines.length) return [];
    const header = lines[0].split("\t");
    return lines.slice(1).map((line) => {
      const cells = line.split("\t");
      return Object.fromEntries(header.map((h, i) => [h, cells[i] ?? ""]));
    });
  }
  // Auto-detect delimiter on header outside quotes
  const firstNl = clean.search(/\r?\n/);
  const headLine = firstNl === -1 ? clean : clean.slice(0, firstNl);
  let delim = forcedDelim ?? ",";
  if (!forcedDelim) {
    const candidates = [",", ";", "\t", "|"];
    const counts = new Map(candidates.map((c) => [c, 0]));
    let inQ = false;
    for (let i = 0; i < headLine.length; i++) {
      const ch = headLine[i];
      if (ch === '"') inQ = !inQ;
      else if (!inQ && counts.has(ch)) counts.set(ch, counts.get(ch)! + 1);
    }
    let best = 0;
    for (const c of candidates) {
      const n = counts.get(c)!;
      if (n > best) {
        best = n;
        delim = c;
      }
    }
  }
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQ = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQ) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQ = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell.length === 0) {
      inQ = true;
    } else if (ch === delim) {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(cell);
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (inQ) onWarn?.("CSV ended inside an unclosed quote");
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  if (rows.length < 2) return [];
  const header = rows[0];
  return rows.slice(1).map((cells) => Object.fromEntries(header.map((h, i) => [h, cells[i] ?? ""])));
}

function parseXmlSimple(xml: string): Record<string, unknown> {
  // Minimal dependency-free XML -> JS object matching extension core/xml.ts conventions (@attr, #text, repeated arrays, max depth 200)
  const src = xml.replace(/^\uFEFF/, "").replace(/<\?[\s\S]*?\?>/g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/<!DOCTYPE[^>]*>/gi, "");
  type Frame = { tag: string; attrs: Record<string, string>; children: Record<string, unknown>; text: string };
  const root: Frame = { tag: "__root__", attrs: {}, children: {}, text: "" };
  const stack: Frame[] = [root];
  const decodeEnt = (s: string) =>
    s
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
      .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)));

  const tagRe = /<!\[CDATA\[[\s\S]*?\]\]>|<\/?([A-Za-z_][\w:.-]*)((?:\s+[^<>]*?)?)(\/?)>/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(src))) {
    if (m.index > last) stack[stack.length - 1].text += src.slice(last, m.index);
    last = tagRe.lastIndex;
    if (m[0].startsWith("<![CDATA[")) {
      stack[stack.length - 1].text += m[0].slice(9, -3);
      continue;
    }
    const isClose = m[0].startsWith("</");
    const tag = m[1];
    const attrStr = m[2] ?? "";
    const selfClose = m[3] === "/";

    const finish = (frame: Frame) => {
      const parent = stack[stack.length - 1];
      const hasChildren = Object.keys(frame.children).length > 0;
      const hasAttrs = Object.keys(frame.attrs).length > 0;
      const txt = decodeEnt(frame.text).trim();
      let val: unknown;
      if (!hasChildren && !hasAttrs) val = txt;
      else {
        const obj: Record<string, unknown> = { ...frame.attrs, ...frame.children };
        if (txt) obj["#text"] = txt;
        val = obj;
      }
      const prev = parent.children[frame.tag];
      if (prev === undefined) parent.children[frame.tag] = val;
      else if (Array.isArray(prev)) prev.push(val);
      else parent.children[frame.tag] = [prev, val];
    };

    if (isClose) {
      if (stack.length > 1) {
        const frame = stack.pop()!;
        finish(frame);
      }
    } else {
      if (stack.length > 200) throw new Error("XML nesting exceeds 200 levels");
      const attrs: Record<string, string> = {};
      const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      let am: RegExpExecArray | null;
      while ((am = attrRe.exec(attrStr))) attrs[`@${am[1]}`] = decodeEnt(am[2] ?? am[3] ?? "");
      const frame: Frame = { tag, attrs, children: {}, text: "" };
      if (selfClose) finish(frame);
      else stack.push(frame);
    }
  }
  return root.children;
}

const isHtmlOrBinaryHead = (head: string) =>
  head.includes("\0") || /^\s*<(?:html|svg|!doctype\s+html)\b/i.test(head.replace(/^\uFEFF/, "").replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!doctype(?!\s+html)[^>]*>/gi, ""));

function declaredKind(contentType: string, path: string): "csv" | "xml" | undefined {
  const kind = structuredKind(contentType);
  if (kind === "XML") return "xml";
  return kind === "CSV" || (/\.(?:csv|tsv)$/.test(path) && !/html/i.test(contentType)) ? "csv" : undefined;
}

function decodeBuf(buf: Buffer, charset = "utf-8"): string {
  try {
    return new TextDecoder(charset).decode(buf);
  } catch {
    return new TextDecoder().decode(buf);
  }
}

function parseStructuredBody(buf: Buffer, contentType: string, url: string): { body: unknown; warn?: string } | { unsupported: string } {
  try {
    return { body: JSON.parse(decodeBuf(buf)) as unknown };
  } catch {
    // not JSON
  }
  const path = new URL(url).pathname.toLowerCase();
  const charset = /charset\s*=\s*"?([^\s;"]+)/i.exec(contentType)?.[1];
  const head = decodeBuf(buf.subarray(0, 2048), charset);
  const kind = declaredKind(contentType, path) ?? (XML_START.test(head) ? "xml" : undefined);
  if (!kind || isHtmlOrBinaryHead(head)) return { unsupported: `not JSON, CSV or XML (${contentType || "no content type"}) — use mode text or details` };
  if (buf.byteLength > MAX_CSV_XML_BYTES) return { unsupported: `response too large (${Math.round(buf.byteLength / 1e6)} MB) for json mode — the limit is 25 MB` };
  const text = decodeBuf(buf, charset ?? (kind === "xml" ? XML_ENCODING_RE.exec(head)?.[1] : undefined));
  if (kind === "csv") {
    let warn: string | undefined;
    return { body: parseCsvText(text, /tab-separated/i.test(contentType) || path.endsWith(".tsv") ? "\t" : undefined, (w) => (warn = w)), warn };
  }
  try {
    return { body: parseXmlSimple(text) };
  } catch (e) {
    return { unsupported: e instanceof Error ? e.message : String(e) };
  }
}

function parseRetryAfterMs(v: string | undefined, now = Date.now()): number | undefined {
  if (!v?.trim()) return undefined;
  if (/^\s*\d+\s*$/.test(v)) return Number(v) * 1000;
  const at = /[a-z]/i.test(v) ? Date.parse(v) : NaN;
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

type HostState = { until: number; limited: number; stop?: string };

export async function runFastJsonJob(
  job: Extract<RemoteJob, { mode: "json" }>,
  fastEngine: FastEngine,
  on: (e: RunEvent) => void,
  opts: { robotsReason?: string; signal?: AbortSignal } = {},
): Promise<void> {
  const signal = opts.signal;
  const respect = job.respectRobots !== false;
  const hosts = new Map<string, HostState>();
  const hostOf = (url: string) => {
    const h = new URL(url).host;
    return hosts.get(h) ?? hosts.set(h, { until: 0, limited: 0 }).get(h)!;
  };
  const ready = new Map<number, Row[]>();
  let nextIdx = 0;
  let emitted = 0;
  let done = 0;
  let first = true;
  const maxItems = job.options.maxItems;

  const flush = () => {
    while (ready.has(nextIdx)) {
      const batch = ready.get(nextIdx)!;
      ready.delete(nextIdx++);
      const slice = maxItems ? batch.slice(0, Math.max(0, maxItems - emitted)) : batch;
      if (slice.length) {
        on({ type: "rows", startIdx: emitted, rows: slice });
        emitted += slice.length;
      }
    }
  };

  try {
    await runPool(
      job.requests,
      Math.max(1, Math.min(job.options.concurrency ?? 4, 10)),
      async (q, idx, lane) => {
        if (signal?.aborted || (maxItems && emitted >= maxItems)) return;
        if (!first && job.requests.length > 1 && (job.options.delayMs ?? 0) > 0) {
          await sleepMs(jitterMs(Math.min(job.options.delayMs, 10_000), job.options.jitterPct ?? 20), signal).catch(() => {});
        }
        first = false;
        if (signal?.aborted) return;

        const base: Row = { ...(q.vars ?? {}), _source_url: q.url };
        let rows: Row[];
        try {
          // Strict RFC 9309 robots.txt check
          const rc = await fastEngine.robots.check(q.url, {
            respectRobots: respect,
            robotsReason: opts.robotsReason ?? (respect ? undefined : "legacy respect_robots: false override (warned by api.ts)"),
          });
          if (!rc.allowed) {
            rows = [{ ...base, _status: rc.reason === "site_unreachable" ? "error" : "robots_disallowed", _error: rc.error ?? "robots.txt disallows this path" }];
          } else {
            const h = hostOf(q.url);
            const hostName = new URL(q.url).host;
            const retries = job.json.retries ?? 2;
            let waited = 0;
            let resultRows: Row[] | null = null;

            for (let attempt = 0; ; attempt++) {
              // Wait host cooldown
              let ms: number;
              while (!signal?.aborted && !h.stop && (ms = h.until - Date.now()) > 0) {
                waited += ms;
                await sleepMs(ms, signal);
              }
              if (waited > 0) {
                const turn = lane * Math.max(job.options.delayMs ?? 250, 250);
                if (turn > 0) {
                  waited += turn;
                  await sleepMs(turn, signal);
                }
              }
              if (signal?.aborted) return;
              if (h.stop) {
                resultRows = [{ ...base, _status: "error", _error: h.stop }];
                break;
              }

              const tries = () => (attempt ? ` after ${attempt + 1} tries, ${(waited / 1000).toFixed(1)} s waited` : "");
              const backoff = () => Math.min(MAX_RETRY_WAIT_MS, jitterMs(BASE_BACKOFF_MS * 2 ** attempt, 20));
              let res;
              try {
                res = await fastHttpFetch(q.url, {
                  headers: { accept: JSON_ACCEPT, "user-agent": CHROME_UA, "accept-language": acceptLanguageHeader() },
                  timeoutMs: job.options.timeoutMs ?? 30_000,
                  maxBytes: 50 * 1024 * 1024,
                  overflowPolicy: "error",
                  disableProtocolNative: true,
                });
              } catch (e) {
                if (signal?.aborted) return;
                if (attempt < retries && !(e instanceof FastHttpError && e.code === "ssrf_blocked")) {
                  const wait = backoff();
                  waited += wait;
                  await sleepMs(wait, signal);
                  continue;
                }
                resultRows = [{ ...base, _status: "error", _error: `network${tries()}: ${e instanceof Error ? e.message : String(e)}` }];
                break;
              }

              const limited = res.status === 429 || res.status === 503;
              if (limited || res.status >= 500) {
                const asked = parseRetryAfterMs(res.headers["retry-after"]);
                if (asked !== undefined && asked > MAX_RETRY_WAIT_MS) {
                  h.stop = `${hostName} asks to wait ${Math.round(asked / 1000)} s (Retry-After) — try again later`;
                  resultRows = [{ ...base, _status: "http_error", _http_status: res.status, _error: `HTTP ${res.status}${tries()}: ${h.stop}` }];
                  break;
                }
                if (attempt < retries) {
                  const wait = asked ?? backoff();
                  if (limited) h.until = Math.max(h.until, Date.now() + wait);
                  else {
                    waited += wait;
                    await sleepMs(wait, signal);
                  }
                  continue;
                }
              }

              h.limited = limited ? h.limited + 1 : 0;
              if (h.limited >= HOST_BREAKER) {
                h.stop ??= `stopped: ${hostName} kept answering ${res.status} — ${HOST_BREAKER} URLs in a row were still rate limited after their retries; try again later, with a lower concurrency or a higher delay_ms`;
              }

              if (res.headers["x-amzn-waf-action"] === "challenge") {
                resultRows = [
                  {
                    ...base,
                    _status: "blocked",
                    _http_status: res.status,
                    _error: `blocked:waf_challenge — the site's bot check (AWS WAF) answered instead of the data (HTTP ${res.status}); a fetch cannot pass it: open one of the site's pages first or use browser: "chrome"`,
                  },
                ];
                break;
              }

              if (res.status < 200 || res.status >= 300) {
                const snippet = (res.text ?? "").slice(0, 200);
                resultRows = [{ ...base, _status: "http_error", _http_status: res.status, _error: `HTTP ${res.status}${tries()}: ${snippet}` }];
                break;
              }

              const parsed = parseStructuredBody(res.body, res.contentType, q.url);
              if ("unsupported" in parsed) {
                resultRows = [{ ...base, _status: "unsupported_format", _http_status: res.status, _error: parsed.unsupported }];
                break;
              }
              const items = jsonRows(parsed.body, job.json, base);
              resultRows = parsed.warn && items.length && !items[0]._status ? [{ ...items[0], _status: "partial", _warning: parsed.warn }, ...items.slice(1)] : items;
              break;
            }
            rows = resultRows ?? [{ ...base, _status: "empty", _warning: "no rows" }];
          }
        } catch (e) {
          if (signal?.aborted) return;
          rows = [{ ...base, _status: "error", _error: e instanceof Error ? e.message : String(e) }];
        }

        ready.set(idx, rows);
        flush();
        on({ type: "progress", done: ++done, total: job.requests.length, message: q.url });
      },
      signal,
    );

    flush();
    on({ type: "done", status: signal?.aborted ? "cancelled" : "completed" });
  } catch (e) {
    on({
      type: "done",
      status: signal?.aborted ? "cancelled" : "failed",
      ...(signal?.aborted ? {} : { error: e instanceof Error ? e.message : String(e) }),
    });
  }
}

// ---------------------------------------------------------------------------
// 3. Daemon-native Shopify Runner (zero Chromium!)
// ---------------------------------------------------------------------------

const SHOPIFY_COLUMNS = [
  "Handle", "Title", "Body (HTML)", "Vendor", "Product Category", "Type", "Tags", "Published",
  "Option1 Name", "Option1 Value", "Option2 Name", "Option2 Value", "Option3 Name", "Option3 Value",
  "Variant SKU", "Variant Grams", "Variant Inventory Tracker", "Variant Inventory Qty",
  "Variant Inventory Policy", "Variant Fulfillment Service", "Variant Price", "Variant Compare At Price",
  "Variant Requires Shipping", "Variant Taxable", "Variant Barcode", "Image Src", "Image Position",
  "Image Alt Text", "Gift Card", "SEO Title", "SEO Description", "Variant Image",
  "Variant Weight Unit", "Variant Tax Code", "Cost per item", "Status",
] as const;

type AnyJson = Record<string, any>;
const sStr = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const sBool = (v: unknown) => (v === undefined || v === null ? "" : v ? "TRUE" : "FALSE");
const sHttps = (u: string) => (u.startsWith("//") ? `https:${u}` : u);

function shopifyProductRows(p: AnyJson, detail: AnyJson | null, inStockOnly: boolean): Row[] {
  const pickDetail = (v: AnyJson | undefined): AnyJson =>
    v
      ? Object.fromEntries(
          Object.entries({ barcode: v.barcode, inventory_quantity: v.inventory_quantity, inventory_management: v.inventory_management, available: v.available }).filter(
            ([, x]) => x !== undefined,
          ),
        )
      : {};
  const extra = new Map<unknown, AnyJson>((detail?.variants ?? []).map((v: AnyJson) => [v.id, v]));
  const variants = ((p.variants ?? []) as AnyJson[])
    .map((v) => ({ ...v, ...pickDetail(extra.get(v.id)) }))
    .filter((v) => !inStockOnly || v.available !== false);
  if (!variants.length) return [];
  const options = (p.options ?? []) as AnyJson[];
  const images = ((p.images ?? []) as AnyJson[]).map((i) => ({ src: sHttps(sStr(i.src)), alt: sStr(i.alt) }));
  const empty = () => Object.fromEntries(SHOPIFY_COLUMNS.map((c) => [c, ""])) as Row;
  const productFields: Row = {
    Title: sStr(p.title),
    Vendor: sStr(p.vendor),
    Type: sStr(p.product_type),
    Tags: Array.isArray(p.tags) ? p.tags.join(", ") : sStr(p.tags),
  };
  [1, 2, 3].forEach((n) => (productFields[`Option${n} Name`] = sStr(options[n - 1]?.name)));
  const rows = variants.map((v, k) => {
    const r = empty();
    r.Handle = sStr(p.handle);
    Object.assign(r, productFields);
    if (k === 0) Object.assign(r, { "Body (HTML)": sStr(p.body_html ?? detail?.description), Published: sBool(!!p.published_at), "Gift Card": "FALSE", Status: "active" });
    [1, 2, 3].forEach((n) => (r[`Option${n} Value`] = sStr(v[`option${n}`])));
    Object.assign(r, {
      "Variant SKU": sStr(v.sku),
      "Variant Grams": sStr(v.grams ?? v.weight),
      "Variant Inventory Tracker": v.inventory_management === "shopify" ? "shopify" : "",
      "Variant Inventory Qty": sStr(v.inventory_quantity),
      "Variant Inventory Policy": "deny",
      "Variant Fulfillment Service": "manual",
      "Variant Price": sStr(v.price),
      "Variant Compare At Price": sStr(v.compare_at_price),
      "Variant Requires Shipping": sBool(v.requires_shipping),
      "Variant Taxable": sBool(v.taxable),
      "Variant Barcode": sStr(v.barcode),
      "Variant Image": v.featured_image?.src ? sHttps(sStr(v.featured_image.src)) : "",
    });
    if (images[k]) Object.assign(r, { "Image Src": images[k].src, "Image Position": String(k + 1), "Image Alt Text": images[k].alt });
    return r;
  });
  images.slice(variants.length).forEach((i, k) =>
    rows.push({ ...empty(), Handle: sStr(p.handle), "Image Src": i.src, "Image Position": String(variants.length + k + 1), "Image Alt Text": i.alt }),
  );
  return rows;
}

export async function runFastShopifyJob(
  job: Extract<RemoteJob, { mode: "shopify" }>,
  on: (e: RunEvent) => void,
  opts: { signal?: AbortSignal } = {},
): Promise<void> {
  const signal = opts.signal;
  const origin = new URL(job.url).origin;
  const o = job.options;
  const max = o.maxItems ?? Infinity;
  let first = true;

  const fetchShopJson = async (url: string): Promise<{ json: AnyJson | null; says: string; status: number }> => {
    const r = await fastHttpFetch(url, {
      headers: { "user-agent": CHROME_UA, "accept-language": acceptLanguageHeader(), accept: "application/json, text/javascript;q=0.9" },
      timeoutMs: o.timeoutMs ?? 30_000,
      disableProtocolNative: true,
    });
    if (r.status === 429) throw new Error(`rate limited by ${new URL(url).host} (HTTP 429) — raise delayMs`);
    if (r.status < 200 || r.status >= 300 || !/json|javascript/i.test(r.contentType)) {
      return { json: null, says: r.status >= 200 && r.status < 300 ? `HTTP ${r.status} but not JSON` : `HTTP ${r.status}`, status: r.status };
    }
    try {
      return { json: JSON.parse(r.text ?? "null") as AnyJson | null, says: "", status: r.status };
    } catch {
      return { json: null, says: `HTTP ${r.status} but not JSON`, status: r.status };
    }
  };

  const get = async (url: string): Promise<AnyJson | null> => {
    if (!first && (o.delayMs ?? 0) > 0) await sleepMs(jitterMs(Math.min(o.delayMs, 10_000), o.jitterPct ?? 20), signal);
    first = false;
    if (signal?.aborted) return null;
    return (await fetchShopJson(url)).json;
  };

  try {
    const said: { path: string; says: string; status: number }[] = [];
    const probe = async (path: string): Promise<AnyJson | null> => {
      try {
        const a = await fetchShopJson(`${origin}${path}`);
        if (!a.json) said.push({ path: path.split("?")[0], says: a.says || "no JSON", status: a.status });
        return a.json;
      } catch (e) {
        if (e instanceof Error && e.message.includes("HTTP 429")) throw e;
        said.push({ path: path.split("?")[0], says: e instanceof Error ? e.message : String(e), status: 0 });
        return null;
      }
    };
    const meta = await probe("/meta.json");
    const isShop = Boolean(meta?.myshopify_domain) || Array.isArray((await probe("/products.json?limit=1"))?.products);
    if (!isShop) {
      const why = said.map((a) => `${a.path} ${a.says}`).join(", ");
      const refused = said.some((a) => [401, 403].includes(a.status));
      throw new Error(
        `${origin} is not a Shopify store as far as Hasat can tell: ${why} — the store may block it, or it is not Shopify${refused ? ". If it is a store that blocks these files: detect_lists, then scrape mode list on a collection page (the products the page shows), or capture_api on it" : ""}`,
      );
    }

    const sources = job.shopify.collections?.length
      ? job.shopify.collections.map((h) => `${origin}/collections/${encodeURIComponent(h)}/products.json`)
      : [`${origin}/products.json`];
    const done = new Set<unknown>();
    let taken = 0;
    let at = 0;

    for (const src of sources) {
      const listed = new Set<unknown>();
      for (let page = 1; page <= 100 && taken < max && !signal?.aborted; page++) {
        const products = (await get(`${src}?limit=250&page=${page}`))?.products;
        if (!Array.isArray(products) || !products.length) break;
        const before = listed.size;
        for (const p of products) listed.add(p.id);
        if (listed.size === before) break;
        for (const p of products) {
          if (signal?.aborted || taken >= max || done.has(p.id)) continue;
          done.add(p.id);
          let detail: AnyJson | null = null;
          if (job.shopify.detailPass) {
            try {
              detail = await get(`${origin}/products/${encodeURIComponent(p.handle)}.js`);
            } catch (e) {
              if (e instanceof Error && e.message.includes("HTTP 429")) throw e;
            }
          }
          if (signal?.aborted) break;
          const rows = shopifyProductRows(p, detail, job.shopify.inStockOnly);
          if (rows.length) {
            on({ type: "rows", startIdx: at, rows });
            at += rows.length;
            taken += 1;
          }
          on({ type: "progress", done: taken, message: `${done.size} products` });
        }
        if (products.length < 250) break;
      }
    }
    on({ type: "done", status: signal?.aborted ? "cancelled" : "completed" });
  } catch (e) {
    on({
      type: "done",
      status: signal?.aborted ? "cancelled" : "failed",
      ...(signal?.aborted ? {} : { error: e instanceof Error ? e.message : String(e) }),
    });
  }
}
