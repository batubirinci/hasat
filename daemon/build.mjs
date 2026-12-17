import * as esbuild from "esbuild";

// One file; npm dependencies stay external, the TS workspace package @hasat/shared is bundled in.
await esbuild.build({
  entryPoints: { cli: "src/cli.ts" },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  external: ["@modelcontextprotocol/sdk", "croner", "impit", "pg", "playwright", "playwright-core", "ws", "xlsx", "zod"],
  logLevel: "info",
});
