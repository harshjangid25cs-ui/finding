/**
 * Short-TTL in-memory cache for authenticateJwt / optionalJwt user lookups.
 *
 * IMPORTANT: Single backend instance assumption ONLY (e.g. Render free tier).
 * If scaling to multiple backend instances, replace this with Redis or disable
 * caching so invalidations apply across all instances immediately.
 *
 * Safety invariants:
 * - Populated ONLY after JWT signature, HS256 algorithm, and expiry verify.
 * - Never caches "user not found" results.
 * - Never stores passwordHash or realName.
 * - Bounded size (FIFO eviction) and 30s TTL.
 * - Explicitly invalidated on every auth-sensitive User write.
 */

export interface CachedAuthUser {
  id: string;
  isActive: boolean;
  role: string;
  email: string;
  anonymousUsername: string;
  tokenVersion: number;
  isVerifiedBadge: boolean;
}

interface CacheEntry {
  user: CachedAuthUser;
  expiresAt: number;
}

export const AUTH_USER_CACHE_TTL_MS = 30_000;
export const AUTH_USER_CACHE_MAX_ENTRIES = 2_000;

const cache = new Map<string, CacheEntry>();

export function getCachedAuthUser(userId: string, now = Date.now()): CachedAuthUser | null {
  const entry = cache.get(userId);
  if (!entry) return null;
  if (now >= entry.expiresAt) {
    cache.delete(userId);
    return null;
  }
  return entry.user;
}

export function setCachedAuthUser(user: CachedAuthUser, now = Date.now()): void {
  if (!user || !user.id) return;
  if (cache.size >= AUTH_USER_CACHE_MAX_ENTRIES && !cache.has(user.id)) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(user.id, {
    user: {
      id: user.id,
      isActive: Boolean(user.isActive),
      role: user.role,
      email: user.email,
      anonymousUsername: user.anonymousUsername,
      tokenVersion: typeof user.tokenVersion === "number" ? user.tokenVersion : 0,
      isVerifiedBadge: Boolean(user.isVerifiedBadge),
    },
    expiresAt: now + AUTH_USER_CACHE_TTL_MS,
  });
}

export function invalidateAuthUser(userId: string): void {
  if (!userId) return;
  cache.delete(userId);
}

export function clearAuthUserCache(): void {
  cache.clear();
}

export function getAuthUserCacheSize(): number {
  return cache.size;
}
