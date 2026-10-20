import * as esbuild from "esbuild";
import { cp, mkdir, rm } from "node:fs/promises";

const watch = process.argv.includes("--watch");
await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });
await cp("static", "dist", { recursive: true });

const common = {
  bundle: true,
  outdir: "dist",
  target: "chrome120",
  jsx: "automatic",
  minify: !watch,
  sourcemap: watch ? "inline" : false,
  logLevel: "info",
  define: { "process.env.NODE_ENV": watch ? '"development"' : '"production"' },
};
const builds = [
  { ...common, format: "esm", entryPoints: { sw: "src/sw/index.ts", sidepanel: "src/ui/sidepanel/main.tsx", masa: "src/ui/masa/main.tsx", table: "src/ui/masa/table.ts", pair: "src/ui/pair.ts", confirm: "src/ui/confirm.ts" } },
  // executeScript({files}) needs a classic script
  { ...common, format: "iife", entryPoints: { content: "src/content/index.ts", nethook: "src/content/nethook.ts", netrelay: "src/content/netrelay.ts" } },
];
if (watch) for (const b of builds) await (await esbuild.context(b)).watch();
else await Promise.all(builds.map((b) => esbuild.build(b)));
