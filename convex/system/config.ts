// What this Reno server offers: which optional features are configured.
import { query, env } from '../_generated/server';
import { emailAuthConfigured, githubAuthConfigured } from '../model/features';
import { githubAppConfigured } from '../integrations/providers/githubApp';
import { aiConfigured } from '../claims/lib/reader';

export const config = query({
  args: {},
  handler: () => ({ github: githubAuthConfigured(), emailCodes: emailAuthConfigured(), email: emailAuthConfigured(), claimChecks: aiConfigured(), githubApp: githubAppConfigured(), siteUrl: env.CONVEX_SITE_URL ?? '' }),
});
