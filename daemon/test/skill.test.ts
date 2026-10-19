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

  it.each(files)("%s is a valid scraper61 recipe with no id and no enabled schedule", (f) => {
    const raw = JSON.parse(readFileSync(join(SKILL, "recipes", f), "utf8"));
    expect(raw.kind).toBe("scraper61/recipe");
    expect(raw.id).toBeUndefined();
    expect(raw.schedule?.enabled ?? false).toBe(false);
    const r = recipeSchema.safeParse(raw);
    expect(r.success ? "" : r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")).toBe("");
  });
});

describe("SKILL.md", () => {
  const md = () => readFileSync(join(SKILL, "SKILL.md"), "utf8");

  it("starts with the frontmatter agents load it by", () => {
    expect(md()).toMatch(/^---\nname: scraper61\ndescription: [^\n]{40,1024}\n---\n/);
  });

  it("names every MCP tool and every example recipe", () => {
    const text = md();
    for (const tool of Object.keys(TOOLS)) expect(text, tool).toContain(`\`${tool}\``);
    for (const f of files) expect(text, f).toContain(`recipes/${f}`);
  });
});
