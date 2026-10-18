import { describe, expect, it } from "vitest";
import { jitter, pool } from "../src/core/pool";

const tick = () => new Promise((r) => setTimeout(r, 5));

describe("pool", () => {
  it("never runs more than n tasks at once and uses stable worker ids", async () => {
    let active = 0;
    let peak = 0;
    const workers = new Set<number>();
    const seen: number[] = [];
    await pool([1, 2, 3, 4, 5, 6, 7], 3, async (x, _i, w) => {
      active++;
      peak = Math.max(peak, active);
      workers.add(w);
      await tick();
      seen.push(x);
      active--;
    });
    expect(peak).toBe(3);
    expect([...workers].sort()).toEqual([0, 1, 2]);
    expect(seen.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("stops taking new items after abort", async () => {
    const ac = new AbortController();
    const done: number[] = [];
    await pool([1, 2, 3, 4, 5], 1, async (x) => {
      done.push(x);
      if (x === 2) ac.abort();
      await tick();
    }, ac.signal);
    expect(done).toEqual([1, 2]);
  });
});

describe("jitter", () => {
  it("stays within ±pct", () => {
    expect(jitter(1000, 50, () => 0)).toBe(500);
    expect(jitter(1000, 50, () => 1)).toBe(1500);
    expect(jitter(1000, 0)).toBe(1000);
  });
});
