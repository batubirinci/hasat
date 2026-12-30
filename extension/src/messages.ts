import type { ContactsOptions, DetailsStep, Field, PreAction, RecipeList, Row, SelectorSet, UnblockerPolicy } from "@hasat/shared";
import type { ConcreteList } from "./core/extract";

export type PickKind = "list" | "button" | "field";

export type ContentMsg =
  | { cmd: "pick"; kind: PickKind; id: string; lang?: "tr" | "en" }
  | { cmd: "pickBestList" }
  | { cmd: "cancelPick" }
  /** grow: an automatic list may add the columns a series needs (readList); a run's first read leaves it false */
  | { cmd: "extractList"; list: ConcreteList; grow?: boolean; withSource?: boolean }
  /** the kinds of the elements each column of the list reads on the page (a list over several URLs: its first page's) */
  | { cmd: "listKinds"; list: ConcreteList }
  | { cmd: "scrollBottom" }
  | { cmd: "netIdle" }
  | { cmd: "click"; target: SelectorSet }
  | { cmd: "preActions"; actions: PreAction[] }
  | { cmd: "extractPage"; steps: DetailsStep[] }
  | { cmd: "pageInfo" }
  /** the page's embedded data (__NEXT_DATA__, RSC, JSON scripts, JSON-LD) as capture records */
  | { cmd: "embedded" }
  /** item: an agent's item css, answered with where it points among the lists (match, matchItem) */
  | { cmd: "detectLists"; item?: string }
  | { cmd: "findNext"; container?: string }
  | { cmd: "resolveList"; list: RecipeList }
  | { cmd: "links" }
  | { cmd: "contacts"; options: ContactsOptions }
  | { cmd: "images" }
  | { cmd: "mapsFeed" }
  | { cmd: "unblock"; policy: UnblockerPolicy }
  | { cmd: "probe" }
  /** whether the page shows a sign-in wall (asked once a list ran out) */
  | { cmd: "signInWall" };

/** The panel's "Bu sayfada" probe: Shopify markers in the page, the best detected list (items, next/load-more control present) and the main text's word count. */
export type PageFacts = { shopify: boolean; list: { count: number; next: boolean } | null; words: number };

export type PickedList = { type: "picked"; id: string; kind: "list"; list: ConcreteList; count: number; sample: Row[] };
export type PickedButton = { type: "picked"; id: string; kind: "button"; selector: SelectorSet; text: string; destructive?: boolean };
export type PickedField = { type: "picked"; id: string; kind: "field"; fields: Field[] };
export type PickCancelled = { type: "picked"; id: string; kind: PickKind; cancelled: true; error?: string };
export type Picked = PickedList | PickedButton | PickedField;
