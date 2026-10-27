import { z } from "zod";
import { BLOCKER_CATEGORIES, parseFilter, parsePath, SOCIAL_PLATFORMS, type BlockerCategory } from "@hasat/shared";
import { parseWhere } from "./view";

const browser = z.enum(["auto", "chrome", "headless"]).optional().describe('"chrome" = the user\'s Chrome (logged-in sessions), "headless" = background Chromium, "auto" (default) prefers chrome');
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

const waitSeconds = z.number().int().min(0).max(240).optional().describe("how long to wait before returning (default 25, max 240); the run continues — get_run with its run_id and wait_seconds waits for the end");
const maxCellChars = z
  .number()
  .int()
  .min(0)
  .optional()
  .describe("cut string cells longer than this to …(+N), N = the characters left out (default 200, except that a contacts run keeps its emails and social columns whole unless this is given); 0 = whole cells (export_run and sinks always have them whole)");
const maxResponseChars = z
  .number()
  .int()
  .min(0)
  .refine((n) => n === 0 || n >= 2000, "max_response_chars is 0 (no cap) or at least 2000")
  .default(24_000)
  .describe(
    "cap of this answer in characters — 0 (no cap but the 1 MB page) or ≥ 2000 (default 24000, ~8k tokens): when the meta and one row cut hardest would not fit, the meta shrinks first (shape_groups to key + count, column_types to a count per type, fewer columns shown), then rows move to next_offset",
  );
const previewRows = z.number().int().min(0).max(100).default(10).describe("rows shown in this answer; the run has all of them (get_run pages them, export_run writes them)");
const respectRobots = z
  .boolean()
  .optional()
  .describe("follow robots.txt (default true): a disallowed page is not opened — its row is _status robots_disallowed, a single-page job fails. false only when the user takes responsibility, with robots_reason");
const robotsReason = z
  .string()
  .trim()
  .min(3)
  .max(300)
  .optional()
  .describe('with respect_robots false: why, in a few words — the user\'s permission (e.g. "the user owns the site"); kept with the run, get_run and list_runs show it as robots_override. Without it the answer warns; a later version will require it');
const timeoutSeconds = z
  .number()
  .int()
  .min(5)
  .max(120)
  .optional()
  .describe("how long one page may take to load, in seconds (5–120, default 30; json: one request). A page that is not loaded in time fails as page load timeout — raise it for a slow site. details, text, contacts and images try such a page a second time after the delay (a contacts sub-page is skipped instead) and the row's _error then says it took 2 tries");
const recipeId = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/, "a recipe id from list_recipes");
const useSession = z
  .boolean()
  .optional()
  .describe("headless runs: borrow the user's logged-in session for this site from their Chrome (the user is asked to allow it; the cookies stay in memory for this run)");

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
  .describe('pick columns by JSONPath instead of every field, typed: [{name: "intel", path: "$.benchmark_data.evaluations.artificial_analysis_intelligence_index"}] ($.a.b, $[\'a b\'], $.a[0], $.a[?(@.k==\'v\')] = the first item of a whose k is v)');
export const itemFilter = z
  .string()
  .min(1)
  .max(1000)
  .superRefine(parses(parseFilter))
  .describe("keep only the items that pass, e.g. \"$.model_type == 'llm' && $.price.output < 1\" (== != > >= < <=; text in quotes, numbers, true, false, null; joined with &&)");
const column = z.string().min(1).max(200);
/** A view of a run's rows (get_run, scrape, run_recipe answers; export_run's file): the run itself is never changed. */
const viewShape = {
  where: z
    .string()
    .min(1)
    .max(1000)
    .superRefine(parses(parseWhere))
    .optional()
    .describe(
      "keep only the rows that pass, over the run's columns: \"rating > 6.5 && year >= 2000\" (== != > >= < <=, joined with &&; ['a name'] for a name with spaces or quotes). An unquoted number compares with the cells that are plain numerals, as numbers (6.5 or \"6.5\", .5, exact past 2^53); text that is not a plain numeral (\"$6.50\", \"1,234\", \"6,5\", \"12%\") fails every number test but != — the hint counts such cells and names <column>_amount when the run has it (the number of a price column). A quoted value is text: == and != exactly, < > in natural order with case ignored. null, true and false take == and != only; == null is an empty cell, also of a column the run does not have; an empty cell fails every other test but !=. The answer keeps row_count (the run's) and adds matched; offset and next_offset count the matched rows",
    ),
  columns: z.array(column).min(1).max(1000).optional().describe('only these columns, in this order (_ columns too, by name; a name given twice once), e.g. ["title", "rating", "rank"]; a missing cell is null'),
  sort: z
    .array(z.object({ by: column, desc: z.boolean().optional() }).strict())
    .min(1)
    .max(5)
    .optional()
    .describe('order the rows, e.g. [{by: "rating", desc: true}]: plain numerals (written as text too) as numbers, then text in natural order with case ignored (item 2 before item 10); empty cells last, also with desc; ties keep the run\'s order'),
};
export const aggregateSpec = z
  .object({
    by: column.describe("the column whose value makes a group, e.g. a fan-out's template column (permaslug)"),
    last: column.optional().describe("count only the group's rows with the greatest value here: the last day of a series (x, date; ISO dates and numbers)"),
    columns: z
      .array(
        z
          .object({
            name: column,
            of: column.describe('a number column, or a JSON map / array cell ({"<id>": 81.5, …}: its number values); a map opened into of.<key> columns counts too'),
            fn: z.enum(["min", "max", "median", "count"]),
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict()
  .describe(
    "after the run: one row per value of by — the columns with one value across the group, the greatest last, and each fn over the numbers of of (e.g. the last day's median and best throughput per model); a failed URL's row stays as it is",
  );
const joinOn = z
  .record(column, column)
  .refine((o) => Object.keys(o).length >= 1 && Object.keys(o).length <= 3, 'on maps 1–3 columns of this run to the other run\'s, e.g. {permaslug: "permaslug"}')
  .describe("this run's column → the other run's column; values compared as text");
/** The join options of scrape and recipes alike (they name the other run differently). */
export const joinOptions = {
  on: joinOn,
  columns: z.array(column).min(1).max(100).optional().describe("the other run's columns to add (default: all but its key and _ columns)"),
  prefix: z.string().min(1).max(50).optional().describe("put before the added columns' names; a column this run already has is never overwritten (join lists it in skipped_columns)"),
  pick: z
    .union([z.object({ max: column }).strict(), z.object({ min: column }).strict()])
    .optional()
    .describe('a repeated key in the other run: use the row whose column holds the greatest (max) or least (min) number, e.g. {max: "intelligence_index"} (default: the first row; a tie keeps the first; a row without a number never wins)'),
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
    platforms: z.array(z.enum(SOCIAL_PLATFORMS)).min(1).optional().describe("default all: linkedin, twitter (x.com too), facebook, instagram, youtube, tiktok, github, pinterest, bluesky (bsky.app/profile links), mastodon (/@user links on known instances such as fosstodon.org, mastodon.social, hachyderm.io, or links marked rel=\"me\" or named Mastodon; not on sites with their own /@ profiles: Medium, YouTube, TikTok, Threads, Substack, Flipboard, Odysee, Hashnode, Observable, HackMD, Steemit, subdomains included)"),
    customPatterns: z
      .array(
        z.object({
          name: z.string().regex(new RegExp(`^[a-z][a-z0-9_]{0,${MAX_PATTERN_NAME - 1}}$`), "a lowercase column name"),
          pattern: z.string().min(1).max(500).refine(isRegex, "must be a valid regular expression"),
        }),
      )
      .max(20)
      .optional()
      .describe('extra columns {name, pattern}: the links matching a regex, each column holds the whole matching link as it is, where the built-in columns keep only the profile part (they run even with social false; a name like a built-in column — emails, pages_scanned or a platform — is renamed <name>_custom, and a name another pattern already has gets _2, _3…, with a warning), e.g. {name: "threads", pattern: "^https://(?:www\\.)?threads\\.net/@"}'),
    maxDepth: z.number().int().min(0).max(3).default(1).describe("sub-page link hops from each url (0 = the url only)"),
    maxLinksPerPage: z.number().int().min(1).max(50).default(10).describe("sub-pages opened per page (contact/about-like first)"),
    stayOnDomain: z.boolean().default(true),
    domainFilters: z.array(domain).max(50).optional().describe("keep only emails at these domains (and their subdomains)"),
  })
  .strict();
export const shopifyOptions = z
  .object({
    detailPass: z.boolean().default(false).describe("also fetch /products/{handle}.js per product (barcodes, inventory): one more request per product"),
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
  .describe(
    "per blocker category: handle | warn | error, over the extension's settings. Defaults: consent_banner, age_verification, cloudflare_turnstile, waf_challenge handle (the two bot checks that pass by themselves get 15 s; error fails the page at once, warn goes on); newsletter_popup, other_popup, country_chooser warn; recaptcha_v2, hcaptcha, recaptcha_v3, datadome, custom_captcha error (a page that stays blocked gets _error \"blocked:<category>\"). The captcha solver is a setting of the user's extension only.",
  );

export const detectShape = { url: httpUrl, browser, respect_robots: respectRobots, robots_reason: robotsReason, timeout_seconds: timeoutSeconds.describe("how long the page may take to load, in seconds (5–120, default 30)") };
export const scrapeShape = {
  mode: z.enum(["list", "details", "api", "json", "contacts", "images", "text", "shopify", "maps", "join"]).default("list"),
  url: httpUrl.optional().describe("list/api: the page; json: the JSON, CSV or XML URL; shopify: the store; maps: a Google Maps search of a category word at a map position, e.g. https://www.google.com/maps/search/restaurants/@41.9981,21.4254,13z"),
  urls: z
    .array(httpUrl)
    .max(5000)
    .optional()
    .describe(
      "details, contacts, images, text: pages to visit; json: URLs to GET (or urls_from); list (not with url): several pages of one site's template read in one run with the same list — item, fields / fields_add and pagination (max_pages per page) on each, the columns of the first page that gives rows, each page once, every row with its _source_url, a page that gave none one row with _status and _error, a page whose own list is of another layout a partial row (it lacks or reads otherwise columns of the run where the list moved — another item or container — or 30% of them; an extra column or one optional field missing is no other layout)",
    ),
  item: z.string().min(1).optional().describe("the chosen candidate's item from detect_lists (its use.item) — pass it: it finds the same list even if the ranking changes, and on every page of urls. Never the candidate's container: that is only where the list lives"),
  candidate: z.number().int().min(0).optional().describe("list index from detect_lists (its use.candidate; default 0 = best); used when item is absent or to pick among lists with the same item — with urls it is each page's own index, which may be another list there: pass item"),
  use: listUse.optional().describe("a detect_lists candidate's use as it is, {item, candidate}: the same as passing its item and candidate (an item or candidate beside it must agree)"),
  fields: z.array(field).optional().describe("REPLACES every auto column: CSS relative to each list item (list) or to the page (details)"),
  fields_add: z
    .array(fieldAdd)
    .optional()
    .describe('list mode: columns ADDED to the auto ones (fields replaces them), CSS relative to each list item — the entries of fields_rare from detect_lists ({name, css, attr?, items}) as they are (items is ignored); ":scope" is the item itself'),
  pagination: z
    .object({
      method: z.enum(["none", "auto", "scroll", "navigate", "click_button"]).describe('auto: follows a rel=next link, an aria-label next or a control whose text is Next / Next page / Load more / Show more (arrows and punctuation around it are ignored), else scrolls; navigate and click_button need next_css'),
      next_css: z.string().optional().describe("CSS of the next/load-more control (navigate, click_button)"),
      max_pages: z.number().int().positive().optional().describe("the most pages to read; pagination also stops when a page comes back that was already read (a Next that wraps to page 1)"),
    })
    .optional(),
  actions: z.array(z.enum(["json_ld", "page_metadata", "phone"])).optional().describe("details mode extractors (default json_ld when no fields)"),
  api: z
    .object({ url_pattern: z.string().min(1), items_path: jsonPath, fields: pathFields.optional(), filter: itemFilter.optional() })
    .optional()
    .describe("api mode: url_pattern and items_path of an endpoint from capture_api; fields / filter pick columns and items"),
  json: z
    .object({
      items_path: jsonPath.optional().describe('where the rows are in each response: an array gives its objects, an object is ONE row — "$" makes the whole response object one row (fields paths are then relative to it), "$.message" a nested object, "$[1]" the rows of a [meta, rows] body, "$.data" a list in it, "$.feed.entry" the entries of an Atom feed (default: the items of a feed — $.rss.channel.item, then $.feed.entry, then $.rdf:RDF.item, one item is one row — else the largest array of objects, else the response object)'),
      url_template: z
        .string()
        .min(1)
        .optional()
        .describe('a URL with {column} slots filled from each urls_from row ({col} URL-encoded, {+col} as is), e.g. "https://x.com/stats?permaslug={slug}"'),
      fields: pathFields.optional(),
      filter: itemFilter.optional(),
      retries: z.number().int().min(0).max(5).default(2).describe("retries of a 429 / 5xx / network error (Retry-After honoured, seconds or a date, up to 60 s — a longer one fails that host's URLs at once; else 2 s, 4 s, 8 s… ±20%); a retried 429 or 503 also pauses the run's other requests to that host until its wait ends, and after 3 URLs in a row still rate limited the host's other URLs are not sent"),
    })
    .strict()
    .optional()
    .describe("json mode options"),
  urls_from: z
    .object({
      run_id: z.string().uuid().optional(),
      recipe_id: recipeId.optional(),
      column: z.string().min(1).optional().describe('the column holding the URLs (default "url"); with json.url_template the template names its columns'),
    })
    .strict()
    .refine((u) => !!u.run_id !== !!u.recipe_id, "give run_id or recipe_id")
    .optional()
    .describe("take the urls (or the url_template's values) from an earlier run's rows: run_id, or recipe_id for that recipe's last completed run (json, list, details, text, contacts, images)"),
  base: z
    .object({ run_id: z.string().uuid().optional(), recipe_id: recipeId.optional() })
    .strict()
    .refine((u) => !!u.run_id !== !!u.recipe_id, "give run_id or recipe_id")
    .optional()
    .describe("mode join: the run whose rows the table starts from (run_id, or recipe_id for that recipe's last completed run, or its running run, waited for); join adds the other runs by key"),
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
    .describe(
      "after the run (and aggregate): a left join — each row keeps its place and gets the columns of the row of another run (run_id, or recipe_id's last completed run) with the same on values, null when none; a repeated key gives its first row, or pick's greatest / least; the answer's join counts matched, unmatched, duplicate_keys and picked. The last fan-out with join, or mode join from the runs alone, is the whole table: export_run writes it; outside mode join a source still running is refused",
    ),
  contacts: contactsOptions.optional().describe("contacts mode options"),
  shopify: shopifyOptions.optional().describe("shopify mode options"),
  text: textOptions.optional().describe("text mode options"),
  images: z
    .object({
      min_width: z.number().int().min(1).max(10_000).optional().describe("only images at least this many px wide (the loaded size, the width attribute or the srcset w descriptor); one whose width is not known is left out"),
      largest_only: z
        .boolean()
        .optional()
        .describe("one row per image: its variants on a page (srcset, a size or format in the query such as ?resize=400x300 ?w=400 ?format=webp, /400x300/, -400x300.jpg, 250px-) become the widest of them, in the first one's place (no width known: the first one); a later page's variant of an image already given is left out"),
      exclude: z
        .array(z.enum(["avatar", "icon"]))
        .min(1)
        .optional()
        .describe('"avatar": avatar / profile in the class, alt or path of an image under 300 px or square under 800 px, user under 300 px; "icon": 64 px or less, a small svg / ico, or icon / logo / sprite in the class or path of an image under 300 px wide or of unknown width'),
    })
    .strict()
    .optional()
    .describe("images mode options, all off by default (each page's images — an img's src, lazy data-src and largest srcset candidate are separate rows — each URL once per run); rows keep the page's order"),
  unblocker: unblockerOptions.optional(),
  max_items: z.number().int().positive().optional().describe("stop after about this many rows (json: rows, a big response is cut; list with urls: the rows of all its pages — once reached no further page is read, the hint counts them; shopify: this many products, every variant and image row of each; maps: places, default 500; details, text, contacts: the first N URLs, the hint counts the rest)"),
  max_urls: z.number().int().positive().optional().describe("json: GET only the first N URLs — try a url_template on a few rows of urls_from first; list: read only the first N of urls (or urls_from), duplicates dropped first"),
  retry_failed_from: z.string().uuid().optional().describe("re-run only the rows of this run that are not ok, as a new run, merged back in the original order (ok rows kept). The run's spec must still describe the job"),
  concurrency: z.number().int().min(1).max(10).optional().describe("details: parallel tabs (default 3); json: parallel requests (default 4)"),
  delay_ms: z.number().int().min(0).max(10_000).optional().describe("pause before each request / page load after the first, ±50% (default 1000 ms; json 250 ms; list with urls: also between its pages)"),
  timeout_seconds: timeoutSeconds,
  browser,
  clean: z.boolean().optional().describe("drop empty and duplicate columns (default true for list, details, api; false for the fixed-column modes)"),
  destinations: z.boolean().optional().describe("false: no <column>_destination columns for tracking / redirect links (the rest of cleaning stays); default true"),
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
  wait_seconds: waitSeconds.describe(
    "first wait up to this many seconds (max 240) for a running run to end — one call instead of polling; it answers as soon as the run ends (default 0: at once)",
  ),
  ...viewShape,
};
export const exportShape = {
  run_id: z.string().uuid(),
  format: z.enum(["csv", "json", "jsonl", "xlsx", "images_dir"]).default("csv").describe('"images_dir": download the url column of an images run into a new folder in ~/.hasat/exports/ (or dir)'),
  path: z.string().optional().describe("file NAME only, e.g. laptops.csv — no folders; must end with .<format>; written to ~/.hasat/exports/ (or dir), never overwrites (default <run_id>.<format>)"),
  dir: z.string().min(1).optional().describe("an absolute folder to write into instead of ~/.hasat/exports/ (created if missing): only inside a folder listed in export_dirs of ~/.hasat/config.json or a root the MCP client declared — any other folder is refused"),
  sink: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional().describe("instead of a file: deliver to this sink from ~/.hasat/config.json (retry after sink_errors — except a sheets entry that says the rows are in the sheet: those were delivered, a retry appends them twice)"),
  template: z.string().min(1).max(200).optional().describe('images_dir: file names, e.g. "{index}-{alt}" — {any column}, {index}, {name} (the URL\'s file name), {host}'),
  ...viewShape,
  columns: viewShape.columns.describe('write only these columns, in this order (_ columns too, by name; a name given twice once), e.g. ["title", "rating"]; a missing cell is null, and a where that keeps no row still writes the header. images_dir ignores them: where and sort pick the images, and {index} is the row\'s place in the view. A sink refuses where, columns and sort (it gets every row of the run), except an images_dir sink'),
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
  urls: z.array(httpUrl).min(1).max(5000).optional().describe("replace the recipe's start.urls for this run (list, details, text, contacts, images, json recipes; a list recipe reads its list on each)"),
  retry_failed_from: z.string().uuid().optional().describe("re-run only the rows of this run that are not ok, with this recipe, merged back in the original order"),
  browser,
  use_session: useSession,
  wait_seconds: waitSeconds,
  respect_robots: respectRobots.describe("override the recipe's respectRobots for this run (default: the recipe's, else true)"),
  robots_reason: robotsReason.describe("with respect_robots false: why, in a few words — the user's permission (default: the recipe's robotsReason); kept with the run as robots_override"),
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
  max_response_chars: maxResponseChars.describe("cap of this answer in characters (≥ 2000): the added / removed / changed lists are cut to fit (truncated: true); 0 = no cap"),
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
  timeout_seconds: timeoutSeconds.describe("how long the page may take to load, in seconds (5–120, default 30); the actions stop 90 s after the call started, the robots.txt check and the page loads included (so a slow load leaves them less time), but the page always gets 6.5 s after its last load; the answer says window_cut when they did not all run"),
  include_noise: z.boolean().default(false).describe("also list sign-in, analytics, feature-flag, newsletter and cookie-consent calls (hidden by default; hidden_noise counts them)"),
  browser,
};
export const captureArgs = z.object(captureShape);
export const discoverShape = {
  url: httpUrl.describe("any page of the site"),
  source: z.enum(["sitemap", "crawl"]).describe('"sitemap": robots.txt Sitemap: lines and /sitemap.xml; "crawl": the browser follows same-origin links'),
  pattern: z.string().max(500).refine(isRegex, "pattern must be a valid regular expression").optional().describe("keep only URLs matching this regex"),
  max: z.number().int().min(1).max(10_000).optional().describe("max URLs (sitemap: default 1000; crawl: default 200, at most 500)"),
  depth: z.number().int().min(1).max(2).optional().describe("crawl: link hops from url (default 1)"),
  respect_robots: respectRobots.describe("leave out the URLs robots.txt disallows (default true): sitemap URLs are filtered, a crawl neither opens nor lists them"),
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
