import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    environmentOptions: { jsdom: { url: "https://shop.test/laptops" } },
    environmentMatchGlobs: [["daemon/**", "node"]],
    include: ["extension/test/**/*.test.{ts,tsx}", "daemon/test/**/*.test.ts"],
  },
});
