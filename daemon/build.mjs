import * as esbuild from "esbuild";

// One file; npm dependencies stay external, the TS workspace package @scraper61/shared is bundled in.
await esbuild.build({
  entryPoints: { cli: "src/cli.ts" },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  external: ["@modelcontextprotocol/sdk", "croner", "pg", "playwright", "playwright-core", "ws", "xlsx", "zod"],
  logLevel: "info",
});
