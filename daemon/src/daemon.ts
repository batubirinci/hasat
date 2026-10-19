import { join } from "node:path";
import { runScheduled, type Deps } from "./api";
import { loadFileConfig, type Config } from "./config";
import { createHeadless } from "./headless";
import { createHub } from "./hub";
import { createScheduler } from "./scheduler";
import { startServer } from "./server";
import { openStore } from "./store";

const NO_CHROME =
  'No Chrome with the scraper61 extension is connected. Run `node daemon/dist/cli.mjs install-native` once in the scraper61 folder and reload the extension (macOS/Linux), or paste the token from `node daemon/dist/cli.mjs token` in Chrome → scraper61 side panel → DAEMON; or use browser: "headless".';

export async function startDaemon(base: Config): Promise<{ close(): Promise<void> }> {
  const cfg: Config = { ...base, ...loadFileConfig(base.home) }; // a bad config.json stops the start with a clear error
  const store = openStore(join(cfg.home, "scraper61.db"));
  const hub = createHub();
  const headless = createHeadless(cfg, hub);
  const deps: Deps = {
    cfg,
    store,
    hub,
    session: headless.session,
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
      await headless.close();
      await server?.close();
      store.close();
    })());
  try {
    server = await startServer(deps, () => void close().then(() => process.exit(0)));
  } catch (e) {
    store.close();
    throw e;
  }
  store.recoverOrphans(); // only now: a second daemon that fails to bind must not touch the live one's runs
  for (const r of store.listRecipes()) scheduler.sync(r.id, r); // after recoverOrphans: an orphaned "running" run would block its recipe
  return { close };
}
