/**
 * Fixed-window rate limiter: at most `limit` hits per key in each window. In memory, so it's
 * per server instance, which is enough for one Render service.
 */
export class RateLimiter {
  private readonly hits = new Map<string, { windowStart: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Counts a hit and says whether it's within the limit. */
  allow(key: string): boolean {
    const now = this.now();
    const entry = this.hits.get(key);
    if (!entry || now - entry.windowStart >= this.windowMs) {
      this.hits.set(key, { windowStart: now, count: 1 });
      return true;
    }
    entry.count++;
    return entry.count <= this.limit;
  }

  /** Seconds until this key's window resets (for the Retry-After header). */
  retryAfter(key: string): number {
    const entry = this.hits.get(key);
    return entry ? Math.max(1, Math.ceil((entry.windowStart + this.windowMs - this.now()) / 1000)) : 0;
  }

  /** Drops finished windows so the map doesn't grow forever. */
  prune(): void {
    const now = this.now();
    for (const [key, entry] of this.hits) if (now - entry.windowStart >= this.windowMs) this.hits.delete(key);
  }
}
