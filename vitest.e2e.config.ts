import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { environment: "node", include: ["daemon/e2e/**/*.e2e.test.ts"], testTimeout: 180_000, hookTimeout: 120_000, fileParallelism: false },
});
