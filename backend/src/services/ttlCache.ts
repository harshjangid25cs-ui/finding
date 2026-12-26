interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/**
 * Tiny bounded in-memory TTL cache for shared, non-user-specific reads only.
 * Single-instance assumption (matching rate limits, OTP store, and authUserCache).
 * Never store per-user private fields, tokens, coupon codes, or tagged content here.
 */
export class TtlCache<T = unknown> {
  private readonly store = new Map<string, CacheEntry<T>>();
  private readonly maxEntries: number;
  private readonly defaultTtlMs: number;

  constructor(options: { defaultTtlMs: number; maxEntries?: number }) {
    this.defaultTtlMs = Math.max(100, options.defaultTtlMs);
    this.maxEntries = Math.max(10, options.maxEntries ?? 200);
  }

  get(key: string, now = Date.now()): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (now >= entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: T, ttlMs = this.defaultTtlMs, now = Date.now()): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      // Prune expired entries first, then evict oldest insertion.
      for (const [k, v] of this.store) {
        if (now >= v.expiresAt) this.store.delete(k);
      }
      if (this.store.size >= this.maxEntries) {
        const oldestKey = this.store.keys().next().value;
        if (oldestKey !== undefined) this.store.delete(oldestKey);
      }
    }
    this.store.set(key, {
      value,
      expiresAt: now + Math.max(100, ttlMs),
    });
  }

  invalidate(key: string): void {
    this.store.delete(key);
  }

  invalidateByPrefix(prefix: string): void {
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
      }
    }
  }

  clear(): void {
    this.store.clear();
  }
}
