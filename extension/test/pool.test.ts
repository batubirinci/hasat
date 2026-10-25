import { describe, expect, it } from "vitest";
import { jitter, pool, sleep } from "../src/core/pool";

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

describe("pool errors", () => {
  it("rejects with the first error and starts nothing new afterwards", async () => {
    const started: number[] = [];
    const boom = new Error("boom");
    await expect(
      pool([0, 1, 2, 3, 4, 5, 6, 7], 2, async (x) => {
        started.push(x);
        await tick();
        if (x === 1) throw boom;
      }),
    ).rejects.toBe(boom);
    await new Promise((r) => setTimeout(r, 40));
    expect(Math.max(...started)).toBeLessThanOrEqual(3);
  });
});

describe("jitter", () => {
  it("stays within ±pct", () => {
    expect(jitter(1000, 50, () => 0)).toBe(500);
    expect(jitter(1000, 50, () => 1)).toBe(1500);
    expect(jitter(1000, 0)).toBe(1000);
  });
});

describe("sleep", () => {
  it("ends at once when its signal aborts, or has already aborted", async () => {
    const t0 = Date.now();
    await sleep(10_000, AbortSignal.abort());
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 5);
    await sleep(10_000, ac.signal);
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});
