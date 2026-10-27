import { z } from "zod";
import { BLOCKER_CATEGORIES, parseFilter, parsePath, SOCIAL_PLATFORMS, type BlockerCategory } from "@hasat/shared";
import { parseWhere } from "./view";

const browser = z.enum(["auto", "chrome", "headless"]).optional().describe("\"chrome\" = the user's Chrome (logged-in sessions), \"headless\" =");
/** A column name an agent gives: never one of Hasat's own columns (_status, _reason, _next, _url…), which a field could fake. */
const columnName = z
  .string()
  .min(1)
  .regex(/^[^_]/, "a column name may not start with _ (those are Hasat's own columns: _status, _reason, _next, _url…) — name it without the _");
export const field = z.object({ name: columnName, css: z.string().min(1), attr: z.string().min(1).optional().describe('"text" (default), "href", "src" or any attribute') });
/** A detect_lists candidate's use as it is: {item, candidate}. */
export const listUse = z.object({ item: z.string().min(1), candidate: z.number().int().min(0) }).strict();
/** item and candidate, or a candidate's use pasted in their place: a use that disagrees with them is an error, never a silent candidate 0. */
export function listPick(a: { item?: string; candidate?: number; use?: { item: string; candidate: number } }): { item?: string; candidate?: number } {
  const u = a.use;
  if (!u) return { item: a.item, candidate: a.candidate };
  const said = `use {item: ${u.item}, candidate: ${u.candidate}}`;
  if (a.item !== undefined && a.item !== u.item) throw new Error(`${said} and item ${a.item} disagree — pass the use alone, or item and candidate`);
  if (a.candidate !== undefined && a.candidate !== u.candidate) throw new Error(`${said} and candidate ${a.candidate} disagree — pass the use alone, or item and candidate`);
  return { item: u.item, candidate: u.candidate };
}
/** A fields_rare / fields_rare_later entry as reported ({name, css, attr?, items, of?}): items and of are accepted so the entry goes in whole, and ignored. */
export const fieldAdd = field.extend({
  items: z.number().int().optional().describe("as reported by fields_rare; ignored"),
  of: z.number().int().optional().describe("as reported by fields_rare_later; ignored"),
});

// the extension opens these in the user's browser: never file:, chrome:, javascript:, extension pages…
export const httpUrl = z
  .string()
  .url()
  .refine((u) => /^https?:$/.test(new URL(u).protocol), "must be an http(s) URL");

const waitSeconds = z.number().int().min(0).max(240).optional().describe("how long to wait before returning (default 25, max 240); the run");
const maxCellChars = z
  .number()
  .int()
  .min(0)
  .optional()
  .describe("cut string cells longer than this to …(+N), N = the characters left out");
const maxResponseChars = z
  .number()
  .int()
  .min(0)
  .refine((n) => n === 0 || n >= 2000, "max_response_chars is 0 (no cap) or at least 2000")
  .default(24_000)
  .describe("cap of this answer in characters — 0 (no cap but the 1 MB page) or ≥",
  );
const previewRows = z.number().int().min(0).max(100).default(10).describe("rows shown in this answer; the run has all of them (get_run pages them,");
const respectRobots = z
  .boolean()
  .optional()
  .describe("follow robots.txt (default true): a disallowed page is not opened — its");
const robotsReason = z
  .string()
  .trim()
  .min(3)
  .max(300)
  .optional()
  .describe("with respect_robots false: why, in a few words — the user's permission");
const timeoutSeconds = z
  .number()
  .int()
  .min(5)
  .max(120)
  .optional()
  .describe("how long one page may take to load, in seconds (5–120, default 30;");
const recipeId = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/, "a recipe id from list_recipes");
const useSession = z
  .boolean()
  .optional()
  .describe("headless runs: borrow the user's logged-in session for this site from");

const isRegex = (s: string) => {
  try {
    new RegExp(s);
    return true;
  } catch {
    return false;
  }
};
/** A refinement that runs a parser and reports its message (a bad JSONPath or filter says how to write it). */
const parses = (parse: (s: string) => unknown) => (s: string, ctx: z.RefinementCtx) => {
  try {
    parse(s);
  } catch (e) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: e instanceof Error ? e.message : String(e) });
  }
};
export const jsonPath = z.string().min(1).max(500).superRefine(parses(parsePath));
export const pathFields = z
  .array(z.object({ name: columnName.max(100), path: jsonPath }).strict())
  .min(1)
  .max(100)
  .describe("pick columns by JSONPath instead of every field, typed: [{name:");
export const itemFilter = z
  .string()
  .min(1)
  .max(1000)
  .superRefine(parses(parseFilter))
  .describe("keep only the items that pass, e.g. \"$.model_type == 'llm' &&");
const column = z.string().min(1).max(200);
/** A view of a run's rows (get_run, scrape, run_recipe answers; export_run's file): the run itself is never changed. */
const viewShape = {
  where: z
    .string()
    .min(1)
    .max(1000)
    .superRefine(parses(parseWhere))
    .optional()
    .describe("keep only the rows that pass, over the run's columns: \"rating > 6.5 &&",
    ),
  columns: z.array(column).min(1).max(1000).optional().describe("only these columns, in this order (_ columns too, by name; a name given"),
  sort: z
    .array(z.object({ by: column, desc: z.boolean().optional() }).strict())
    .min(1)
    .max(5)
    .optional()
    .describe("order the rows, e.g. [{by: \"rating\", desc: true}]: plain numerals"),
};
export const aggregateSpec = z
  .object({
    by: column.describe("the column whose value makes a group, e.g. a fan-out's template column"),
    last: column.optional().describe("count only the group's rows with the greatest value here: the last day"),
    columns: z
      .array(
        z
          .object({
            name: column,
            of: column.describe("a number column, or a JSON map / array cell ({\"<id>\": 81.5, …}: its"),
            fn: z.enum(["min", "max", "median", "count"]),
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict()
  .describe("after the run: one row per value of by — the columns with one value",
  );
const joinOn = z
  .record(column, column)
  .refine((o) => Object.keys(o).length >= 1 && Object.keys(o).length <= 3, 'on maps 1–3 columns of this run to the other run\'s, e.g. {permaslug: "permaslug"}')
  .describe("this run's column → the other run's column; values compared as text");
/** The join options of scrape and recipes alike (they name the other run differently). */
export const joinOptions = {
  on: joinOn,
  columns: z.array(column).min(1).max(100).optional().describe("the other run's columns to add (default: all but its key and _ columns)"),
  prefix: z.string().min(1).max(50).optional().describe("put before the added columns' names; a column this run already has is"),
  pick: z
    .union([z.object({ max: column }).strict(), z.object({ min: column }).strict()])
    .optional()
    .describe("a repeated key in the other run: use the row whose column holds the"),
};
export const domain = z.string().regex(/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i, "a domain like example.com");
// the columns a contacts row always has (extension core/contacts.ts contactsRow): a custom pattern must not overwrite them
const CONTACTS_COLUMNS = new Set<string>(["emails", "pages_scanned", ...SOCIAL_PLATFORMS]);
const MAX_PATTERN_NAME = 31;

/**
 * A custom pattern named like a built-in column gets "_custom" after its name, so it never overwrites that column: a recipe saved before
 * bluesky and mastodon became platforms may carry such a name (stored recipes are not re-validated), and an agent may pick one. Not
 * refused in contactsOptions: the MCP SDK checks that shape before the daemon sees the call. Names end up unique (the extension writes
 * one column per name: a second pattern of a name would replace the first's links): the names written first keep theirs, a taken one
 * gets _2, _3… renamed = what changed and why, as a warning.
 */
export function renameReservedPatterns<C extends object>(contacts: C): { contacts: C; renamed: string[] } {
  const list = (contacts as { customPatterns?: unknown }).customPatterns;
  if (!Array.isArray(list)) return { contacts, renamed: [] };
  const nameOf = (p: unknown) => (p as { name?: unknown } | null)?.name;
  const taken = new Set<string>(CONTACTS_COLUMNS);
  const kept = list.map((p) => {
    const n = nameOf(p);
    if (typeof n !== "string" || taken.has(n)) return false;
    taken.add(n);
    return true;
  });
  /** base, or base_2, base_3… — the first that is free, now taken; base is cut so the name stays a column name (31 characters at most). */
  const free = (base: string) => {
    const fit = (suffix = "") => base.slice(0, MAX_PATTERN_NAME - suffix.length) + suffix;
    let n = fit();
    for (let k = 2; taken.has(n); k++) n = fit(`_${k}`);
    taken.add(n);
    return n;
  };
  const renamed: string[] = [];
  const customPatterns = list.map((p, i) => {
    const n = nameOf(p);
    if (kept[i] || typeof n !== "string") return p;
    const builtIn = CONTACTS_COLUMNS.has(n);
    const to = free(builtIn ? `${n}_custom` : n);
    const why = builtIn ? `"${n}" is a built-in column${to === `${n}_custom` ? "" : ` and another pattern is named "${n}_custom"`}` : `another pattern is already named "${n}"`;
    renamed.push(`contacts custom pattern "${n}" renamed to "${to}": ${why}`);
    return { ...p, name: to };
  });
  return renamed.length ? { contacts: { ...contacts, customPatterns }, renamed } : { contacts, renamed };
}

/** A contacts call's raw input (save_recipe, import_recipe, scrape) with its patterns renamed as above, and the warnings; other modes are left alone. */
export function renameReservedIn<T>(raw: T): { raw: T; warnings: string[] } {
  const o = raw as { mode?: unknown; contacts?: unknown } | null;
  const r = o?.mode === "contacts" && o.contacts && typeof o.contacts === "object" ? renameReservedPatterns(o.contacts) : undefined;
  return r?.renamed.length ? { raw: { ...raw, contacts: r.contacts }, warnings: r.renamed } : { raw, warnings: [] };
}

// Phase-4 option objects use the recipe's own (camelCase) names in scrape too, so they copy into save_recipe as is.
export const contactsOptions = z
  .object({
    emails: z.boolean().default(true),
    social: z.boolean().default(true).describe("false turns the platforms off; customPatterns still run"),
    platforms: z.array(z.enum(SOCIAL_PLATFORMS)).min(1).optional().describe("default all: linkedin, twitter (x.com too), facebook, instagram,"),
    customPatterns: z
      .array(
        z.object({
          name: z.string().regex(new RegExp(`^[a-z][a-z0-9_]{0,${MAX_PATTERN_NAME - 1}}$`), "a lowercase column name"),
          pattern: z.string().min(1).max(500).refine(isRegex, "must be a valid regular expression"),
        }),
      )
      .max(20)
      .optional()
      .describe("extra columns {name, pattern}: the links matching a regex, each column"),
    maxDepth: z.number().int().min(0).max(3).default(1).describe("sub-page link hops from each url (0 = the url only)"),
    maxLinksPerPage: z.number().int().min(1).max(50).default(10).describe("sub-pages opened per page (contact/about-like first)"),
    stayOnDomain: z.boolean().default(true),
    domainFilters: z.array(domain).max(50).optional().describe("keep only emails at these domains (and their subdomains)"),
  })
  .strict();
export const shopifyOptions = z
  .object({
    detailPass: z.boolean().default(false).describe("also fetch /products/{handle}.js per product (barcodes, inventory): one"),
    inStockOnly: z.boolean().default(false),
    collections: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,254}$/, "a collection handle")).max(50).optional().describe("only these collection handles (default: the whole store)"),
  })
  .strict();
export const textOptions = z
  .object({ cleanText: z.boolean().default(true), removeAds: z.boolean().default(true), removeNavigation: z.boolean().default(true), includeMetadata: z.boolean().default(true) })
  .strict();

const blockerAction = z.enum(["handle", "warn", "error"]).optional();
export const unblockerOptions = z
  .object({
    ...(Object.fromEntries(BLOCKER_CATEGORIES.map((c) => [c, blockerAction])) as Record<BlockerCategory, typeof blockerAction>),
    maxBlockersToProcess: z.number().int().min(0).max(5).optional(),
    minDelayBetweenAttempts: z.number().int().min(0).max(10_000).optional(),
  })
  .strict()
  .describe("per blocker category: handle | warn | error, over the extension's",
  );

export const detectShape = { url: httpUrl, browser, respect_robots: respectRobots, robots_reason: robotsReason, timeout_seconds: timeoutSeconds.describe("how long the page may take to load, in seconds (5–120, default 30)") };
export const scrapeShape = {
  mode: z.enum(["list", "details", "api", "json", "contacts", "images", "text", "shopify", "maps", "join"]).default("list"),
  url: httpUrl.optional().describe("list/api: the page; json: the JSON, CSV or XML URL; shopify: the store;"),
  urls: z
    .array(httpUrl)
    .max(5000)
    .optional()
    .describe("details, contacts, images, text: pages to visit; json: URLs to GET (or",
    ),
  item: z.string().min(1).optional().describe("the chosen candidate's item from detect_lists (its use.item) — pass it:"),
  candidate: z.number().int().min(0).optional().describe("list index from detect_lists (its use.candidate; default 0 = best);"),
  use: listUse.optional().describe("a detect_lists candidate's use as it is, {item, candidate}: the same as"),
  fields: z.array(field).optional().describe("REPLACES every auto column: CSS relative to each list item (list) or to"),
  fields_add: z
    .array(fieldAdd)
    .optional()
    .describe("list mode: columns ADDED to the auto ones (fields replaces them), CSS"),
  pagination: z
    .object({
      method: z.enum(["none", "auto", "scroll", "navigate", "click_button"]).describe("auto: follows a rel=next link, an aria-label next or a control whose"),
      next_css: z.string().optional().describe("CSS of the next/load-more control (navigate, click_button)"),
      max_pages: z.number().int().positive().optional().describe("the most pages to read; pagination also stops when a page comes back"),
    })
    .optional(),
  actions: z.array(z.enum(["json_ld", "page_metadata", "phone"])).optional().describe("details mode extractors (default json_ld when no fields)"),
  api: z
    .object({ url_pattern: z.string().min(1), items_path: jsonPath, fields: pathFields.optional(), filter: itemFilter.optional() })
    .optional()
    .describe("api mode: url_pattern and items_path of an endpoint from capture_api;"),
  json: z
    .object({
      items_path: jsonPath.optional().describe("where the rows are in each response: an array gives its objects, an"),
      url_template: z
        .string()
        .min(1)
        .optional()
        .describe("a URL with {column} slots filled from each urls_from row ({col}"),
      fields: pathFields.optional(),
      filter: itemFilter.optional(),
      retries: z.number().int().min(0).max(5).default(2).describe("retries of a 429 / 5xx / network error (Retry-After honoured, seconds"),
    })
    .strict()
    .optional()
    .describe("json mode options"),
  urls_from: z
    .object({
      run_id: z.string().uuid().optional(),
      recipe_id: recipeId.optional(),
      column: z.string().min(1).optional().describe("the column holding the URLs (default \"url\"); with json.url_template the"),
    })
    .strict()
    .refine((u) => !!u.run_id !== !!u.recipe_id, "give run_id or recipe_id")
    .optional()
    .describe("take the urls (or the url_template's values) from an earlier run's"),
  base: z
    .object({ run_id: z.string().uuid().optional(), recipe_id: recipeId.optional() })
    .strict()
    .refine((u) => !!u.run_id !== !!u.recipe_id, "give run_id or recipe_id")
    .optional()
    .describe("mode join: the run whose rows the table starts from (run_id, or"),
  aggregate: aggregateSpec.optional(),
  join: z
    .array(
      z
        .object({ run_id: z.string().uuid().optional(), recipe_id: recipeId.optional(), ...joinOptions })
        .strict()
        .refine((j) => !!j.run_id !== !!j.recipe_id, "give run_id or recipe_id"),
    )
    .min(1)
    .max(10)
    .optional()
    .describe("after the run (and aggregate): a left join — each row keeps its place",
    ),
  contacts: contactsOptions.optional().describe("contacts mode options"),
  shopify: shopifyOptions.optional().describe("shopify mode options"),
  text: textOptions.optional().describe("text mode options"),
  images: z
    .object({
      min_width: z.number().int().min(1).max(10_000).optional().describe("only images at least this many px wide (the loaded size, the width"),
      largest_only: z
        .boolean()
        .optional()
        .describe("one row per image: its variants on a page (srcset, a size or format in"),
      exclude: z
        .array(z.enum(["avatar", "icon"]))
        .min(1)
        .optional()
        .describe("\"avatar\": avatar / profile in the class, alt or path of an image under"),
    })
    .strict()
    .optional()
    .describe("images mode options, all off by default (each page's images — an img's"),
  unblocker: unblockerOptions.optional(),
  max_items: z.number().int().positive().optional().describe("stop after about this many rows (json: rows, a big response is cut;"),
  max_urls: z.number().int().positive().optional().describe("json: GET only the first N URLs — try a url_template on a few rows of"),
  retry_failed_from: z.string().uuid().optional().describe("re-run only the rows of this run that are not ok, as a new run, merged"),
  concurrency: z.number().int().min(1).max(10).optional().describe("details: parallel tabs (default 3); json: parallel requests (default 4)"),
  delay_ms: z.number().int().min(0).max(10_000).optional().describe("pause before each request / page load after the first, ±50% (default"),
  timeout_seconds: timeoutSeconds,
  browser,
  clean: z.boolean().optional().describe("drop empty and duplicate columns (default true for list, details, api;"),
  destinations: z.boolean().optional().describe("false: no <column>_destination columns for tracking / redirect links"),
  use_session: useSession,
  wait_seconds: waitSeconds,
  respect_robots: respectRobots,
  robots_reason: robotsReason,
  preview_rows: previewRows,
  max_cell_chars: maxCellChars,
  max_response_chars: maxResponseChars,
  ...viewShape,
};
export const getRunShape = {
  run_id: z.string().uuid(),
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(0).max(500).default(100).describe("rows in this page (0: the status only)"),
  max_cell_chars: maxCellChars,
  max_response_chars: maxResponseChars,
  wait_seconds: waitSeconds.describe("first wait up to this many seconds (max 240) for a running run to end —",
  ),
  ...viewShape,
};
export const exportShape = {
  run_id: z.string().uuid(),
  format: z.enum(["csv", "json", "jsonl", "xlsx", "images_dir"]).default("csv").describe("\"images_dir\": download the url column of an images run into a new"),
  path: z.string().optional().describe("file NAME only, e.g. laptops.csv — no folders; must end with .<format>;"),
  dir: z.string().min(1).optional().describe("an absolute folder to write into instead of ~/.hasat/exports/ (created"),
  sink: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional().describe("instead of a file: deliver to this sink from ~/.hasat/config.json"),
  template: z.string().min(1).max(200).optional().describe("images_dir: file names, e.g. \"{index}-{alt}\" — {any column}, {index},"),
  ...viewShape,
  columns: viewShape.columns.describe("write only these columns, in this order (_ columns too, by name; a name"),
};
export const runIdShape = { run_id: z.string().uuid() };
export const listRunsShape = {
  offset: z.number().int().min(0).default(0).describe("skip this many of the newest runs (paging)"),
  limit: z.number().int().min(1).max(200).default(20).describe("runs per page (default 20, max 200)"),
  recipe_id: recipeId.optional().describe("only this recipe's runs"),
};
export const recipeIdShape = { id: recipeId };
export const runRecipeShape = {
  id: recipeId,
  urls: z.array(httpUrl).min(1).max(5000).optional().describe("replace the recipe's start.urls for this run (list, details, text,"),
  retry_failed_from: z.string().uuid().optional().describe("re-run only the rows of this run that are not ok, with this recipe,"),
  browser,
  use_session: useSession,
  wait_seconds: waitSeconds,
  respect_robots: respectRobots.describe("override the recipe's respectRobots for this run (default: the"),
  robots_reason: robotsReason.describe("with respect_robots false: why, in a few words — the user's permission"),
  preview_rows: previewRows,
  max_cell_chars: maxCellChars,
  max_response_chars: maxResponseChars,
  ...viewShape,
};
export const importShape = { json: z.union([z.string().min(2).max(5_000_000), z.record(z.unknown())]).describe("the recipe file: its JSON text or the parsed object") };
export const diffShape = {
  run_a: z.string().uuid().optional().describe("the older run"),
  run_b: z.string().uuid().optional().describe("the newer run"),
  recipe_id: recipeId.optional().describe("instead of run_a/run_b: the recipe's last two completed runs"),
  key: z.string().min(1).optional().describe("the column that identifies an item (default: the recipe's key)"),
  limit: z.number().int().min(1).max(500).default(100).describe("max rows per list (counts are complete)"),
  max_cell_chars: maxCellChars,
  max_response_chars: maxResponseChars.describe("cap of this answer in characters (≥ 2000): the added / removed /"),
};
export const diffArgs = z.object(diffShape);
export const captureShape = {
  url: httpUrl,
  actions: z
    .array(z.union([z.object({ type: z.literal("scroll") }), z.object({ type: z.literal("click"), css: z.string().min(1) }), z.object({ type: z.literal("wait"), ms: z.number().int().min(0).max(10_000) })]))
    .max(20)
    .default([])
    .describe("before summarising: scroll (loads more), click a CSS selector, wait ms"),
  detail: z.boolean().default(false).describe("also each endpoint's item_shape and 2 sample items (cells cut at 200 characters)"),
  endpoint: z.string().min(1).optional().describe("only this url_pattern, in detail"),
  respect_robots: respectRobots,
  robots_reason: robotsReason,
  timeout_seconds: timeoutSeconds.describe("how long the page may take to load, in seconds (5–120, default 30); the"),
  include_noise: z.boolean().default(false).describe("also list sign-in, analytics, feature-flag, newsletter and"),
  browser,
};
export const captureArgs = z.object(captureShape);
export const discoverShape = {
  url: httpUrl.describe("any page of the site"),
  source: z.enum(["sitemap", "crawl"]).describe("\"sitemap\": robots.txt Sitemap: lines and /sitemap.xml; \"crawl\": the"),
  pattern: z.string().max(500).refine(isRegex, "pattern must be a valid regular expression").optional().describe("keep only URLs matching this regex"),
  max: z.number().int().min(1).max(10_000).optional().describe("max URLs (sitemap: default 1000; crawl: default 200, at most 500)"),
  depth: z.number().int().min(1).max(2).optional().describe("crawl: link hops from url (default 1)"),
  respect_robots: respectRobots.describe("leave out the URLs robots.txt disallows (default true): sitemap URLs"),
  robots_reason: robotsReason,
  timeout_seconds: timeoutSeconds.describe("crawl: how long one page may take to load, in seconds (5–120, default 30)"),
  browser,
  wait_seconds: waitSeconds,
};
export const discoverArgs = z.object(discoverShape);
export const recipeIdArgs = z.object(recipeIdShape);
export const runRecipeArgs = z.object(runRecipeShape);
export const importArgs = z.object(importShape);

export const detectArgs = z.object(detectShape);
export const scrapeArgs = z.object(scrapeShape);
export const getRunArgs = z.object(getRunShape);
export const exportArgs = z.object(exportShape);
export const runIdArgs = z.object(runIdShape);
export const listRunsArgs = z.object(listRunsShape);
export type ScrapeArgs = z.infer<typeof scrapeArgs>;
