import type { Row } from "@hasat/shared";
import { MAX_CATALOG } from "../../core/catalogIdentity";
import { readCatalogSnapshot } from "../../db";
import { daemonCall } from "../daemon";
import type { DaemonRunPage } from "./RunView";
import type { RunItem } from "./runs";

/** Completed runs only; discard the whole comparison if a page or advertised row count changes. */
export async function readCatalog(item: RunItem, cancelled: () => boolean = () => false,read=daemonCall): Promise<Row[]> {
  const rt = item.route;
  if (rt.page !== "run" || item.status !== "completed") throw new Error("incomplete");
  if (item.rows > MAX_CATALOG) throw new RangeError("catalog-limit");
  if (rt.source === "panel") return readCatalogSnapshot(rt.id, item.rows, MAX_CATALOG);
  const rows: Row[] = [];
  for (;;) {
    if (cancelled()) throw new Error("cancelled");
    const offset = rows.length;
    const page = await read<DaemonRunPage>("get_run", {
      run_id: rt.id,
      offset,
      limit: 500,
      max_cell_chars: 0,
      max_response_chars: 0,
    });
    if (
      page.run_id !== rt.id ||
      page.status !== "completed" ||
      page.row_count !== item.rows ||
      !Array.isArray(page.rows) ||
      rows.length + page.rows.length > item.rows
    )
      throw new Error("incomplete");
    rows.push(...page.rows);
    if (page.next_offset === null) {
      if (rows.length !== item.rows) throw new Error("incomplete");
      return rows;
    }
    if (!page.rows.length || page.next_offset !== rows.length || page.next_offset >= item.rows) throw new Error("incomplete");
  }
}
