// How often workflows may act. A safety net under "no loops": even a runaway event source can't make a workflow
// spam people, and changes Reno makes on its own (deleting, closing, posting) stay rare.
import { HOUR, RateLimiter } from '@convex-dev/rate-limiter';
import { components } from '../../_generated/api';
import type { Id } from '../../_generated/dataModel';

export const runLimit = 100;
export const changeLimit = 5;

export const limits = new RateLimiter(components.rateLimiter, {
  /** Runs per workflow per hour. */
  workflowRuns: { kind: 'fixed window', rate: runLimit, period: HOUR },
  /** Deletes, closes and posted corrections per workspace per hour. */
  workflowChanges: { kind: 'fixed window', rate: changeLimit, period: HOUR },
  /** Test runs per workspace per hour: each one can read GitHub and Sentry. */
  workflowTests: { kind: 'fixed window', rate: 60, period: HOUR },
  /** Messages to the workflow builder per person per hour: each one is a call to the AI. */
  workflowBuilder: { kind: 'fixed window', rate: 40, period: HOUR },
});

export const workspaceKey = (userId: string, workspaceId?: Id<'workspaces'>) => `${userId}:${workspaceId ?? 'personal'}`;
