import { describe, expect, it } from "vitest";
import { runReplayBenchmark } from "../eval/replay";

describe("WP5: Real-World Replay Benchmark (Hasat vs raw web_fetch)", () => {
  it("passes all 6 anonymized replay scenarios with >= 75% avg token savings and 100% field accuracy", async () => {
    const report = await runReplayBenchmark();
    console.log(
      `\n=== HASAT REAL-WORLD REPLAY BENCHMARK: ${report.passedCount}/${report.totalCount} PASS | Avg Token Savings: ${report.avgTokenSavingsPct}% | Avg Latency: ${report.avgLatencyMs}ms | Accuracy: ${report.avgAccuracyPct}% ===`,
    );
    for (const c of report.cases) {
      console.log(
        `  [${c.passed ? "PASS" : "FAIL"}] ${c.id.padEnd(16)} | raw=${String(c.rawChars).padStart(5)}c -> hasat=${String(c.hasatChars).padStart(4)}c (${c.tokenSavingsPct}% saved) | ${c.latencyMs}ms | acc=${c.accuracyPct}% — ${c.detail}`,
      );
    }

    expect(report.passedCount).toBe(report.totalCount);
    expect(report.totalCount).toBe(6);
    expect(report.avgTokenSavingsPct).toBeGreaterThanOrEqual(75);
    expect(report.avgAccuracyPct).toBe(100);
    expect(report.avgLatencyMs).toBeLessThan(250);
  });
});
