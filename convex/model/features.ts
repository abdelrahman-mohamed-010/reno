// Optional features, on when their environment variables are set (see convex.config.ts).
import { env } from '../_generated/server';

export const githubAuthConfigured = () => Boolean(env.AUTH_GITHUB_ID && env.AUTH_GITHUB_SECRET);
export const emailAuthConfigured = () => Boolean(env.AUTH_RESEND_KEY && env.RENO_AUTH_FROM);
