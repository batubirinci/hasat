import { existsSync } from "node:fs";
import { join } from "node:path";
import { chromium, type BrowserContext } from "playwright";
import { EXTENSION_ID, type SessionCookie } from "@scraper61/shared";
import type { Config } from "./config";
import type { Hub, HubConn } from "./hub";

const SAME_SITE = { no_restriction: "None", lax: "Lax", strict: "Strict", unspecified: "Lax" } as const;
/** A Chrome cookie as a Playwright session cookie: no expiry, so Chromium keeps it in memory and never writes it to the profile. */
export const toPlaywrightCookie = (c: SessionCookie) => ({
  name: c.name,
  value: c.value,
  domain: c.domain,
  path: c.path,
  secure: c.secure || c.sameSite === "no_restriction",
  httpOnly: c.httpOnly,
  sameSite: SAME_SITE[c.sameSite] ?? "Lax",
  expires: -1,
});

/**
 * Playwright options for the headless profile. The proxy (config.json headless.proxy) is read when the daemon starts, so
 * changing it needs `scraper61 stop`. Chromium sends loopback (the daemon's WebSocket) around the proxy.
 */
export function launchOptions(cfg: Config) {
  return {
    channel: "chromium", // full Chromium in new headless mode: the headless shell cannot load extensions
    headless: true,
    chromiumSandbox: true,
    args: [`--disable-extensions-except=${cfg.extensionDir}`, `--load-extension=${cfg.extensionDir}`],
    ...(cfg.proxy ? { proxy: cfg.proxy } : {}),
  };
}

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
    const c = await chromium.launchPersistentContext(join(cfg.home, "headless-profile"), launchOptions(cfg));
    ctx = c;
    c.on("close", () => {
      if (ctx === c) ctx = null;
    });
    try {
      const page = await c.newPage();
      await page.goto(`chrome-extension://${EXTENSION_ID}/pair.html#token=${cfg.token}&port=${cfg.port}&instance=headless`);
      return await hub.waitFor("headless", 30_000);
    } catch (e) {
      if (ctx === c) ctx = null; // pairing failed: don't leave a Chromium behind
      await c.close().catch(() => {});
      throw e;
    }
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
    /** use_session: the user's cookies for one run, in memory only (see toPlaywrightCookie). */
    async addCookies(cookies: SessionCookie[]) {
      if (!ctx) throw new Error("the headless browser is not running");
      await ctx.addCookies(cookies.map(toPlaywrightCookie));
    },
    /** Drops domain's (and its subdomains') cookies from the context after the run. */
    async clearCookies(domain: string) {
      await ctx?.clearCookies({ domain: new RegExp(`(^|\\.)${domain.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) });
    },
    close,
  };
}
