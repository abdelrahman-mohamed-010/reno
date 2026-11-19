import { cronJobs } from 'convex/server';
import { internal } from './_generated/api';

const crons = cronJobs();
crons.interval('Remove expired activity', { minutes: 30 }, internal.system.maintenance.retention);
// Off the top of the hour, when scheduled work across Convex peaks.
crons.daily('Check stale connections', { hourUTC: 4, minuteUTC: 17 }, internal.integrations.connections.checkStale);
export default crons;
