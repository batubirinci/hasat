import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    environmentOptions: { jsdom: { url: "https://shop.test/laptops" } },
    include: ["extension/test/**/*.test.ts"],
  },
});
