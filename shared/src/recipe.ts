import type { CleanOptions } from "./clean";
import type { PathField } from "./jsonpath";
import type { DetailsStep, Field, PreAction, RunOptions, SelectorSet } from "./index";
import type { ContactsOptions, ShopifyOptions, TextOptions, UnblockerPolicy } from "./modes";
import type { CssField, ImagesOptions, RemotePagination } from "./protocol";

/** A list in a recipe. item omitted (legacy import) = the container's most common child signature; fields "auto" = detected on the page at run time. */
export type RecipeList = { container: SelectorSet; item?: string; fields: Field[] | "auto"; deep?: boolean };
export type RecipeMode = "list" | "details" | "api" | "json" | "contacts" | "images" | "shopify" | "maps" | "text" | "join";
export type FileSinkType = "csv" | "json" | "jsonl" | "xlsx" | "sqlite";
/** A sink name from ~/.hasat/config.json (where secrets live), or an inline file sink: a recipe never holds secrets. */
export type SinkRef = string | { type: FileSinkType } | { type: "images_dir"; template?: string };

/**
 * One row per value of `by`: per column, fn over the numbers of `of` (a number column, a JSON map / array cell such as an
 * id-keyed map, or a map opened into of.<key> columns) in the group's rows at its greatest `last` (else all its rows).
 */
export type Aggregate = { by: string; last?: string; columns: { name: string; of: string; fn: "min" | "max" | "median" | "count" }[] };
/**
 * Adds another run's columns to the rows whose `on` columns (this run's column → the other run's) hold the same values. A
 * repeated key gives the first row, or with pick the row whose pick column has the greatest (max) / least (min) number.
 */
export type JoinSpec = { on: Record<string, string>; columns?: string[]; prefix?: string; pick?: { max: string } | { min: string } };

/**
 * Stored in the daemon's SQLite (the scheduler runs there). A list recipe is either panel-picked (list + pagination.next)
 * or agent-style (item/candidate re-detect the list, optional CSS fields, pagination "auto").
 */
export type Recipe = {
  kind: "hasat/recipe";
  schemaVersion: 1;
  id: string;
  name: string;
  mode: RecipeMode;
  start: { urls?: string[] };
  list?: RecipeList;
  item?: string;
  candidate?: number;
  fields?: CssField[];
  pagination?: RemotePagination;
  details?: { steps: DetailsStep[] };
  api?: { urlPattern: string; itemsPath: string; fields?: PathField[]; filter?: string };
  /** json mode: urlTemplate's {column} slots are filled from the urlsFrom run's rows */
  json?: { itemsPath?: string; urlTemplate?: string; fields?: PathField[]; filter?: string; retries?: number };
  /** the urls (column, default url) or the urlTemplate's values come from this recipe's last completed run */
  urlsFrom?: { recipeId: string; column?: string };
  /** join mode: the table starts from this recipe's last completed run, or its running one, waited for (no pages) */
  base?: { recipeId: string };
  /** after the run: one row per value of aggregate.by */
  aggregate?: Aggregate;
  /** after the run (and aggregate): the columns of these recipes' last completed runs (a join recipe waits for one still running), by key */
  join?: (JoinSpec & { recipeId: string })[];
  contacts?: ContactsOptions;
  shopify?: ShopifyOptions;
  text?: TextOptions;
  /** images mode: which images (all when absent) */
  images?: ImagesOptions;
  options: RunOptions;
  cleaning?: Partial<CleanOptions> | false;
  unblocker?: Partial<UnblockerPolicy>;
  preActions?: PreAction[];
  key?: string;
  requiresSession?: boolean;
  /** false: the user takes responsibility for ignoring robots.txt */
  respectRobots?: boolean;
  /** why robots.txt is not followed: the user's permission in a few words */
  robotsReason?: string;
  browser?: "auto" | "chrome" | "headless";
  sinks?: SinkRef[];
  schedule?: { cron: string; enabled: boolean };
};
