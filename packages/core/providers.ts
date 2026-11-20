// The integrations Reno can connect. A new provider starts here; see convex/README.md.
export const providers = ['slack', 'linear', 'github', 'vercel', 'sentry'] as const;
export type Provider = typeof providers[number];
export const providerNames: Record<Provider, string> = {
  slack: 'Slack', linear: 'Linear', github: 'GitHub', vercel: 'Vercel', sentry: 'Sentry',
};
