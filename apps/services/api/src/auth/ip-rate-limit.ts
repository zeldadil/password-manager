/** @fileoverview In-memory fixed-window rate limiter keyed by client IP —
 * ADR-008 Part A §6.3 (BE-OPB-4, t_9a736039).
 *
 * A §6.3: `POST /auth/prelogin` is limited per client IP, 20 requests per
 * minute, then 429. The limiter is deliberately independent of the `users`
 * table: it never reads or writes `failed_attempts` / `locked_until`, so
 * calling prelogin cannot lock a victim out of their account.
 *
 * Fixed window: the first request from a key opens a window of `windowMs`;
 * requests 1..limit inside it are allowed, the rest are refused until the
 * window ends. State is per limiter instance (one per server), in process
 * memory: a restart clears it, and several API processes would each count
 * separately (single-process self-hosted deployment, ADR-002).
 *
 * Memory: expired windows are swept at most once per `windowMs`, so the map
 * only holds keys seen during the last window or two.
 */

export interface RateLimitDecision {
  allowed: boolean;
  /** Whole seconds until the current window ends (for `Retry-After`). */
  retryAfterSec: number;
}

export interface FixedWindowLimiter {
  hit(key: string): RateLimitDecision;
  /** Number of keys currently tracked (tests / diagnostics). */
  size(): number;
}

export interface FixedWindowLimiterOptions {
  limit: number;
  windowMs: number;
  now?: () => number;
}

export function createFixedWindowLimiter(opts: FixedWindowLimiterOptions): FixedWindowLimiter {
  const { limit, windowMs } = opts;
  const now = opts.now ?? (() => Date.now());
  const windows = new Map<string, { start: number; count: number }>();
  let lastSweep = now();

  function sweep(t: number): void {
    if (t - lastSweep < windowMs) return;
    lastSweep = t;
    for (const [key, w] of windows) {
      if (t - w.start >= windowMs) windows.delete(key);
    }
  }

  return {
    hit(key: string): RateLimitDecision {
      const t = now();
      sweep(t);
      let w = windows.get(key);
      if (!w || t - w.start >= windowMs) {
        w = { start: t, count: 0 };
        windows.set(key, w);
      }
      w.count += 1;
      const retryAfterSec = Math.max(1, Math.ceil((w.start + windowMs - t) / 1000));
      return { allowed: w.count <= limit, retryAfterSec };
    },
    size: () => windows.size,
  };
}
