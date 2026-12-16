const WINDOW_MS = 60_000;
const MAX_TRACKED_USERS = 10_000;

const userBuckets = new Map<string, number[]>();

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSec: number;
}

export function checkUserRateLimit(uid: string, limitPerMinute: number): RateLimitResult {
  const limit = Math.max(1, Math.min(120, Math.floor(limitPerMinute || 20)));
  const now = Date.now();
  const cutoff = now - WINDOW_MS;

  if (userBuckets.size > MAX_TRACKED_USERS) {
    for (const [key, timestamps] of userBuckets.entries()) {
      if (timestamps.length === 0 || timestamps[timestamps.length - 1] < cutoff) {
        userBuckets.delete(key);
      }
    }
  }

  const prev = userBuckets.get(uid) ?? [];
  const active = prev.filter((ts) => ts > cutoff);

  if (active.length >= limit) {
    const oldest = active[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + WINDOW_MS - now) / 1000));
    userBuckets.set(uid, active);
    return {
      allowed: false,
      limit,
      remaining: 0,
      retryAfterSec,
    };
  }

  active.push(now);
  userBuckets.set(uid, active);
  return {
    allowed: true,
    limit,
    remaining: Math.max(0, limit - active.length),
    retryAfterSec: 0,
  };
}
