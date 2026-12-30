import { AsyncLocalStorage } from "node:async_hooks";
import { isIP } from "node:net";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { domainToASCII } from "node:url";

export const TRAFFIC_DAY = 86_400_000;
const MAX_QUOTA = 100_000;
type Policy = { host: string; quota: number; last_seen: number };
type Decision = { allowed: true } | { allowed: false; retryAt: number; host: string };

function requireTime(now: number) {
  if (!Number.isSafeInteger(now) || now < 0 || now > Number.MAX_SAFE_INTEGER - TRAFFIC_DAY)
    throw new Error("Invalid site budget clock");
}

/** Exact IDNA hostname, not origin or registrable domain. Scheme, trailing dot and port do not create extra allowances. */
function hostKey(input: string): string {
  if (typeof input !== "string" || !input || input !== input.trim() || /[\s/@%'\\?#]/u.test(input))
    throw new Error("Enter a hostname only");
  if (input.startsWith("[") && input.endsWith("]") && isIP(input.slice(1, -1)) === 6)
    return new URL("http://" + input).hostname;
  if (input.includes(":")) throw new Error("Enter a hostname without a port");
  const host = domainToASCII(input.replace(/\.$/, "")).toLowerCase();
  if (!host || host.length > 253 || !host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))
    throw new Error("Invalid site hostname");
  return new URL("http://" + host).hostname;
}

export function createTrafficLedger(db: DatabaseSync, clock: () => number = Date.now) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS site_traffic_policy(
      host TEXT PRIMARY KEY, quota INTEGER NOT NULL CHECK(quota > 0), last_seen INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS site_traffic_events(host TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS site_traffic_recent ON site_traffic_events(host, at);
  `);
  const policy = db.prepare("SELECT * FROM site_traffic_policy WHERE host=?");
  const list = db.prepare("SELECT * FROM site_traffic_policy ORDER BY host");
  const active = db.prepare("SELECT 1 FROM site_traffic_policy LIMIT 1");
  const running = db.prepare("SELECT 1 FROM runs WHERE recipe_id IS NOT NULL AND status='running' LIMIT 1");
  const prune = db.prepare("DELETE FROM site_traffic_events WHERE host=? AND at<=?");
  const count = db.prepare("SELECT count(*) AS used FROM site_traffic_events WHERE host=? AND at>?");
  const boundary = db.prepare("SELECT at FROM site_traffic_events WHERE host=? AND at>? ORDER BY at LIMIT 1 OFFSET ?");
  const updateTime = db.prepare("UPDATE site_traffic_policy SET last_seen=? WHERE host=?");
  const add = db.prepare("INSERT INTO site_traffic_events(host,at) VALUES(?,?)");
  const waiting = new Map<string, Map<string, number>>();
  let startingLegacy = 0;

  function transaction<T>(begin: "BEGIN" | "BEGIN IMMEDIATE", run: () => T): T {
    db.exec(begin);
    try {
      const result = run();
      db.exec("COMMIT");
      return result;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  const usedBy = (host: string, now: number) => Number(count.get(host, now - TRAFFIC_DAY)!.used);
  const noLegacyRun = () => {
    if (startingLegacy || running.get()) throw new Error("Finish or cancel running recipes before changing the site budget");
  };
  function retryAt(host: string, limit: number, now: number, used: number): number | null {
    if (used < limit) return null;
    // Lowering the quota preserves receipts: several old reservations may need to expire before another request fits.
    const { at } = boundary.get(host, now - TRAFFIC_DAY, used - limit) as { at: number };
    return at + TRAFFIC_DAY;
  }
  // For a real clock, sample only within the serialized write transaction. Sampling before
  // BEGIN IMMEDIATE can mistake an ordinary, out-of-order contender for clock rollback.
  const checkedTime = (supplied?: number) => {
    const now = supplied === undefined ? clock() : supplied;
    requireTime(now);
    return now;
  };
  function configure(input: string, limit: number, hours = 24, supplied?: number) {
    const host = hostKey(input);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_QUOTA || hours !== 24)
      throw new Error("Budget must be 1–100000 requests in 24 hours");
    return transaction("BEGIN IMMEDIATE", () => {
      const now = checkedTime(supplied);
      noLegacyRun();
      const previous = policy.get(host) as Policy | undefined;
      if (previous && now < previous.last_seen) throw new Error("Site budget clock moved backwards");
      if (previous && limit > previous.quota) throw new Error("Increasing an active site budget is not allowed");
      db.prepare(`INSERT INTO site_traffic_policy(host,quota,last_seen) VALUES(?,?,?)
        ON CONFLICT(host) DO UPDATE SET quota=excluded.quota, last_seen=excluded.last_seen`).run(host, limit, now);
      return { host, limit, hours: 24 };
    });
  }
  function retire(input: string, supplied?: number) {
    const host = hostKey(input);
    return transaction("BEGIN IMMEDIATE", () => {
      const now = checkedTime(supplied);
      noLegacyRun();
      const p = policy.get(host) as Policy | undefined;
      if (!p) throw new Error("Unknown site budget");
      if (now < p.last_seen) throw new Error("Site budget clock moved backwards");
      if (usedBy(host, now)) throw new Error("Budget can only be removed after 24 hours without a request");
      prune.run(host, now - TRAFFIC_DAY);
      db.prepare("DELETE FROM site_traffic_policy WHERE host=?").run(host);
      return { host, removed: true };
    });
  }
  function reserve(url: URL, supplied?: number): Decision {
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
      throw new Error("Unrecognized site budget destination");
    const host = hostKey(url.hostname);
    // COMMIT before wire emission. Failed/uncertain attempts stay charged, including a crash after COMMIT.
    return transaction("BEGIN IMMEDIATE", () => {
      const now = checkedTime(supplied);
      const p = policy.get(host) as Policy | undefined;
      if (!p) return { allowed: true };
      if (now < p.last_seen) throw new Error("Site budget clock moved backwards; no request sent");
      updateTime.run(now, host);
      prune.run(host, now - TRAFFIC_DAY);
      const next = retryAt(host, p.quota, now, usedBy(host, now));
      if (next !== null) return { allowed: false, host, retryAt: next };
      add.run(host, now);
      return { allowed: true };
    });
  }
  function status(supplied?: number) {
    return transaction("BEGIN", () => {
      // A deferred SQLite read transaction takes its snapshot on the first read.
      const snapshot = list.all() as Policy[];
      const now = checkedTime(supplied);
      return snapshot.map(p => {
        const safeNow = Math.max(now, p.last_seen);
        const used = usedBy(p.host, safeNow);
        const runIds = [...(waiting.get(p.host)?.keys() ?? [])];
        return { host: p.host, limit: p.quota, hours: 24, used, waiting: runIds.length, runIds,
          retryAt: retryAt(p.host, p.quota, safeNow, used), clockBlocked: now < p.last_seen };
      });
    });
  }
  /** Wait without a socket. Multiple request lanes from one run appear as one waiting job. */
  async function acquire(url: URL, runId: string, signal: AbortSignal) {
    let release: (() => void) | undefined;
    try {
      for (;;) {
        signal.throwIfAborted();
        const decision = reserve(url);
        if (decision.allowed) return;
        if (!release) {
          const group = waiting.get(decision.host) ?? new Map<string, number>();
          waiting.set(decision.host, group);
          group.set(runId, (group.get(runId) ?? 0) + 1);
          release = () => {
            const left = (group.get(runId) ?? 1) - 1;
            if (left) group.set(runId, left); else group.delete(runId);
            if (!group.size) waiting.delete(decision.host);
          };
        }
        await sleep(Math.max(1, Math.min(TRAFFIC_DAY, decision.retryAt - clock())), undefined, { signal, ref: false });
      }
    } finally {
      release?.();
    }
  }
  return { configure, retire, reserve, status, acquire, active: () => Boolean(active.get()), enterLegacy: () => {
    startingLegacy++;
    let done = false;
    return () => { if (!done) { startingLegacy--; done = true; } };
  } };
}

export type TrafficLedger = ReturnType<typeof createTrafficLedger>;
/** A local restriction is not evidence that the remote site is down. */
export class SiteBudgetError extends Error {}
export class BudgetCancelled extends SiteBudgetError {}
type Context = { traffic: TrafficLedger; runId: string; signal: AbortSignal; origins?: ReadonlySet<string>;
  checkRules?: (url: URL) => Promise<void>; checkingRules?: boolean };
const current = new AsyncLocalStorage<Context>();
export const recipeBudgetContext = () => current.getStore();
export const withRecipeBudget = <T>(ctx: Context, run: () => T): T => current.run(ctx, run);

/** Fetching site rules cannot recursively request its own rules. The traffic ledger still applies to every attempt. */
export function asBudgetRulesProbe<T>(run: () => T): T {
  const ctx = current.getStore();
  return ctx ? current.run({ ...ctx, checkingRules: true }, run) : run();
}
