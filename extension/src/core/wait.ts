import { sleep } from "./pool";

/** Waits until body text length is unchanged for `stablePolls` consecutive reads (SPA content settled), or maxMs. */
export async function waitForContent(doc: Document, maxMs = 8000, pollMs = 600, stablePolls = 3): Promise<void> {
  const end = Date.now() + maxMs;
  let last = -1;
  let stable = 0;
  while (Date.now() < end) {
    const len = doc.body?.textContent?.length ?? 0;
    stable = len > 0 && len === last ? stable + 1 : 0;
    last = len;
    if (stable >= stablePolls - 1) return;
    await sleep(pollMs);
  }
}
