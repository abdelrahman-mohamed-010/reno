import { cronJobs } from 'convex/server';
import { internal } from './_generated/api';

const crons = cronJobs();
crons.interval('Remove expired activity', { minutes: 30 }, internal.workspace.retention);
crons.daily('Check stale connections', { hourUTC: 4, minuteUTC: 0 }, internal.sources.checkStale);
export default crons;
