/// <reference types="node" />
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hmac } from "../src/sw/hmac";

describe("hmac", () => {
  it("matches node's HMAC-SHA256 hex with the token's UTF-8 bytes as key", async () => {
    const key = "ab".repeat(32);
    expect(await hmac(key, "ext|123")).toBe(createHmac("sha256", key).update("ext|123").digest("hex"));
  });
});
