import type { CleanOptions } from "./clean";
import type { PathField } from "./jsonpath";
import type { DetailsStep, Field, RunOptions, SelectorSet } from "./index";
import type { ContactsOptions, ShopifyOptions, TextOptions, UnblockerPolicy } from "./modes";
import type { CssField, RemotePagination } from "./protocol";

/** A list in a recipe. item omitted (legacy import) = the container's most common child signature; fields "auto" = detected on the page at run time. */
export type RecipeList = { container: SelectorSet; item?: string; fields: Field[] | "auto"; deep?: boolean };
export type RecipeMode = "list" | "details" | "api" | "json" | "contacts" | "images" | "shopify" | "maps" | "text";
export type FileSinkType = "csv" | "json" | "jsonl" | "xlsx" | "sqlite";
/** A sink name from ~/.hasat/config.json (where secrets live), or an inline file sink: a recipe never holds secrets. */
export type SinkRef = string | { type: FileSinkType } | { type: "images_dir"; template?: string };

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
  contacts?: ContactsOptions;
  shopify?: ShopifyOptions;
  text?: TextOptions;
  options: RunOptions;
  cleaning?: Partial<CleanOptions> | false;
  unblocker?: Partial<UnblockerPolicy>;
  key?: string;
  requiresSession?: boolean;
  /** false: the user takes responsibility for ignoring robots.txt */
  respectRobots?: boolean;
  browser?: "auto" | "chrome" | "headless";
  sinks?: SinkRef[];
  schedule?: { cron: string; enabled: boolean };
};
