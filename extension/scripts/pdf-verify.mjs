import fs from "node:fs/promises";import path from "node:path";import {verify} from "./pdf-proof.mjs";
const [dir,head,tree]=process.argv.slice(2);console.log(await verify(dir,JSON.parse(await fs.readFile(path.join(dir,"manifest.json"),"utf8")),head,tree));
