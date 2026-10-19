/// <reference types="node" />
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { applyTheme, themeAttr } from "../src/ui/theme";

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../static/theme.css"), "utf8");
// spec §2.1, in table order
const LIGHT = { bg: "#FBF7EF", surface: "#F3EBDB", card: "#FFFDF8", border: "#E6D9BD", "border-strong": "#D9C49A", text: "#2A2418", "text-2": "#75664A", accent: "#9A6414", "on-accent": "#FFF8EA", ok: "#4F7A3A", warn: "#C99A2E", danger: "#A8432A" };
const DARK = { bg: "#17150F", surface: "#221F17", card: "#1F1D17", border: "#2E2B23", "border-strong": "#3A362C", text: "#ECE5D3", "text-2": "#8C8573", accent: "#E2B05A", "on-accent": "#1A1405", ok: "#86B06B", warn: "#E9C46A", danger: "#E07A5F" };

/** The token values declared in the first rule whose selector matches. */
function tokens(selector: RegExp): Record<string, string> {
  const m = selector.exec(css);
  if (!m) throw new Error(`no rule ${selector}`);
  const body = css.slice(m.index + m[0].length, css.indexOf("}", m.index));
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*(#[0-9A-Fa-f]{6})/g)].filter(([, k]) => k in LIGHT).map(([, k, v]) => [k, v]));
}

describe("theme", () => {
  it("theme.css declares exactly the spec tokens: light on :root, dark under the media query and data-theme=dark", () => {
    expect(tokens(/\n:root\{/)).toEqual(LIGHT);
    expect(tokens(/:root:not\(\[data-theme="light"\]\)\{/)).toEqual(DARK);
    expect(tokens(/:root\[data-theme="dark"\]\{/)).toEqual(DARK);
  });
  it("a pinned theme sets data-theme; system (or anything else) removes it so prefers-color-scheme decides", () => {
    expect(themeAttr("light")).toBe("light");
    expect(themeAttr("dark")).toBe("dark");
    expect(themeAttr("system")).toBeNull();
    expect(themeAttr(undefined)).toBeNull();
    const root = document.createElement("html");
    applyTheme("dark", root);
    expect(root.dataset.theme).toBe("dark");
    applyTheme("system", root);
    expect(root.hasAttribute("data-theme")).toBe(false);
  });
});
