// Retired functions, kept as no-ops: jobs scheduled under these names by earlier versions still resolve instead of
// failing. Notifications live in notifications.ts. Remove this file once no deployment can hold such jobs.
import { v } from 'convex/values';
import { internalAction, internalMutation } from './_generated/server';

const priorRecheck = { id: v.id('statements'), manual: v.optional(v.boolean()) };
export const processEvent = internalAction({ args: { eventId: v.id('events') }, handler: () => null });
export const queueRecheck = internalMutation({ args: priorRecheck, handler: () => null });
export const recheck = internalAction({ args: priorRecheck, handler: () => null });
