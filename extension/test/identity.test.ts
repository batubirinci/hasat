/// <reference types="node" />
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EXTENSION_ID } from "@hasat/shared";

const STATIC = join(dirname(fileURLToPath(import.meta.url)), "../static");
const manifest = JSON.parse(readFileSync(join(STATIC, "manifest.json"), "utf8"));

describe("extension identity", () => {
  it("is named Hasat; the description is localized (en default, tr)", () => {
    expect(manifest.name).toBe("Hasat");
    expect(manifest.action.default_title).toBe("Hasat");
    expect(manifest.default_locale).toBe("en");
    expect(manifest.description).toBe("__MSG_extDescription__");
    for (const lang of ["en", "tr"]) {
      const messages = JSON.parse(readFileSync(join(STATIC, "_locales", lang, "messages.json"), "utf8"));
      expect(messages.extDescription.message, lang).toMatch(/\S{3}/);
    }
  });
  it("has the h monogram as toolbar and extension icon (16/32/48/128 PNGs) and ships the Fraunces licence", () => {
    for (const set of [manifest.icons, manifest.action.default_icon]) {
      expect(Object.keys(set)).toEqual(["16", "32", "48", "128"]);
      for (const file of Object.values(set) as string[]) expect(existsSync(join(STATIC, file)), file).toBe(true);
    }
    expect(readFileSync(join(STATIC, "fonts/OFL.txt"), "utf8")).toContain("SIL OPEN FONT LICENSE");
  });
  it("manifest key produces EXTENSION_ID", () => {
    const hex = createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex").slice(0, 32);
    const id = [...hex].map((h) => String.fromCharCode(97 + parseInt(h, 16))).join("");
    expect(id).toBe(EXTENSION_ID);
  });
  it("asks for alarms (keep-alive) and does not expose pair.html to the web", () => {
    expect(manifest.permissions).toContain("alarms");
    expect(manifest.permissions).toContain("nativeMessaging"); // automatic pairing (hasat install-native)
    expect(manifest.web_accessible_resources).toBeUndefined();
    expect(Number(manifest.minimum_chrome_version)).toBeGreaterThanOrEqual(120); // 30-s alarms
  });
  it("cookies and downloads only as optional permissions, asked when the user allows a session / downloads images", () => {
    expect(manifest.permissions).not.toContain("cookies");
    expect(manifest.permissions).not.toContain("downloads");
    expect(manifest.optional_permissions).toEqual(["cookies", "downloads"]);
  });
});
