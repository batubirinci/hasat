import type { DetailsAction, PaginationMethod, Row, RunOptions } from "./index";

/** Derived from the "key" in extension/static/manifest.json; the daemon accepts WebSocket connections only from this origin. */
export const EXTENSION_ID = "mmighnkhdbjchimcjjmadacfbkdkehlo";
export const DEFAULT_PORT = 7878;

export type Instance = "chrome" | "headless";
/** A field given as plain CSS (by an agent): relative to the list item in list mode, to the document in details mode. */
export type CssField = { name: string; css: string; attr?: string };
export type RemotePagination = { method: PaginationMethod | "auto"; nextCss?: string; maxPages?: number };
export type RemoteJob =
  | { mode: "list"; url: string; candidate: number; fields?: CssField[]; pagination: RemotePagination; options: RunOptions }
  | { mode: "details"; urls: string[]; fields?: CssField[]; actions: DetailsAction[]; options: RunOptions };
/** One list found on a page by detect_lists, best first. */
export type Candidate = { index: number; count: number; fields: string[]; sample: Row[] };
export type RemoteStatus = "completed" | "failed" | "cancelled";

/** extension → daemon */
export type ToDaemon =
  | { type: "hello"; token: string; instance: Instance; version: string }
  | { type: "ping" }
  | { type: "reply"; reqId: string; ok: boolean; result?: unknown; error?: string }
  | { type: "rows"; runId: string; startIdx: number; rows: Row[] }
  | { type: "progress"; runId: string; done: number; total?: number; message?: string }
  | { type: "done"; runId: string; status: RemoteStatus; error?: string };

/** daemon → extension */
export type ToExtension =
  | { type: "welcome"; instanceId: string }
  | { type: "pong" }
  | { type: "detect"; reqId: string; url: string }
  | { type: "run"; runId: string; job: RemoteJob }
  | { type: "cancel"; runId: string };
