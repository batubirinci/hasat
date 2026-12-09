import { join } from "node:path";
import { runScheduled, type Deps } from "./api";
import { dbFile, loadFileConfig, type Config } from "./config";
import { createDirectBrowser } from "./direct_browser";
import { FastEngine } from "./fast_engine";
import { createHeadless } from "./headless";
import { createHub } from "./hub";
import { createScheduler } from "./scheduler";
import { startServer } from "./server";
import { openStore } from "./store";

const NO_CHROME =
  'No Chrome with the Hasat extension is connected. Run `node daemon/dist/cli.mjs install-native` once in the Hasat folder and reload the extension (macOS/Linux), or paste the token from `node daemon/dist/cli.mjs token` in Chrome → Hasat masası → Bağlantılar (Connections); or use browser: "headless".';

export async function startDaemon(base: Config): Promise<{ close(): Promise<void> }> {
  const cfg: Config = { ...base, ...loadFileConfig(base.home) }; // a bad config.json stops the start with a clear error
  const store = openStore(dbFile(cfg.home));
  const hub = createHub();
  const headless = createHeadless(cfg, hub);
  const fastEngine = new FastEngine({
    robots: { dbPath: join(cfg.home, "robots-cache.db") },
  });
  const directBrowser = createDirectBrowser({
    cfg,
    acquireLease: headless.acquireDirectLease,
    robotsCheck: async (url) => {
      const r = await fastEngine.robots.check(url, { respectRobots: true });
      return r.allowed
        ? { allowed: true, crawlDelayMs: r.crawlDelayMs }
        : { allowed: false, rule: r.rule, reason: r.error ?? r.reason };
    },
  });
  const deps: Deps = {
    cfg,
    store,
    hub,
    session: headless.session,
    fastEngine,
    directBrowser,
    async instance(browser) {
      if (browser !== "headless") {
        const c = hub.pick("chrome");
        if (c) return c;
        if (browser === "chrome") throw new Error(NO_CHROME);
      }
      return headless.ensure();
    },
  };
  const scheduler = createScheduler((id) => runScheduled(deps, id));
  deps.scheduler = scheduler;
  let closing: Promise<void> | null = null;
  let server: Awaited<ReturnType<typeof startServer>>;
  const close = () =>
    (closing ??= (async () => {
      scheduler.stop();
      await directBrowser.close().catch(() => {});
      await headless.close();
      await server?.close();
      fastEngine.close();
      store.close();
    })());
  try {
    server = await startServer(deps, () => void close().then(() => process.exit(0)));
  } catch (e) {
    fastEngine.close();
    store.close();
    throw e;
  }
  store.recoverOrphans(); // only now: a second daemon that fails to bind must not touch the live one's runs
  for (const r of store.listRecipes()) scheduler.sync(r.id, r); // after recoverOrphans: an orphaned "running" run would block its recipe
  return { close };
}
