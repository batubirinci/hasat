import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLang } from "../src/ui/i18n";
import { SiteBudget } from "../src/ui/masa/SiteBudget";
import { render, click } from "./render";

beforeEach(() => { vi.useFakeTimers(); setLang("en"); vi.stubGlobal("chrome", {
  runtime:{sendMessage:async()=>({status:"connected"})},
  storage:{local:{get:async()=>({daemonToken:"fixture-local"})}}
}); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const tick = (ms:number)=>act(async()=>{ await vi.advanceTimersByTimeAsync(ms); });
const policy = (waiting=1)=>new Response(JSON.stringify({policies:[{host:"fixture.test",limit:1,used:1,hours:24,
  waiting,retryAt:Date.now()+100000,runIds:waiting?["demo-id"]:[],clockBlocked:false}]}));
const cancel = (el:HTMLElement)=>Array.from(el.querySelectorAll("button")).find(b=>b.textContent?.startsWith("Cancel:"));

it.each([40,1250])("status polling is single-flight and shows successful results even at %dms",async latency=>{
  let started=0,completed=0,inFlight=0,maxInFlight=0;
  vi.stubGlobal("fetch",async()=>{
    started++;inFlight++;maxInFlight=Math.max(maxInFlight,inFlight);
    await new Promise(r=>setTimeout(r,latency));inFlight--;completed++;return policy();
  });
  const {el,unmount}=render(<SiteBudget recipes={[]} onClose={()=>{}}/>);
  try {
    await tick(5000);
    expect(completed).toBeGreaterThan(1);
    expect(el.querySelector('[aria-label="fixture.test"]')).not.toBeNull();
    expect(cancel(el)).toBeTruthy();
    expect(maxInFlight).toBe(1);
  } finally {unmount();}
});

it("ignores stale reads across a cancel mutation; errors disable controls, a successful read recovers, and closing stops polling",async()=>{
  let reads=0,cancels=0,fail=false,stale:((r:Response)=>void)|undefined,staleSignal:AbortSignal|undefined;
  vi.stubGlobal("fetch",async (u:string,options:RequestInit)=>{
    if(u.endsWith("/cancel_run")){cancels++;return new Response("{}");}
    reads++;
    if(reads===2){staleSignal=options.signal??undefined;return new Promise<Response>(resolve=>{stale=resolve;});}
    if(fail)throw new Error("fixture offline");
    return policy(cancels?0:1);
  });
  const {el,unmount}=render(<SiteBudget recipes={[]} onClose={()=>{}}/>);
  await tick(1);
  expect(cancel(el)).toBeTruthy();
  await tick(1000);expect(reads).toBe(2);
  click(cancel(el));await tick(1);
  expect(cancels).toBe(1);
  expect(staleSignal?.aborted).toBe(true);
  // Stub deliberately ignores abort to exercise late completion, not just cooperating fetch.
  await act(async()=>{stale!(policy());await vi.advanceTimersByTimeAsync(1);});
  await tick(1500);expect(cancel(el)).toBeUndefined();
  fail=true;await tick(1100);
  expect(el.querySelector('[role="alert"]')?.textContent).toMatch(/budget/i);
  expect(el.querySelector("form button:disabled")).not.toBeNull();
  fail=false;await tick(1200);
  expect(el.querySelector('[aria-label="fixture.test"]')).not.toBeNull();
  expect(cancel(el)).toBeUndefined();
  unmount();const before=reads;await tick(5000);expect(reads).toBe(before);
});

it("unmount aborts a pending status read and ignores its late completion",async()=>{
  let calls=0,signal:AbortSignal|undefined,resolve:((r:Response)=>void)|undefined;
  vi.stubGlobal("fetch",async(_u:string,opts:RequestInit)=>{calls++;signal=opts.signal??undefined;return new Promise<Response>(r=>{resolve=r;});});
  const {unmount}=render(<SiteBudget recipes={[]} onClose={()=>{}}/>);
  await tick(1);expect(calls).toBe(1);
  unmount();expect(signal?.aborted).toBe(true);
  await act(async()=>{resolve!(policy());await vi.advanceTimersByTimeAsync(5000);});
  expect(calls).toBe(1);
});
