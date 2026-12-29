import { describe, expect, it } from "vitest";
import { mcpSaveRecipeShape, mcpScrapeShape, scrapeArgs } from "../src/schemas";
import { toRemoteJob } from "../src/api";
import { recipeSchema, recipeToJob } from "../src/recipe";

describe("WP1: pre_actions integration across scrape, save_recipe, and MCP", () => {
  it("accepts up to 3 pre_actions in scrapeArgs and rejects > 3", () => {
    const ok = scrapeArgs.safeParse({
      mode: "list",
      url: "https://example.test/products",
      pre_actions: [
        { kind: "click", css: "button.tab-specs" },
        { kind: "wait_for", css: ".specs-table", timeoutMs: 3000 },
        { kind: "scroll_to", css: ".load-more" },
      ],
    });
    expect(ok.success).toBe(true);

    const tooMany = scrapeArgs.safeParse({
      mode: "list",
      url: "https://example.test/products",
      pre_actions: [
        { kind: "click", css: ".a" },
        { kind: "click", css: ".b" },
        { kind: "click", css: ".c" },
        { kind: "click", css: ".d" },
      ],
    });
    expect(tooMany.success).toBe(false);
  });

  it("propagates preActions in toRemoteJob for list, details, and text, and rejects unsupported modes", () => {
    const actions = [{ kind: "click" as const, css: "button.more" }];

    const listJob = toRemoteJob(scrapeArgs.parse({ mode: "list", url: "https://example.test/list", pre_actions: actions }));
    expect(listJob.preActions).toEqual(actions);

    const detailsJob = toRemoteJob(scrapeArgs.parse({ mode: "details", urls: ["https://example.test/p/1"], pre_actions: actions }));
    expect(detailsJob.preActions).toEqual(actions);

    const textJob = toRemoteJob(scrapeArgs.parse({ mode: "text", urls: ["https://example.test/doc"], pre_actions: actions }));
    expect(textJob.preActions).toEqual(actions);

    expect(() => toRemoteJob(scrapeArgs.parse({ mode: "json", url: "https://example.test/data.json", pre_actions: actions }))).toThrow(/pre_actions/i);
  });

  it("validates preActions in recipeSchema and propagates them via recipeToJob", () => {
    const actions = [
      { kind: "click" as const, css: ".tab-reviews" },
      { kind: "wait_for" as const, css: ".review-item", timeoutMs: 2000 },
    ];

    for (const mode of ["list", "details", "text"] as const) {
      const parsed = recipeSchema.parse({
        id: `rcp_${mode}`,
        name: `Recipe ${mode}`,
        mode,
        start: { urls: ["https://example.test/page"] },
        preActions: actions,
      });
      expect(parsed.preActions).toEqual(actions);
      const job = recipeToJob({ ...parsed, id: `rcp_${mode}` });
      expect(job.preActions).toEqual(actions);
    }

    const badMode = recipeSchema.safeParse({
      id: "rcp_json",
      name: "Bad JSON",
      mode: "json",
      start: { urls: ["https://example.test/a.json"] },
      preActions: actions,
    });
    expect(badMode.success).toBe(false);
  });

  it("exposes pre_actions on mcpScrapeShape and preActions on mcpSaveRecipeShape", () => {
    expect("pre_actions" in mcpScrapeShape).toBe(true);
    expect("preActions" in mcpSaveRecipeShape).toBe(true);
  });
});
