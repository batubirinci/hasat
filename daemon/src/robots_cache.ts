import { asBudgetRulesProbe, BudgetCancelled, recipeBudgetContext, SiteBudgetError } from "./site_budget";
import { isHtmlRobotsPayload, parseRobots, robotsDecision, robotsOriginKey, siteDown, type Reason, type RobotsRules } from "@hasat/shared";
import { createRequire } from "node:module";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import { fastHttpFetch, FastHttpError } from "./fast_http";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export type RobotsCacheStatus = "ok" | "missing" | "unreachable" | "site_down";

export type RobotsCacheEntry = {
  origin: string;
  status: RobotsCacheStatus;
  rules: RobotsRules;
  error?: string;
  fetchedAt: number;
  expiresAt: number;
};

export type RobotsOverrideAuditEntry = {
  timestamp: string;
  url: string;
  origin: string;
  robotsReason: string;
};

export type RobotsCheckResult = {
  allowed: boolean;
  reason?: Reason;
  rule?: string;
  crawlDelayMs?: number;
  error?: string;
  fromCache: boolean;
  overrideLogged?: boolean;
};

export type RobotsCacheOptions = {
  /** Optional SQLite database path for persistence across daemon restarts. Omit or pass ":memory:" for ephemeral tests. */
  dbPath?: string;
  /** TTL for successful / missing robots.txt entries (default 1 hour). */
  ttlMs?: number;
  /** TTL for unreachable / error entries (default 60 seconds; transient timeouts use <= 15 s). */
  errorTtlMs?: number;
  /** Per-request timeout when fetching /robots.txt (default 8000 ms). */
  timeoutMs?: number;
  /** Explicit allowPrivate override (default: follows fastHttpFetch same-host local dev policy). */
  allowPrivate?: boolean;
};

const DEFAULT_TTL_MS = 60 * 60 * 1000;
const DEFAULT_ERROR_TTL_MS = 60 * 1000;
const TRANSIENT_TIMEOUT_ERROR_TTL_MS = 15 * 1000;
const DEFAULT_TIMEOUT_MS = 8_000;

/**
 * Persistent (optional SQLite-backed) RFC 9309 robots.txt cache with TTL, fast timeout,
 * 0 unauthorized Disallow accesses, and transparent audit logging for explicit overrides.
 */
export class RobotsCache {
  private readonly mem = new Map<string, RobotsCacheEntry>();
  private readonly auditLog: RobotsOverrideAuditEntry[] = [];
  private readonly db: DatabaseSyncType | null;
  private readonly ttlMs: number;
  private readonly errorTtlMs: number;
  private readonly timeoutMs: number;
  private readonly allowPrivate?: boolean;
  private readonly inflight = new Map<string, Promise<RobotsCacheEntry>>();

  constructor(opts: RobotsCacheOptions = {}) {
    this.ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
    this.errorTtlMs = opts.errorTtlMs ?? DEFAULT_ERROR_TTL_MS;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.allowPrivate = opts.allowPrivate;
    if (opts.dbPath) {
      this.db = new DatabaseSync(opts.dbPath);
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS robots_cache (
          origin TEXT PRIMARY KEY,
          status TEXT NOT NULL,
          rules_json TEXT NOT NULL,
          error TEXT,
          fetched_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS robots_override_audit (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          timestamp TEXT NOT NULL,
          url TEXT NOT NULL,
          origin TEXT NOT NULL,
          robots_reason TEXT NOT NULL
        );
      `);
    } else {
      this.db = null;
    }
  }

  private getCached(origin: string, now: number): RobotsCacheEntry | null {
    const m = this.mem.get(origin);
    if (m && m.expiresAt > now) return m;
    if (m) this.mem.delete(origin);

    if (this.db) {
      const row = this.db
        .prepare("SELECT origin, status, rules_json, error, fetched_at, expires_at FROM robots_cache WHERE origin = ?")
        .get(origin) as
        | { origin: string; status: RobotsCacheStatus; rules_json: string; error: string | null; fetched_at: number; expires_at: number }
        | undefined;
      if (row && row.expires_at > now) {
        const entry: RobotsCacheEntry = {
          origin: row.origin,
          status: row.status,
          rules: JSON.parse(row.rules_json) as RobotsRules,
          error: row.error ?? undefined,
          fetchedAt: row.fetched_at,
          expiresAt: row.expires_at,
        };
        this.mem.set(origin, entry);
        return entry;
      }
    }
    return null;
  }

  private putCached(entry: RobotsCacheEntry): void {
    this.mem.set(entry.origin, entry);
    if (this.db) {
      this.db
        .prepare(
          `INSERT INTO robots_cache (origin, status, rules_json, error, fetched_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(origin) DO UPDATE SET
             status = excluded.status,
             rules_json = excluded.rules_json,
             error = excluded.error,
             fetched_at = excluded.fetched_at,
             expires_at = excluded.expires_at`,
        )
        .run(entry.origin, entry.status, JSON.stringify(entry.rules), entry.error ?? null, entry.fetchedAt, entry.expiresAt);
    }
  }

  private recordOverride(url: string, origin: string, robotsReason: string): void {
    const item: RobotsOverrideAuditEntry = {
      timestamp: new Date().toISOString(),
      url,
      origin,
      robotsReason,
    };
    this.auditLog.push(item);
    if (this.auditLog.length > 500) this.auditLog.shift();
    if (this.db) {
      this.db
        .prepare("INSERT INTO robots_override_audit (timestamp, url, origin, robots_reason) VALUES (?, ?, ?, ?)")
        .run(item.timestamp, item.url, item.origin, item.robotsReason);
    }
  }

  private async fetchOriginEntry(origin: string): Promise<RobotsCacheEntry> {
    const now = Date.now();
    const robotsUrl = `${origin}/robots.txt`;
    try {
      const res = await fastHttpFetch(robotsUrl, {
        timeoutMs: this.timeoutMs,
        maxBytes: 512 * 1024,
        disableProtocolNative: true,
        allowPrivate: this.allowPrivate,
      });

      if (res.status >= 200 && res.status <= 299) {
        const body = res.text ?? "";
        const rules = isHtmlRobotsPayload(body) ? [] : parseRobots(body);
        const entry: RobotsCacheEntry = {
          origin,
          status: "ok",
          rules,
          fetchedAt: now,
          expiresAt: now + this.ttlMs,
        };
        this.putCached(entry);
        return entry;
      }

      // Per RFC 9309 §2.3.1.3: 4xx (including 404/410) means unavailable -> allow all
      if (res.status >= 400 && res.status <= 499) {
        const entry: RobotsCacheEntry = {
          origin,
          status: "missing",
          rules: [],
          fetchedAt: now,
          expiresAt: now + this.ttlMs,
        };
        this.putCached(entry);
        return entry;
      }

      // 5xx: temporarily unreachable -> disallow per RFC 9309 §2.3.1.4
      const entry: RobotsCacheEntry = {
        origin,
        status: "unreachable",
        rules: [],
        error: `robots.txt unreachable (HTTP ${res.status}) — every page counts as disallowed`,
        fetchedAt: now,
        expiresAt: now + this.errorTtlMs,
      };
      this.putCached(entry);
      return entry;
    } catch (err) {
      if (recipeBudgetContext()?.signal.aborted) throw new BudgetCancelled("Budgeted recipe cancelled");
      if (err instanceof SiteBudgetError) throw err;
      if (err instanceof FastHttpError && err.code === "ssrf_blocked") {
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      const isTransientTimeout = err instanceof FastHttpError && err.code === "timeout";
      const errTtl = isTransientTimeout ? Math.min(this.errorTtlMs, TRANSIENT_TIMEOUT_ERROR_TTL_MS) : this.errorTtlMs;
      // Probe origin root once to distinguish robots_unreachable from site_unreachable
      const rootUrl = `${origin}/`;
      try {
        await fastHttpFetch(rootUrl, {
          timeoutMs: Math.min(this.timeoutMs, 4_000),
          maxBytes: 4096,
          disableProtocolNative: true,
          allowPrivate: this.allowPrivate,
        });
        const entry: RobotsCacheEntry = {
          origin,
          status: "unreachable",
          rules: [],
          error: `robots.txt unreachable (${msg}) — every page counts as disallowed; ${rootUrl} answers`,
          fetchedAt: now,
          expiresAt: now + errTtl,
        };
        this.putCached(entry);
        return entry;
      } catch (rootErr) {
        if (recipeBudgetContext()?.signal.aborted) throw new BudgetCancelled("Budgeted recipe cancelled");
        if (rootErr instanceof SiteBudgetError) throw rootErr;
        const rootMsg = rootErr instanceof Error ? rootErr.message : String(rootErr);
        const rootTimedOut = rootErr instanceof FastHttpError && rootErr.code === "timeout";
        const downTtl = isTransientTimeout || rootTimedOut ? Math.min(this.errorTtlMs, TRANSIENT_TIMEOUT_ERROR_TTL_MS) : this.errorTtlMs;
        const host = new URL(origin).host;
        const entry: RobotsCacheEntry = {
          origin,
          status: "site_down",
          rules: [],
          error: siteDown(host, msg, rootUrl, rootMsg),
          fetchedAt: now,
          expiresAt: now + downTtl,
        };
        this.putCached(entry);
        return entry;
      }
    }
  }

  /**
   * Check whether fetching `url` is allowed under RFC 9309.
   * When `respectRobots === false`, requires an explicit `robotsReason` and records an audit entry.
   */
  async check(url: string, opts: { respectRobots?: boolean; robotsReason?: string } = {}): Promise<RobotsCheckResult> {
    const origin = robotsOriginKey(url);
    if (opts.respectRobots === false) {
      const reason = (opts.robotsReason ?? "").trim();
      if (!reason) {
        return {
          allowed: false,
          reason: "robots_disallowed",
          error: "respect_robots: false requires an explicit robots_reason with user permission",
          fromCache: false,
        };
      }
      this.recordOverride(url, origin, reason);
      return { allowed: true, fromCache: false, overrideLogged: true };
    }

    const now = Date.now();
    let entry = this.getCached(origin, now);
    let fromCache = true;

    if (!entry) {
      fromCache = false;
      let pending = this.inflight.get(origin);
      if (!pending) {
        pending = asBudgetRulesProbe(()=>this.fetchOriginEntry(origin)).finally(() => this.inflight.delete(origin));
        this.inflight.set(origin, pending);
      }
      try{entry=await pending;}catch(e){
        // An independent requester may share the in-flight rules read; its job wasn't cancelled.
        if(e instanceof BudgetCancelled && !recipeBudgetContext()?.signal.aborted)return this.check(url,opts);
        throw e;
      }
    }

    if (entry.status === "site_down") {
      return { allowed: false, reason: "site_unreachable", error: entry.error, fromCache };
    }
    if (entry.status === "unreachable") {
      return { allowed: false, reason: "robots_unreachable", error: entry.error, fromCache };
    }

    const dec = robotsDecision(entry.rules, url);
    if (!dec.allowed) {
      const pathname = (() => {
        try {
          return new URL(url).pathname;
        } catch {
          return url;
        }
      })();
      return {
        allowed: false,
        reason: "robots_disallowed",
        rule: dec.rule,
        crawlDelayMs: dec.crawlDelayMs,
        error: `robots.txt disallows ${pathname} (${dec.rule}) — pass respect_robots: false (with robots_reason) only if the user takes responsibility`,
        fromCache,
      };
    }

    return { allowed: true, crawlDelayMs: dec.crawlDelayMs, fromCache };
  }

  /** Return transparent audit log of explicit respect_robots: false overrides. */
  getOverrideAuditLog(): RobotsOverrideAuditEntry[] {
    if (this.db) {
      const rows = this.db
        .prepare("SELECT timestamp, url, origin, robots_reason FROM robots_override_audit ORDER BY id ASC")
        .all() as { timestamp: string; url: string; origin: string; robots_reason: string }[];
      return rows.map((r) => ({ timestamp: r.timestamp, url: r.url, origin: r.origin, robotsReason: r.robots_reason }));
    }
    return [...this.auditLog];
  }

  clear(): void {
    this.mem.clear();
    if (this.db) this.db.exec("DELETE FROM robots_cache");
  }

  close(): void {
    if (this.db) this.db.close();
  }
}
