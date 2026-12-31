import {fileURLToPath} from "node:url";
import * as esbuild from "esbuild";
import { cp, mkdir, rm } from "node:fs/promises";

const watch = process.argv.includes("--watch");
await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });
await cp("static", "dist", { recursive: true });
// The fixed local worker bundles the same PDF.js build used by the daemon. Ship its notices.
const pdfDist=new URL("./",import.meta.resolve("unpdf/pdfjs"));
await cp(fileURLToPath(new URL("licenses/",pdfDist)), "dist/licenses/pdfjs", {recursive:true});
await cp(fileURLToPath(new URL("../LICENSE",pdfDist)), "dist/licenses/UNPDF-LICENSE");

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
  { ...common, format: "esm", entryPoints: { "pdf-worker": "src/pdf-worker.ts", sw: "src/sw/index.ts", sidepanel: "src/ui/sidepanel/main.tsx", masa: "src/ui/masa/main.tsx", table: "src/ui/masa/table.ts", pair: "src/ui/pair.ts", confirm: "src/ui/confirm.ts" } },
  // executeScript({files}) needs a classic script
  { ...common, format: "iife", entryPoints: { content: "src/content/index.ts", nethook: "src/content/nethook.ts", netrelay: "src/content/netrelay.ts" } },
];
if (watch) for (const b of builds) await (await esbuild.context(b)).watch();
else await Promise.all(builds.map((b) => esbuild.build(b)));
