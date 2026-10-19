import type { DetailsStep, PaginationSpec, RemoteJob, Row, RunOptions, UnblockerPolicy } from "@scraper61/shared";
import type { ConcreteList } from "./core/extract";
import type { TableStatus } from "./db";

/** unblocker = a daemon job's own policy on top of Settings (side-panel jobs use Settings). */
export type ListJob = { kind: "list"; title: string; url: string; tabId: number; list: ConcreteList; pagination: PaginationSpec; options: RunOptions; clean: boolean; unblocker?: Partial<UnblockerPolicy> };
export type DetailsJob = { kind: "details"; title: string; url: string; urls: string[]; steps: DetailsStep[]; options: RunOptions; clean: boolean; unblocker?: Partial<UnblockerPolicy> };
/** A side-panel run of a Phase-4 mode (contacts, images, shopify, maps): the daemon's job shape; tabId = the user's tab (maps). */
export type ModeJob = { kind: "mode"; title: string; url: string; job: RemoteJob; clean: boolean; tabId?: number };
export type Job = ListJob | DetailsJob | ModeJob;

export type Emit = { rows(rows: Row[], startIdx: number): Promise<void>; progress(done: number, total?: number, message?: string): void };
export type JobProgress = { progress: true; count: number; done?: number; total?: number; message?: string };
export type JobResult = { finished: true; tableId: number; status: TableStatus; count: number; ms: number; error: string };
