import type { DetailsStep, PaginationSpec, PreAction, RemoteJob, Row, RunOptions, UnblockerPolicy } from "@hasat/shared";
import type { ConcreteList } from "./core/extract";
import type { TableStatus } from "./db";

/** unblocker = a daemon job's own policy on top of Settings (side-panel jobs use Settings). */
/** respectRobots: the daemon's choice; a side-panel run leaves it out (its URL list follows the robots.txt setting; its own tab is exempt) */
/** later: the list's columns came from an earlier start URL of the run (a list over several URLs): its first page is a later page, where they may grow */
export type ListJob = { kind: "list"; title: string; url: string; tabId: number; list: ConcreteList; pagination: PaginationSpec; options: RunOptions; clean: boolean; unblocker?: Partial<UnblockerPolicy>; respectRobots?: boolean; later?: boolean; preActions?: PreAction[] };
export type DetailsJob = { kind: "details"; title: string; url: string; urls: string[]; steps: DetailsStep[]; options: RunOptions; clean: boolean; unblocker?: Partial<UnblockerPolicy>; respectRobots?: boolean; preActions?: PreAction[] };
/** A side-panel run of a Phase-4 mode (contacts, images, shopify, maps): the daemon's job shape; tabId = the user's tab (maps). */
export type ModeJob = { kind: "mode"; title: string; url: string; job: RemoteJob; clean: boolean; tabId?: number };
export type Job = ListJob | DetailsJob | ModeJob;

export type Emit = { captureSources?: true; rows(rows: Row[], startIdx: number): Promise<void>; progress(done: number, total?: number, message?: string): void };
export type JobProgress = { progress: true; count: number; done?: number; total?: number; message?: string };
export type JobResult = { finished: true; tableId: number; status: TableStatus; count: number; ms: number; error: string };
