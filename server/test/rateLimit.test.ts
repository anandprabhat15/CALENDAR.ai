import { describe, expect, it } from "vitest";
import { RateLimiter } from "../src/rateLimit.js";

describe("RateLimiter", () => {
  it("allows up to the limit per window, per key, then resets", () => {
    let now = 0;
    const limiter = new RateLimiter(2, 60_000, () => now);
    expect([limiter.allow("a"), limiter.allow("a"), limiter.allow("a")]).toEqual([true, true, false]);
    expect(limiter.allow("b")).toBe(true); // other keys are independent
    expect(limiter.retryAfter("a")).toBe(60);

    now = 60_000;
    expect(limiter.allow("a")).toBe(true); // new window
  });

  it("forgets finished windows when pruned", () => {
    let now = 0;
    const limiter = new RateLimiter(1, 1000, () => now);
    limiter.allow("a");
    now = 1000;
    limiter.prune();
    expect(limiter.retryAfter("a")).toBe(0);
  });
});
