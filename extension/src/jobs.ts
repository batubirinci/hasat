import type { DetailsStep, PaginationSpec, Row, RunOptions } from "@scraper61/shared";
import type { ConcreteList } from "./core/extract";
import type { TableStatus } from "./db";

export type ListJob = { kind: "list"; title: string; url: string; tabId: number; list: ConcreteList; pagination: PaginationSpec; options: RunOptions; clean: boolean };
export type DetailsJob = { kind: "details"; title: string; url: string; urls: string[]; steps: DetailsStep[]; options: RunOptions; clean: boolean };
export type Job = ListJob | DetailsJob;

export type Emit = { rows(rows: Row[], startIdx: number): Promise<void>; progress(done: number, total?: number, message?: string): void };
export type JobProgress = { progress: true; count: number; done?: number; total?: number; message?: string };
export type JobResult = { finished: true; tableId: number; status: TableStatus; count: number; ms: number; error: string };
