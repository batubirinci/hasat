import type { CleanOptions } from "./clean";
import type { DetailsStep, Field, RunOptions, SelectorSet } from "./index";
import type { ContactsOptions, ShopifyOptions, TextOptions, UnblockerPolicy } from "./modes";
import type { CssField, RemotePagination } from "./protocol";

/** A list in a recipe. item omitted (legacy import) = the container's most common child signature; fields "auto" = detected on the page at run time. */
export type RecipeList = { container: SelectorSet; item?: string; fields: Field[] | "auto"; deep?: boolean };
export type RecipeMode = "list" | "details" | "api" | "contacts" | "images" | "shopify" | "maps" | "text";
export type FileSinkType = "csv" | "json" | "jsonl" | "xlsx" | "sqlite";
/** A sink name from ~/.scraper61/config.json (where secrets live), or an inline file sink: a recipe never holds secrets. */
export type SinkRef = string | { type: FileSinkType } | { type: "images_dir"; template?: string };

/**
 * Stored in the daemon's SQLite (the scheduler runs there). A list recipe is either panel-picked (list + pagination.next)
 * or agent-style (item/candidate re-detect the list, optional CSS fields, pagination "auto").
 */
export type Recipe = {
  kind: "scraper61/recipe";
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
  api?: { urlPattern: string; itemsPath: string };
  contacts?: ContactsOptions;
  shopify?: ShopifyOptions;
  text?: TextOptions;
  options: RunOptions;
  cleaning?: Partial<CleanOptions> | false;
  unblocker?: Partial<UnblockerPolicy>;
  key?: string;
  requiresSession?: boolean;
  browser?: "auto" | "chrome" | "headless";
  sinks?: SinkRef[];
  schedule?: { cron: string; enabled: boolean };
};
