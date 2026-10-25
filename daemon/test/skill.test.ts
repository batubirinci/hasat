import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TOOLS } from "../src/api";
import { recipeSchema } from "../src/recipe";

const SKILL = join(process.cwd(), "skill");
const files = readdirSync(join(SKILL, "recipes"))
  .filter((f) => f.endsWith(".recipe.json"))
  .sort();

describe("skill example recipes", () => {
  it("ships the five recipes of the spec", () => {
    expect(files).toEqual([
      "contacts-crawl.recipe.json",
      "details-chain.recipe.json",
      "infinite-scroll.recipe.json",
      "paginated-list.recipe.json",
      "shopify-catalogue.recipe.json",
    ]);
  });

  it.each(files)("%s is a valid Hasat recipe with no id and no enabled schedule", (f) => {
    const raw = JSON.parse(readFileSync(join(SKILL, "recipes", f), "utf8"));
    expect(raw.kind).toBe("hasat/recipe");
    expect(raw.id).toBeUndefined();
    expect(raw.schedule?.enabled ?? false).toBe(false);
    const r = recipeSchema.safeParse(raw);
    expect(r.success ? "" : r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")).toBe("");
  });
});

describe("SKILL.md", () => {
  const md = () => readFileSync(join(SKILL, "SKILL.md"), "utf8");

  it("starts with the frontmatter agents load it by", () => {
    expect(md()).toMatch(/^---\nname: hasat\ndescription: [^\n]{40,1024}\n---\n/);
  });

  it("names every MCP tool and every example recipe", () => {
    const text = md();
    for (const tool of Object.keys(TOOLS)) expect(text, tool).toContain(`\`${tool}\``);
    for (const f of files) expect(text, f).toContain(`recipes/${f}`);
  });

  it("quotes in its error table only messages the code really produces", () => {
    const src = ["daemon/src", "extension/src", "shared/src"] // shared/src: the page statuses and block advice are built there
      .flatMap((dir) => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f)).map((f) => readFileSync(join(dir, f), "utf8")))
      .join("\n");
    const table = md().split("## When something fails")[1].split("\n## ")[0];
    const quoted = table
      .split("\n")
      .filter((l) => l.startsWith("|"))
      .slice(2) // header + separator
      .flatMap((l) => [...l.split("|")[1].matchAll(/`([^`]+)`/g)].map((m) => m[1]))
      .filter((q) => q !== "Executable doesn't exist"); // Playwright's message
    expect(quoted.length).toBeGreaterThan(5);
    for (const q of quoted) expect(src.includes(q), q).toBe(true);
  });
});
