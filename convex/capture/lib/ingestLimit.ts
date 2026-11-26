// How fast one device may send actions. A safety net for a shared server: a collector stuck in a loop, a script driving
// an agent nonstop, or a leaked device token can't flood Reno, run up AI and hosting costs, or set off workflows for
// everyone. Past the limit, /ingest answers 429 and the collector keeps the action queued and sends it later.
import { MINUTE, RateLimiter } from '@convex-dev/rate-limiter';
import { components } from '../../_generated/api';

/**
 * Per device, per minute. Measured on a busy machine over 30 days (every tool call reaches the collector): 4 a minute
 * typically, 31 at the 99th percentile, 101 at the busiest minute, with several subagents at once. So 300 is three
 * times the busiest minute ever seen.
 */
export const ingestRate = 300;
/** Room for a burst, such as a device sending what it queued while it was offline. */
export const ingestBurst = 600;

export const ingestLimits = new RateLimiter(components.rateLimiter, {
  ingest: { kind: 'token bucket', rate: ingestRate, period: MINUTE, capacity: ingestBurst },
});
