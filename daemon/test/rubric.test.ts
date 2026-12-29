import { describe, expect, it } from "vitest";
import { runRubricEval } from "../eval/rubric";

describe("Faz 4: Agent-First Web-Fetch Replacement Rubric (100-point gate)", () => {
  it("achieves >= 90/100 across R1-R8 and >= 60% token savings vs raw web_fetch", async () => {
    const report = await runRubricEval();
    console.log(`\n=== HASAT AGENT WEB-FETCH RUBRIC: ${report.totalScore}/${report.maxScore} (Token savings vs web_fetch: ${report.tokenSavingsPct}%) ===`);
    for (const d of report.dimensions) {
      console.log(`  [${d.passed ? "PASS" : "FAIL"}] ${d.id} ${d.name} (${d.score}/${d.weight}) — ${d.detail}`);
    }
    expect(report.maxScore).toBe(100);
    expect(report.totalScore).toBeGreaterThanOrEqual(90);
    expect(report.tokenSavingsPct).toBeGreaterThanOrEqual(60);
    expect(report.dimensions.every((d) => d.passed)).toBe(true);
  });
});
