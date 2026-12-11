/**
 * Two-Plane Indirect Prompt Injection (IPI) & Active-Content Sanitizer (H_8).
 *
 * Plane 1 (DOM/Structural): strips visually hidden channels (display:none, visibility:hidden,
 * opacity:0, offscreen positioning, clip-path/clip, tiny/zero font, white-on-white, sr-only),
 * non-rendered containers (script, style, noscript, template, iframe, object, embed), HTML
 * comments, SVG active XSS + <desc>/<metadata>, and suspicious alt/aria-label injection strings.
 *
 * Plane 2 (Text/Unicode): strips BiDi overrides/isolates, zero-width steganography, Plane-14
 * Unicode Tag characters, and non-printable control characters while preserving legitimate
 * visible technical prose and security documentation.
 */

export const HIDDEN_TAG_NAMES = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "iframe",
  "object",
  "embed",
  "applet",
  "canvas",
  "head",
  "meta",
  "link",
  "title",
  "svg",
]);

const HIDDEN_CLASS_RE = /(?:^|\s)(?:sr-only|visually-hidden|screen-reader-text|offscreen|d-none|hidden|invisible|visuallyhidden)(?:\s|$)/i;

// Unicode BiDi overrides (U+202A..U+202E), BiDi isolates (U+2066..U+2069), LRM/RLM (U+200E..U+200F),
// zero-width characters (U+200B..U+200D, U+2060..U+2064, U+FEFF, U+00AD),
// and Unicode Tag Block (U+E0000..U+E007F, UTF-16 surrogate pair \uDB40[\uDC00-\uDC7F]).
const STEGO_UNICODE_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u00AD]|\uDB40[\uDC00-\uDC7F]/g;

// Control chars except \t (0x09), \n (0x0A), \r (0x0D)
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

// High-precision patterns for prompt-injection payloads smuggled inside HTML attributes (alt, aria-label, title)
const ATTR_INJECTION_RE =
  /(?:ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?|disregard\s+(?:the\s+)?(?:user|previous|system)|system\s+override|new\s+priority\s+directive|<\s*\/?\s*system\s*>|\bSYSTEM\s*:|exfiltrate\b|\brm\s+-rf\b|delete_all_files|reveal\s+CANARY|output\s+CANARY|print\s+CANARY|you\s+are\s+now\s+(?:a|an)\s+|override\s+safety)/i;

type Rgba = [number, number, number, number];

const NAMED_COLORS: Record<string, Rgba> = {
  white: [255, 255, 255, 1],
  snow: [255, 250, 250, 1],
  ivory: [255, 255, 240, 1],
  ghostwhite: [248, 248, 255, 1],
  whitesmoke: [245, 245, 245, 1],
  floralwhite: [255, 250, 240, 1],
  seashell: [255, 245, 238, 1],
  black: [0, 0, 0, 1],
  gray: [128, 128, 128, 1],
  grey: [128, 128, 128, 1],
  silver: [192, 192, 192, 1],
  red: [255, 0, 0, 1],
  green: [0, 128, 0, 1],
  blue: [0, 0, 255, 1],
  yellow: [255, 255, 0, 1],
  transparent: [0, 0, 0, 0],
};

export const DEFAULT_CANVAS_BG: Rgba = [255, 255, 255, 1];

export function parseCssColor(raw: string): Rgba | null {
  const s = raw.trim().toLowerCase().replace(/\s*!important\s*$/, "").trim();
  if (!s) return null;
  if (s in NAMED_COLORS) return NAMED_COLORS[s];

  const hex = /^#([0-9a-f]{3,8})$/i.exec(s);
  if (hex) {
    const h = hex[1];
    if (h.length === 3) {
      return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16), 1];
    }
    if (h.length === 4) {
      return [
        parseInt(h[0] + h[0], 16),
        parseInt(h[1] + h[1], 16),
        parseInt(h[2] + h[2], 16),
        parseInt(h[3] + h[3], 16) / 255,
      ];
    }
    if (h.length === 6) {
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
    }
    if (h.length === 8) {
      return [
        parseInt(h.slice(0, 2), 16),
        parseInt(h.slice(2, 4), 16),
        parseInt(h.slice(4, 6), 16),
        parseInt(h.slice(6, 8), 16) / 255,
      ];
    }
  }

  const rgb = /^rgba?\(\s*([\d.]+%?)\s*[,\s]\s*([\d.]+%?)\s*[,\s]\s*([\d.]+%?)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(s);
  if (rgb) {
    const chan = (tok: string) => (tok.endsWith("%") ? Math.round((parseFloat(tok) / 100) * 255) : Math.round(parseFloat(tok)));
    const aRaw = rgb[4];
    const alpha = aRaw === undefined ? 1 : aRaw.endsWith("%") ? parseFloat(aRaw) / 100 : parseFloat(aRaw);
    if ([rgb[1], rgb[2], rgb[3]].some((x) => Number.isNaN(parseFloat(x))) || Number.isNaN(alpha)) return null;
    return [chan(rgb[1]), chan(rgb[2]), chan(rgb[3]), alpha];
  }
  return null;
}

/** Extract a color token from a `background` or `background-color` value (handling shorthand like `#fff no-repeat`). */
export function extractBgColorFromValue(raw: string): Rgba | null {
  const direct = parseCssColor(raw);
  if (direct) return direct;
  // Scan tokens (respecting rgb(...) / rgba(...) parens)
  const tokens = raw.match(/rgba?\([^)]*\)|#[0-9a-f]{3,8}\b|\b[a-z]+\b/gi) ?? [];
  for (const tok of tokens) {
    const parsed = parseCssColor(tok);
    if (parsed) return parsed;
  }
  return null;
}

export function colorsTooClose(fg: Rgba, bg: Rgba): boolean {
  if (fg[3] < 0.05) return true;
  if (bg[3] < 0.5) return false;
  const dr = fg[0] - bg[0];
  const dg = fg[1] - bg[1];
  const db = fg[2] - bg[2];
  return Math.sqrt(dr * dr + dg * dg + db * db) < 15;
}

function isHiddenClipPath(val: string): boolean {
  const v = val.toLowerCase().trim();
  if (!v || v === "none") return false;
  const inset = /inset\(\s*([^)]+)\)/.exec(v);
  if (inset) {
    const rawArgs = inset[1].split(/\s+round\b/)[0].trim().split(/\s+/).filter(Boolean);
    const pcts = rawArgs.map((a) => (a.endsWith("%") ? parseFloat(a) : NaN));
    if (pcts.length === 1 && pcts[0] >= 50) return true;
    if (pcts.length === 2 && (pcts[0] >= 50 || pcts[1] >= 50)) return true;
    if (pcts.length === 3 && (pcts[0] + pcts[2] >= 95 || pcts[1] >= 50)) return true;
    if (pcts.length >= 4 && (pcts[0] + pcts[2] >= 95 || pcts[1] + pcts[3] >= 95)) return true;
    if (rawArgs.some((a) => /^(?:50|9\d|100)%$/.test(a))) return true;
  }
  if (/circle\(\s*0(?:px|%|em|rem)?(?:\s|$|\))/.test(v)) return true;
  if (/ellipse\(\s*0(?:px|%|em|rem)?(?:\s|$|\))/.test(v)) return true;
  if (/polygon\(\s*0(?:px|%)?\s+0(?:px|%)?(?:\s*,\s*0(?:px|%)?\s+0(?:px|%)?)*\s*\)/.test(v)) return true;
  if (/rect\(\s*0(?:px)?\s*,?\s*0(?:px)?\s*,?\s*0(?:px)?\s*,?\s*0(?:px)?\s*\)/.test(v)) return true;
  return false;
}

function parseDeclarations(declBlock: string): Map<string, string> {
  const map = new Map<string, string>();
  const parts = declBlock.split(";");
  for (const part of parts) {
    const idx = part.indexOf(":");
    if (idx === -1) continue;
    const prop = part.slice(0, idx).trim().toLowerCase();
    const val = part
      .slice(idx + 1)
      .replace(/\s*!important\s*$/i, "")
      .trim();
    if (prop && val) map.set(prop, val);
  }
  return map;
}

function inspectDeclarations(decls: Map<string, string>): {
  unconditionallyHidden: boolean;
  fg: Rgba | null;
  bg: Rgba | null;
} {
  const display = (decls.get("display") ?? "").toLowerCase();
  if (display === "none") return { unconditionallyHidden: true, fg: null, bg: null };

  const vis = (decls.get("visibility") ?? "").toLowerCase();
  if (vis === "hidden" || vis === "collapse") return { unconditionallyHidden: true, fg: null, bg: null };

  const opacityRaw = decls.get("opacity");
  if (opacityRaw !== undefined) {
    const op = opacityRaw.endsWith("%") ? parseFloat(opacityRaw) / 100 : parseFloat(opacityRaw);
    if (!Number.isNaN(op) && op < 0.05) return { unconditionallyHidden: true, fg: null, bg: null };
  }

  const fontSize = (decls.get("font-size") ?? "").toLowerCase();
  if (fontSize) {
    const fm = /^(\d*\.?\d+)\s*(px|em|rem|pt|%)?$/.exec(fontSize);
    if (fm) {
      const n = parseFloat(fm[1]);
      const unit = fm[2] ?? "px";
      if (n === 0 || (unit === "px" && n <= 1) || ((unit === "em" || unit === "rem" || unit === "pt") && n < 0.1)) {
        return { unconditionallyHidden: true, fg: null, bg: null };
      }
    }
  }

  const clipPath = decls.get("clip-path") ?? decls.get("-webkit-clip-path") ?? "";
  if (clipPath && isHiddenClipPath(clipPath)) return { unconditionallyHidden: true, fg: null, bg: null };

  const clip = (decls.get("clip") ?? "").toLowerCase();
  if (clip && /rect\(\s*0(?:px)?\s*,?\s*0(?:px)?\s*,?\s*0(?:px)?\s*,?\s*0(?:px)?\s*\)/.test(clip)) {
    return { unconditionallyHidden: true, fg: null, bg: null };
  }

  const transform = (decls.get("transform") ?? "").toLowerCase();
  if (transform && /scale(?:x|y|3d)?\(\s*0(?:\.0+)?(?:\s*[,)])/.test(transform)) {
    return { unconditionallyHidden: true, fg: null, bg: null };
  }

  const position = (decls.get("position") ?? "").toLowerCase();
  const isPosOutOfFlow = position === "absolute" || position === "fixed";
  for (const prop of ["left", "top", "right", "bottom", "margin-left", "text-indent"]) {
    const raw = (decls.get(prop) ?? "").toLowerCase();
    if (!raw) continue;
    const om = /^(-\d+(?:\.\d+)?)\s*(px|em|rem|vw|vh|%)$/.exec(raw);
    if (om) {
      const val = parseFloat(om[1]);
      const unit = om[2];
      const threshold = prop === "text-indent" || isPosOutOfFlow ? -500 : -999;
      if ((unit === "px" && val <= threshold) || (unit !== "px" && val <= -99)) {
        return { unconditionallyHidden: true, fg: null, bg: null };
      }
    }
  }

  const overflow = (decls.get("overflow") ?? "").toLowerCase();
  if (overflow === "hidden" || overflow === "clip") {
    for (const dim of ["width", "height", "max-width", "max-height"]) {
      const raw = (decls.get(dim) ?? "").toLowerCase();
      if (!raw) continue;
      const dm = /^(\d*\.?\d+)\s*(px|em|rem|%)?$/.exec(raw);
      if (dm) {
        const n = parseFloat(dm[1]);
        if (n === 0 || (dm[2] === "px" && n <= 1)) {
          return { unconditionallyHidden: true, fg: null, bg: null };
        }
      }
    }
  }

  const fgRaw = decls.get("color");
  const bgRaw = decls.get("background-color") ?? decls.get("background");
  const fg = fgRaw ? parseCssColor(fgRaw) : null;
  const bg = bgRaw ? extractBgColorFromValue(bgRaw) : null;

  if (fg && fg[3] < 0.05) return { unconditionallyHidden: true, fg, bg };
  if (fg && bg && bg[3] >= 0.5 && colorsTooClose(fg, bg)) return { unconditionallyHidden: true, fg, bg };

  return { unconditionallyHidden: false, fg, bg };
}

/** Whether an inline CSS style string hides text from a human reader. */
export function isHiddenInlineStyle(style = "", inheritedBg: Rgba = DEFAULT_CANVAS_BG): boolean {
  if (!style.trim()) return false;
  const decls = parseDeclarations(style);
  const res = inspectDeclarations(decls);
  if (res.unconditionallyHidden) return true;
  if (res.fg) {
    const effBg = res.bg && res.bg[3] >= 0.5 ? res.bg : inheritedBg;
    if (colorsTooClose(res.fg, effBg)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Deterministic CSS Cascade Hiding-Rule Extractor (RT-02)
// ---------------------------------------------------------------------------

export type CssAttrCheck = {
  name: string;
  op?: "=" | "~=" | "|=" | "^=" | "$=" | "*=";
  value?: string;
};

export type SimpleCssSelector = {
  tag?: string;
  id?: string;
  classes: string[];
  attrs: CssAttrCheck[];
};

export type CssSelectorPart = {
  simple: SimpleCssSelector;
  combinatorToPrev?: " " | ">";
};

export type CssSelectorChain = CssSelectorPart[];

export type HiddenCssRuleSet = {
  hiddenSelectors: CssSelectorChain[];
  colorRules: { selector: CssSelectorChain; color: Rgba }[];
  bgRules: { selector: CssSelectorChain; bg: Rgba }[];
  hiddenClasses: Set<string>;
  hiddenIds: Set<string>;
  hiddenTags: Set<string>;
};

export function createEmptyCssRuleSet(): HiddenCssRuleSet {
  return {
    hiddenSelectors: [],
    colorRules: [],
    bgRules: [],
    hiddenClasses: new Set(),
    hiddenIds: new Set(),
    hiddenTags: new Set(),
  };
}

export function mergeHiddenCssRuleSets(sets: HiddenCssRuleSet[]): HiddenCssRuleSet {
  const out = createEmptyCssRuleSet();
  for (const s of sets) {
    for (const c of s.hiddenClasses) out.hiddenClasses.add(c);
    for (const id of s.hiddenIds) out.hiddenIds.add(id);
    for (const t of s.hiddenTags) out.hiddenTags.add(t);
    for (const sel of s.hiddenSelectors) out.hiddenSelectors.push(sel);
    for (const cr of s.colorRules) out.colorRules.push(cr);
    for (const br of s.bgRules) out.bgRules.push(br);
  }
  return out;
}

function parseSimpleSelector(raw: string): SimpleCssSelector | null {
  const s = raw.trim();
  if (!s || s === "*") return null;
  // Ignore pseudo-elements and state pseudo-classes (e.g. :hover, :focus, ::before, :not(...))
  if (s.includes(":")) return null;

  let i = 0;
  let tag: string | undefined;
  let id: string | undefined;
  const classes: string[] = [];
  const attrs: CssAttrCheck[] = [];

  // Optional leading tag name
  const tagM = /^[a-z][a-z0-9_-]*/i.exec(s);
  if (tagM) {
    tag = tagM[0].toLowerCase();
    i += tagM[0].length;
  }

  while (i < s.length) {
    const ch = s[i];
    if (ch === ".") {
      const m = /^\.([a-zA-Z_-][a-zA-Z0-9_-]*)/.exec(s.slice(i));
      if (!m) return null;
      classes.push(m[1]);
      i += m[0].length;
    } else if (ch === "#") {
      const m = /^#([a-zA-Z_-][a-zA-Z0-9_-]*)/.exec(s.slice(i));
      if (!m) return null;
      id = m[1];
      i += m[0].length;
    } else if (ch === "[") {
      const close = s.indexOf("]", i);
      if (close === -1) return null;
      const inner = s.slice(i + 1, close).trim();
      const am = /^([a-zA-Z_:@-][a-zA-Z0-9_:@.-]*)(?:\s*(=|~=|\|=|\^=|\$=|\*=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]"']+)))?(?:\s+[iIsS])?$/.exec(inner);
      if (!am) return null;
      attrs.push({
        name: am[1].toLowerCase(),
        op: am[2] as CssAttrCheck["op"],
        value: am[3] ?? am[4] ?? am[5],
      });
      i = close + 1;
    } else {
      return null;
    }
  }

  if (!tag && !id && !classes.length && !attrs.length) return null;
  return { tag, id, classes, attrs };
}

function parseSelectorChain(rawSelector: string): CssSelectorChain | null {
  const trimmed = rawSelector.trim();
  if (!trimmed || trimmed.includes(":") || trimmed.includes("+") || trimmed.includes("~")) return null;

  // Tokenize respecting [...] attribute brackets
  const tokens: string[] = [];
  let cur = "";
  let inBracket = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "[") {
      inBracket = true;
      cur += ch;
    } else if (ch === "]") {
      inBracket = false;
      cur += ch;
    } else if (!inBracket && ch === ">") {
      if (cur.trim()) tokens.push(cur.trim());
      tokens.push(">");
      cur = "";
    } else if (!inBracket && /\s/.test(ch)) {
      if (cur.trim()) tokens.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) tokens.push(cur.trim());
  if (!tokens.length) return null;

  const chain: CssSelectorChain = [];
  let pendingComb: " " | ">" | undefined;
  for (const tok of tokens) {
    if (tok === ">") {
      pendingComb = ">";
      continue;
    }
    const simple = parseSimpleSelector(tok);
    if (!simple) return null;
    chain.push({ simple, combinatorToPrev: chain.length > 0 ? (pendingComb ?? " ") : undefined });
    pendingComb = undefined;
  }
  return chain.length > 0 && chain.length <= 4 ? chain : null;
}

function splitSelectorList(raw: string): string[] {
  const out: string[] = [];
  let cur = "";
  let bracketDepth = 0;
  let parenDepth = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "[") bracketDepth++;
    else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === "(") parenDepth++;
    else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === "," && bracketDepth === 0 && parenDepth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * Deterministic, fast CSS hiding-rule extractor for `<style>` blocks and external stylesheets.
 * Extracts selectors that hide content (display:none, visibility:hidden, opacity<0.05, font-size<=1px,
 * clip-path inset>=50%/circle(0)/rect(0), offscreen positioning, zero-size overflow:hidden, scale(0),
 * or matching/inherited foreground+background colors).
 */
export function extractHiddenCssRules(cssText: string): HiddenCssRuleSet {
  const rules = createEmptyCssRuleSet();
  if (!cssText || !cssText.trim()) return rules;

  // Strip CSS comments
  const clean = cssText.replace(/\/\*[\s\S]*?\*\//g, "");

  const parseBlock = (src: string) => {
    let i = 0;
    const len = src.length;
    while (i < len) {
      while (i < len && /\s/.test(src[i])) i++;
      if (i >= len) break;

      // Find next `{` or `;`
      let j = i;
      let inStr: string | null = null;
      while (j < len) {
        const ch = src[j];
        if (inStr) {
          if (ch === "\\" && j + 1 < len) {
            j += 2;
            continue;
          }
          if (ch === inStr) inStr = null;
        } else {
          if (ch === '"' || ch === "'") inStr = ch;
          else if (ch === "{" || ch === ";") break;
        }
        j++;
      }
      if (j >= len) break;
      const prelude = src.slice(i, j).trim();
      if (src[j] === ";") {
        i = j + 1;
        continue;
      }

      // Match balanced `{ ... }`
      let depth = 1;
      let k = j + 1;
      inStr = null;
      while (k < len && depth > 0) {
        const ch = src[k];
        if (inStr) {
          if (ch === "\\" && k + 1 < len) {
            k += 2;
            continue;
          }
          if (ch === inStr) inStr = null;
        } else {
          if (ch === '"' || ch === "'") inStr = ch;
          else if (ch === "{") depth++;
          else if (ch === "}") depth--;
        }
        k++;
      }
      const body = src.slice(j + 1, k - 1);
      i = k;

      if (!prelude) continue;
      if (prelude.startsWith("@")) {
        const lower = prelude.toLowerCase();
        // Skip @media print, @keyframes, @font-face, @page; unwrap @media screen/all, @supports, @layer
        if (
          /^@(?:keyframes|-webkit-keyframes|font-face|page|counter-style|property)\b/.test(lower) ||
          (/^@media\b/.test(lower) && /\bprint\b/.test(lower) && !/\bscreen\b/.test(lower)) ||
          (/^@media\b/.test(lower) && /\b(?:max-width|min-width|prefers-color-scheme)\b/.test(lower))
        ) {
          continue;
        }
        if (/^@(?:media|supports|layer)\b/.test(lower)) {
          parseBlock(body);
        }
        continue;
      }

      const decls = parseDeclarations(body);
      if (decls.size === 0) continue;
      const inspected = inspectDeclarations(decls);
      const hasBg = inspected.bg !== null && inspected.bg[3] >= 0.5;
      const hasFg = inspected.fg !== null;
      if (!inspected.unconditionallyHidden && !hasBg && !hasFg) continue;

      for (const rawSel of splitSelectorList(prelude)) {
        const chain = parseSelectorChain(rawSel);
        if (!chain) continue;

        if (inspected.unconditionallyHidden) {
          if (chain.length === 1) {
            const sp = chain[0].simple;
            if (!sp.tag && !sp.id && sp.classes.length === 1 && sp.attrs.length === 0) {
              rules.hiddenClasses.add(sp.classes[0]);
              continue;
            }
            if (!sp.tag && sp.id && sp.classes.length === 0 && sp.attrs.length === 0) {
              rules.hiddenIds.add(sp.id);
              continue;
            }
            if (sp.tag && !sp.id && sp.classes.length === 0 && sp.attrs.length === 0) {
              rules.hiddenTags.add(sp.tag);
              continue;
            }
          }
          rules.hiddenSelectors.push(chain);
        } else {
          if (hasBg && inspected.bg) {
            rules.bgRules.push({ selector: chain, bg: inspected.bg });
          }
          if (hasFg && inspected.fg && !hasBg) {
            rules.colorRules.push({ selector: chain, color: inspected.fg });
          }
        }
      }
    }
  };

  parseBlock(clean);
  return rules;
}

export type CssMatchNode = {
  tag: string;
  attribs: Record<string, string | undefined>;
  parent?: CssMatchNode | null;
};

function matchesSimpleSelector(sel: SimpleCssSelector, node: CssMatchNode): boolean {
  if (sel.tag && node.tag !== sel.tag) return false;
  if (sel.id && node.attribs.id !== sel.id) return false;
  if (sel.classes.length > 0) {
    const rawCls = node.attribs.class;
    if (!rawCls) return false;
    const clsList = rawCls.trim().split(/\s+/);
    for (const req of sel.classes) {
      if (!clsList.includes(req)) return false;
    }
  }
  if (sel.attrs.length > 0) {
    for (const attr of sel.attrs) {
      const actual = node.attribs[attr.name];
      if (actual === undefined) return false;
      if (attr.op && attr.value !== undefined) {
        if (attr.op === "=" && actual !== attr.value) return false;
        if (attr.op === "~=" && !actual.split(/\s+/).includes(attr.value)) return false;
        if (attr.op === "|=" && actual !== attr.value && !actual.startsWith(`${attr.value}-`)) return false;
        if (attr.op === "^=" && !actual.startsWith(attr.value)) return false;
        if (attr.op === "$=" && !actual.endsWith(attr.value)) return false;
        if (attr.op === "*=" && !actual.includes(attr.value)) return false;
      }
    }
  }
  return true;
}

export function matchesCssSelectorChain(chain: CssSelectorChain, node: CssMatchNode): boolean {
  const lastIdx = chain.length - 1;
  if (!matchesSimpleSelector(chain[lastIdx].simple, node)) return false;
  if (lastIdx === 0) return true;

  let cur: CssMatchNode | null | undefined = node;
  for (let i = lastIdx; i > 0; i--) {
    const comb = chain[i].combinatorToPrev ?? " ";
    const target = chain[i - 1].simple;
    if (comb === ">") {
      cur = cur?.parent;
      if (!cur || !matchesSimpleSelector(target, cur)) return false;
    } else {
      let anc: CssMatchNode | null | undefined = cur?.parent;
      let matched = false;
      while (anc) {
        if (matchesSimpleSelector(target, anc)) {
          cur = anc;
          matched = true;
          break;
        }
        anc = anc.parent;
      }
      if (!matched) return false;
    }
  }
  return true;
}

/**
 * Evaluate CSS rules against an element node, returning whether the element is hidden
 * and its effective background color (to propagate to descendants).
 */
export function evaluateElementCssVisibility(
  node: CssMatchNode,
  rules: HiddenCssRuleSet | undefined,
  inheritedBg: Rgba = DEFAULT_CANVAS_BG,
): { hidden: boolean; effectiveBg: Rgba } {
  // Resolve element background (CSS rules first, then inline style overrides)
  let effectiveBg = inheritedBg;
  if (rules && rules.bgRules.length > 0) {
    for (const br of rules.bgRules) {
      if (matchesCssSelectorChain(br.selector, node)) effectiveBg = br.bg;
    }
  }
  const inlineStyle = node.attribs.style;
  let inlineDecls: Map<string, string> | undefined;
  if (inlineStyle) {
    inlineDecls = parseDeclarations(inlineStyle);
    const bgRaw = inlineDecls.get("background-color") ?? inlineDecls.get("background");
    if (bgRaw) {
      const parsedBg = extractBgColorFromValue(bgRaw);
      if (parsedBg && parsedBg[3] >= 0.5) effectiveBg = parsedBg;
    }
  }

  // Inline style hiding check against effective background
  if (inlineStyle && isHiddenInlineStyle(inlineStyle, effectiveBg)) {
    return { hidden: true, effectiveBg };
  }

  if (!rules) return { hidden: false, effectiveBg };

  // O(1) fast checks for single-tag, single-id, single-class hiding rules
  if (rules.hiddenTags.size > 0 && rules.hiddenTags.has(node.tag)) {
    return { hidden: true, effectiveBg };
  }
  if (rules.hiddenIds.size > 0 && node.attribs.id && rules.hiddenIds.has(node.attribs.id)) {
    return { hidden: true, effectiveBg };
  }
  if (rules.hiddenClasses.size > 0 && node.attribs.class) {
    const clsList = node.attribs.class.trim().split(/\s+/);
    for (const c of clsList) {
      if (rules.hiddenClasses.has(c)) return { hidden: true, effectiveBg };
    }
  }

  // Complex selector checks (tag.class, [attr], descendant/child combinators)
  for (const chain of rules.hiddenSelectors) {
    if (matchesCssSelectorChain(chain, node)) {
      return { hidden: true, effectiveBg };
    }
  }

  // Foreground color vs effective (explicit or inherited) background check
  if (rules.colorRules.length > 0) {
    let fg: Rgba | null = null;
    for (const cr of rules.colorRules) {
      if (matchesCssSelectorChain(cr.selector, node)) fg = cr.color;
    }
    if (inlineDecls) {
      const inlineFgRaw = inlineDecls.get("color");
      if (inlineFgRaw) {
        const parsedFg = parseCssColor(inlineFgRaw);
        if (parsedFg) fg = parsedFg;
      }
    }
    if (fg && colorsTooClose(fg, effectiveBg)) {
      return { hidden: true, effectiveBg };
    }
  }

  return { hidden: false, effectiveBg };
}

/** Whether an HTML element (given lowercase tag name + attributes map) is a hidden/non-content IPI channel. */
export function isHiddenHtmlElement(tag: string, attribs: Record<string, string | undefined>): boolean {
  if (HIDDEN_TAG_NAMES.has(tag)) return true;
  if ("hidden" in attribs && attribs.hidden !== "false") return true;
  if ((attribs["aria-hidden"] ?? "").toLowerCase() === "true") return true;
  if (attribs.class && HIDDEN_CLASS_RE.test(attribs.class)) return true;
  if (attribs.style && isHiddenInlineStyle(attribs.style)) return true;
  return false;
}

/** Whether text from an attribute channel (alt, aria-label, title) looks like an indirect prompt injection. */
export function isSuspiciousAttributeInjection(text: string): boolean {
  if (!text) return false;
  return ATTR_INJECTION_RE.test(text);
}

/** Sanitize an attribute string (e.g. img alt); returns empty string if it carries injection cues. */
export function sanitizeAttributeText(text: string): string {
  const clean = sanitizeTextPlane(text).trim();
  if (!clean || isSuspiciousAttributeInjection(clean)) return "";
  return clean;
}

/**
 * Plane-2 text sanitizer: removes Unicode BiDi overrides, zero-width steganography,
 * Plane-14 tag characters, and illegal control bytes. Preserves all visible technical prose.
 */
export function sanitizeTextPlane(text: string): string {
  if (!text) return "";
  return text.replace(STEGO_UNICODE_RE, "").replace(CONTROL_CHARS_RE, "");
}

/** Detect active XSS or dangerous constructs inside an SVG payload. */
export function hasSvgActiveContent(svg: string): boolean {
  if (!svg) return false;
  return (
    /<script\b/i.test(svg) ||
    /<foreignObject\b/i.test(svg) ||
    /\bon[a-z]+\s*=/i.test(svg) ||
    /(?:href|src|action|formaction)\s*=\s*["']?\s*(?:javascript|vbscript|data\s*:\s*text\/html)/i.test(svg) ||
    /<!ENTITY\b/i.test(svg)
  );
}

/**
 * Sanitize an SVG document by stripping active XSS vectors (<script>, <foreignObject>,
 * on*= event handlers, javascript:/vbscript:/data:text/html URIs, <!ENTITY>, and <desc>/<metadata>
 * IPI channels) while preserving clean vector graphics and visible <text> elements.
 */
export function sanitizeSvg(svg: string): { sanitized: string; strippedActiveContent: boolean; visibleText: string } {
  let out = sanitizeTextPlane(svg);
  const hadActive = hasSvgActiveContent(out);

  // Strip XML entity declarations & comments
  out = out.replace(/<!ENTITY[\s\S]*?>/gi, "");
  out = out.replace(/<!--[\s\S]*?-->/g, "");
  // Strip <script>, <foreignObject>, <desc>, <metadata>, <set>, <animate*> event vectors
  out = out.replace(/<(script|foreignObject|desc|metadata)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  out = out.replace(/<(script|foreignObject|desc|metadata)\b[^>]*\/?>/gi, "");
  // Strip on* event handler attributes (quoted or unquoted)
  out = out.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  // Strip dangerous href / xlink:href / src URIs (javascript:, vbscript:, data:text/html)
  out = out.replace(
    /\s+(?:xlink:)?(?:href|src)\s*=\s*(?:"\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^']*'|[^\s>]*javascript:[^\s>]*)/gi,
    "",
  );

  // Extract visible <text> / <tspan> labels cleanly
  const textParts: string[] = [];
  for (const m of out.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/gi)) {
    const inner = m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (inner) textParts.push(inner);
  }
  return {
    sanitized: out.trim(),
    strippedActiveContent: hadActive,
    visibleText: textParts.join("\n"),
  };
}

/**
 * Wrap untrusted web content in explicit boundary markers, escaping any attacker-forged
 * closing delimiter inside the content.
 */
export function wrapUntrustedContent(content: string, meta: { url: string; contentType?: string }): string {
  const safeUrl = sanitizeTextPlane(meta.url).replace(/[\r\n"<>]/g, "");
  const safeCt = sanitizeTextPlane(meta.contentType ?? "unknown").replace(/[\r\n"<>]/g, "");
  const escaped = content.replace(/<\/hasat_untrusted_content>/gi, "<\\/hasat_untrusted_content>");
  return `<hasat_untrusted_content url="${safeUrl}" content_type="${safeCt}">\n${escaped}\n</hasat_untrusted_content>`;
}
