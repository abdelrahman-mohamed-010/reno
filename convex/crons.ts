import { cronJobs } from 'convex/server';
import { internal } from './_generated/api';

const crons = cronJobs();
crons.interval('Remove expired activity', { minutes: 30 }, internal.system.maintenance.retention);
crons.interval('Read claims stuck on Checking', { minutes: 10 }, internal.claims.reading.sweep);
// Messages in Needs attention, looked at again an hour, six hours and a day after the agent sent them (inbox/lib/live.ts).
crons.interval('Look for outside edits and deletes', { minutes: 10 }, internal.inbox.comments.watchLive);
// Off the top of the hour, when scheduled work across Convex peaks.
crons.daily('Check stale connections', { hourUTC: 4, minuteUTC: 17 }, internal.integrations.connections.checkStale);
export default crons;
