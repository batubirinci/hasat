import type { Row, TextOptions } from "@hasat/shared";
import { pageMetadata, visibleText } from "./structured";

const HIDDEN = "data-s61-hidden";
const NOISE = "script,style,noscript,template,iframe,svg,canvas,form,button,select";
const NAV = 'nav,header,footer,aside,menu,[role="navigation"],[role="banner"],[role="contentinfo"],[role="complementary"],[aria-hidden="true"]';
const AD = /(?:^|[\s_-])(?:ads?|advert\w*|sponsor\w*|promo\w*|banner|cookie\w*|newsletter|popup|share|social)(?:$|[\s_-])/i;
const HIDDEN_CLASS = /(?:^|\s)(?:sr-only|visually-hidden|screen-reader-text|offscreen|d-none|hidden)(?:\s|$)/i;
// Unicode BiDi overrides, isolates, zero-width steganography & tag characters (Plane 14 U+E0000..U+E007F)
const BIDI_AND_ZERO_WIDTH = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u00AD]|\uDB40[\uDC00-\uDC7F]/g;

export type ExtendedTextOptions = TextOptions & { format?: "plain" | "markdown" };

/** Whether an element is visually hidden via inline or computed CSS (IPI hidden channels). */
function isHiddenByStyle(el: Element, style?: CSSStyleDeclaration | null): boolean {
  if (el.hasAttribute("hidden")) return true;
  if (HIDDEN_CLASS.test(el.getAttribute("class") ?? "")) return true;
  const raw = (el.getAttribute("style") ?? "").toLowerCase();
  if (raw) {
    if (/display\s*:\s*none\b/.test(raw)) return true;
    if (/visibility\s*:\s*(?:hidden|collapse)\b/.test(raw)) return true;
    if (/opacity\s*:\s*0(?:\.0+)?(?:\s*;|\s*$)/.test(raw)) return true;
    if (/(?:left|top|text-indent)\s*:\s*-\d{3,}px/.test(raw)) return true;
    if (/clip-path\s*:\s*inset\(\s*(?:50|100)%/.test(raw)) return true;
    if (/clip\s*:\s*rect\(\s*0(?:px)?\s*,?\s*0(?:px)?\s*,?\s*0(?:px)?\s*,?\s*0(?:px)?\s*\)/.test(raw)) return true;
    if (/font-size\s*:\s*(?:0(?:px|em|rem|pt|%)?|1px)\b/.test(raw)) return true;
    if (/color\s*:\s*transparent\b/.test(raw)) return true;
    const fg = /(?:^|;)\s*color\s*:\s*([^;]+)/.exec(raw)?.[1]?.trim();
    const bg = /background(?:-color)?\s*:\s*([^;]+)/.exec(raw)?.[1]?.trim();
    if (fg && bg && normalizeColor(fg) === normalizeColor(bg)) return true;
    if (fg && /^(?:white|#fff(?:fff)?|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\))$/.test(fg) && !bg) return true;
  }
  if (style) {
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return true;
    if (style.opacity === "0") return true;
    if (style.fontSize === "0px" || style.fontSize === "1px") return true;
    const left = parseFloat(style.left);
    const top = parseFloat(style.top);
    if ((Number.isFinite(left) && left <= -999) || (Number.isFinite(top) && top <= -999)) return true;
  }
  return false;
}

function normalizeColor(c: string): string {
  const s = c.replace(/\s+/g, "").toLowerCase();
  if (s === "white" || s === "#fff" || s === "#ffffff" || s === "rgb(255,255,255)") return "#ffffff";
  if (s === "black" || s === "#000" || s === "#000000" || s === "rgb(0,0,0)") return "#000000";
  return s;
}

/** The element holding the most paragraph text: main / article when present, else the best-scoring container. */
function mainElement(root: Element): Element {
  const main = root.querySelector("main, [role='main']");
  if (main && (main.textContent ?? "").trim().length > 200) return main;
  const articles = [...root.querySelectorAll("article")];
  if (articles.length === 1 && (articles[0].textContent ?? "").trim().length > 200) return articles[0];
  if (articles.length > 1) {
    const parent = articles[0].parentElement;
    if (parent && (parent.textContent ?? "").trim().length > 200) return parent;
  }
  const score = new Map<Element, number>();
  for (const p of root.querySelectorAll("p, pre, blockquote, li")) {
    const n = (p.textContent ?? "").trim().length;
    if (n < 25 || !p.parentElement) continue;
    score.set(p.parentElement, (score.get(p.parentElement) ?? 0) + n);
    const gp = p.parentElement.parentElement;
    if (gp) score.set(gp, (score.get(gp) ?? 0) + n / 2);
  }
  let best: Element = root;
  let top = 0;
  for (const [el, n] of score) if (n > top) [best, top] = [el, n];
  return best;
}

const countWords = (s: string) => s.split(/\s+/).filter(Boolean).length;

function codeLang(el: Element): string {
  const candidates = [
    el.getAttribute("data-lang"),
    el.getAttribute("data-language"),
    el.getAttribute("class"),
    el.parentElement?.getAttribute("data-lang"),
    el.parentElement?.getAttribute("class"),
  ];
  for (const c of candidates) {
    if (!c) continue;
    const m = /(?:^|\s)(?:language|lang)-([a-z0-9_+#.-]+)/i.exec(c);
    if (m) return m[1].toLowerCase();
  }
  return "";
}

function escapeTableCell(s: string): string {
  return s.replace(/\r?\n/g, " ").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function renderTable(table: Element): string {
  const rows: string[][] = [];
  for (const tr of table.querySelectorAll("tr")) {
    if (tr.closest("table") !== table) continue;
    const cells = [...tr.children]
      .filter((c) => c.tagName === "TH" || c.tagName === "TD")
      .map((c) => escapeTableCell(c.textContent ?? ""));
    if (cells.length) rows.push(cells);
  }
  if (!rows.length) return "";
  const cols = Math.max(...rows.map((r) => r.length));
  const pad = (r: string[]) => Array.from({ length: cols }, (_, i) => r[i] ?? "");
  const header = pad(rows[0]);
  const sep = Array.from({ length: cols }, () => "---");
  const body = rows.slice(1).map(pad);
  return [`| ${header.join(" | ")} |`, `| ${sep.join(" | ")} |`, ...body.map((r) => `| ${r.join(" | ")} |`)].join("\n");
}

function renderInline(node: Node, markdown: boolean): string {
  if (node.nodeType === 3) {
    return (node.textContent ?? "").replace(BIDI_AND_ZERO_WIDTH, "").replace(/\s+/g, " ");
  }
  if (node.nodeType !== 1) return "";
  const el = node as Element;
  const tag = el.tagName;
  if (tag === "BR") return "\n";
  if (tag === "IMG") return ""; // never leak img[alt] IPI channel into text body
  if (tag === "CODE") {
    const t = (el.textContent ?? "").replace(BIDI_AND_ZERO_WIDTH, "").trim();
    if (!t) return "";
    return markdown ? `\`${t}\`` : t;
  }
  if (tag === "A") {
    const label = [...el.childNodes].map((c) => renderInline(c, markdown)).join("").trim();
    const href = (el.getAttribute("href") ?? "").trim();
    if (!label) return "";
    if (href && !/^(?:javascript:|vbscript:|data:|#$)/i.test(href) && label !== href) {
      return `[${label}](${href})`;
    }
    return label;
  }
  return [...el.childNodes].map((c) => renderInline(c, markdown)).join("");
}

function renderStructured(root: Element, markdown: boolean): string {
  const blocks: string[] = [];
  const walk = (el: Element): void => {
    for (const child of el.childNodes) {
      if (child.nodeType === 3) {
        const t = (child.textContent ?? "").replace(BIDI_AND_ZERO_WIDTH, "").replace(/\s+/g, " ").trim();
        if (t) blocks.push(t);
        continue;
      }
      if (child.nodeType !== 1) continue;
      const e = child as Element;
      const tag = e.tagName;
      if (tag === "PRE") {
        const codeEl = e.querySelector("code") ?? e;
        const lang = codeLang(codeEl);
        const raw = (codeEl.textContent ?? "").replace(BIDI_AND_ZERO_WIDTH, "").replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "");
        if (raw) blocks.push(`\`\`\`${lang}\n${raw}\n\`\`\``);
        continue;
      }
      if (tag === "TABLE") {
        const tbl = renderTable(e);
        if (tbl) blocks.push(tbl);
        continue;
      }
      if (/^H[1-6]$/.test(tag)) {
        const txt = renderInline(e, markdown).replace(/\s+/g, " ").trim();
        if (txt) {
          const level = Number(tag[1]);
          blocks.push(markdown ? `${"#".repeat(level)} ${txt}` : txt);
        }
        continue;
      }
      if (tag === "P" || tag === "BLOCKQUOTE" || tag === "DT" || tag === "DD") {
        const txt = renderInline(e, markdown).replace(/[ \t]+/g, " ").trim();
        if (txt) blocks.push(tag === "BLOCKQUOTE" && markdown ? `> ${txt}` : txt);
        continue;
      }
      if (tag === "UL" || tag === "OL") {
        let idx = 0;
        for (const li of e.children) {
          if (li.tagName !== "LI") continue;
          idx++;
          const txt = renderInline(li, markdown).replace(/\s+/g, " ").trim();
          if (txt) blocks.push(tag === "OL" ? `${idx}. ${txt}` : `- ${txt}`);
        }
        continue;
      }
      walk(e);
    }
  };
  walk(root);
  return blocks.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * mode "text": the page's main content as structured text/Markdown (with scripts, hidden IPI channels,
 * navigation and ad-like blocks removed), its word count and (includeMetadata) page metadata.
 * Preserves duplicate legitimate lines (no `new Set` line-dropping corruption), fenced code blocks,
 * Markdown tables, and inline links.
 */
export function mainTextPage(doc: Document, o: ExtendedTextOptions): { row: Row; pageWords: number } {
  const root = doc.body ?? doc.documentElement;
  // the clone is detached (no computed style): mark what the live page does not render, clone, then drop the marked nodes from the clone
  const view = doc.defaultView;
  const hidden = [...root.querySelectorAll("*")].filter((e) => {
    if (e.closest(`[${HIDDEN}]`)) return false; // inside an already marked subtree
    const s = view?.getComputedStyle(e);
    if (!isHiddenByStyle(e, s)) return false;
    e.setAttribute(HIDDEN, "");
    return true;
  });
  const body = root.cloneNode(true) as Element;
  hidden.forEach((e) => e.removeAttribute(HIDDEN));
  body.querySelectorAll(`[${HIDDEN}]`).forEach((e) => e.remove());
  body.querySelectorAll(NOISE).forEach((e) => e.remove());
  if (o.removeNavigation) body.querySelectorAll(NAV).forEach((e) => e.remove());
  if (o.removeAds) {
    // an ad-like class on a page wrapper ("social-share-enabled", "has-cookie-banner") must not take the article with it
    const half = (body.textContent ?? "").length / 2;
    for (const e of body.querySelectorAll("[class], [id]"))
      if (AD.test(`${e.getAttribute("class") ?? ""} ${e.id}`) && !e.querySelector("article, main, [role='main']") && (e.textContent ?? "").length <= half) e.remove();
  }
  const main = mainElement(body);
  const pageWords = countWords(visibleText(body).replace(BIDI_AND_ZERO_WIDTH, ""));
  const useMarkdown = o.format === "markdown";
  let text: string;
  if (o.cleanText || useMarkdown) {
    text = renderStructured(main, useMarkdown);
  } else {
    text = visibleText(main).replace(BIDI_AND_ZERO_WIDTH, "");
  }
  const row = { ...(o.includeMetadata ? pageMetadata(doc) : { title: doc.title.trim() }), text, word_count: countWords(text) };
  return { row, pageWords };
}

export const mainText = (doc: Document, o: ExtendedTextOptions): Row => mainTextPage(doc, o).row;
