import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { EXTENSION_ID } from "@scraper61/shared";
import { encodeMessage, installNative, readMessage } from "../src/native";

// The built cli behind the installed wrapper, as Chrome would start it — in temp dirs, never the user's browser or ~/.scraper61.
it("install-native wrapper + built cli answer a framed pair request with the token and port", async () => {
  const homeDir = mkdtempSync(join(tmpdir(), "s61-native-e2e-"));
  mkdirSync(join(homeDir, "Library/Application Support/Google/Chrome"), { recursive: true });
  const home = join(homeDir, ".scraper61");
  const cliPath = join(process.cwd(), "daemon/dist/cli.mjs");
  const env = { SCRAPER61_HOME: home, SCRAPER61_PORT: "17979" };
  const [wrapper] = installNative({ platform: "darwin", homeDir, scraperHome: home, nodePath: process.execPath, cliPath, env });
  const child = spawn(wrapper, [`chrome-extension://${EXTENSION_ID}/`], { stdio: ["pipe", "pipe", "inherit"], env: {} });
  child.stdin.end(encodeMessage({ type: "pair" }));
  const reply = await readMessage(child.stdout);
  expect(reply).toEqual({ token: readFileSync(join(home, "token"), "utf8").trim(), port: 17979 });
  expect(await new Promise((r) => child.on("exit", r))).toBe(0);
});
