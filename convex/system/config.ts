// What this Reno server offers: which optional features are configured.
import { query, env } from '../_generated/server';
import { emailAuthConfigured, githubAuthConfigured } from '../model/features';
import { githubAppConfigured } from '../integrations/providers/githubApp';
import { aiLabel, aiSetup } from '../model/ai';
import { requireUser } from '../model/auth';

export const config = query({
  args: {},
  handler: () => ({ github: githubAuthConfigured(), emailCodes: emailAuthConfigured(), email: emailAuthConfigured(), claimChecks: aiSetup('claims').ok, githubApp: githubAppConfigured(), siteUrl: env.CONVEX_SITE_URL ?? '' }),
});

/** Which AI reads claims and builds workflows, or what's missing. Only for people signed in to this server. */
export const ai = query({
  args: {},
  handler: async (ctx) => {
    await requireUser(ctx);
    const claims = aiSetup('claims');
    const builder = aiSetup('builder');
    return {
      claims: claims.ok ? aiLabel(claims.config) : null,
      builder: builder.ok ? aiLabel(builder.config) : null,
      problem: claims.ok ? null : claims.problem,
    };
  },
});
