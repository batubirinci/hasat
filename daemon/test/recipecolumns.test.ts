import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { Recipe, RemoteJob } from "@hasat/shared";
import { getRecipe, importRecipe, saveRecipe, scrape, type Deps } from "../src/api";
import type { RunEvent } from "../src/hub";
import { recipeObject, recipeToJob } from "../src/recipe";
import { scrapeShape } from "../src/schemas";
import { openStore } from "../src/store";

function deps(): Deps {
  const home = mkdtempSync(join(tmpdir(), "s61-rcols-"));
  return { cfg: { home, port: 0, token: "t", extensionDir: "" }, store: openStore(join(home, "t.db")) } as unknown as Deps;
}
const contactsRecipe = (customPatterns: unknown) => ({ name: "Contacts", mode: "contacts", start: { urls: ["https://a.test/"] }, contacts: { customPatterns } });
const mastodon = { name: "mastodon", pattern: "^https://social\\.example/@" };

describe("a custom contacts pattern named like a built-in column (a recipe from before bluesky and mastodon were platforms)", () => {
  it("saves with a warning and a renamed column; other patterns are untouched", () => {
    const d = deps();
    const { recipe, warnings } = saveRecipe(d, contactsRecipe([mastodon, { name: "news", pattern: "/news" }, { name: "bluesky", pattern: "bsky" }]));
    expect(recipe.contacts?.customPatterns?.map((c) => c.name)).toEqual(["mastodon_custom", "news", "bluesky_custom"]);
    expect(warnings).toEqual([expect.stringContaining('"mastodon" renamed to "mastodon_custom"'), expect.stringContaining('"bluesky" renamed to "bluesky_custom"')]);
    expect(getRecipe(d, { id: recipe.id }).recipe.contacts?.customPatterns?.[0]).toEqual({ name: "mastodon_custom", pattern: mastodon.pattern });
  });

  it("an old stored recipe copies on: get_recipe → save_recipe works, and import_recipe returns the warning", () => {
    const d = deps();
    const old = { ...contactsRecipe([mastodon]), id: "rcp_old", kind: "hasat/recipe", schemaVersion: 1 };
    d.store.saveRecipe(old as unknown as Recipe); // stored before the names were reserved: never re-validated
    const copy = getRecipe(d, { id: "rcp_old" }).recipe;
    expect(copy.contacts?.customPatterns?.[0].name).toBe("mastodon");
    expect(saveRecipe(d, copy).recipe.contacts?.customPatterns?.[0].name).toBe("mastodon_custom");
    const imported = importRecipe(d, { json: { ...old, id: undefined } });
    expect(imported.recipe.contacts?.customPatterns?.[0].name).toBe("mastodon_custom");
    expect(imported.warnings).toEqual([expect.stringContaining("mastodon_custom")]);
  });

  it("an old stored recipe runs with the renamed column, never over the built-in one", () => {
    const old = { ...contactsRecipe([mastodon]), id: "rcp_old", options: {} } as unknown as Recipe;
    const job = recipeToJob(old);
    expect(job).toMatchObject({ mode: "contacts", contacts: { customPatterns: [{ name: "mastodon_custom", pattern: mastodon.pattern }] } });
    expect(old.contacts?.customPatterns?.[0].name).toBe("mastodon"); // the stored recipe itself is not touched
  });

  it("the shapes the MCP SDK checks before the daemon sees a call accept such a name: the rename happens in the daemon, not a refusal at the door", () => {
    const contacts = { customPatterns: [mastodon, { name: "emails", pattern: "x" }] };
    expect(z.object(recipeObject.shape).safeParse(contactsRecipe(contacts.customPatterns)).success).toBe(true);
    expect(z.object(scrapeShape).safeParse({ mode: "contacts", urls: ["https://a.test/"], contacts }).success).toBe(true);
    expect(z.object(recipeObject.shape).safeParse(contactsRecipe([{ name: "Bad Name", pattern: "x" }])).success).toBe(false); // the name rule itself stays
  });

  it("scrape renames it too and says so in warnings; the job carries the renamed column", async () => {
    const jobs: RemoteJob[] = [];
    const d = {
      ...deps(),
      hub: { run: (_c: unknown, _id: string, job: RemoteJob, on: (e: RunEvent) => void) => (jobs.push(job), on({ type: "done", status: "completed" })) },
      instance: async () => ({ id: "c1", kind: "headless" }),
    } as unknown as Deps;
    const r = await scrape(d, { mode: "contacts", urls: ["https://a.test/"], contacts: { customPatterns: [mastodon, { name: "news", pattern: "/news" }, { name: "news", pattern: "/press" }] } });
    expect(jobs[0]).toMatchObject({ mode: "contacts", contacts: { customPatterns: [{ name: "mastodon_custom", pattern: mastodon.pattern }, { name: "news", pattern: "/news" }, { name: "news_2", pattern: "/press" }] } });
    expect(r).toMatchObject({
      warnings: ['contacts custom pattern "mastodon" renamed to "mastodon_custom": "mastodon" is a built-in column', 'contacts custom pattern "news" renamed to "news_2": another pattern is already named "news"'],
    });
    const plain = await scrape(d, { mode: "contacts", urls: ["https://a.test/"], contacts: { customPatterns: [{ name: "news", pattern: "/news" }] } });
    expect(plain).toMatchObject({ warnings: undefined });
  });

  it("the new name is never one another pattern has: x_custom taken gives x_custom_2, and the pattern the user named x_custom keeps it", () => {
    const d = deps();
    const { recipe, warnings } = saveRecipe(d, contactsRecipe([mastodon, { name: "mastodon_custom", pattern: "B" }, { name: "emails", pattern: "e1" }, { name: "emails", pattern: "e2" }]));
    expect(recipe.contacts?.customPatterns?.map((c) => c.name)).toEqual(["mastodon_custom_2", "mastodon_custom", "emails_custom", "emails_custom_2"]);
    expect(warnings).toEqual([
      'contacts custom pattern "mastodon" renamed to "mastodon_custom_2": "mastodon" is a built-in column and another pattern is named "mastodon_custom"',
      'contacts custom pattern "emails" renamed to "emails_custom": "emails" is a built-in column',
      'contacts custom pattern "emails" renamed to "emails_custom_2": "emails" is a built-in column and another pattern is named "emails_custom"',
    ]);
  });

  it("two patterns the user named alike are made unique too (one column would hold the other's links), with a warning", async () => {
    const d = deps();
    const { recipe, warnings } = saveRecipe(d, contactsRecipe([{ name: "news", pattern: "/news" }, { name: "news", pattern: "/press" }, { name: "news_2", pattern: "/blog" }]));
    expect(recipe.contacts?.customPatterns?.map((c) => c.name)).toEqual(["news", "news_3", "news_2"]);
    expect(warnings).toEqual(['contacts custom pattern "news" renamed to "news_3": another pattern is already named "news"']);
    const old = { ...contactsRecipe([{ name: "news", pattern: "/news" }, { name: "news", pattern: "/press" }]), id: "rcp_dup", options: {} } as unknown as Recipe;
    expect(recipeToJob(old)).toMatchObject({ contacts: { customPatterns: [{ name: "news" }, { name: "news_2" }] } }); // a stored recipe runs with unique names too
  });

  it("a renamed name stays a valid column name (31 characters at most): the base is cut, never the suffix", async () => {
    const d = deps();
    const long = "a".repeat(31);
    const { recipe, warnings } = saveRecipe(d, contactsRecipe([{ name: long, pattern: "x" }, { name: long, pattern: "y" }, { name: long, pattern: "z" }]));
    expect(recipe.contacts?.customPatterns?.map((c) => c.name)).toEqual([long, `${"a".repeat(29)}_2`, `${"a".repeat(29)}_3`]);
    expect(warnings).toEqual([`contacts custom pattern "${long}" renamed to "${"a".repeat(29)}_2": another pattern is already named "${long}"`, `contacts custom pattern "${long}" renamed to "${"a".repeat(29)}_3": another pattern is already named "${long}"`]);
  });

  it("only a contacts recipe or scrape is looked into: a list recipe that carries a contacts object gets no rename and no warning", async () => {
    const d = deps();
    const list = { name: "L", mode: "list", start: { urls: ["https://a.test/l"] }, item: "div.card", contacts: { customPatterns: [mastodon] } };
    const { recipe, warnings } = saveRecipe(d, list);
    expect(warnings).toEqual([]);
    expect(recipe.contacts?.customPatterns?.[0].name).toBe("mastodon");
  });

  it("a recipe without a collision is left as it is, and a non-contacts recipe is not looked into", () => {
    const d = deps();
    expect(saveRecipe(d, contactsRecipe([{ name: "news", pattern: "/news" }])).warnings).toEqual([]);
    expect(saveRecipe(d, { name: "L", mode: "list", start: { urls: ["https://a.test/l"] }, item: "div.card" }).warnings).toEqual([]);
    expect(() => saveRecipe(d, contactsRecipe([{ name: "Bad Name", pattern: "x" }]))).toThrow(/lowercase column name/);
  });
});
