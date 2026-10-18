import { existsSync } from "node:fs";
import { join } from "node:path";
import { chromium, type BrowserContext } from "playwright";
import { EXTENSION_ID } from "@scraper61/shared";
import type { Config } from "./config";
import type { Hub, HubConn } from "./hub";

/** Chromium with the scraper61 extension, paired via pair.html; closes itself after an idle period. */
export function createHeadless(cfg: Config, hub: Hub) {
  let ctx: BrowserContext | null = null;
  let starting: Promise<HubConn> | null = null;
  let idle: NodeJS.Timeout | undefined;
  const idleMs = Number(process.env.SCRAPER61_HEADLESS_IDLE_MS) || 5 * 60_000;

  function arm() {
    clearTimeout(idle);
    idle = setTimeout(() => (hub.busy("headless") ? arm() : void close()), idleMs);
    idle.unref();
  }

  async function launch(): Promise<HubConn> {
    if (!existsSync(join(cfg.extensionDir, "manifest.json"))) throw new Error(`extension build not found at ${cfg.extensionDir} — run npm run build`);
    ctx = await chromium.launchPersistentContext(join(cfg.home, "headless-profile"), {
      channel: "chromium", // full Chromium in new headless mode: the headless shell cannot load extensions
      headless: true,
      args: [`--disable-extensions-except=${cfg.extensionDir}`, `--load-extension=${cfg.extensionDir}`],
    });
    ctx.on("close", () => (ctx = null));
    const page = await ctx.newPage();
    await page.goto(`chrome-extension://${EXTENSION_ID}/pair.html#token=${cfg.token}&port=${cfg.port}&instance=headless`);
    return hub.waitFor("headless", 30_000);
  }

  async function close() {
    clearTimeout(idle);
    const c = ctx;
    ctx = null;
    await c?.close().catch(() => {});
  }

  return {
    async ensure(): Promise<HubConn> {
      const ready = hub.pick("headless");
      if (!ready) starting ??= (ctx ? hub.waitFor("headless", 30_000) : launch()).finally(() => (starting = null));
      const conn = ready ?? (await starting!);
      arm();
      return conn;
    },
    close,
  };
}
