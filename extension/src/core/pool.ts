/** Resolves after ms, or at once when signal aborts (or has already). */
export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((r) => {
    if (signal?.aborted) return r();
    const done = () => {
      clearTimeout(t);
      signal?.removeEventListener("abort", done);
      r();
    };
    const t = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
  });

/** Random delay in [ms - pct%, ms + pct%]. */
export function jitter(ms: number, pct: number, rnd: () => number = Math.random): number {
  const d = (ms * pct) / 100;
  return Math.max(0, Math.round(ms - d + rnd() * 2 * d));
}

/** Runs fn over items with at most n in flight. worker ∈ [0, n) is stable per lane (e.g. one tab per worker). */
export async function pool<T>(items: T[], n: number, fn: (item: T, index: number, worker: number) => Promise<void>, signal?: AbortSignal): Promise<void> {
  let next = 0;
  let failed = false;
  let firstError: unknown;
  const lane = async (worker: number) => {
    while (next < items.length && !signal?.aborted && !failed) {
      const i = next++;
      try {
        await fn(items[i], i, worker);
      } catch (e) {
        if (!failed) firstError = e;
        failed = true;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, (_, w) => lane(w)));
  if (failed) throw firstError;
}
