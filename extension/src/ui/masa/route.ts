/** The masa's pages, addressed by the URL hash: #/runs, #/runs/panel/12, #/runs/daemon/<uuid>, #/recipes, #/recipes/<id>, #/workspace, #/pdf, #/connections, #/settings. */
export type Route =
  | { page: "runs" }
  | { page: "catalog-match" }
  | { page: "run"; source: "panel"; id: number }
  | { page: "run"; source: "daemon"; id: string }
  | { page: "recipes" }
  | { page: "workspace" }
  | { page: "pdf" }
  | { page: "recipe"; id: string }
  | { page: "connections" }
  | { page: "settings" };

/** The nav sections; a run belongs to Çalıştırmalar, a recipe page to Tarifler. */
export type Section = "runs" | "recipes" | "workspace" | "connections" | "settings";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RECIPE_ID = /^[A-Za-z0-9_-]{1,100}$/; // the daemon's recipe id rule

/** The route of a hash; anything unknown is the runs list. */
export function parseRoute(hash: string): Route {
  const [a, b, c, ...rest] = hash.replace(/^#\/?/, "").split("/");
  if (a === "pdf" && b === undefined) return { page:"pdf" };
  if (a === "workspace" && b === undefined) return { page:"workspace" };
  if (a === "catalog-match" && b === undefined) return { page:"catalog-match" };
  if (a === "runs" && b === "panel" && /^[1-9]\d{0,15}$/.test(c ?? "") && !rest.length) return { page: "run", source: "panel", id: Number(c) };
  if (a === "runs" && b === "daemon" && UUID.test(c ?? "") && !rest.length) return { page: "run", source: "daemon", id: c.toLowerCase() };
  if (a === "recipes" && b && RECIPE_ID.test(b) && c === undefined) return { page: "recipe", id: b };
  if ((a === "recipes" || a === "connections" || a === "settings") && !b) return { page: a };
  return { page: "runs" };
}

export const routeHash = (r: Route): string => (r.page === "run" ? `#/runs/${r.source}/${r.id}` : r.page === "recipe" ? `#/recipes/${r.id}` : `#/${r.page}`);

export const sectionOf = (r: Route): Section => (r.page === "pdf" || r.page === "run" || r.page === "catalog-match" ? "runs" : r.page === "recipe" ? "recipes" : r.page);

/** Where the old data page (table.html?id=N) now lives in the masa. */
export function fromTablePage(search: string): string {
  const id = Number(new URLSearchParams(search).get("id"));
  return `masa.html${routeHash(Number.isSafeInteger(id) && id > 0 ? { page: "run", source: "panel", id } : { page: "runs" })}`;
}
