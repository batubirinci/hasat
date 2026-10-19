/// <reference types="node" />
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EXTENSION_ID } from "@scraper61/shared";

const manifest = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../static/manifest.json"), "utf8"));

describe("extension identity", () => {
  it("manifest key produces EXTENSION_ID", () => {
    const hex = createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex").slice(0, 32);
    const id = [...hex].map((h) => String.fromCharCode(97 + parseInt(h, 16))).join("");
    expect(id).toBe(EXTENSION_ID);
  });
  it("asks for alarms (keep-alive) and does not expose pair.html to the web", () => {
    expect(manifest.permissions).toContain("alarms");
    expect(manifest.permissions).toContain("nativeMessaging"); // automatic pairing (scraper61 install-native)
    expect(manifest.web_accessible_resources).toBeUndefined();
    expect(Number(manifest.minimum_chrome_version)).toBeGreaterThanOrEqual(120); // 30-s alarms
  });
  it("cookies and downloads only as optional permissions, asked when the user allows a session / downloads images", () => {
    expect(manifest.permissions).not.toContain("cookies");
    expect(manifest.permissions).not.toContain("downloads");
    expect(manifest.optional_permissions).toEqual(["cookies", "downloads"]);
  });
});
