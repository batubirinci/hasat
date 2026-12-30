import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
// @ts-expect-error static, pre-labelled JS oracle is also used by real Chromium
import { suite, scenario } from "./fixtures/rehearsal-oracle.mjs";
import { rehearse, parseSample } from "../src/core/rehearsal";
describe("H03 frozen synthetic evaluation",()=>{
  for(const c of suite()) it(c.id,()=>{
    const net=vi.spyOn(globalThis,"fetch").mockImplementation(()=>{throw Error("unexpected external attempt")});
    try{
      const orig=JSON.stringify(c.recipe);
      const result=rehearse(c.recipe,parseSample(JSON.stringify(c.sample)));
      expect(result.status).toBe(c.expectedStatus);
      if(c.reason)expect(result.issues.map(x=>x.code)).toContain(c.reason);
      expect(result.examples).toBe(1); expect(JSON.stringify(c.recipe)).toBe(orig);
      expect(net).not.toHaveBeenCalled();
    }finally{net.mockRestore()}
  });
  it("the recorded oracle was fixed before product code",()=>expect(JSON.parse(readFileSync("extension/test/fixtures/rehearsal-expectations.json","utf8"))).toEqual(suite().map(({id,expectedStatus,reason}:any)=>({id,expectedStatus,reason}))));
});
