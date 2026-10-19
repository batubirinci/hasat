import type { SelectorCandidate, SelectorSet } from "@scraper61/shared";

// legacy files are untyped JSON
type Json = Record<string, any>;

const LOAD_MORE: Record<string, "scroll" | "navigate" | "click_button"> = { scroll: "scroll", infinite_scroll: "scroll", navigate: "navigate", click_button: "click_button" };
const ACTIONS = ["json_ld", "page_metadata", "phone"];
const PHASE4 = ["EXTRACT_PAGES_EMAIL", "EXTRACT_PAGES_TEXT", "EXTRACT_PAGES_GOOGLE_MAPS"];

/** A legacy selector: {type: "selector" | "xpath", value} or a bare string (an XPath when it starts with / or (). */
function candidate(s: unknown): SelectorCandidate | null {
  const o: Json | null = typeof s === "string" ? { value: s } : s && typeof s === "object" ? (s as Json) : null;
  const value = typeof o?.value === "string" ? o.value.trim() : "";
  if (!o || !value) return null;
  return { type: o.type === "xpath" || (o.type === undefined && /^[/(]/.test(value)) ? "xpath" : "css", value };
}

function selectorSet(list: unknown, byteSize: unknown): SelectorSet | null {
  const candidates = (Array.isArray(list) ? list : []).map(candidate).filter((c): c is SelectorCandidate => c !== null);
  if (!candidates.length) return null;
  return typeof byteSize === "number" && byteSize > 0 ? { candidates, byteSize } : { candidates };
}

const clamp = (v: unknown, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : undefined);
const defined = (o: Json): Json => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/**
 * Converts an `ultimate-web-scraper/recipe` v1 file (spec §4.2) into input for recipeSchema.
 * Throws one error that lists every part it cannot convert.
 */
export function importLegacy(j: Json): { raw: Json; warnings: string[] } {
  const actions: Json[] = Array.isArray(j.automation?.actions) ? j.automation.actions : [];
  const raw: Json = { name: typeof j.name === "string" && j.name.trim() ? j.name.trim().slice(0, 200) : "Imported recipe", start: {} };
  if (typeof j.id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(j.id)) raw.id = j.id;
  const unsupported: string[] = [];
  const warnings: string[] = [];
  for (const a of actions) {
    const type = String(a?.type);
    if (type === "EXTRACT_LIST") {
      const container = selectorSet(Array.isArray(a.allSelectors) ? a.allSelectors : [a.selector], a.allSelectors?.[0]?.byteSize);
      if (!container) unsupported.push("EXTRACT_LIST without selectors");
      else {
        raw.mode = "list";
        raw.list = { container, fields: "auto" }; // the original detects the fields automatically too
        if (typeof j.context?.url === "string") raw.start = { urls: [j.context.url] };
      }
    } else if (type === "LOAD_MORE") {
      const method = Object.hasOwn(LOAD_MORE, a.method) ? LOAD_MORE[a.method] : undefined;
      const next = selectorSet(a.buttonSelectors, a.expectedByteSize);
      if (!method) unsupported.push(`LOAD_MORE method "${a.method}"`);
      else if (method !== "scroll" && !next) unsupported.push(`LOAD_MORE ${a.method} without buttonSelectors`);
      else {
        const delays = defined({ navigationMs: clamp(a.navigationDelay, 0, 60_000), pageLoadMs: clamp(a.pageLoadDelay, 0, 60_000), contentLoadMs: clamp(a.contentLoadDelay, 0, 60_000) });
        raw.pagination = defined({
          method,
          next: method === "scroll" ? undefined : next,
          maxPages: typeof a.attempts === "number" && a.attempts > 0 ? a.attempts + 1 : undefined, // attempts = extra pages; -1 = unlimited
          delays: Object.keys(delays).length ? delays : undefined,
        });
      }
    } else if (type === "EXTRACT_PAGES") {
      raw.mode = "details";
      const steps: Json[] = [];
      for (const s of Array.isArray(a.steps) ? a.steps : [])
        if (s?.kind === "action" && ACTIONS.includes(s.actionId)) steps.push({ kind: "action", action: s.actionId });
        else unsupported.push(s?.kind === "action" ? `EXTRACT_PAGES action "${s.actionId}"` : "EXTRACT_PAGES element steps (re-pick the fields in the side panel)");
      if (steps.length) raw.details = { steps };
      const c: Json = a.config ?? {};
      raw.options = defined({
        concurrency: clamp(c.maxConcurrentTabs, 1, 10),
        delayMs: clamp(c.delayBetweenRequests, 0, 60_000),
        jitterPct: c.randomizeDelays === false ? 0 : clamp(c.delayRandomizationRange, 0, 100),
        timeoutMs: clamp(c.timeoutPerPage, 1000, 120_000),
      });
      warnings.push("page extractor recipes carry no URLs: pass urls to run_recipe");
    } else unsupported.push(PHASE4.includes(type) ? `${type} (arrives in phase 4)` : type);
  }
  const types = new Set(actions.map((a) => a?.type));
  if (types.has("EXTRACT_LIST") && types.has("EXTRACT_PAGES")) unsupported.push("EXTRACT_LIST together with EXTRACT_PAGES (a list feeding a page extractor: import them as two recipes)");
  if (!raw.mode && !unsupported.length) unsupported.push("no EXTRACT_LIST or EXTRACT_PAGES action");
  if (unsupported.length) throw new Error(`cannot import this recipe — unsupported: ${unsupported.join("; ")}`);
  return { raw, warnings };
}
