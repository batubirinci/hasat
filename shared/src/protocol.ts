import type { DetailsAction, PaginationMethod, Row, RunOptions } from "./index";

/** Derived from the "key" in extension/static/manifest.json; the daemon accepts WebSocket connections only from this origin. */
export const EXTENSION_ID = "mmighnkhdbjchimcjjmadacfbkdkehlo";
export const DEFAULT_PORT = 7878;

export type Instance = "chrome" | "headless";
/** A field given as plain CSS (by an agent): relative to the list item in list mode, to the document in details mode. */
export type CssField = { name: string; css: string; attr?: string };
export type RemotePagination = { method: PaginationMethod | "auto"; nextCss?: string; maxPages?: number };
export type RemoteJob =
  /** item (from detect_lists) picks the list by its item signature; candidate (index) is the fallback and the tiebreak. */
  | { mode: "list"; url: string; candidate: number; item?: string; fields?: CssField[]; pagination: RemotePagination; options: RunOptions }
  | { mode: "details"; urls: string[]; fields?: CssField[]; actions: DetailsAction[]; options: RunOptions };
/** One list found on a page by detect_lists, best first. item = item signature (stable across loads), container = its first css selector. */
export type Candidate = { index: number; item: string; container: string; count: number; fields: string[]; sample: Row[] };
export type RemoteStatus = "completed" | "failed" | "cancelled";

/**
 * Handshake (the token never crosses the wire): daemon → challenge{nonce}; extension → hello{mac = HMAC(token, "ext|"+nonce)};
 * daemon → welcome{mac = HMAC(token, "daemon|"+nonce)}. The extension acts on nothing until the welcome mac checks out.
 */
/** extension → daemon */
export type ToDaemon =
  | { type: "hello"; mac: string; instance: Instance; version: string }
  | { type: "ping" }
  | { type: "reply"; reqId: string; ok: boolean; result?: unknown; error?: string }
  | { type: "rows"; runId: string; startIdx: number; rows: Row[] }
  | { type: "progress"; runId: string; done: number; total?: number; message?: string }
  | { type: "done"; runId: string; status: RemoteStatus; error?: string };

/** daemon → extension */
export type ToExtension =
  | { type: "challenge"; nonce: string }
  | { type: "welcome"; instanceId: string; mac: string }
  | { type: "pong" }
  | { type: "detect"; reqId: string; url: string }
  | { type: "run"; runId: string; job: RemoteJob }
  | { type: "cancel"; runId: string };
