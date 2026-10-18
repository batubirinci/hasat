/// <reference types="node" />
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// not `new URL(template, import.meta.url)`: Vite rewrites that pattern into an asset path
const here = dirname(fileURLToPath(import.meta.url));

export function load(name: string): Document {
  document.documentElement.innerHTML = readFileSync(join(here, "fixtures", name), "utf8");
  return document;
}
