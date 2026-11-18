import { defineApp } from 'convex/server';
import actionRetrier from '@convex-dev/action-retrier/convex.config.js';
import rateLimiter from '@convex-dev/rate-limiter/convex.config.js';
import workpool from '@convex-dev/workpool/convex.config.js';

const app = defineApp();
app.use(actionRetrier);
app.use(rateLimiter);
app.use(workpool, { name: 'claimChecks' });
export default app;
