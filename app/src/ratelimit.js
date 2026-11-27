/**
 * Minimal in-process fixed-window rate limiter.
 * Single-instance deployments only — behind multiple replicas, put a shared
 * store (Redis) in front and swap this module out.
 */

const buckets = new Map();

export function rateLimit({ windowMs = 60_000, max = 60, name = 'default', key } = {}) {
  const keyOf = key || ((req) => req.ip || req.socket?.remoteAddress || 'unknown');

  return function limiter(req, res, next) {
    const id = `${name}:${keyOf(req)}`;
    const nowMs = Date.now();
    let bucket = buckets.get(id);
    if (!bucket || nowMs >= bucket.reset) {
      bucket = { count: 0, reset: nowMs + windowMs };
      buckets.set(id, bucket);
    }
    bucket.count += 1;

    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - bucket.count)));

    if (bucket.count > max) {
      const retryAfter = Math.max(1, Math.ceil((bucket.reset - nowMs) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        error: `Too many requests — try again in ${retryAfter}s.`,
        code: 'RATE_LIMITED',
        retryAfter,
      });
    }
    return next();
  };
}

/** Test hook: clears all buckets. */
export function resetRateLimits() {
  buckets.clear();
}

const sweep = setInterval(() => {
  const nowMs = Date.now();
  for (const [id, bucket] of buckets) if (nowMs >= bucket.reset) buckets.delete(id);
}, 60_000);
sweep.unref?.();
