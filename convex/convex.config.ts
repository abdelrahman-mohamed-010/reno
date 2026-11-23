import { defineApp } from 'convex/server';
import { v } from 'convex/values';
import actionRetrier from '@convex-dev/action-retrier/convex.config.js';
import agent from '@convex-dev/agent/convex.config.js';
import rateLimiter from '@convex-dev/rate-limiter/convex.config.js';
import workpool from '@convex-dev/workpool/convex.config.js';
import workflow from '@convex-dev/workflow/convex.config.js';

// Every environment variable Reno reads, typed and read through `env` from `_generated/server`.
// All are optional: each feature checks its own and stays off without it. See docs/self-hosting.md.
const app = defineApp({
  env: {
    // Required on every deployment; `pnpm deploy:convex` and `pnpm dev` create them.
    RENO_ENCRYPTION_KEY: v.optional(v.string()),
    SITE_URL: v.optional(v.string()),
    // The AI that reads claims and builds workflows (model/ai.ts). RENO_AI_PROVIDER is anthropic, google, openai or
    // compatible (any OpenAI-compatible server at RENO_AI_BASE_URL: DeepSeek, OpenRouter, Groq, Ollama, ...).
    RENO_AI_PROVIDER: v.optional(v.string()),
    RENO_AI_KEY: v.optional(v.string()),
    RENO_AI_MODEL: v.optional(v.string()),
    RENO_AI_BASE_URL: v.optional(v.string()),
    // AI calls per person per month: a number, or "unlimited". Default 5000.
    RENO_AI_MONTHLY_CALLS: v.optional(v.string()),
    // Without RENO_AI_PROVIDER: Claude reads claims when ANTHROPIC_API_KEY is set (RENO_CLAIMS_MODEL picks another
    // claude-* or gemini-* model), otherwise Gemini with GOOGLE_GENERATIVE_AI_API_KEY and RENO_GEMINI_MODEL.
    GOOGLE_GENERATIVE_AI_API_KEY: v.optional(v.string()),
    RENO_GEMINI_MODEL: v.optional(v.string()),
    ANTHROPIC_API_KEY: v.optional(v.string()),
    RENO_CLAIMS_MODEL: v.optional(v.string()),
    // The workflow builder's model, if it should differ from the one that reads claims.
    RENO_BUILDER_MODEL: v.optional(v.string()),
    // Sign-in with GitHub, and email codes.
    AUTH_GITHUB_ID: v.optional(v.string()),
    AUTH_GITHUB_SECRET: v.optional(v.string()),
    AUTH_RESEND_KEY: v.optional(v.string()),
    RENO_AUTH_FROM: v.optional(v.string()),
    // The Reno GitHub App, for least-privilege GitHub access.
    RENO_GITHUB_APP_ID: v.optional(v.string()),
    RENO_GITHUB_APP_CLIENT_ID: v.optional(v.string()),
    RENO_GITHUB_APP_CLIENT_SECRET: v.optional(v.string()),
    RENO_GITHUB_APP_PRIVATE_KEY: v.optional(v.string()),
    RENO_GITHUB_APP_SLUG: v.optional(v.string()),
  },
});
app.use(actionRetrier);
app.use(rateLimiter);
app.use(workpool, { name: 'claimChecks' });
// Runs workflows: one generic workflow executes each saved definition (workflows/engine.ts).
app.use(workflow);
// The workflow builder: its conversations, and replies streamed to the editor (workflows/builder.ts).
app.use(agent);
export default app;
