import { Cron } from "croner";
import { z } from "zod";
import { DEFAULT_CONTACTS, DEFAULT_OPTIONS, DEFAULT_SHOPIFY, DEFAULT_TEXT, type DetailsAction, type Recipe, type RemoteJob } from "@hasat/shared";
import { aggregateSpec, contactsOptions, field as cssField, httpUrl, itemFilter, joinOptions, jsonPath, listPick, listUse, pathFields, renameReservedPatterns, shopifyOptions, textOptions, unblockerOptions } from "./schemas";
import { capped, jsonRequests, urlValues } from "./urls";
import type { Row } from "@hasat/shared";

const ms = z.number().int().min(0).max(60_000);
const selectorSet = z.object({
  candidates: z.array(z.object({ type: z.enum(["css", "xpath"]), value: z.string().min(1).max(2000) })).min(1).max(20),
  byteSize: z.number().int().positive().optional(),
  text: z.string().max(500).optional(),
});
/** A field picked in the side panel: a full SelectorSet (null = the item itself). */
const pickedField = z.object({
  name: z.string().min(1).max(100),
  selector: selectorSet.nullable(),
  attr: z.string().min(1).max(100).default("text"),
  type: z.enum(["text", "number", "price", "link", "image", "date", "email", "phone"]).default("text"),
});
const cron = z.string().refine((c) => {
  try {
    new Cron(c, { paused: true }).stop();
    return true;
  } catch {
    return false;
  }
}, "invalid cron expression (5 fields, or 6 with seconds first)");

/** The recipe's fields (MCP save_recipe publishes this shape); recipeSchema adds the cross-field rules. */
export const recipeObject = z.object({
  kind: z.literal("hasat/recipe").default("hasat/recipe"),
  schemaVersion: z.literal(1).default(1),
  id: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/, "letters, digits, _ and - only").optional().describe("omit to create; pass an existing id to update it (omitted fields stay, null removes a field)"),
  name: z.string().min(1).max(200),
  mode: z.enum(["list", "details", "api", "json", "contacts", "images", "text", "shopify", "maps", "join"]),
  start: z
    .object({ urls: z.array(httpUrl).min(1).max(5000).optional() })
    .default({})
    .describe("api, shopify, maps: [the page / store / search]; list: [the page], or several pages read with the same list; details, contacts, images, text: the pages (or pass urls to run_recipe)"),
  list: z
    .object({ container: selectorSet, item: z.string().min(1).optional(), fields: z.union([z.literal("auto"), z.array(pickedField).min(1)]), deep: z.boolean().optional() })
    .optional()
    .describe("a list picked in the side panel or imported; agents use item instead"),
  item: z.string().min(1).optional().describe("list mode: the item signature from detect_lists"),
  candidate: z.number().int().min(0).optional().describe("list mode: the candidate index from detect_lists (default 0)"),
  use: listUse.optional().describe("list mode: a detect_lists candidate's use as it is, {item, candidate}; saved as item and candidate (an item or candidate beside it must agree)"),
  fields: z.array(cssField).optional().describe("CSS fields: relative to each list item (list) or to the page (details)"),
  pagination: z
    .object({
      method: z.enum(["none", "auto", "scroll", "navigate", "click_button"]).describe("auto: follows a rel=next link, an aria-label next or a control whose text is Next / Next page / Load more / Show more (arrows and punctuation around it are ignored), else scrolls; navigate and click_button need next or nextCss"),
      next: selectorSet.optional(),
      nextCss: z.string().min(1).optional(),
      maxPages: z.number().int().positive().optional().describe("the most pages to read; pagination also stops when a page comes back that was already read (a Next that wraps to page 1)"),
      delays: z.object({ navigationMs: ms, pageLoadMs: ms, contentLoadMs: ms }).partial().optional(),
    })
    .optional(),
  details: z
    .object({
      steps: z
        .array(z.union([z.object({ kind: z.literal("elements"), fields: z.array(pickedField).min(1) }), z.object({ kind: z.literal("action"), action: z.enum(["json_ld", "page_metadata", "phone", "google_maps"]) })]))
        .min(1),
    })
    .optional(),
  api: z
    .object({ urlPattern: z.string().min(1), itemsPath: jsonPath, fields: pathFields.optional(), filter: itemFilter.optional() })
    .optional()
    .describe("api mode: an endpoint from capture_api (urlPattern = its url_pattern, itemsPath = its items_path)"),
  json: z
    .object({ itemsPath: jsonPath.optional(), urlTemplate: z.string().min(1).optional(), fields: pathFields.optional(), filter: itemFilter.optional(), retries: z.number().int().min(0).max(5).optional() })
    .strict()
    .optional()
    .describe("json mode (reads JSON, CSV and XML): itemsPath (an array gives its objects, an object is one row, $ makes the whole response object one row and fields are then paths relative to it, $.feed.entry the entries of an Atom feed; default: the items of a feed - $.rss.channel.item, then $.feed.entry, then $.rdf:RDF.item, one item is one row - else the largest array of objects, else the response object), urlTemplate with {column} slots filled from urlsFrom's rows, retries (default 2)"),
  urlsFrom: z
    .object({ recipeId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/), column: z.string().min(1).optional() })
    .strict()
    .optional()
    .describe("json, list, details, text, contacts, images: the urls (column, default url) or urlTemplate's values come from this recipe's last completed run at each run"),
  base: z
    .object({ recipeId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/) })
    .strict()
    .optional()
    .describe("join mode: the recipe whose last completed run the table starts from (one still running is waited for; join adds the others); no pages are opened"),
  aggregate: aggregateSpec.optional(),
  join: z
    .array(z.object({ recipeId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/), ...joinOptions }).strict())
    .min(1)
    .max(10)
    .optional()
    .describe("like scrape's join, from these recipes' last completed runs at every run (schedule them earlier; only a mode join recipe waits for one still running, in other recipes the run fails)"),
  contacts: contactsOptions.optional().describe("contacts mode options; a custom pattern named like a built-in column (a platform, emails, pages_scanned) is renamed <name>_custom and one named like an earlier pattern gets _2, _3… (with a warning), and a recipe stored with such names runs with the renamed columns"),
  shopify: shopifyOptions.optional().describe("shopify mode options"),
  text: textOptions.optional().describe("text mode options"),
  images: z
    .object({ minWidth: z.number().int().min(1).max(10_000).optional(), largestOnly: z.boolean().optional(), exclude: z.array(z.enum(["avatar", "icon"])).min(1).optional() })
    .strict()
    .optional()
    .describe("images mode options, as scrape's images: minWidth (min_width), largestOnly (largest_only), exclude"),
  options: z
    .object({
      concurrency: z.number().int().min(1).max(10),
      delayMs: ms,
      jitterPct: z.number().int().min(0).max(100),
      timeoutMs: z.number().int().min(1000).max(120_000),
      maxItems: z.number().int().positive(),
    })
    .partial()
    .default({})
    .describe("run options as in scrape: concurrency, delayMs, jitterPct, timeoutMs (a page load, 1000–120000 ms: scrape timeout_seconds), maxItems"),
  cleaning: z
    .union([
      z.literal(false),
      z
        .object({
          removeEmptyRows: z.boolean(),
          removeEmptyColumns: z.boolean(),
          removeDuplicateColumns: z.boolean(),
          removeSparseColumns: z.boolean(),
          removeRepeatingColumns: z.boolean(),
          removeEchoColumns: z.boolean(),
          sortColumnsByDensity: z.boolean(),
          addAmountColumns: z.boolean(),
          addDestinationColumns: z.boolean(),
          sparseThreshold: z.number().min(0).max(1),
          repeatingThreshold: z.number().min(0).max(1),
        })
        .partial()
        .strict(),
    ])
    .optional()
    .describe("false keeps rows as scraped; default drops empty rows/columns and duplicate columns (list, details, api) — the fixed-column modes default to false"),
  unblocker: unblockerOptions.optional(),
  key: z.string().min(1).optional().describe("the column that identifies an item, for diff_runs (e.g. title_url)"),
  requiresSession: z.boolean().optional().describe("needs the user's logged-in Chrome"),
  respectRobots: z.boolean().optional().describe("false: do not follow robots.txt (the user takes responsibility, with robotsReason); default true"),
  robotsReason: z.string().trim().min(3).max(300).optional().describe("with respectRobots false: why, in a few words — the user's permission; every run of the recipe keeps it (robots_override). Without it save_recipe warns; a later version will require it"),
  browser: z.enum(["auto", "chrome", "headless"]).optional(),
  // a name refers to ~/.hasat/config.json (secrets live only there); an inline sink is a secret-free file (strict: no url/secret/path keys)
  sinks: z
    .array(
      z.union([
        z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
        z.object({ type: z.enum(["csv", "json", "jsonl", "xlsx", "sqlite"]) }).strict(),
        z.object({ type: z.literal("images_dir"), template: z.string().min(1).max(200).optional() }).strict(),
      ]),
    )
    .max(10)
    .optional()
    .describe('sink names from ~/.hasat/config.json, or {type: "csv"|"json"|"jsonl"|"xlsx"|"sqlite"} written to ~/.hasat/exports, or {type: "images_dir", template?} (images runs: the image files)'),
  schedule: z.object({ cron, enabled: z.boolean() }).optional().describe('e.g. {cron: "0 8 * * *", enabled: true}'),
});

export const recipeSchema = recipeObject.superRefine((r, ctx) => {
  const bad = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });
  const single = r.mode === "api" || r.mode === "shopify" || r.mode === "maps";
  if (single && r.start.urls?.length !== 1) bad(`${r.mode} recipes need exactly one start url (start.urls)`);
  if (r.mode === "list" && !r.start.urls?.length && !r.urlsFrom) bad("list recipes need start.urls or urlsFrom (one page, or several read with the same list)");
  if (r.mode === "api" && !r.api) bad("api recipes need api {urlPattern, itemsPath} (from capture_api)");
  if (r.json?.urlTemplate && !r.urlsFrom) bad("json.urlTemplate needs urlsFrom (the recipe whose last run fills its {column} slots)");
  if (r.mode === "json" && !r.start.urls?.length && !r.urlsFrom) bad("json recipes need start.urls or urlsFrom");
  if (r.urlsFrom && single) bad("urlsFrom feeds json, list, details, text, contacts and images recipes");
  if (r.mode === "join" && !r.base) bad("join recipes need base {recipeId}: the recipe whose last completed run (or running one, waited for) the table starts from");
  if (r.mode === "join" && !r.join?.length) bad("join recipes need join [{recipeId, on}]: the recipes to add by key");
  if (r.mode === "join" && (r.start.urls?.length || r.urlsFrom)) bad("join recipes take no start.urls or urlsFrom — they read runs only");
  if (r.mode === "join" && (r.browser || r.requiresSession)) bad("join recipes open no page — drop browser and requiresSession");
  if (r.base && r.mode !== "join") bad('base is for join recipes (mode "join")');
  const p = r.pagination;
  if (p && (p.method === "navigate" || p.method === "click_button") && !p.next && !p.nextCss) bad(`pagination ${p.method} needs next (picked) or nextCss`);
  if (r.list && (r.item !== undefined || r.candidate !== undefined || r.use)) bad("give either list (picked) or item/candidate (detect_lists), not both");
  if (r.mode !== "list" && r.mode !== "api" && (r.list || r.item !== undefined || r.candidate !== undefined || r.use || p)) bad(`${r.mode} recipes take no list, item, candidate, use or pagination`);
  try {
    listPick(r);
  } catch (e) {
    bad((e as Error).message);
  }
  if (r.mode !== "images" && r.sinks?.some((s) => typeof s === "object" && s.type === "images_dir")) bad("images_dir sinks need an images recipe");
  if (r.schedule?.enabled && r.mode !== "join" && !r.start.urls?.length && !r.urlsFrom) bad("a scheduled recipe needs start.urls (urls given to run_recipe apply to that run only)");
}).transform(({ use, ...r }) => ({ ...r, ...(use ? listPick({ ...r, use }) : {}), options: { ...DEFAULT_OPTIONS, ...(r.mode === "json" ? JSON_OPTIONS : {}), ...r.options } }));

/** mode json's defaults, scrape and recipes alike: requests, not tabs, so more at once and a shorter pause. */
export const JSON_OPTIONS = { concurrency: 4, delayMs: 250 };

/** The job for one run of r; urls (run_recipe) replace start.urls; source = urlsFrom's rows (the caller reads them). */
export function recipeToJob(r: Recipe, urls?: string[], source?: Row[], respectRobots?: boolean): RemoteJob {
  const job: RemoteJob = r.unblocker ? { ...jobOf(r, urls, source), unblocker: r.unblocker } : jobOf(r, urls, source);
  return (respectRobots ?? r.respectRobots) === false ? { ...job, respectRobots: false } : job; // the extension follows robots.txt unless told not to
}

function jobOf(r: Recipe, urls?: string[], source?: Row[]): RemoteJob {
  if (r.mode === "json")
    return {
      mode: "json",
      requests: jsonRequests({ urls: urls ?? (source ? undefined : r.start.urls), template: urls ? undefined : r.json?.urlTemplate, source, column: r.urlsFrom?.column }),
      json: { itemsPath: r.json?.itemsPath, fields: r.json?.fields, filter: r.json?.filter, retries: r.json?.retries ?? 2 },
      options: r.options,
    };
  const u = urls ?? (source ? capped(urlValues(source, r.urlsFrom?.column ?? "url")) : (r.start.urls ?? []));
  if (!u.length) throw new Error(`recipe "${r.name}" has no start urls — pass urls to run_recipe`);
  if (r.mode === "details") {
    const actions: DetailsAction[] = r.details || r.fields?.length ? [] : ["json_ld"];
    return { mode: "details", urls: u, fields: r.fields, actions, steps: r.details?.steps, options: r.options };
  }
  if (r.mode === "text") return { mode: "details", urls: u, actions: [], steps: [{ kind: "text", options: r.text ?? DEFAULT_TEXT }], options: r.options };
  if (r.mode === "contacts") return { mode: "contacts", urls: u, contacts: r.contacts ? renameReservedPatterns(r.contacts).contacts : DEFAULT_CONTACTS, options: r.options }; // an old stored recipe may name a pattern like a platform
  if (r.mode === "images") return { mode: "images", urls: u, ...(r.images ? { images: r.images } : {}), options: r.options };
  const pagination = r.pagination ?? { method: "none" as const };
  // several start urls, urls given to run_recipe or urlsFrom's: a list over several pages
  if (r.mode === "list") return { mode: "list", url: u[0], ...(urls || source || u.length > 1 ? { urls: [...new Set(u)] } : {}), candidate: r.candidate ?? 0, item: r.item, list: r.list, fields: r.fields, pagination, options: r.options };
  if (u.length !== 1) throw new Error(`${r.mode} recipes run on one url (got ${u.length})`);
  if (r.mode === "shopify") return { mode: "shopify", url: u[0], shopify: r.shopify ?? DEFAULT_SHOPIFY, options: r.options };
  if (r.mode === "maps") return { mode: "maps", url: u[0], options: r.options };
  if (!r.api) throw new Error(`recipe "${r.name}" has no api endpoint`);
  return { mode: "api", url: u[0], api: r.api, pagination, options: r.options };
}
