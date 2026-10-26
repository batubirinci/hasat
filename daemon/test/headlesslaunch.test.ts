import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Hub, HubConn } from "../src/hub";

// a stand-in Chromium: launchPersistentContext gives a context whose close waits for `gate`
const pw = vi.hoisted(() => ({ launches: 0, closes: 0, gate: Promise.resolve() as Promise<void> }));
vi.mock("playwright", () => ({
  chromium: {
    launch: async () => ({ newBrowserCDPSession: async () => ({ send: async () => ({ userAgent: "Mozilla/5.0 Chrome/156.0.0.0" }) }), close: async () => {} }),
    launchPersistentContext: async () => {
      pw.launches++;
      return {
        on: () => {},
        newPage: async () => ({ goto: async () => {} }),
        close: async () => {
          pw.closes++;
          await pw.gate;
        },
      };
    },
  },
}));
const { createHeadless, refreshStaleWorker } = await import("../src/headless");

function setup() {
  const home = mkdtempSync(join(tmpdir(), "hasat-hl-"));
  const ext = join(home, "ext");
  mkdirSync(ext);
  writeFileSync(join(ext, "manifest.json"), "{}");
  writeFileSync(join(ext, "sw.js"), "build 1");
  const profile = join(home, "headless-profile");
  const worker = join(profile, "Default", "Service Worker");
  mkdirSync(worker, { recursive: true });
  const hub = { pick: () => undefined, busy: () => false, waitFor: async () => ({ id: "h", kind: "headless" }) as HubConn } as unknown as Hub;
  const h = createHeadless({ home, port: 1, token: "t", extensionDir: ext }, hub);
  return { home, ext, profile, worker, marker: join(profile, "hasat-extension-build"), h };
}
const roots: string[] = [];
afterEach(() => {
  pw.launches = pw.closes = 0;
  pw.gate = Promise.resolve();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

describe("headless launch and the cached extension worker", () => {
  it("writes the build marker once the browser is up; a marker it cannot write fails nothing and leaves no browser behind", async () => {
    const s = setup();
    roots.push(s.home);
    await s.h.ensure();
    expect(readFileSync(s.marker, "utf8")).toMatch(/^[0-9a-f]{64}$/);
    await s.h.close();
    const t = setup();
    roots.push(t.home);
    mkdirSync(t.marker, { recursive: true }); // the marker path is unwritable
    await expect(t.h.ensure()).resolves.toMatchObject({ kind: "headless" });
    expect(existsSync(t.worker)).toBe(false); // no readable marker: wiped
    await t.h.close();
    expect(pw.closes).toBe(2); // the second browser was tracked and closed, not left running
  });

  it("never wipes a profile another Chromium holds (its SingletonLock, a dangling symlink), and then writes no marker", () => {
    const s = setup();
    roots.push(s.home);
    symlinkSync("otherhost-4242", join(s.profile, "SingletonLock"));
    expect(refreshStaleWorker(s.profile, s.ext)).toBeNull();
    expect(existsSync(s.worker)).toBe(true);
    rmSync(join(s.profile, "SingletonLock"));
    expect(refreshStaleWorker(s.profile, s.ext)).toMatch(/^[0-9a-f]{64}$/);
    expect(existsSync(s.worker)).toBe(false);
  });

  it("a launch while the old browser is still closing waits for it to leave the profile before touching the profile", async () => {
    const s = setup();
    roots.push(s.home);
    await s.h.ensure();
    writeFileSync(join(s.ext, "sw.js"), "build 2"); // a rebuild: the next launch wipes the worker
    mkdirSync(s.worker, { recursive: true });
    let leave!: () => void;
    pw.gate = new Promise<void>((r) => (leave = r));
    const closing = s.h.close();
    const next = s.h.ensure();
    await new Promise((r) => setTimeout(r, 20));
    expect(pw.launches).toBe(1);
    expect(existsSync(s.worker)).toBe(true); // nothing wiped under the exiting browser
    leave();
    await closing;
    await next;
    expect(pw.launches).toBe(2);
    expect(existsSync(s.worker)).toBe(false);
    await s.h.close();
  });
});
