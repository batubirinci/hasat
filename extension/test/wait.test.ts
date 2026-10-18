import { afterEach, describe, expect, it, vi } from "vitest";
import { waitForContent } from "../src/core/wait";

afterEach(() => vi.useRealTimers());

describe("waitForContent", () => {
  it("resolves once body text is unchanged for 3 polls", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = "<p>ready</p>";
    let done = false;
    void waitForContent(document).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(600);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(600);
    expect(done).toBe(true);
  });

  it("gives up after maxMs on an empty page", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = "";
    let done = false;
    void waitForContent(document, 2000).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(1999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(700);
    expect(done).toBe(true);
  });
});
