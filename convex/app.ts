// What this Reno server offers: which optional features are configured.
import { query, env } from './_generated/server';
import { emailAuthConfigured, githubAuthConfigured } from './model/features';
import { aiConfigured } from './model/claimReader';
import { githubAppConfigured } from './integrations/githubApp';

export const config = query({
  args: {},
  handler: () => ({ github: githubAuthConfigured(), emailCodes: emailAuthConfigured(), claimChecks: aiConfigured(), githubApp: githubAppConfigured(), siteUrl: env.CONVEX_SITE_URL ?? '' }),
});
