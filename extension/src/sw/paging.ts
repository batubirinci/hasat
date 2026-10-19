import type { PaginationSpec, RemotePagination, SelectorSet } from "@scraper61/shared";
import type { NextButton } from "../core/autodetect";
import { send } from "./tabs";

export const cssSet = (css: string): SelectorSet => ({ candidates: [{ type: "css", value: css }] });

/** A daemon job's pagination on the open page: a picked next (recipes), CSS (agents), or "auto": the next/load-more control after container, else scroll. */
export async function pagingFor(tabId: number, p: RemotePagination, container?: string): Promise<PaginationSpec> {
  const base = { maxPages: p.maxPages, delays: p.delays };
  if (p.method !== "auto") return { ...base, method: p.method, next: p.next ?? (p.nextCss ? cssSet(p.nextCss) : undefined) };
  const { next } = await send<{ next: NextButton | null }>(tabId, { cmd: "findNext", container });
  // no next/load-more control: try infinite scroll (it stops by itself after two scrolls without new rows)
  return next ? { ...base, method: next.navigates ? "navigate" : "click_button", next: next.selector } : { ...base, method: "scroll" };
}
