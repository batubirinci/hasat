import { defineConfig } from "vitest/config";

// Manual, needs the network (the webscraper.io test sites): not part of npm test or test:e2e.
export default defineConfig({
  test: { environment: "node", include: ["daemon/parity/**/*.parity.test.ts"], testTimeout: 600_000, hookTimeout: 120_000, fileParallelism: false },
});
